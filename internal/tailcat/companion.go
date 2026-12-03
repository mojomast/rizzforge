package tailcat

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"runtime"
	"sync"
	"time"

	tc "github.com/tailscale/tailcat"
	"tailscale.com/types/key"
)

type CompanionConfig struct {
	Mode         string
	Workspace    string
	Identity     Identity
	Address      tc.Addr
	Gateway      key.NodePublic // Obtain independently via trusted configuration.
	Contributor  string         // opt-in purpose: human or agent; set on enrollment as well.
	LocalIngress bool           // T02 native client, no loopback browser listener.
}

type Companion struct {
	cfg       CompanionConfig
	client    *tc.Client
	transport *http.Transport
	server    *http.Server
	listener  net.Listener
	mu        sync.RWMutex
	session   string
}

func NewCompanion(cfg CompanionConfig) (*Companion, error) {
	ci, err := tc.ParseAddr(cfg.Address)
	if err != nil || ci.PresharedKey.IsZero() || cfg.Gateway.IsZero() || ci.ServerPublic.NodePublic != cfg.Gateway || cfg.Identity.Node.IsZero() ||
		len(cfg.Identity.AppSeed) != ed25519.SeedSize || cfg.Workspace == "" || (cfg.Mode != Work && cfg.Mode != Enroll) {
		return nil, errors.New("invalid companion configuration or gateway pin")
	}
	hosted := cfg.Contributor != "" && ci.RegionID > 0 && len(ci.Region) == 0
	if cfg.Contributor != "" && (runtime.GOOS != "linux" || cfg.LocalIngress || (cfg.Contributor != "human" && cfg.Contributor != "agent") ||
		(!hosted && (ci.RegionID != 0 || len(ci.Region) != 1 || !localRegion(ci.Region[0]))) || !bindingID.MatchString(cfg.Workspace)) {
		return nil, errors.New("invalid contributor configuration")
	}
	if cfg.LocalIngress && (len(ci.Region) != 1 || !localRegion(ci.Region[0]) || !bindingID.MatchString(cfg.Workspace)) {
		return nil, errors.New("local ingress requires a Linux loopback relay")
	}
	if !hosted && len(ci.Region) == 0 {
		return nil, errors.New("invalid companion configuration")
	}
	dialTimeout := 4 * time.Second
	if hosted {
		// A cold dial has to fetch the hosted map before joining the relay.
		dialTimeout = 8 * time.Second
	}
	c := &Companion{cfg: cfg, client: &tc.Client{Key: cfg.Identity.Node, Server: cfg.Address, Logf: silent}}
	c.transport = &http.Transport{
		DisableCompression: cfg.Contributor != "", MaxIdleConns: 4, MaxConnsPerHost: 16, IdleConnTimeout: 2 * time.Second, ResponseHeaderTimeout: 3 * time.Second, MaxResponseHeaderBytes: 16 << 10,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if network != "tcp" || addr != upstreamHost+":80" {
				return nil, errors.New("destination denied")
			}
			ctx, cancel := context.WithTimeout(ctx, dialTimeout)
			defer cancel()
			conn, err := c.client.DialTCPPort(ctx, Port)
			if err != nil {
				return nil, errors.New("tunnel unavailable")
			}
			return idleRead{Conn: conn}, nil
		},
	}
	return c, nil
}

// Both synthetic streams emit every 500 ms. Bound a stalled tunnel even
// when the remote FIN cannot be delivered (e.g. relay loss).
type idleRead struct{ net.Conn }

func (c idleRead) Read(p []byte) (int, error) {
	if err := c.SetReadDeadline(time.Now().Add(3 * time.Second)); err != nil {
		return 0, err
	}
	return c.Conn.Read(p)
}

func (c *Companion) Activate(ctx context.Context) error {
	if c.cfg.Mode != Work {
		return errors.New("workspace activation unavailable")
	}
	post := func(path string, body io.Reader) (*http.Response, error) {
		r, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://"+upstreamHost+path, body)
		if err != nil {
			return nil, err
		}
		return c.transport.RoundTrip(r)
	}
	bad := errors.New("workspace activation challenge failed")
	r, err := post(challengePath, nil)
	if err != nil {
		return bad
	}
	defer r.Body.Close()
	var p challenge
	d := json.NewDecoder(io.LimitReader(r.Body, 2048))
	if r.StatusCode != http.StatusOK || d.Decode(&p) != nil || d.Decode(new(any)) != io.EOF || len(p.Nonce) != 32 || p.Workspace != c.cfg.Workspace || p.Peer != c.cfg.Identity.Node.Public() || p.Gateway != c.cfg.Gateway {
		return bad
	}
	sig := ed25519.Sign(ed25519.NewKeyFromSeed(c.cfg.Identity.AppSeed), p.transcript())
	b, _ := json.Marshal(sig)
	bad = errors.New("workspace activation response failed")
	r, err = post(activatePath, bytes.NewReader(b))
	if err != nil {
		return bad
	}
	defer r.Body.Close()
	if r.StatusCode == http.StatusForbidden {
		return errors.New("workspace activation proof rejected")
	}
	var session string
	d = json.NewDecoder(io.LimitReader(r.Body, 256))
	if r.StatusCode != http.StatusOK || d.Decode(&session) != nil || d.Decode(new(any)) != io.EOF {
		return bad
	}
	if secret, err := base64.RawURLEncoding.DecodeString(session); err != nil || len(secret) != 32 {
		return bad
	}
	c.mu.Lock()
	c.session = session
	c.mu.Unlock()
	return nil
}

// PathMode uses a disco probe, not per-request transport instrumentation.
func (c *Companion) PathMode(ctx context.Context) string {
	p, err := c.client.DiscoPing(ctx)
	if err != nil || p.Err != "" {
		return "unknown"
	}
	if p.Endpoint != "" {
		return "direct"
	}
	if p.DERPRegionID != 0 {
		return "relay"
	}
	return "unknown"
}

func (c *Companion) Listen() (string, error) {
	if c.cfg.LocalIngress || c.cfg.Contributor != "" {
		return "", errors.New("local ingress requires native reads")
	}
	if c.listener != nil {
		return "", errors.New("companion already listening")
	}
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return "", errors.New("loopback listen failed")
	}
	c.listener = l
	host := l.Addr().String()
	target := &url.URL{Scheme: "http", Host: upstreamHost}
	proxy := &httputil.ReverseProxy{
		Transport: c.transport, FlushInterval: -1, ErrorLog: quietLog(),
		Rewrite: func(p *httputil.ProxyRequest) {
			p.SetURL(target)
			p.Out.Host = upstreamHost
			for name := range p.Out.Header {
				switch name {
				case "Connection", "Upgrade", "Sec-Websocket-Key", "Sec-Websocket-Version", "Last-Event-Id":
				default:
					p.Out.Header.Del(name)
				}
			}
			c.mu.RLock()
			if c.session != "" {
				p.Out.Header.Set(sessionHeader, c.session)
			}
			c.mu.RUnlock()
		},
		ModifyResponse: func(r *http.Response) error {
			if r.StatusCode >= 300 && r.StatusCode < 400 {
				return errors.New("redirect denied")
			}
			r.Header.Del("Set-Cookie")
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			http.Error(w, "tunnel unavailable", http.StatusBadGateway)
		},
	}
	c.server = &http.Server{ReadHeaderTimeout: 3 * time.Second, ReadTimeout: 5 * time.Second, IdleTimeout: 10 * time.Second, MaxHeaderBytes: 8 << 10, ErrorLog: quietLog(), Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != host || (len(r.Header.Values("Origin")) != 0 && (len(r.Header.Values("Origin")) != 1 || r.Header.Get("Origin") != "http://"+host)) ||
			r.Header.Get("Sec-Fetch-Site") == "cross-site" || r.Header.Get("Sec-Fetch-Site") == "same-site" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		if !exact(r) || r.Method != http.MethodGet || r.ContentLength != 0 || !publicRoute(c.cfg.Mode, r.URL.Path) {
			http.NotFound(w, r)
			return
		}
		if r.URL.Path != "/f1/socket" && r.Header.Get("Upgrade") != "" {
			http.NotFound(w, r)
			return
		}
		proxy.ServeHTTP(w, r)
	})}
	go c.server.Serve(l)
	return "http://" + host, nil
}

func (c *Companion) Close() {
	if c.server != nil {
		c.server.Close()
	}
	c.transport.CloseIdleConnections()
	c.client.Close()
}
