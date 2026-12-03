package transport

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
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
	"tailscale.com/types/key"
)

func contributorPort(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal("loopback unavailable")
	}
	defer l.Close()
	return fmt.Sprint(l.Addr().(*net.TCPAddr).Port)
}

func TestContributorLocal(t *testing.T) {
	runtimeURL, migrationURL := os.Getenv("T02_TEST_DATABASE_URL"), os.Getenv("T02_TEST_MIGRATION_URL")
	if runtimeURL == "" || migrationURL == "" {
		t.Skip("run infra/contributor-net/rehearsal.sh")
	}
	schema := "t02_" + nonce(8)
	runDB := func(action string) {
		ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, "node", "test/transport/t02-db.mjs", action, schema)
		cmd.Dir = "../.."
		if cmd.Run() != nil {
			t.Fatal("fixture database action failed")
		}
	}
	runDB("create")
	defer runDB("drop")
	dir, err := os.MkdirTemp("", "rfnet-")
	if err != nil {
		t.Fatal("private scratch unavailable")
	}
	defer os.RemoveAll(dir)
	port := contributorPort(t)
	appOrigin := "http://127.0.0.1:" + port
	browserOrigin := "http://127.0.0.1:" + contributorPort(t)
	env := []string{"DATABASE_URL=" + runtimeURL, "MIGRATION_DATABASE_URL=" + migrationURL, "PGOPTIONS=-c search_path=" + schema}
	stopApp := node(t, append(env, "PORT="+port, "RIZZFORGE_DATA="+dir, "RIZZFORGE_BIND=127.0.0.1", "RIZZFORGE_ORIGIN="+appOrigin), "rizzforge ready:", "apps/api/server.mjs")
	defer stopApp()
	setup, err := os.ReadFile(filepath.Join(dir, "setup-token"))
	if err != nil {
		t.Fatal("setup unavailable")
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
	serverCert, serverKey, serverPin := tlsMaterial(t, dir, "server", false)
	workCert, workKey, workPin := tlsMaterial(t, dir, "work", true)
	enrollCert, enrollKey, enrollPin := tlsMaterial(t, dir, "enroll", true)
	hop := tailcat.LocalIngressConfig{Socket: filepath.Join(dir, "api.sock"), ServerSHA256: serverPin, ClientCertFile: workCert, ClientKeyFile: workKey}
	enrollHop := hop
	enrollHop.ClientCertFile, enrollHop.ClientKeyFile = enrollCert, enrollKey
	config := filepath.Join(dir, "ingress.json")
	if tailcat.WritePrivate(config, map[string]string{"socket": hop.Socket, "certFile": serverCert, "keyFile": serverKey, "workCertFile": workCert, "workSHA256": workPin, "enrollCertFile": enrollCert, "enrollSHA256": enrollPin, "workspace": workspace, "origin": browserOrigin}) != nil {
		t.Fatal("private config unavailable")
	}
	stopIngress := node(t, append(env, "RIZZFORGE_CONTRIBUTOR_LOCAL=1"), "contributor rehearsal ready", "infra/contributor-net/rehearsal.mjs", config)
	defer stopIngress()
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
	region, _ := relay(t)
	enrollCfg := tailcat.GatewayConfig{Mode: tailcat.Enroll, Identity: tailcat.NewIdentity(true), Region: region, Workspace: workspace, EnrollPeers: []key.NodePublic{human.Node.Public(), agent.Node.Public()}, Contributor: &tailcat.ContributorGatewayConfig{Hop: enrollHop, Origin: browserOrigin}}
	workCfg := tailcat.GatewayConfig{Mode: tailcat.Work, Identity: tailcat.NewIdentity(true), Region: region, Workspace: workspace, Contributor: &tailcat.ContributorGatewayConfig{Hop: hop, Origin: browserOrigin}}
	eg, wg := gateway(t, enrollCfg), gateway(t, workCfg)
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
	hc, ac := newCompanion(human, "human", workCfg, wg), newCompanion(agent, "agent", workCfg, wg)
	for _, c := range []*tailcat.Companion{hc, ac} {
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
			actual := hc.PathMode(ctx)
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
		hc.Close()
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
	} else if _, err := hc.ListenContributor(browserOrigin, pairFile); err != nil {
		t.Fatal("human companion unavailable")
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
	agentCredential, err := ac.ContributorAgentCredential(t.Context())
	if err != nil {
		t.Fatalf("agent credential unavailable: %v", err)
	}
	agentOrigin, err := ac.ListenContributor("http://127.0.0.1:"+contributorPort(t), "")
	if err != nil {
		t.Fatal("agent companion unavailable")
	}
	request := func(origin, method, path, csrf string, payload any) *http.Request {
		var data []byte
		if payload != nil {
			data, _ = json.Marshal(payload)
		}
		r, _ := http.NewRequest(method, origin+path, bytes.NewReader(data))
		if origin == browserOrigin {
			r.AddCookie(cookie)
		} else {
			r.Header.Set("Authorization", "Bearer "+agentCredential.AccessToken)
		}
		if method == "POST" {
			r.Header.Set("Origin", origin)
			r.Header.Set("Idempotency-Key", nonce(16))
			r.Header.Set("Content-Type", "application/json")
		}
		if csrf != "" {
			r.Header.Set("X-CSRF-Token", csrf)
		}
		return r
	}
	for _, p := range []string{"/internal/setup", "/internal/recover", "/enroll/v1/protocol", "/internal/projects/" + project + "/pi/settings", "/api/v1/projects/foreign/events"} {
		status(t, request(browserOrigin, "GET", p, "", nil), 404)
	}
	status(t, request(agentOrigin, "GET", "/internal/session", "", nil), 404)
	status(t, request(agentOrigin, "GET", "/api/v1/me", "", nil), 200)
	s, err := local.Do(request(browserOrigin, "GET", "/internal/session", "", nil))
	if err != nil {
		t.Fatal("session unavailable")
	}
	var session struct {
		CSRF  string
		Actor struct{ ActorType, DeviceID string }
	}
	if s.StatusCode != 200 || json.NewDecoder(s.Body).Decode(&session) != nil || session.Actor.DeviceID != hd.DeviceID || session.Actor.ActorType != "human" {
		t.Fatalf("human session not bound: %d", s.StatusCode)
	}
	s.Body.Close()
	writePath := "/internal/projects/" + project + "/notes"
	payload := map[string]any{"title": "Synthetic note", "text": "Synthetic contributor note", "expectedRevision": 1}
	status(t, request(browserOrigin, "POST", writePath, "", payload), 403)
	spoof := request(browserOrigin, "POST", writePath, session.CSRF, payload)
	spoof.Header.Set("Origin", "http://localhost:7410")
	status(t, spoof, 404)
	status(t, request(browserOrigin, "POST", writePath, session.CSRF, payload), 201)
	eventPath := "/api/v1/projects/" + project + "/events"
	stream, err := local.Do(request(browserOrigin, "GET", eventPath, "", nil))
	if err != nil || stream.StatusCode != 200 {
		t.Fatal("event stream unavailable")
	}
	defer stream.Body.Close()
	if stream.Header.Get("Rizzforge-Event-History") == "" {
		t.Fatal("history header stripped")
	}
	owner.call("/internal/devices/"+hd.DeviceID+"/revoke", map[string]string{}, true, nil)
	start := time.Now()
	io.Copy(io.Discard, stream.Body)
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatal("stream exceeded 5s observation target")
	} else {
		t.Logf("revoked stream ended in %s", elapsed.Round(time.Millisecond))
	}
	status(t, request(agentOrigin, "GET", "/api/v1/me", "", nil), 200)
	wg.Close()
	wg = gateway(t, workCfg)
	revoked := newCompanion(human, "human", workCfg, wg)
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	if revoked.Activate(ctx) == nil {
		t.Fatal("revoked device admitted after gateway restart")
	}
}
