// Linux Docker host profile acceptance; does not modify the product/outage harness.
package transport

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/mojomast/rizzforge/internal/tailcat"
	tc "github.com/tailscale/tailcat"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
)

func TestContributorDocker(t *testing.T) {
	if os.Getenv("RIZZFORGE_CONTRIBUTOR_DOCKER") != "1" {
		t.Skip("see docs/contributor-docker-host.md")
	}
	for _, env := range []string{"CONTRIBUTOR_PLAYWRIGHT", "CONTRIBUTOR_CHROMIUM", "CONTRIBUTOR_TEST_BINARY"} {
		if f := os.Getenv(env); !filepath.IsAbs(f) {
			t.Fatalf("%s must point to a pinned local tool", env)
		}
	}
	root := filepath.Join("..", "..")
	profile := "infra/contributor-docker/host.sh"
	shellProfile := func(ctx context.Context, args ...string) *exec.Cmd {
		c := exec.CommandContext(ctx, profile, args...)
		c.Dir = root
		c.Stderr = os.Stderr
		return c
	}
	out, err := shellProfile(t.Context(), "init").Output()
	if err != nil {
		t.Fatal("Docker profile init failed")
	}
	dir := strings.TrimSpace(string(out))
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		if shellProfile(ctx, "destroy", dir).Run() != nil {
			t.Error("Docker profile cleanup failed; use documented destroy command")
		}
	})
	port := contributorPort(t)
	p := contributorPort(t)
	for p == port {
		p = contributorPort(t)
	}
	appOrigin := "http://127.0.0.1:" + port
	browserOrigin := "http://127.0.0.1:" + p
	start := func(mode string) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 75*time.Second)
		defer cancel()
		if shellProfile(ctx, mode, dir, port).Run() != nil {
			t.Fatal("production container did not start")
		}
	}
	start("start-owner")
	name := "rizzforge-" + filepath.Base(dir)
	docker := func(args ...string) []byte {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
		defer cancel()
		b, err := exec.CommandContext(ctx, "docker", args...).Output()
		if err != nil {
			t.Fatal("disposable Docker assertion failed")
		}
		return b
	}
	setup := docker("exec", name, "cat", "/data/setup-token")
	ctxProxy, cancelProxy := context.WithCancel(t.Context())
	proxy := shellProfile(ctxProxy, "owner-proxy", dir, port)
	if proxy.Start() != nil {
		cancelProxy()
		t.Fatal("owner loopback bridge unavailable")
	}
	t.Cleanup(func() { cancelProxy(); _ = proxy.Wait() })
	waitOwner := func() {
		t.Helper()
		deadline := time.Now().Add(7 * time.Second)
		for {
			r, err := local.Get(appOrigin + "/readyz")
			if err == nil {
				r.Body.Close()
				if r.StatusCode == 200 {
					return
				}
			}
			if time.Now().After(deadline) {
				t.Fatal("owner loopback bridge not ready")
			}
			time.Sleep(50 * time.Millisecond)
		}
	}
	waitOwner()
	if _, err := os.Lstat(filepath.Join(dir, "hop", "api.sock")); !os.IsNotExist(err) {
		t.Fatal("contributor ingress enabled during owner bootstrap")
	}
	owner := apiFixture{t: t, origin: appOrigin}
	var initial struct {
		CSRF  string
		Actor struct{ WorkspaceID, ProjectID string }
	}
	h := owner.call("/internal/setup", map[string]string{"setupSecret": strings.TrimSpace(string(setup)), "displayName": "Synthetic owner", "projectName": "Synthetic project"}, false, &initial)
	owner.cookie, owner.csrf = strings.Split(h.Get("Set-Cookie"), ";")[0], initial.CSRF
	var protocol struct{ InstanceFingerprint string }
	owner.call("/enroll/v1/protocol", nil, false, &protocol)
	workspace, project := initial.Actor.WorkspaceID, initial.Actor.ProjectID
	if shellProfile(t.Context(), "prepare", dir, workspace, p).Run() != nil {
		t.Fatal("profile TLS generation failed")
	}
	start("start-contributor")
	waitOwner()
	wantImage := os.Getenv("RIZZFORGE_CONTRIBUTOR_IMAGE_ID")
	var actual struct {
		Image      string
		Config     struct{ User string }
		HostConfig struct {
			NetworkMode  string
			PortBindings map[string]any
		}
	}
	var inspected []json.RawMessage
	if json.Unmarshal(docker("inspect", name), &inspected) != nil || len(inspected) != 1 || json.Unmarshal(inspected[0], &actual) != nil || actual.Image != wantImage || actual.Config.User != "999:999" || actual.HostConfig.NetworkMode != "none" || len(actual.HostConfig.PortBindings) != 0 {
		t.Fatal("image or Docker network policy mismatch")
	}
	db := docker("exec", "-e", "PGHOST=/run/rizzforge-pg", name, "psql", "-XAt", "-U", "rizzforge", "-d", "rizzforge", "-c", "SELECT inet_server_addr() IS NULL AND current_setting('listen_addresses') = ''")
	if strings.TrimSpace(string(db)) != "t" {
		t.Fatal("production database is not Unix-only")
	}
	t.Log("production image, UID 999, Unix-only PostgreSQL, network none, and zero published ports verified")
	setup = nil
	var resumed struct{ Actor struct{ WorkspaceID string } }
	owner.call("/internal/session", nil, true, &resumed)
	if resumed.Actor.WorkspaceID != workspace {
		t.Fatal("owner workspace did not survive profile restart")
	}
	gatewayDir := filepath.Join(dir, "gateway")
	pin, err := os.ReadFile(filepath.Join(gatewayDir, "server-pin"))
	if err != nil {
		t.Fatal("server pin unavailable")
	}
	hop := tailcat.LocalIngressConfig{Socket: filepath.Join(dir, "hop", "api.sock"), ServerSHA256: strings.TrimSpace(string(pin)), ClientCertFile: filepath.Join(gatewayDir, "work.crt"), ClientKeyFile: filepath.Join(gatewayDir, "work.key")}
	enrollHop := hop
	enrollHop.ClientCertFile = filepath.Join(gatewayDir, "enroll.crt")
	enrollHop.ClientKeyFile = filepath.Join(gatewayDir, "enroll.key")
	socketInfo, err := os.Lstat(hop.Socket)
	if err != nil || socketInfo.Mode()&os.ModeSocket == 0 || socketInfo.Mode().Perm() != 0o660 {
		t.Fatal("private socket DAC policy mismatch")
	}
	// In a root-mapped operator shell the unrelated UID is intentionally not mapped.
	// Check the directories' traversal bits without pretending setuid succeeded.
	for _, name := range []string{dir, filepath.Dir(hop.Socket)} {
		info, err := os.Stat(name)
		if err != nil || info.Mode().Perm()&0007 != 0 {
			t.Fatal("private socket visible to unrelated OS principals")
		}
	}
	outsider, _ := net.Dial("unix", hop.Socket)
	if outsider == nil {
		t.Fatal("private socket unavailable")
	}
	insecure := tls.Client(outsider, &tls.Config{InsecureSkipVerify: true, MinVersion: tls.VersionTLS13})
	insecure.SetDeadline(time.Now().Add(time.Second))
	_ = insecure.Handshake()
	_, _ = io.WriteString(insecure, "GET /enroll/v1/protocol HTTP/1.1\r\nHost: rizzforge-ingress.invalid\r\n\r\n")
	if n, _ := insecure.Read(make([]byte, 128)); n != 0 {
		t.Fatal("process without certificate received ingress response")
	}
	insecure.Close()
	human, agent := tailcat.NewIdentity(false), tailcat.NewIdentity(false)
	hosted := os.Getenv("RIZZFORGE_CONTRIBUTOR_DOCKER_PATH") == "hosted"
	var region *tailcfg.DERPRegion
	if !hosted {
		region, _ = relay(t)
	}
	enrollCfg := tailcat.GatewayConfig{Mode: tailcat.Enroll, Identity: tailcat.NewIdentity(true), Region: region, Workspace: workspace, EnrollPeers: []key.NodePublic{human.Node.Public(), agent.Node.Public()}, Contributor: &tailcat.ContributorGatewayConfig{Hop: enrollHop, Origin: browserOrigin}}
	workCfg := tailcat.GatewayConfig{Mode: tailcat.Work, Identity: tailcat.NewIdentity(true), Region: region, Workspace: workspace, Contributor: &tailcat.ContributorGatewayConfig{Hop: hop, Origin: browserOrigin}}
	startGateway := func(cfg tailcat.GatewayConfig) *tailcat.Gateway {
		if !hosted {
			return gateway(t, cfg)
		}
		ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
		defer cancel()
		g, err := tailcat.StartGateway(ctx, cfg)
		if err != nil {
			t.Fatalf("hosted gateway could not start: %v", err)
		}
		t.Cleanup(g.Close)
		info, err := tc.ParseAddr(g.Address())
		if err != nil || len(info.Region) != 0 || info.RegionID <= 0 {
			t.Fatal("hosted gateway did not publish a hosted region ID")
		}
		return g
	}
	eg, wg := startGateway(enrollCfg), startGateway(workCfg)
	newCompanion := func(id tailcat.Identity, kind string, cfg tailcat.GatewayConfig, g *tailcat.Gateway) *tailcat.Companion {
		c, err := tailcat.NewCompanion(tailcat.CompanionConfig{Mode: cfg.Mode, Contributor: kind, Workspace: workspace, Identity: id, Address: g.Address(), Gateway: cfg.Identity.Node.Public()})
		if err != nil {
			t.Fatal("companion config rejected")
		}
		t.Cleanup(c.Close)
		return c
	}
	he, ae := newCompanion(human, "human", enrollCfg, eg), newCompanion(agent, "agent", enrollCfg, eg)
	issue := func(kind, role string) tailcat.JoinInput {
		var result struct {
			Invitation     struct{ ID string }
			RedeemMaterial string
		}
		owner.call("/api/v1/invitations", map[string]string{"displayName": "Synthetic participant", "role": role, "purpose": kind + "_device", "expiresAt": time.Now().Add(time.Hour).UTC().Format(time.RFC3339)}, true, &result)
		return tailcat.JoinInput{InviteID: result.Invitation.ID, InviteProof: result.RedeemMaterial, Fingerprint: protocol.InstanceFingerprint}
	}
	enroll := func(c, sibling *tailcat.Companion, in tailcat.JoinInput) tailcat.JoinedDevice {
		attempt, err := c.BeginJoin(t.Context(), in)
		if err != nil {
			t.Fatalf("join attempt failed: %v", err)
		}
		var receipt struct{ AuthorizationReceipt string }
		owner.call("/internal/enrollment-attempts/"+attempt.AttemptID+"/approve", map[string]string{"deviceFingerprint": attempt.DeviceFingerprint}, true, &receipt)
		if _, err := sibling.CompleteJoin(t.Context(), attempt, receipt.AuthorizationReceipt); err == nil {
			t.Fatal("wrong identity confirmed")
		}
		joined, err := c.CompleteJoin(t.Context(), attempt, receipt.AuthorizationReceipt)
		if err != nil {
			t.Fatalf("join confirmation failed: %v", err)
		}
		if _, err := c.CompleteJoin(t.Context(), attempt, receipt.AuthorizationReceipt); !errors.Is(err, tailcat.ContributorStatus(401)) {
			t.Fatal("confirmation replay was not rejected")
		}
		return joined
	}
	in := issue("human", "contributor")
	bad := in
	bad.InviteProof = strings.Repeat("A", 43)
	if _, err := he.BeginJoin(t.Context(), bad); !errors.Is(err, tailcat.ContributorStatus(401)) {
		t.Fatal("invalid invite not rejected")
	}
	hd := enroll(he, ae, in)
	ad := enroll(ae, he, issue("agent", "observer"))
	if hd.DeviceID == ad.DeviceID || hd.ProjectID != ad.ProjectID || hd.ActorType == ad.ActorType {
		t.Fatal("devices not separated")
	}
	he.Close()
	ae.Close()
	ac := newCompanion(agent, "agent", workCfg, wg)
	for _, c := range []*tailcat.Companion{ac} {
		ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
		err = c.Activate(ctx)
		cancel()
		if err != nil {
			t.Fatalf("failed app proof: %v", err)
		}
	}
	if want := os.Getenv("RIZZFORGE_F1_PATH"); want != "" {
		ctx, cancel := context.WithTimeout(t.Context(), 7*time.Second)
		defer cancel()
		for {
			actual := ac.PathMode(ctx)
			if actual == want {
				t.Logf("Tailcat disco mode: %s", actual)
				break
			}
			if ctx.Err() != nil {
				t.Fatalf("expected %s, got %s", want, actual)
			}
			time.Sleep(150 * time.Millisecond)
		}
	}
	pairFile := filepath.Join(dir, "pair.json")
	pair := browserOrigin + "/_rizzforge/pair"
	if binary := os.Getenv("CONTRIBUTOR_TEST_BINARY"); binary != "" {
		identityFile, addressFile, clientFile := filepath.Join(dir, "identity"), filepath.Join(dir, "address"), filepath.Join(dir, "client")
		cfg := tailcat.CompanionConfig{Mode: tailcat.Work, Contributor: "human", Workspace: workspace, Gateway: workCfg.Identity.Node.Public()}
		if tailcat.WritePrivate(identityFile, human) != nil || tailcat.WritePrivate(addressFile, wg.Address()) != nil ||
			tailcat.WritePrivate(clientFile, map[string]any{"Companion": map[string]any{"Config": cfg, "IdentityFile": identityFile, "AddressFile": addressFile}, "Origin": browserOrigin, "OutputFile": pairFile}) != nil {
			t.Fatal("could not prepare packaged companion")
		}
		ctx, cancel := context.WithCancel(t.Context())
		cmd := exec.CommandContext(ctx, binary, "contributor-listen", clientFile)
		cmd.Env = append(os.Environ(), "RIZZFORGE_CONTRIBUTOR_LOCAL=1")
		cmd.Stderr = os.Stderr
		if cmd.Start() != nil {
			cancel()
			t.Fatal("could not run compiled companion")
		}
		defer func() { cancel(); _ = cmd.Wait() }()
		deadline := time.Now().Add(9 * time.Second)
		for {
			if _, err = os.Stat(pairFile); err == nil {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("compiled companion did not listen")
			}
			time.Sleep(25 * time.Millisecond)
		}
	} else {
		hc := newCompanion(human, "human", workCfg, wg)
		if err := hc.Activate(t.Context()); err != nil {
			t.Fatal("human activation unavailable")
		}
		if _, err := hc.ListenContributor(browserOrigin, pairFile); err != nil {
			t.Fatal("human companion unavailable")
		}
	}
	var pairing struct{ Code string }
	if tailcat.ReadPrivate(pairFile, &pairing) != nil {
		t.Fatal("pairing file unavailable")
	}
	req, _ := http.NewRequest("POST", pair, strings.NewReader(url.Values{"code": []string{pairing.Code}}.Encode()))
	req.Header.Set("Origin", browserOrigin)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	noRedirect := &http.Client{Timeout: time.Second * 8, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := noRedirect.Do(req)
	if err != nil {
		t.Fatal("pair request failed")
	}
	res.Body.Close()
	if res.StatusCode != 303 || len(res.Cookies()) != 1 {
		t.Fatalf("pair rejected: %d", res.StatusCode)
	}
	cookie := res.Cookies()[0]
	if !cookie.HttpOnly || cookie.SameSite != http.SameSiteStrictMode || cookie.Domain != "" {
		t.Fatal("wrong cookie policy")
	}
	owner.call("/internal/projects/"+project+"/conversation/action", map[string]any{"kind": "start", "template": "design", "topic": "Synthetic accessible lantern"}, true, nil)
	browserFile := filepath.Join(dir, "browser.json")
	if tailcat.WritePrivate(browserFile, map[string]string{"humanOrigin": browserOrigin, "humanCookie": cookie.Value, "ownerOrigin": appOrigin, "ownerCookie": strings.TrimPrefix(owner.cookie, "rizzforge_session=")}) != nil {
		t.Fatal("browser fixture unavailable")
	}
	browser := exec.CommandContext(t.Context(), "node", "test/contributor-transport/browser.mjs", browserFile)
	browser.Dir = "../.."
	browser.Stderr = os.Stderr
	if browser.Run() != nil {
		t.Fatal("product browser journey failed (output suppressed)")
	}
	t.Log("human companion browser posted and answered; owner browser observed both")
	agentCredential, err := ac.ContributorAgentCredential(t.Context())
	if err != nil {
		t.Fatalf("agent credential unavailable: %v", err)
	}
	agentOrigin, err := ac.ListenContributor("http://127.0.0.1:"+contributorPort(t), "")
	if err != nil {
		t.Fatal("agent companion unavailable")
	}
	tokenFile := filepath.Join(dir, "agent-token")
	if os.WriteFile(tokenFile, []byte(agentCredential.AccessToken+"\n"), 0600) != nil {
		t.Fatal("agent token file unavailable")
	}
	cli := exec.CommandContext(t.Context(), "node", "packages/client/rizzforge.mjs", "--origin", agentOrigin, "--token-file", tokenFile, "--json", "whoami")
	cli.Dir = "../.."
	if cli.Run() != nil {
		t.Fatal("separate agent CLI whoami failed (output suppressed)")
	}
	t.Log("separate agent CLI whoami succeeded")
	cliRead := exec.CommandContext(t.Context(), "node", "packages/client/rizzforge.mjs", "--origin", agentOrigin, "--token-file", tokenFile, "--json", "briefing", "current", "--project", project)
	cliRead.Dir = "../.."
	if cliRead.Run() != nil {
		t.Fatal("agent CLI scoped briefing failed (output suppressed)")
	}
	cursorDir := filepath.Join(dir, "cursor")
	watch := func() map[string]any {
		cmd := exec.CommandContext(t.Context(), "node", "packages/client/rizzforge.mjs", "--origin", agentOrigin, "--token-file", tokenFile, "--json", "events", "watch", "--project", project, "--cursor-dir", cursorDir, "--limit", "1")
		cmd.Dir = "../.."
		out, err := cmd.Output()
		var event map[string]any
		if err != nil || json.Unmarshal(bytes.TrimSpace(out), &event) != nil {
			t.Fatal("agent CLI event watch failed (output suppressed)")
		}
		return event
	}
	first, second := watch(), watch()
	if first["sequence"] == nil || second["sequence"] == nil || first["sequence"] == second["sequence"] {
		t.Fatal("agent CLI did not advance stored event cursor")
	}
	t.Log("agent CLI scoped briefing and two history-bound event watches succeeded")
	request := func(origin, path string) *http.Request {
		r, _ := http.NewRequest("GET", origin+path, nil)
		if origin == browserOrigin {
			r.AddCookie(cookie)
		} else {
			r.Header.Set("Authorization", "Bearer "+agentCredential.AccessToken)
		}
		return r
	}
	for _, path := range []string{"/internal/setup", "/internal/recover", "/enroll/v1/protocol", "/internal/projects/" + project + "/pi/settings", "/api/v1/projects/foreign/events"} {
		status(t, request(browserOrigin, path), 404)
	}
	foreign := request(browserOrigin, "/api/v1/me")
	foreign.Header.Set("Cookie", owner.cookie)
	status(t, foreign, 403)
	status(t, request(agentOrigin, "/internal/session"), 404)
	eventPath := "/api/v1/projects/" + project + "/events"
	stream, err := local.Do(request(browserOrigin, eventPath))
	if err != nil || stream.StatusCode != 200 {
		t.Fatal("event stream unavailable")
	}
	defer stream.Body.Close()
	if stream.Header.Get("Rizzforge-Event-History") == "" {
		t.Fatal("history header stripped")
	}
	revocationStart := time.Now()
	owner.call("/internal/devices/"+hd.DeviceID+"/revoke", map[string]string{}, true, nil)
	if _, err := io.Copy(io.Discard, stream.Body); err != nil {
		var nerr net.Error
		if errors.As(err, &nerr) && nerr.Timeout() {
			t.Fatal("revoked stream ended by client timeout")
		}
		t.Log("revoked stream ended with a connection error (details suppressed)")
	}
	if elapsed := time.Since(revocationStart); elapsed > 5*time.Second {
		t.Fatal("stream exceeded 5s observation target")
	} else {
		t.Logf("revoked stream ended in %s", elapsed.Round(time.Millisecond))
	}
	status(t, request(agentOrigin, "/api/v1/me"), 200)
	workAddress := wg.Address()
	ac.Close()
	wg.Close()
	wg = startGateway(workCfg)
	if hosted {
		reconnected, err := tailcat.NewCompanion(tailcat.CompanionConfig{Mode: tailcat.Work, Contributor: "agent", Workspace: workspace, Identity: agent, Address: workAddress, Gateway: workCfg.Identity.Node.Public()})
		if err != nil {
			t.Fatal("existing agent handoff rejected after gateway restart")
		}
		defer reconnected.Close()
		ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
		defer cancel()
		if reconnected.Activate(ctx) != nil {
			t.Fatal("authorized agent could not reconnect using the original hosted handoff")
		}
		if _, err := reconnected.ContributorAgentCredential(ctx); err != nil {
			t.Fatal("reconnected agent could not get a scoped credential")
		}
	}
	revoked := newCompanion(human, "human", workCfg, wg)
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	if revoked.Activate(ctx) == nil {
		t.Fatal("revoked device admitted after gateway restart")
	}
}
