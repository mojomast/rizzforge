package transport

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"io"
	"math/big"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/mojomast/rizzforge/internal/tailcat"
	"tailscale.com/types/key"
)

func nonce(n int) string { b := make([]byte, n); rand.Read(b); return hex.EncodeToString(b) }

func node(t *testing.T, env []string, ready string, args ...string) func() {
	t.Helper()
	cmd := exec.Command("node", args...)
	cmd.Dir = "../.."
	cmd.Env = append(os.Environ(), env...)
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal("node stdout unavailable")
	}
	if cmd.Start() != nil {
		t.Fatal("node start failed")
	}
	started := make(chan bool, 1)
	go func() {
		sc := bufio.NewScanner(out)
		for sc.Scan() {
			if strings.Contains(sc.Text(), ready) {
				started <- true
				io.Copy(io.Discard, out)
				return
			}
		}
		started <- false
	}()
	stop := func() {
		cmd.Process.Signal(syscall.SIGTERM)
		done := make(chan struct{})
		go func() { cmd.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			cmd.Process.Kill()
			<-done
		}
	}
	select {
	case ok := <-started:
		if !ok {
			stop()
			t.Fatal("node exited before readiness")
		}
	case <-time.After(10 * time.Second):
		stop()
		t.Fatal("node readiness timed out")
	}
	stopped := false
	return func() {
		if !stopped {
			stopped = true
			stop()
		}
	}
}

func tlsMaterial(t *testing.T, dir, name string, client bool) (cert, key, pin string) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal("fixture TLS key generation failed")
	}
	usage := x509.ExtKeyUsageServerAuth
	if client {
		usage = x509.ExtKeyUsageClientAuth
	}
	tpl := &x509.Certificate{SerialNumber: big.NewInt(time.Now().UnixNano()), NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(time.Hour), BasicConstraintsValid: true, IsCA: true, KeyUsage: x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign, ExtKeyUsage: []x509.ExtKeyUsage{usage}}
	tpl.Subject.CommonName = name
	raw, err := x509.CreateCertificate(rand.Reader, tpl, tpl, pub, priv)
	keyRaw, kerr := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil || kerr != nil {
		t.Fatal("fixture TLS certificate generation failed")
	}
	cert, key = filepath.Join(dir, name+".crt"), filepath.Join(dir, name+".key")
	if os.WriteFile(cert, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: raw}), 0600) != nil || os.WriteFile(key, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyRaw}), 0600) != nil {
		t.Fatal("fixture TLS files failed")
	}
	sum := sha256.Sum256(raw)
	return cert, key, hex.EncodeToString(sum[:])
}

type apiFixture struct {
	t                    *testing.T
	origin, cookie, csrf string
}

func (a *apiFixture) call(path string, body any, owner bool, dst any) http.Header {
	a.t.Helper()
	method := http.MethodGet
	var b []byte
	if body != nil {
		method = http.MethodPost
		b, _ = json.Marshal(body)
	}
	req, _ := http.NewRequest(method, a.origin+path, bytes.NewReader(b))
	req.Header.Set("Origin", a.origin)
	if body != nil {
		req.Header.Set("Idempotency-Key", nonce(16))
		req.Header.Set("Content-Type", "application/json")
	}
	if owner {
		req.Header.Set("Cookie", a.cookie)
		req.Header.Set("X-CSRF-Token", a.csrf)
	}
	r, err := local.Do(req)
	if err != nil {
		a.t.Fatalf("local API request failed: %s", path)
	}
	defer r.Body.Close()
	if r.StatusCode < 200 || r.StatusCode >= 300 {
		a.t.Fatalf("local API %s returned %d", path, r.StatusCode)
	}
	if dst != nil && json.NewDecoder(r.Body).Decode(dst) != nil {
		a.t.Fatal("local API response could not be decoded")
	}
	return r.Header
}
func (a *apiFixture) enroll(id tailcat.Identity, fingerprint string) (device, bearer, appFingerprint string) {
	a.t.Helper()
	der, _ := x509.MarshalPKIXPublicKey(id.AppPublic())
	sum := sha256.Sum256(der)
	appFingerprint = hex.EncodeToString(sum[:])
	proof := func(s string) string {
		return base64.RawURLEncoding.EncodeToString(ed25519.Sign(ed25519.NewKeyFromSeed(id.AppSeed), []byte(s)))
	}
	var invite struct {
		Invitation     struct{ ID string }
		RedeemMaterial string
	}
	a.call("/api/v1/invitations", map[string]string{"displayName": "Synthetic agent", "role": "implementer", "purpose": "agent_device", "expiresAt": time.Now().Add(time.Hour).UTC().Format(time.RFC3339)}, true, &invite)
	var attempt struct{ AttemptID, Challenge string }
	a.call("/enroll/v1/attempts", map[string]string{"inviteId": invite.Invitation.ID, "inviteProof": invite.RedeemMaterial, "transportPublicKey": "local-dev", "applicationPublicKey": base64.RawURLEncoding.EncodeToString(der)}, false, &attempt)
	path := "/enroll/v1/attempts/" + attempt.AttemptID
	var approved struct{ AuthorizationReceipt string }
	a.call("/internal/enrollment-attempts/"+attempt.AttemptID+"/approve", map[string]string{"deviceFingerprint": appFingerprint}, true, &approved)
	var confirmation struct{ DeviceID, ActivationGrant string }
	a.call(path+"/confirm", map[string]string{"possessionProof": proof(attempt.Challenge), "authorizationReceipt": approved.AuthorizationReceipt}, false, &confirmation)
	device = confirmation.DeviceID
	transcript, _ := json.Marshal([]string{"rizzforge-local-activation-v1", fingerprint, device, confirmation.ActivationGrant})
	a.call("/api/v1/activation", map[string]string{"activationGrant": confirmation.ActivationGrant, "possessionProof": proof(string(transcript))}, false, nil)
	var challenge struct{ Challenge string }
	a.call("/internal/device-challenges", map[string]string{"deviceId": device}, false, &challenge)
	var credential struct{ AccessToken string }
	a.call("/internal/agent-credential", map[string]string{"deviceId": device, "possessionProof": proof(challenge.Challenge)}, false, &credential)
	return device, credential.AccessToken, appFingerprint
}

func TestT02(t *testing.T) {
	runtimeURL, migrateURL := os.Getenv("T02_TEST_DATABASE_URL"), os.Getenv("T02_TEST_MIGRATION_URL")
	if runtimeURL == "" || migrateURL == "" {
		t.Skip("run test/transport/t02-docker.sh for T01 + PostgreSQL + Tailcat")
	}
	schema := "t02_" + nonce(8)
	db := func(args ...string) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, "node", append([]string{"test/transport/t02-db.mjs", args[0], schema}, args[1:]...)...)
		cmd.Dir = "../.."
		if cmd.Run() != nil {
			t.Fatalf("fixture DB action %s failed", args[0])
		}
	}
	db("create")
	defer db("drop")
	d := t.TempDir()
	// Keep the Unix socket well below Linux's sockaddr_un length limit.
	hopDir, err := os.MkdirTemp("/tmp/opencode", "t02-hop-")
	if os.IsNotExist(err) {
		hopDir, err = os.MkdirTemp("", "t02-hop-")
	}
	if err != nil {
		t.Fatal("cannot allocate private socket directory")
	}
	defer os.RemoveAll(hopDir)
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal("cannot allocate API port")
	}
	port := strings.Split(l.Addr().String(), ":")[1]
	l.Close()
	origin := "http://127.0.0.1:" + port
	dbEnv := []string{"DATABASE_URL=" + runtimeURL, "PGOPTIONS=-c search_path=" + schema}
	stopAPI := node(t, append(dbEnv, "MIGRATION_DATABASE_URL="+migrateURL, "PORT="+port, "RIZZFORGE_DATA="+d, "RIZZFORGE_BIND=127.0.0.1", "RIZZFORGE_ORIGIN="+origin), "rizzforge ready:", "apps/api/server.mjs")
	defer stopAPI()
	db("init")
	setup, err := os.ReadFile(filepath.Join(d, "setup-token"))
	if err != nil {
		t.Fatal("no setup file")
	}
	a := apiFixture{t: t, origin: origin}
	var owner struct {
		CSRF  string
		Actor struct{ WorkspaceID, ProjectID string }
	}
	h := a.call("/internal/setup", map[string]string{"setupSecret": strings.TrimSpace(string(setup)), "displayName": "Synthetic owner", "projectName": "Synthetic transport project"}, false, &owner)
	a.cookie = strings.Split(h.Get("Set-Cookie"), ";")[0]
	a.csrf = owner.CSRF
	workspace, project := owner.Actor.WorkspaceID, owner.Actor.ProjectID
	var protocol struct{ InstanceFingerprint string }
	a.call("/enroll/v1/protocol", nil, false, &protocol)
	projectPath := "/api/v1/projects/" + project
	a.call("/internal/projects/"+project+"/sample", map[string]string{}, true, nil)
	primary, sibling, unbound := tailcat.NewIdentity(false), tailcat.NewIdentity(false), tailcat.NewIdentity(false)
	id, token, fp := a.enroll(primary, protocol.InstanceFingerprint)
	siblingID, siblingToken, siblingFP := a.enroll(sibling, protocol.InstanceFingerprint)
	_, unboundToken, _ := a.enroll(unbound, protocol.InstanceFingerprint)
	db("approve", workspace, id, primary.Node.Public().String(), fp)
	db("approve", workspace, siblingID, sibling.Node.Public().String(), siblingFP)
	serverCert, serverKey, serverPin := tlsMaterial(t, d, "server", false)
	clientCert, clientKey, clientPin := tlsMaterial(t, d, "client", true)
	discoveryCert, discoveryKey, discoveryPin := tlsMaterial(t, d, "discovery", true)
	hop := tailcat.LocalIngressConfig{Socket: filepath.Join(hopDir, "api.sock"), ServerSHA256: serverPin, ClientCertFile: clientCert, ClientKeyFile: clientKey}
	discoveryHop := hop
	discoveryHop.ClientCertFile, discoveryHop.ClientKeyFile = discoveryCert, discoveryKey
	ingressFile := filepath.Join(d, "ingress.json")
	if tailcat.WritePrivate(ingressFile, map[string]string{"socket": hop.Socket, "keyFile": serverKey, "certFile": serverCert,
		"workCertFile": clientCert, "workSHA256": clientPin, "discoveryCertFile": discoveryCert, "discoverySHA256": discoveryPin}) != nil {
		t.Fatal("cannot write ingress config")
	}
	startSidecar := func() func() {
		return node(t, append(dbEnv, "RIZZFORGE_T02_LOCAL=1", "T02_TEST_MIGRATION_URL=", "T02_TEST_DATABASE_URL=", "MIGRATION_DATABASE_URL=", "POSTGRES_PASSWORD="), "t02 ingress ready", "apps/api/transport/local.mjs", ingressFile)
	}
	stopSidecar := startSidecar()
	defer func() { stopSidecar() }()
	region, _ := relay(t)
	spoof := tailcat.NewIdentity(false)
	wrongApp := tailcat.NewIdentity(false)
	wrongAppPeer := tailcat.Device{Node: wrongApp.Node.Public(), Application: primary.AppPublic()}
	cfg := tailcat.GatewayConfig{Mode: tailcat.Work, Workspace: workspace, Identity: tailcat.NewIdentity(true), Region: region, WorkPeers: []tailcat.Device{validPeer(primary), validPeer(sibling), validPeer(unbound), validPeer(spoof), wrongAppPeer}, LocalIngress: &hop}
	g := gateway(t, cfg)
	newCompanion := func(cfg tailcat.GatewayConfig, g *tailcat.Gateway, id tailcat.Identity) *tailcat.Companion {
		t.Helper()
		c, err := tailcat.NewCompanion(tailcat.CompanionConfig{Mode: cfg.Mode, Workspace: cfg.Workspace, Identity: id, Address: g.Address(), Gateway: cfg.Identity.Node.Public(), LocalIngress: true})
		if err != nil {
			t.Fatal("T02 companion configuration failed")
		}
		t.Cleanup(c.Close)
		return c
	}
	activate := func(c *tailcat.Companion) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
		defer cancel()
		for {
			if c.Activate(ctx) == nil {
				return
			}
			if ctx.Err() != nil {
				t.Fatal("T02 application activation failed")
			}
			time.Sleep(150 * time.Millisecond)
		}
	}
	c := newCompanion(cfg, g, primary)
	activate(c)
	s := newCompanion(cfg, g, sibling)
	activate(s)
	u := newCompanion(cfg, g, unbound)
	activate(u)
	expected := os.Getenv("RIZZFORGE_F1_PATH")
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	if expected != "" {
		for {
			mode := c.PathMode(ctx)
			if mode == expected {
				t.Logf("Tailcat disco path: %s", mode)
				break
			}
			if ctx.Err() != nil {
				t.Fatalf("path was %s; expected %s", mode, expected)
			}
			time.Sleep(200 * time.Millisecond)
		}
	}
	cancel()
	read := func(c *tailcat.Companion, target, token, cursor string, want int) *http.Response {
		t.Helper()
		r, err := c.ReadLocal(t.Context(), target, token, cursor)
		if err != nil {
			t.Fatalf("T02 read failed at expected HTTP %d: %s", want, err)
		}
		t.Cleanup(func() { r.Body.Close() })
		if r.StatusCode != want {
			t.Fatalf("T02 got HTTP %d; expected %d", r.StatusCode, want)
		}
		return r
	}
	check := func(c *tailcat.Companion, path, token string, want int) {
		t.Helper()
		r := read(c, path, token, "", want)
		io.Copy(io.Discard, r.Body)
		r.Body.Close()
	}
	const me = "/api/v1/me"
	if _, err := tailcat.NewCompanion(tailcat.CompanionConfig{Mode: cfg.Mode, Workspace: workspace, Identity: primary, Address: g.Address(), Gateway: spoof.Node.Public(), LocalIngress: true}); err == nil {
		t.Fatal("wrong Tailcat gateway pin accepted")
	}
	badApp := newCompanion(cfg, g, wrongApp)
	ctx, cancel = context.WithTimeout(t.Context(), 8*time.Second)
	for {
		err := badApp.Activate(ctx)
		if err == nil {
			t.Fatal("wrong application proof accepted")
		}
		if err.Error() == "workspace activation proof rejected" {
			break
		}
		if ctx.Err() != nil {
			t.Fatal("could not verify wrong application proof rejection")
		}
		time.Sleep(150 * time.Millisecond)
	}
	cancel()
	_, rawWork := raw(t, g, spoof)
	for i := 0; ; i++ {
		req := get(t, "http://rizzforge.invalid"+me)
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Rizzforge-T02-Peer", primary.Node.Public().String())
		req.Header.Set("X-Rizzforge-F1-Session", strings.Repeat("x", 43))
		res, err := rawWork.Do(req)
		if err == nil {
			res.Body.Close()
			if res.StatusCode != 403 {
				t.Fatal("spoofed provenance reached workspace")
			}
			break
		}
		if i >= 2 {
			t.Fatal("raw fixture endpoint unavailable")
		}
	}
	who := read(c, me, token, "", 200)
	var actor struct{ DeviceID, WorkspaceID, ActorType string }
	if json.NewDecoder(who.Body).Decode(&actor) != nil || actor.DeviceID != id || actor.WorkspaceID != workspace || actor.ActorType != "agent" {
		t.Fatal("wrong real T01 principal")
	}
	who.Body.Close()
	brief := read(c, projectPath+"/briefing?kind=project", token, "", 200)
	var b struct{ Markdown string }
	if json.NewDecoder(brief.Body).Decode(&b) != nil || !strings.Contains(b.Markdown, "A low-light walking route") {
		t.Fatal("wrong live project briefing")
	}
	brief.Body.Close()
	check(c, me, siblingToken, 403)
	check(c, me, strings.Repeat("a", 43), 401)
	check(u, me, unboundToken, 403)
	check(c, "/api/v1/projects/another/events", token, 404)
	cliID := tailcat.NewIdentity(false)
	egCfg := tailcat.GatewayConfig{Mode: tailcat.Enroll, Workspace: workspace, Identity: tailcat.NewIdentity(true), Region: region, EnrollPeers: []key.NodePublic{primary.Node.Public(), cliID.Node.Public()}, LocalIngress: &discoveryHop}
	eg := gateway(t, egCfg)
	e := newCompanion(egCfg, eg, primary)
	discovery := read(e, "/enroll/v1/protocol", "", "", 200)
	var got struct{ InstanceFingerprint string }
	if json.NewDecoder(discovery.Body).Decode(&got) != nil || got.InstanceFingerprint != protocol.InstanceFingerprint {
		t.Fatal("discovery fingerprint mismatched")
	}
	discovery.Body.Close()
	if binary := os.Getenv("T02_TEST_BINARY"); binary != "" {
		identityFile, addrFile, requestFile := filepath.Join(d, "cli-id"), filepath.Join(d, "cli-address"), filepath.Join(d, "cli-request")
		if tailcat.WritePrivate(identityFile, cliID) != nil || tailcat.WritePrivate(addrFile, eg.Address()) != nil || tailcat.WritePrivate(requestFile, map[string]any{
			"Target": "/enroll/v1/protocol", "Companion": map[string]any{"IdentityFile": identityFile, "AddressFile": addrFile,
				"Config": tailcat.CompanionConfig{Mode: tailcat.Enroll, Workspace: workspace, Gateway: egCfg.Identity.Node.Public(), LocalIngress: true}},
		}) != nil {
			t.Fatal("cannot write CLI fixture files")
		}
		ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, binary, "t02-read", requestFile)
		cmd.Env = append(os.Environ(), "RIZZFORGE_T02_LOCAL=1")
		out, err := cmd.Output()
		if err != nil || json.Unmarshal(out, &got) != nil || got.InstanceFingerprint != protocol.InstanceFingerprint {
			t.Fatal("T02 CLI discovery failed")
		}
	}
	for _, target := range []string{me, "/setup", "/internal/agent-credential", projectPath + "/events?x=y", projectPath + "/briefing?kind=card"} {
		x := c
		if target == me {
			x = e
		}
		if r, err := x.ReadLocal(t.Context(), target, token, ""); err == nil {
			r.Body.Close()
			t.Fatal("route or credentials unexpectedly accepted")
		}
	}
	// Read one retained real event after cursor 1, then test separate revocation authorities.
	stream := func(c *tailcat.Companion, token string) *bufio.Reader {
		t.Helper()
		r := read(c, projectPath+"/events", token, "1", 200)
		br := bufio.NewReader(r.Body)
		if line, err := br.ReadString('\n'); err != nil || line != "id: 2\n" {
			t.Fatal("real cursor replay failed")
		}
		return br
	}
	drained := func(br *bufio.Reader, label string, start time.Time) {
		t.Helper()
		done := make(chan error, 1)
		go func() { _, err := io.Copy(io.Discard, br); done <- err }()
		select {
		case err := <-done:
			if err != nil {
				t.Fatalf("%s ended without a clean server-side EOF", label)
			}
			t.Logf("%s: closed after %s", label, time.Since(start).Round(time.Millisecond))
		case <-time.After(time.Until(start.Add(5 * time.Second))):
			t.Fatal("revoked live stream exceeded 5 s")
		}
	}
	br := stream(c, token)
	start := time.Now()
	db("revoke", id)
	drained(br, "durable binding revocation", start)
	check(c, me, token, 403)
	br = stream(s, siblingToken)
	start = time.Now()
	a.call("/internal/devices/"+siblingID+"/revoke", map[string]string{}, true, nil)
	drained(br, "T01 owner device revocation", start)
	check(s, me, siblingToken, 401)
	stopSidecar()
	check(c, me, token, 502)
	stopSidecar = startSidecar()
	check(c, me, token, 403)
	check(s, me, siblingToken, 401)
}
