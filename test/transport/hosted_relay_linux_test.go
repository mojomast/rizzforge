package transport

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/mojomast/rizzforge/internal/tailcat"
	tc "github.com/tailscale/tailcat"
	"tailscale.com/types/key"
)

func TestContributorDefaultRelay(t *testing.T) {
	if os.Getenv("RIZZFORGE_TEST_HOSTED_RELAY") != "1" {
		t.Skip("live hosted relay smoke, see docs/contributor-docker-host.md")
	}
	if os.Getenv("TS_DEBUG_NEVER_DIRECT_UDP") != "true" {
		t.Fatal("live hosted relay smoke requires direct UDP disabled")
	}

	dir := t.TempDir()
	socket := filepath.Join(dir, "hop.sock")
	serverCert, serverKey, pin := tlsMaterial(t, dir, "server", false)
	clientCert, clientKey, _ := tlsMaterial(t, dir, "client", true)
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal("could not start the synthetic ingress socket")
	}
	fingerprint := strings.Repeat("a", 64)
	ingress := &http.Server{
		TLSConfig: &tls.Config{MinVersion: tls.VersionTLS13, ClientAuth: tls.RequireAnyClientCert},
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			if r.Method == http.MethodGet && r.URL.Path == "/enroll/v1/protocol" {
				json.NewEncoder(w).Encode(map[string]any{"versions": []string{"1"}, "instanceFingerprint": fingerprint})
				return
			}
			if r.Method == http.MethodPost && r.URL.Path == "/enroll/v1/attempts" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			w.WriteHeader(http.StatusNotFound)
		}),
	}
	defer ingress.Close()
	go ingress.ServeTLS(listener, serverCert, serverKey)
	peer, gatewayID := tailcat.NewIdentity(false), tailcat.NewIdentity(true)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	gateway, err := tailcat.StartGateway(ctx, tailcat.GatewayConfig{
		Mode: tailcat.Enroll, Workspace: "fixture", Identity: gatewayID,
		EnrollPeers: []key.NodePublic{peer.Node.Public()},
		Contributor: &tailcat.ContributorGatewayConfig{
			Hop:    tailcat.LocalIngressConfig{Socket: socket, ServerSHA256: pin, ClientCertFile: clientCert, ClientKeyFile: clientKey},
			Origin: "http://127.0.0.1:9410",
		},
	})
	if err != nil {
		t.Fatalf("could not start the default contributor gateway: %v", err)
	}
	defer gateway.Close()
	addr := gateway.Address()
	info, err := tc.ParseAddr(addr)
	if err != nil || len(info.Region) != 0 || info.RegionID != 301 {
		t.Fatal("the default gateway did not publish the pinned hosted region")
	}
	companion, err := tailcat.NewCompanion(tailcat.CompanionConfig{
		Mode: tailcat.Enroll, Workspace: "fixture", Identity: peer, Address: addr,
		Gateway: gatewayID.Node.Public(), Contributor: "human",
	})
	if err != nil {
		t.Fatal("could not start the contributor companion")
	}
	defer companion.Close()
	_, err = companion.BeginJoin(ctx, tailcat.JoinInput{InviteID: "synthetic", InviteProof: strings.Repeat("a", 43), Fingerprint: fingerprint})
	if !errors.Is(err, tailcat.ContributorStatus(http.StatusUnauthorized)) {
		t.Fatalf("synthetic enrollment did not reach the pinned ingress: %v", err)
	}
	if companion.PathMode(ctx) != "relay" {
		t.Fatal("Tailcat did not report the hosted relay path")
	}
}
