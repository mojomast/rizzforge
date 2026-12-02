package transport

import (
	"bufio"
	"bytes"
	"context"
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
)

func startCandidate(t *testing.T, bin, config string) (string, func()) {
	t.Helper()
	cmd := exec.Command(bin, "companion", config)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.StdoutPipe()
	if err != nil || cmd.Start() != nil {
		t.Fatal("candidate failed to start")
	}
	var stopped bool
	stop := func() {
		if stopped {
			return
		}
		stopped = true
		_ = cmd.Process.Signal(syscall.SIGTERM)
		done := make(chan error, 1)
		go func() { done <- cmd.Wait() }()
		select {
		case err := <-done:
			if err != nil || stderr.Len() != 0 {
				t.Error("candidate did not exit cleanly (output suppressed)")
			}
		case <-time.After(5 * time.Second):
			_ = cmd.Process.Kill()
			<-done
			t.Error("candidate shutdown exceeded 5 s")
		}
	}
	t.Cleanup(stop)
	ready := make(chan string, 1)
	go func() {
		s, _ := bufio.NewReader(out).ReadString('\n')
		ready <- strings.TrimSpace(s)
	}()
	select {
	case u := <-ready:
		host, port, err := net.SplitHostPort(strings.TrimPrefix(u, "http://"))
		if !strings.HasPrefix(u, "http://") || err != nil || host != "127.0.0.1" || port == "" {
			t.Fatal("candidate did not announce a loopback URL (output suppressed)")
		}
		return u, stop
	case <-time.After(12 * time.Second):
		t.Fatal("candidate readiness exceeded 12 s")
		return "", nil
	}
}

func waitWho(t *testing.T, u string, bound time.Duration) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), bound)
	defer cancel()
	for {
		res, err := local.Do(get(t, u+"/f1/whoami").WithContext(ctx))
		if err == nil {
			res.Body.Close()
			if res.StatusCode == http.StatusOK {
				return
			}
		}
		select {
		case <-ctx.Done():
			t.Fatal("candidate did not reach whoami within the recovery bound")
		case <-time.After(100 * time.Millisecond):
		}
	}
}

// Real candidate processes talk to an in-process Tailcat gateway so the test
// can invoke revocation without adding a fixture control endpoint to the CLI.
func TestCandidateRecovery(t *testing.T) {
	bin, profile := os.Getenv("RIZZFORGE_CANDIDATE_BINARY"), os.Getenv("RIZZFORGE_CANDIDATE_PATH")
	if bin == "" || (profile != "direct" && profile != "relay") {
		t.Skip("run test/transport/candidate-linux.sh")
	}
	region, toggle := relayAt(t, "192.0.2.2") // test-only veth; no outside route
	d := t.TempDir()
	newID := func(name string) (string, tailcat.Identity) {
		t.Helper()
		file := filepath.Join(d, name+".identity")
		var id tailcat.Identity
		if exec.Command(bin, "keygen", file).Run() != nil || tailcat.ReadPrivate(file, &id) != nil {
			t.Fatal("candidate keygen failed")
		}
		return file, id
	}
	file, id := newID("device")
	siblingFile, sibling := newID("sibling")
	cfg := tailcat.GatewayConfig{Mode: tailcat.Work, Workspace: "fixture", Identity: tailcat.NewIdentity(true), Region: region, WorkPeers: []tailcat.Device{validPeer(id), validPeer(sibling)}}
	g := gateway(t, cfg)
	addr := filepath.Join(d, "address")
	if err := tailcat.WritePrivate(addr, g.Address()); err != nil {
		t.Fatal("cannot write fixture address")
	}
	config := func(name, identityFile string) string {
		t.Helper()
		f := filepath.Join(d, name)
		if tailcat.WritePrivate(f, struct {
			Config                    tailcat.CompanionConfig
			IdentityFile, AddressFile string
		}{tailcat.CompanionConfig{Mode: cfg.Mode, Workspace: cfg.Workspace, Gateway: cfg.Identity.Node.Public()}, identityFile, addr}) != nil {
			t.Fatal("cannot write fixture companion config")
		}
		return f
	}
	device := config("device", file)
	u, stop := startCandidate(t, bin, device)
	who(t, u, id)
	stop()
	u, _ = startCandidate(t, bin, device)
	who(t, u, id)
	t.Log("candidate reopened and activated with persisted identity")
	su, _ := startCandidate(t, bin, config("sibling", siblingFile))
	who(t, su, sibling)

	if profile == "direct" {
		// Active DERP connections are destroyed, but STUN remains up. Only
		// the direct path can carry fresh authenticated requests and streams.
		toggle(false)
		waitWho(t, u, 8*time.Second)
		who(t, su, sibling)
		t.Log("both candidates remained reachable with private DERP offline")
	} else {
		const cursor = 20
		event, socket := resumeStreams(t, su, cursor)
		start := time.Now()
		toggle(false)
		closed(t, event, socket, "candidate relay loss", start)
		// Resume the same process with the last cursor read before the loss.
		toggle(true)
		start = time.Now()
		waitWho(t, su, 12*time.Second)
		t.Logf("same candidate reconnected in %s", time.Since(start).Round(time.Millisecond))
		resumeStreams(t, su, cursor+1)
	}
	be, ws := streams(t, u)
	start := time.Now()
	g.Revoke(id.Node.Public())
	ctx, cancel := context.WithDeadline(t.Context(), start.Add(5*time.Second))
	defer cancel()
	// Probe fresh reads concurrently with active stream teardown. A timeout
	// at our outer deadline is not accepted as a timely denial.
	type denial struct {
		path string
		at   time.Duration
		ok   bool
	}
	denied := make(chan denial, 2)
	for _, path := range []string{"/f1/whoami", "/f1/events"} {
		go func() {
			r, _ := http.NewRequestWithContext(ctx, http.MethodGet, u+path, nil)
			res, err := local.Do(r)
			if err != nil {
				denied <- denial{path: path}
				return
			}
			defer res.Body.Close()
			denied <- denial{path, time.Since(start), res.StatusCode == http.StatusForbidden || res.StatusCode == http.StatusBadGateway}
		}()
	}
	closed(t, be, ws, "candidate revocation", start)
	for range 2 {
		r := <-denied
		if !r.ok || r.at >= 5*time.Second {
			t.Fatalf("fresh %s did not fail closed within 5 s", r.path)
		}
		t.Logf("fresh %s denied after %s", r.path, r.at.Round(time.Millisecond))
	}
	who(t, su, sibling)
	streams(t, su)
	t.Log("fresh revoked API and SSE reads denied; sibling still opens API, SSE and WebSocket")
}
