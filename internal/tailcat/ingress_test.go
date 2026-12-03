package tailcat

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
)

func TestPrivateHopRejectsUnpinnedTargetBeforeHTTP(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux Unix socket proof")
	}
	dir := t.TempDir()
	sock := filepath.Join(dir, "hop")
	l, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal("test socket failed")
	}
	var hits atomic.Int32
	s := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.TLS != nil && r.TLS.Version == tls.VersionTLS13 {
			hits.Add(1)
		}
		w.WriteHeader(200)
	}))
	s.Config.ErrorLog = quietLog()
	s.Listener.Close()
	s.Listener = l
	s.StartTLS()
	defer s.Close()
	certFile, keyFile := filepath.Join(dir, "cert"), filepath.Join(dir, "key")
	leaf := s.TLS.Certificates[0]
	key, err := x509.MarshalPKCS8PrivateKey(leaf.PrivateKey)
	if err != nil {
		t.Fatal("test certificate failed")
	}
	if os.WriteFile(certFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: leaf.Certificate[0]}), 0600) != nil || os.WriteFile(keyFile, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: key}), 0600) != nil {
		t.Fatal("test TLS files failed")
	}
	cfg := LocalIngressConfig{Socket: sock, ServerSHA256: strings.Repeat("0", 64), ClientCertFile: certFile, ClientKeyFile: keyFile}
	request := func(cfg LocalIngressConfig) error {
		hop, err := privateHop(cfg)
		if err != nil {
			return err
		}
		defer hop.CloseIdleConnections()
		r, _ := http.NewRequestWithContext(context.Background(), "GET", "https://"+sidecarHost+"/api/v1/me", nil)
		r.Header.Set("Authorization", "Bearer "+strings.Repeat("x", 43))
		res, err := hop.RoundTrip(r)
		if err == nil {
			res.Body.Close()
		}
		return err
	}
	if request(cfg) == nil || hits.Load() != 0 {
		t.Fatal("unpinned HTTP target saw a request")
	}
	sum := sha256.Sum256(leaf.Certificate[0])
	cfg.ServerSHA256 = hex.EncodeToString(sum[:])
	if request(cfg) != nil || hits.Load() != 1 {
		t.Fatal("pinned HTTP target did not receive exactly one request")
	}
}

func TestReadResponseRejectsRedirectCookiesAndUpgrade(t *testing.T) {
	for _, resp := range []http.Response{
		{StatusCode: 302, Header: http.Header{"Content-Type": {"application/json"}, "Location": {"https://elsewhere.invalid/"}}},
		{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}, "Set-Cookie": {"synthetic=unused"}}},
		{StatusCode: 101, Header: http.Header{"Content-Type": {"application/json"}}},
	} {
		if readResponse(&resp, "/api/v1/me") {
			t.Fatalf("unsafe response status %d was accepted", resp.StatusCode)
		}
	}
}
