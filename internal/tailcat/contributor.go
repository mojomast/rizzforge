package tailcat

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"net/http/httputil"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
)

// ContributorGatewayConfig opts in to the disposable contributor profile.
// The work listener's authority is a fresh lookup through Hop, never a caller
// header or the in-memory proof cache.
type ContributorGatewayConfig struct {
	Hop            LocalIngressConfig
	Origin         string
	HostedRegionID tailcfg.DERPRegionID // Optional pin when GatewayConfig.Region is omitted.
}

var studioAssetRe = regexp.MustCompile(`^/studio-ui/(?:[A-Za-z0-9_-]+/){0,5}[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.(?:js|css|woff2?|ttf|wasm|png|svg|txt)$`)
var originRe = regexp.MustCompile(`^http://127\.0\.0\.1:([1-9][0-9]{0,4})$`)
var confirmRe = regexp.MustCompile(`^/enroll/v1/attempts/[A-Za-z0-9][A-Za-z0-9_-]{0,95}/confirm$`)
var projectRe = regexp.MustCompile(`^/(api/v1|internal)/projects/([A-Za-z0-9][A-Za-z0-9_-]{0,95})/(.+)$`)

func browserOrigin(value string) bool {
	m := originRe.FindStringSubmatch(value)
	if m == nil {
		return false
	}
	port, _ := strconv.Atoi(m[1])
	return port <= 65535 && port != 80
}

func contributorRoute(mode, kind, method, target, project string, credential bool) bool {
	if mode == Enroll {
		return method == "GET" && target == "/enroll/v1/protocol" || method == "POST" && (target == "/enroll/v1/attempts" || confirmRe.MatchString(target))
	}
	if kind != "human" && kind != "agent" {
		return false
	}
	if credential && method == "POST" && target == "/_net/credential" {
		return true
	}
	if method == "GET" {
		if kind == "human" && studioAssetRe.MatchString(target) {
			return true
		}
		switch target {
		case "/api/v1/me", "/api/v1/openapi.json", "/api/v1/projects":
			return true
		case "/", "/app.js", "/style.css", "/internal/session":
			return kind == "human"
		}
	}
	matched := projectRe.FindStringSubmatch(target)
	if matched == nil || (project != "" && matched[2] != project) {
		return false
	}
	if matched[1] == "api/v1" && method == "GET" {
		switch matched[3] {
		case "briefing?kind=project", "events", "event-snapshot":
			return true
		}
	}
	if matched[1] == "internal" && kind == "human" {
		switch matched[3] {
		case "view", "conversation", "canvas", "mission":
			return method == "GET"
		case "notes", "conversation/action", "canvas/command":
			return method == "POST"
		}
	}
	return false
}

func hopAttest(r *http.Request, workspace string, peer key.NodePublic, app ed25519.PublicKey) {
	r.Header.Set("X-Rizzforge-Net-Peer", peer.String())
	r.Header.Set("X-Rizzforge-Net-Workspace", workspace)
	if app != nil {
		der, _ := x509.MarshalPKIXPublicKey(app)
		r.Header.Set("X-Rizzforge-Net-Application", base64.RawURLEncoding.EncodeToString(der))
	}
}

func (g *Gateway) lookup(ctx context.Context, peer key.NodePublic) (*deviceState, bool) {
	select {
	case g.lookups <- struct{}{}:
		defer func() { <-g.lookups }()
	default:
		return nil, false
	}
	ctx, cancel := context.WithTimeout(ctx, 850*time.Millisecond)
	defer cancel()
	r, _ := http.NewRequestWithContext(ctx, "GET", "https://"+sidecarHost+"/_net/admission", nil)
	hopAttest(r, g.cfg.Workspace, peer, nil)
	resp, err := g.hop.RoundTrip(r)
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, resp.StatusCode == 403
	}
	var row struct{ Application, Kind, Project string }
	d := json.NewDecoder(io.LimitReader(resp.Body, 512))
	d.DisallowUnknownFields()
	if d.Decode(&row) != nil || d.Decode(new(any)) != io.EOF || !bindingID.MatchString(row.Project) || (row.Kind != "human" && row.Kind != "agent") {
		return nil, false
	}
	der, err := base64.RawURLEncoding.Strict().DecodeString(row.Application)
	if err != nil {
		return nil, false
	}
	pub, err := x509.ParsePKIXPublicKey(der)
	if err != nil {
		return nil, false
	}
	app, ok := pub.(ed25519.PublicKey)
	if !ok {
		return nil, false
	}
	return &deviceState{app: app, kind: row.Kind, project: row.Project, conns: make(map[*tracked]struct{})}, false
}

func (g *Gateway) checkBinding(ctx context.Context, peer key.NodePublic) bool {
	if peer.IsZero() {
		return false
	}
	g.mu.Lock()
	s := g.peers[peer]
	blocked := g.closed || s != nil && s.denied || s == nil && len(g.peers) >= 64
	g.mu.Unlock()
	if blocked {
		return false
	}
	fresh, denied := g.lookup(ctx, peer)
	if denied {
		g.Revoke(peer)
		return false
	}
	if fresh == nil {
		return false
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.closed {
		return false
	}
	if s = g.peers[peer]; s != nil {
		return !s.denied && s.kind == fresh.kind && s.project == fresh.project && bytes.Equal(s.app, fresh.app)
	}
	if len(g.peers) >= 64 {
		return false
	}
	g.peers[peer] = fresh
	return true
}

func (g *Gateway) watchBindings(ctx context.Context) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		g.mu.Lock()
		var peers []key.NodePublic
		for peer, s := range g.peers {
			if !s.denied && len(s.conns) > 0 {
				peers = append(peers, peer)
			}
		}
		g.mu.Unlock()
		// A fixed worker limit also bounds authority fanout during a store outage.
		work := make(chan key.NodePublic)
		var wg sync.WaitGroup
		for range 8 {
			wg.Go(func() {
				for peer := range work {
					if !g.checkBinding(ctx, peer) {
						g.mu.Lock()
						var conns []*tracked
						for c := range g.peers[peer].conns {
							conns = append(conns, c)
						}
						g.mu.Unlock()
						for _, c := range conns {
							c.Close()
						}
					}
				}
			})
		}
		for _, peer := range peers {
			work <- peer
		}
		close(work)
		wg.Wait()
	}
}

var requestHeaders = []string{"Accept", "Authorization", "Content-Type", "Cookie", "Idempotency-Key", "If-Match", "Last-Event-Id", "Origin", "Rizzforge-Event-History", "Sec-Fetch-Site", "X-Csrf-Token"}
var responseHeaders = []string{"Cache-Control", "Content-Security-Policy", "Content-Type", "Etag", "Referrer-Policy", "Rizzforge-Event-History", "X-Content-Type-Options", "X-Request-Id"}

func contributorRequest(r *http.Request, max int64, origin, kind string) bool {
	if r.URL.IsAbs() || r.URL.RawPath != "" || len(r.TransferEncoding) != 0 || r.Header.Get("Upgrade") != "" || r.Header.Get("Content-Encoding") != "" {
		return false
	}
	for _, h := range requestHeaders {
		if len(r.Header.Values(h)) > 1 {
			return false
		}
	}
	if r.Method == "POST" {
		if r.ContentLength < 1 || r.ContentLength > max {
			return false
		}
		media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || media != "application/json" {
			return false
		}
	} else if r.Method != "GET" || r.ContentLength != 0 {
		return false
	}
	o := r.Header.Values("Origin")
	fetch := r.Header.Values("Sec-Fetch-Site")
	if kind == "human" {
		return (len(o) == 0 && r.Method == "GET" || len(o) == 1 && o[0] == origin) && (len(fetch) == 0 || fetch[0] == "same-origin" || fetch[0] == "none") && len(r.Header.Values("Authorization")) == 0
	}
	return len(o) == 0 && len(fetch) == 0 && len(r.Header.Values("Cookie")) == 0 && len(r.Header.Values("X-Csrf-Token")) == 0
}

func copyHeaders(dst, src http.Header, names []string) {
	for _, h := range names {
		for _, v := range src.Values(h) {
			dst.Add(h, v)
		}
	}
}

func validContributorResponse(r *http.Response, target string) bool {
	if r.StatusCode < 200 || (r.StatusCode >= 300 && r.StatusCode < 400) || r.StatusCode > 599 || r.Header.Get("Location") != "" || r.Header.Get("Content-Encoding") != "" {
		return false
	}
	if target != "/_net/credential" && len(r.Header.Values("Set-Cookie")) != 0 {
		return false
	}
	return true
}

func (g *Gateway) serveContributor(w http.ResponseWriter, r *http.Request, c *tracked) {
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	stop := context.AfterFunc(c.done, cancel)
	defer stop()
	kind, project := "", ""
	var app ed25519.PublicKey
	credential := r.RequestURI == "/_net/credential"
	max := int64(4096)
	if g.cfg.Mode == Work {
		var ok bool
		app, ok = g.activeApplication(r, c.peer)
		if !ok {
			ingressProblem(w, 403, "application_proof_required")
			return
		}
		g.mu.Lock()
		s := g.peers[c.peer]
		kind, project = s.kind, s.project
		g.mu.Unlock()
		max = 256 << 10
	}
	checkKind := kind
	if credential {
		checkKind = ""
	}
	if !contributorRoute(g.cfg.Mode, kind, r.Method, r.RequestURI, project, true) || !contributorRequest(r, max, g.cfg.Contributor.Origin, checkKind) {
		http.NotFound(w, r)
		return
	}
	if (g.cfg.Mode == Enroll || credential) && len(r.Header.Values("Authorization")) != 0 {
		http.NotFound(w, r)
		return
	}
	var body io.Reader
	if r.Method == "POST" {
		payload, err := io.ReadAll(http.MaxBytesReader(w, r.Body, max))
		if err != nil || int64(len(payload)) != r.ContentLength {
			ingressProblem(w, 400, "invalid_body")
			return
		}
		body = bytes.NewReader(payload)
	}
	out, err := http.NewRequestWithContext(ctx, r.Method, "https://"+sidecarHost+r.RequestURI, body)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	copyHeaders(out.Header, r.Header, requestHeaders)
	hopAttest(out, g.cfg.Workspace, c.peer, app)
	resp, err := g.hop.RoundTrip(out)
	if err != nil {
		ingressProblem(w, 502, "ingress_unavailable")
		return
	}
	defer resp.Body.Close()
	if !validContributorResponse(resp, r.RequestURI) {
		ingressProblem(w, 502, "ingress_unavailable")
		return
	}
	copyHeaders(w.Header(), resp.Header, responseHeaders)
	w.Header().Set("Cache-Control", "no-store")
	if credential && kind == "human" {
		copyHeaders(w.Header(), resp.Header, []string{"Set-Cookie"})
	}
	streamResponse(ctx, w, resp)
}

func streamResponse(ctx context.Context, w http.ResponseWriter, resp *http.Response) {
	rc := http.NewResponseController(w)
	if rc.SetWriteDeadline(time.Now().Add(2*time.Second)) != nil {
		return
	}
	w.WriteHeader(resp.StatusCode)
	flush := strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream")
	if flush && rc.Flush() != nil {
		return
	}
	buf := make([]byte, 16<<10)
	for {
		n, err := resp.Body.Read(buf)
		if ctx.Err() != nil {
			return
		}
		if n > 0 {
			if rc.SetWriteDeadline(time.Now().Add(2*time.Second)) != nil {
				return
			}
			if _, e := w.Write(buf[:n]); e != nil {
				return
			}
			if flush && rc.Flush() != nil {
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

// Browser proxy uses a fixed virtual host on each side and an explicit positive
// header list. In particular no caller attestation reaches the gateway.
func (c *Companion) contributorProxy() *httputil.ReverseProxy {
	return &httputil.ReverseProxy{Transport: c.transport, FlushInterval: -1, ErrorLog: quietLog(),
		Rewrite: func(p *httputil.ProxyRequest) {
			p.SetURL(&url.URL{Scheme: "http", Host: upstreamHost})
			p.Out.Host = upstreamHost
			p.Out.Header = make(http.Header)
			copyHeaders(p.Out.Header, p.In.Header, requestHeaders)
			c.mu.RLock()
			session := c.session
			c.mu.RUnlock()
			p.Out.Header.Set(sessionHeader, session)
		},
		ModifyResponse: func(resp *http.Response) error {
			if !validContributorResponse(resp, resp.Request.URL.RequestURI()) {
				return errContributor
			}
			h := make(http.Header)
			copyHeaders(h, resp.Header, responseHeaders)
			resp.Header = h
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) { ingressProblem(w, 502, "tunnel_unavailable") },
	}
}
