package tailcat

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"path/filepath"
	"regexp"
	"runtime"
	"time"

	"tailscale.com/tailcfg"
)

const sidecarHost = "rizzforge-ingress.invalid"

// LocalIngressConfig opts in to the same-host Linux T02 proof. Provision the
// certificate pin and client key via trusted operator configuration.
type LocalIngressConfig struct {
	Socket, ServerSHA256, ClientCertFile, ClientKeyFile string
}

func localRegion(r *tailcfg.DERPRegion) bool {
	if runtime.GOOS != "linux" || r == nil || len(r.Nodes) == 0 {
		return false
	}
	for _, n := range r.Nodes {
		if n == nil || n.HostName != "127.0.0.1" || n.IPv4 != "127.0.0.1" || n.IPv6 != "none" || (n.STUNTestIP != "" && n.STUNTestIP != "127.0.0.1") {
			return false
		}
	}
	return true
}

func privateHop(cfg LocalIngressConfig) (*http.Transport, error) {
	bad := errors.New("invalid local ingress configuration")
	pin, err := hex.DecodeString(cfg.ServerSHA256)
	if err != nil || len(pin) != sha256.Size || !filepath.IsAbs(cfg.Socket) || filepath.Clean(cfg.Socket) != cfg.Socket {
		return nil, bad
	}
	cert, err := tls.LoadX509KeyPair(cfg.ClientCertFile, cfg.ClientKeyFile)
	if err != nil {
		return nil, bad
	}
	opts := &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{cert}, InsecureSkipVerify: true, // exact certificate pin below
		VerifyConnection: func(s tls.ConnectionState) error {
			if len(s.PeerCertificates) == 1 {
				c := s.PeerCertificates[0]
				sum := sha256.Sum256(c.Raw)
				now := time.Now()
				if subtle.ConstantTimeCompare(sum[:], pin) == 1 && !now.Before(c.NotBefore) && now.Before(c.NotAfter) {
					return nil
				}
			}
			return errors.New("private ingress pin rejected")
		},
	}
	return &http.Transport{DisableCompression: true, MaxConnsPerHost: 32, MaxIdleConns: 4, IdleConnTimeout: 2 * time.Second,
		ResponseHeaderTimeout: 3 * time.Second, MaxResponseHeaderBytes: 8 << 10,
		DialTLSContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if network != "tcp" || addr != sidecarHost+":443" {
				return nil, bad
			}
			ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
			defer cancel()
			conn, err := (&net.Dialer{}).DialContext(ctx, "unix", cfg.Socket)
			if err != nil {
				return nil, bad
			}
			secure := tls.Client(conn, opts)
			if err := secure.HandshakeContext(ctx); err != nil {
				conn.Close()
				return nil, bad
			}
			return idleRead{Conn: secure}, nil
		},
	}, nil
}

var (
	bindingID       = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$`)
	projectBriefing = regexp.MustCompile(`^/api/v1/projects/[A-Za-z0-9][A-Za-z0-9_-]{0,95}/briefing\?kind=project$`)
	projectEvents   = regexp.MustCompile(`^/api/v1/projects/[A-Za-z0-9][A-Za-z0-9_-]{0,95}/events$`)
	cursorPattern   = regexp.MustCompile(`^[1-9][0-9]{0,18}$`)
	tokenPattern    = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
)

func liveRead(mode, target string) bool {
	if mode == Enroll {
		return target == "/enroll/v1/protocol"
	}
	return target == "/api/v1/me" || projectBriefing.MatchString(target) || projectEvents.MatchString(target)
}

func validCursor(target, cursor string) bool {
	return cursor == "" || (projectEvents.MatchString(target) && cursorPattern.MatchString(cursor))
}

func ingressProblem(w http.ResponseWriter, status int, code string) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]any{"type": "about:blank", "title": http.StatusText(status), "status": status, "code": code})
}

func (g *Gateway) serveLive(w http.ResponseWriter, r *http.Request, c *tracked) {
	target := r.RequestURI
	if r.Method != http.MethodGet || !liveRead(g.cfg.Mode, target) || r.ContentLength != 0 || len(r.TransferEncoding) != 0 || r.Header.Get("Upgrade") != "" {
		http.NotFound(w, r)
		return
	}
	if len(r.Header.Values("Cookie")) != 0 || len(r.Header.Values("Origin")) != 0 || len(r.Header.Values("Sec-Fetch-Site")) != 0 {
		ingressProblem(w, http.StatusForbidden, "browser_credentials_denied")
		return
	}
	authorization := r.Header.Values("Authorization")
	cursor := r.Header.Get("Last-Event-ID")
	if len(r.Header.Values("Last-Event-ID")) > 1 || !validCursor(target, cursor) {
		ingressProblem(w, http.StatusBadRequest, "invalid_cursor")
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	stop := context.AfterFunc(c.done, cancel)
	defer stop()
	out, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://"+sidecarHost+target, nil)
	if err != nil {
		ingressProblem(w, http.StatusBadRequest, "invalid_target")
		return
	}
	if g.cfg.Mode == Work {
		if len(authorization) != 1 || len(authorization[0]) != 50 || authorization[0][:7] != "Bearer " || !tokenPattern.MatchString(authorization[0][7:]) {
			ingressProblem(w, http.StatusUnauthorized, "authentication_required")
			return
		}
		app, ok := g.activeApplication(r, c.peer)
		if !ok {
			ingressProblem(w, http.StatusForbidden, "application_proof_required")
			return
		}
		der, err := x509.MarshalPKIXPublicKey(app)
		if err != nil {
			ingressProblem(w, http.StatusForbidden, "application_proof_required")
			return
		}
		out.Header.Set("Authorization", authorization[0])
		out.Header.Set("X-Rizzforge-T02-Peer", c.peer.String())
		out.Header.Set("X-Rizzforge-T02-Application", base64.RawURLEncoding.EncodeToString(der))
		out.Header.Set("X-Rizzforge-T02-Workspace", g.cfg.Workspace)
		if cursor != "" {
			out.Header.Set("Last-Event-ID", cursor)
		}
	} else if len(authorization) != 0 {
		ingressProblem(w, http.StatusForbidden, "discovery_is_public")
		return
	}
	resp, err := g.hop.RoundTrip(out) // No redirects, even same origin.
	if err != nil {
		ingressProblem(w, http.StatusBadGateway, "ingress_unavailable")
		return
	}
	defer resp.Body.Close()
	if !readResponse(resp, target) {
		ingressProblem(w, http.StatusBadGateway, "ingress_unavailable")
		return
	}
	w.Header().Set("Content-Type", resp.Header.Get("Content-Type"))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	rc := http.NewResponseController(w)
	if rc.SetWriteDeadline(time.Now().Add(2*time.Second)) != nil {
		return
	}
	w.WriteHeader(resp.StatusCode)
	if rc.Flush() != nil || rc.SetWriteDeadline(time.Time{}) != nil {
		return
	}
	buf := make([]byte, 16<<10)
	for {
		n, err := resp.Body.Read(buf)
		if ctx.Err() != nil {
			return
		}
		if n != 0 {
			// Bound downstream backpressure as well as upstream heartbeat loss.
			if rc.SetWriteDeadline(time.Now().Add(2*time.Second)) != nil {
				return
			}
			if _, e := w.Write(buf[:n]); e != nil {
				return
			}
			if e := rc.Flush(); e != nil {
				return
			}
			if e := rc.SetWriteDeadline(time.Time{}); e != nil {
				return
			}
		}
		if err != nil {
			if err != io.EOF {
				panic(http.ErrAbortHandler)
			}
			return
		}
	}
}

func readResponse(r *http.Response, target string) bool {
	if r.Header.Get("Location") != "" || len(r.Header.Values("Set-Cookie")) != 0 {
		return false
	}
	kind, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil {
		return false
	}
	if r.StatusCode >= 400 && r.StatusCode < 600 {
		return kind == "application/problem+json"
	}
	if r.StatusCode != http.StatusOK {
		return false
	}
	if projectEvents.MatchString(target) {
		return kind == "text/event-stream"
	}
	return kind == "application/json"
}

// ReadLocal performs one explicitly allowed read with the caller's current T01
// agent bearer (empty for discovery). Close the returned body before Close.
// Redirects and upgrade responses are never followed.
func (c *Companion) ReadLocal(ctx context.Context, target, bearer, cursor string) (*http.Response, error) {
	denied := errors.New("local ingress request denied")
	if !c.cfg.LocalIngress || !liveRead(c.cfg.Mode, target) || !validCursor(target, cursor) {
		return nil, denied
	}
	r, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+upstreamHost+target, nil)
	if err != nil {
		return nil, denied
	}
	if c.cfg.Mode == Work {
		c.mu.RLock()
		session := c.session
		c.mu.RUnlock()
		if session == "" || !tokenPattern.MatchString(bearer) {
			return nil, denied
		}
		r.Header.Set(sessionHeader, session)
		r.Header.Set("Authorization", "Bearer "+bearer)
		if cursor != "" {
			r.Header.Set("Last-Event-ID", cursor)
		}
	} else if bearer != "" {
		return nil, denied
	}
	resp, err := c.transport.RoundTrip(r)
	if err != nil {
		return nil, errors.New("local ingress unavailable")
	}
	if !readResponse(resp, target) {
		resp.Body.Close()
		return nil, denied
	}
	return resp, nil
}
