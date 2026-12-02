package transport

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/mojomast/rizzforge/internal/tailcat"
	tc "github.com/tailscale/tailcat"
	"tailscale.com/derp/derpserver"
	"tailscale.com/net/stun"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
)

func quiet(string, ...any) {}

func relay(t *testing.T) (*tailcfg.DERPRegion, func(bool)) {
	t.Helper()
	return relayAt(t, "127.0.0.1")
}

func relayAt(t *testing.T, ip string) (*tailcfg.DERPRegion, func(bool)) {
	t.Helper()
	u, err := net.ListenUDP("udp4", net.UDPAddrFromAddrPort(netip.AddrPortFrom(netip.MustParseAddr(ip), 0)))
	if err != nil {
		t.Fatal("fixture STUN listener failed")
	}
	t.Cleanup(func() { u.Close() })
	go func() {
		var b [1280]byte
		for {
			n, src, err := u.ReadFromUDPAddrPort(b[:])
			if err != nil {
				return
			}
			if tx, err := stun.ParseBindingRequest(b[:n]); err == nil {
				u.WriteToUDPAddrPort(stun.Response(tx, src), src)
			}
		}
	}()
	var current atomic.Pointer[derpserver.Server]
	up := func(available bool) {
		var next *derpserver.Server
		if available {
			next = derpserver.New(key.NewNode(), quiet)
		}
		if prev := current.Swap(next); prev != nil {
			prev.Close()
		}
	}
	up(true)
	h := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		d := current.Load()
		if d == nil {
			http.Error(w, "fixture offline", http.StatusServiceUnavailable)
			return
		}
		derpserver.Handler(d).ServeHTTP(w, r)
	}))
	if ip != "127.0.0.1" {
		h.Listener.Close()
		var err error
		h.Listener, err = net.Listen("tcp4", net.JoinHostPort(ip, "0"))
		if err != nil {
			t.Fatal("fixture relay listener failed")
		}
	}
	h.Config.ErrorLog = log.New(io.Discard, "", 0)
	h.StartTLS()
	t.Cleanup(h.Close)
	t.Cleanup(func() { up(false) })
	return &tailcfg.DERPRegion{RegionID: 1, RegionCode: "fixture", Nodes: []*tailcfg.DERPNode{{
		Name: "fixture", RegionID: 1, HostName: ip, IPv4: ip, IPv6: "none", DERPPort: h.Listener.Addr().(*net.TCPAddr).Port, STUNPort: u.LocalAddr().(*net.UDPAddr).Port, STUNTestIP: ip, InsecureForTests: true,
	}}}, up
}

func validPeer(k tailcat.Identity) tailcat.Device {
	return tailcat.Device{Node: k.Node.Public(), Application: k.AppPublic()}
}

func gateway(t *testing.T, cfg tailcat.GatewayConfig) *tailcat.Gateway {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	g, err := tailcat.StartGateway(ctx, cfg)
	if err != nil {
		t.Fatal("gateway did not start")
	}
	t.Cleanup(g.Close)
	return g
}

func companion(t *testing.T, cfg tailcat.GatewayConfig, g *tailcat.Gateway, id tailcat.Identity, activate bool) (*tailcat.Companion, string) {
	t.Helper()
	c, err := tailcat.NewCompanion(tailcat.CompanionConfig{Mode: cfg.Mode, Workspace: cfg.Workspace, Address: g.Address(), Gateway: cfg.Identity.Node.Public(), Identity: id})
	if err != nil {
		t.Fatal("companion configuration rejected")
	}
	t.Cleanup(c.Close)
	if activate {
		ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
		defer cancel()
		for {
			if err := c.Activate(ctx); err == nil {
				break
			} else if ctx.Err() != nil {
				t.Fatal(err)
			}
			time.Sleep(150 * time.Millisecond)
		}
	}
	u, err := c.Listen()
	if err != nil {
		t.Fatal("companion listen failed")
	}
	return c, u
}

var local = &http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 8 * time.Second}

func status(t *testing.T, r *http.Request, want int) {
	t.Helper()
	res, err := local.Do(r)
	if err != nil {
		t.Fatal("no HTTP status")
	}
	defer res.Body.Close()
	if res.StatusCode != want {
		t.Fatalf("status %d; want %d", res.StatusCode, want)
	}
}

func get(t *testing.T, u string) *http.Request {
	t.Helper()
	r, err := http.NewRequest(http.MethodGet, u, nil)
	if err != nil {
		t.Fatal("could not construct fixture request")
	}
	return r
}

func who(t *testing.T, u string, id tailcat.Identity) {
	t.Helper()
	r := get(t, u+"/f1/whoami")
	r.Header.Set("X-Forwarded-User", "forged")
	r.Header.Set("X-Rizzforge-Peer", "forged")
	res, err := local.Do(r)
	if err != nil {
		t.Fatal("workspace whoami failed")
	}
	defer res.Body.Close()
	var body struct{ Peer key.NodePublic }
	if res.StatusCode != 200 || json.NewDecoder(res.Body).Decode(&body) != nil || body.Peer != id.Node.Public() {
		t.Fatal("listener peer does not match admitted key")
	}
}

func raw(t *testing.T, g *tailcat.Gateway, id tailcat.Identity) (*tc.Client, *http.Client) {
	c := &tc.Client{Server: g.Address(), Key: id.Node, Logf: quiet}
	t.Cleanup(func() { c.Close() })
	return c, &http.Client{Timeout: 7 * time.Second, Transport: &http.Transport{DisableKeepAlives: true, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		return c.DialTCPPort(ctx, tailcat.Port)
	}}}
}

func deniedTransport(t *testing.T, c *tc.Client) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 1600*time.Millisecond)
	defer cancel()
	if x, err := c.DialTCPPort(ctx, tailcat.Port); err == nil {
		x.Close()
		t.Fatal("transport admitted denied node")
	}
}

func streams(t *testing.T, u string) (*bufio.Reader, *websocket.Conn) {
	t.Helper()
	return resumeStreams(t, u, 20)
}

func resumeStreams(t *testing.T, u string, cursor int) (*bufio.Reader, *websocket.Conn) {
	t.Helper()
	r := get(t, u+"/f1/events").WithContext(t.Context())
	r.Header.Set("Last-Event-ID", fmt.Sprint(cursor))
	// Bound startup separately so a client-wide timeout can't masquerade as
	// the gateway closing the stream on revocation or relay loss.
	client := &http.Client{Transport: &http.Transport{DisableKeepAlives: true, ResponseHeaderTimeout: 6 * time.Second}}
	res, err := client.Do(r)
	if err != nil {
		t.Fatal("SSE connection failed")
	}
	t.Cleanup(func() { res.Body.Close() })
	b := bufio.NewReader(res.Body)
	if line, err := b.ReadString('\n'); err != nil || res.StatusCode != 200 || line != fmt.Sprintf("id: %d\n", cursor+1) {
		t.Fatal("SSE fixture failed to advance cursor")
	}
	ws := websocket.Dialer{HandshakeTimeout: 5 * time.Second}
	s, _, err := ws.Dial("ws"+strings.TrimPrefix(u, "http")+"/f1/socket", http.Header{"Origin": {u}})
	if err != nil {
		t.Fatal("WebSocket upgrade failed")
	}
	t.Cleanup(func() { s.Close() })
	s.SetReadDeadline(time.Now().Add(7 * time.Second))
	if _, msg, err := s.ReadMessage(); err != nil || !bytes.Equal(msg, []byte("synthetic")) {
		t.Fatal("WebSocket fixture message failed")
	}
	s.SetReadDeadline(time.Time{})
	return b, s
}

func closed(t *testing.T, event *bufio.Reader, ws *websocket.Conn, label string, start time.Time) {
	t.Helper()
	done := make(chan time.Duration, 2)
	go func() { io.Copy(io.Discard, event); done <- time.Since(start) }()
	go func() {
		for {
			if _, _, err := ws.ReadMessage(); err != nil {
				done <- time.Since(start)
				return
			}
		}
	}()
	for i := 0; i < 2; i++ {
		select {
		case elapsed := <-done:
			if elapsed >= 5*time.Second {
				t.Fatal("stream closure exceeded 5 s")
			}
			t.Logf("%s: stream closed after %s", label, elapsed.Round(time.Millisecond))
		case <-time.After(time.Until(start.Add(5 * time.Second))):
			t.Fatal("stream closure exceeded 5 s")
		}
	}
}

func TestLive(t *testing.T) {
	if testing.Short() {
		t.Skip("live synthetic transport")
	}
	region, toggle := relay(t)
	id, sibling, bootstrap, rawBootstrap := tailcat.NewIdentity(false), tailcat.NewIdentity(false), tailcat.NewIdentity(false), tailcat.NewIdentity(false)
	path := filepath.Join(t.TempDir(), "identity")
	if tailcat.WritePrivate(path, id) != nil {
		t.Fatal("identity persistence failed")
	}
	ecfg := tailcat.GatewayConfig{Mode: tailcat.Enroll, Workspace: "fixture", Identity: tailcat.NewIdentity(true), Region: region, EnrollPeers: []key.NodePublic{bootstrap.Node.Public(), rawBootstrap.Node.Public()}}
	wcfg := tailcat.GatewayConfig{Mode: tailcat.Work, Workspace: "fixture", Identity: tailcat.NewIdentity(true), Region: region, WorkPeers: []tailcat.Device{validPeer(id), validPeer(sibling)}}
	e, w := gateway(t, ecfg), gateway(t, wcfg)
	eclient, eu := companion(t, ecfg, e, bootstrap, false)
	status(t, get(t, eu+"/f1/discover"), 200)
	status(t, get(t, eu+"/f1/whoami"), 404)
	eclient.Close()
	rawEnroll, directEnroll := raw(t, e, rawBootstrap)
	r, err := directEnroll.Get("http://rizzforge.invalid/f1/events")
	if err != nil {
		t.Fatal("direct enrollment request failed")
	}
	r.Body.Close()
	if r.StatusCode != 404 {
		t.Fatal("enrollment ingress exposed workspace routes")
	}
	rawEnroll.Close()
	outsider, _ := raw(t, w, bootstrap)
	deniedTransport(t, outsider)
	c, u := companion(t, wcfg, w, id, false)
	status(t, get(t, u+"/f1/whoami"), 403)
	c.Close()
	wrong := tailcat.NewIdentity(false)
	wrong.Node = id.Node
	bad, _ := companion(t, wcfg, w, wrong, false)
	func() {
		ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
		defer cancel()
		for {
			err := bad.Activate(ctx)
			if err == nil {
				t.Fatal("wrong application key activated workspace")
			}
			if err.Error() == "workspace activation proof rejected" {
				return
			}
			if ctx.Err() != nil {
				t.Fatal("wrong-key proof was not explicitly rejected")
			}
			time.Sleep(150 * time.Millisecond)
		}
	}()
	bad.Close()
	var reload tailcat.Identity
	if tailcat.ReadPrivate(path, &reload) != nil || reload.Node.Public() != id.Node.Public() || !bytes.Equal(reload.AppPublic(), id.AppPublic()) {
		t.Fatal("persisted identity changed")
	}
	c, u = companion(t, wcfg, w, reload, true)
	_, su := companion(t, wcfg, w, sibling, true)
	who(t, u, id)
	who(t, su, sibling)
	c.Close()
	stolen, nodeOnly := raw(t, w, reload)
	func() {
		ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, "http://rizzforge.invalid/f1/whoami", nil)
		for {
			r, err := nodeOnly.Do(req)
			if err == nil {
				r.Body.Close()
				if r.StatusCode != 403 {
					t.Fatal("node key alone inherited an active application session")
				}
				return
			}
			if ctx.Err() != nil {
				t.Fatal("node-only HTTP probe never reached gateway")
			}
			time.Sleep(150 * time.Millisecond)
		}
	}()
	stolen.Close()
	c, u = companion(t, wcfg, w, reload, true)
	for _, which := range []string{"host", "origin", "fetch"} {
		r := get(t, u+"/f1/whoami")
		switch which {
		case "host":
			r.Host = "foreign.invalid"
		case "origin":
			r.Header.Set("Origin", "https://foreign.invalid")
		case "fetch":
			r.Header.Set("Sec-Fetch-Site", "cross-site")
		}
		status(t, r, 403)
	}
	want := os.Getenv("RIZZFORGE_F1_PATH")
	if want != "" {
		deadline := time.Now().Add(8 * time.Second)
		var mode string
		for time.Now().Before(deadline) && mode != want {
			ctx, cancel := context.WithTimeout(t.Context(), time.Second)
			mode = c.PathMode(ctx)
			cancel()
			if mode != want {
				time.Sleep(150 * time.Millisecond)
			}
		}
		if mode != want {
			t.Fatalf("path mode %s; want %s", mode, want)
		}
		t.Logf("observed path mode %s", mode)
	}
	be, ws := streams(t, u)
	start := time.Now()
	w.Revoke(id.Node.Public())
	closed(t, be, ws, "revocation", start)
	req := get(t, u+"/f1/whoami")
	r, err = local.Do(req)
	if err == nil {
		r.Body.Close()
		if r.StatusCode == 200 {
			t.Fatal("revoked peer retained application access")
		}
	}
	who(t, su, sibling)
	c.Close()
	if wait := time.Until(start.Add(350 * time.Millisecond)); wait > 0 {
		time.Sleep(wait)
	}
	reopened, _ := raw(t, w, reload)
	deniedTransport(t, reopened)
	if want == "relay" {
		be, ws = streams(t, su)
		start = time.Now()
		toggle(false)
		closed(t, be, ws, "relay loss", start)
		toggle(true)
		deadline := time.Now().Add(12 * time.Second)
		for {
			r, err = local.Get(su + "/f1/whoami")
			if err == nil {
				r.Body.Close()
				if r.StatusCode == 200 {
					break
				}
			}
			if time.Now().After(deadline) {
				t.Fatal("relay recovery failed")
			}
			time.Sleep(100 * time.Millisecond)
		}
		who(t, su, sibling)
		t.Log("workspace peer reconnected after relay restoration")
	}
}

func TestBinary(t *testing.T) {
	bin := os.Getenv("RIZZFORGE_F1_BINARY")
	if bin == "" {
		t.Skip("set RIZZFORGE_F1_BINARY to a built proof binary")
	}
	relayIP := os.Getenv("RIZZFORGE_F1_RELAY_IP")
	if relayIP == "" {
		relayIP = "127.0.0.1"
	}
	region, _ := relayAt(t, relayIP)
	dir := t.TempDir()
	identity, eg, wg := filepath.Join(dir, "identity"), filepath.Join(dir, "enroll-address"), filepath.Join(dir, "work-address")
	bootstrapFile := filepath.Join(dir, "bootstrap")
	if err := exec.Command(bin, "keygen", identity).Run(); err != nil {
		t.Fatal("keygen failed")
	}
	var id tailcat.Identity
	if tailcat.ReadPrivate(identity, &id) != nil {
		t.Fatal("keygen did not persist identity")
	}
	if err := exec.Command(bin, "keygen", bootstrapFile).Run(); err != nil {
		t.Fatal("bootstrap keygen failed")
	}
	var bootstrap tailcat.Identity
	if tailcat.ReadPrivate(bootstrapFile, &bootstrap) != nil {
		t.Fatal("bootstrap key persistence failed")
	}
	ecfg := tailcat.GatewayConfig{Mode: tailcat.Enroll, Workspace: "fixture", Identity: tailcat.NewIdentity(true), Region: region, EnrollPeers: []key.NodePublic{bootstrap.Node.Public()}}
	wcfg := tailcat.GatewayConfig{Mode: tailcat.Work, Workspace: "fixture", Identity: tailcat.NewIdentity(true), Region: region, WorkPeers: []tailcat.Device{validPeer(id)}}
	config := filepath.Join(dir, "gateway")
	if tailcat.WritePrivate(config, struct {
		Enroll, Work                       tailcat.GatewayConfig
		EnrollAddressFile, WorkAddressFile string
	}{ecfg, wcfg, eg, wg}) != nil {
		t.Fatal("cannot write fixture config")
	}
	start := func(mode, file string) string {
		var cmd *exec.Cmd
		if pid := os.Getenv("RIZZFORGE_F1_GATEWAY_NETNS_PID"); mode == "gateway" && pid != "" {
			cmd = exec.CommandContext(t.Context(), "nsenter", "-t", pid, "-n", "--", bin, mode, file)
		} else {
			cmd = exec.CommandContext(t.Context(), bin, mode, file)
		}
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		out, err := cmd.StdoutPipe()
		if err != nil || cmd.Start() != nil {
			t.Fatal("entry point failed to start")
		}
		t.Cleanup(func() {
			cmd.Process.Kill()
			cmd.Wait()
			if stderr.Len() != 0 {
				t.Error("unexpected entry point stderr (suppressed)")
			}
		})
		line := make(chan string, 1)
		go func() { s, _ := bufio.NewReader(out).ReadString('\n'); line <- strings.TrimSpace(s) }()
		select {
		case s := <-line:
			return s
		case <-time.After(12 * time.Second):
			t.Fatal("entry point startup timed out")
			return ""
		}
	}
	if start("gateway", config) != "f1 gateways listening" {
		t.Fatal("unexpected gateway startup output (suppressed)")
	}
	for _, x := range []struct {
		cfg    tailcat.GatewayConfig
		addr   string
		idFile string
	}{{ecfg, eg, bootstrapFile}, {wcfg, wg, identity}} {
		f := filepath.Join(dir, x.cfg.Mode)
		cfg := tailcat.CompanionConfig{Mode: x.cfg.Mode, Workspace: x.cfg.Workspace, Gateway: x.cfg.Identity.Node.Public()}
		if tailcat.WritePrivate(f, struct {
			Config                    tailcat.CompanionConfig
			IdentityFile, AddressFile string
		}{cfg, x.idFile, x.addr}) != nil {
			t.Fatal("cannot write companion config")
		}
		u := start("companion", f)
		if host, port, err := net.SplitHostPort(strings.TrimPrefix(u, "http://")); !strings.HasPrefix(u, "http://") || host != "127.0.0.1" || port == "" || err != nil {
			t.Fatal("unexpected companion output (suppressed)")
		}
		if x.cfg.Mode == tailcat.Enroll {
			status(t, get(t, u+"/f1/discover"), 200)
			status(t, get(t, u+"/f1/whoami"), 404)
		} else {
			who(t, u, id)
			streams(t, u)
		}
	}
}
