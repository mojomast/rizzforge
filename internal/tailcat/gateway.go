// Package tailcat implements the F1 fixture and gated T02 local ingress.
package tailcat

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"runtime"
	"sync"
	"time"

	tc "github.com/tailscale/tailcat"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
)

const (
	Port          = 8080
	Enroll        = "enroll"
	Work          = "work"
	challengePath = "/f1/challenge"
	activatePath  = "/f1/activate"
	upstreamHost  = "rizzforge.invalid"
	sessionHeader = "X-Rizzforge-F1-Session"
)

type GatewayConfig struct {
	Mode         string
	Workspace    string
	Identity     Identity
	Region       *tailcfg.DERPRegion
	EnrollPeers  []key.NodePublic
	WorkPeers    []Device
	LocalIngress *LocalIngressConfig
	Contributor  *ContributorGatewayConfig
}

type Device struct {
	Node        key.NodePublic
	Application ed25519.PublicKey
}

type challenge struct {
	Nonce     []byte
	Workspace string
	Peer      key.NodePublic
	Gateway   key.NodePublic
}

func (p challenge) transcript() []byte {
	b, _ := json.Marshal(p)
	return append([]byte("rizzforge:f1:workspace-activation:v1\x00"), b...)
}

type deviceState struct {
	app            ed25519.PublicKey
	kind, project  string
	active, denied bool
	session        [sha256.Size]byte
	proofs         map[[sha256.Size]byte]time.Time
	pending        challenge
	expires        time.Time
	conns          map[*tracked]struct{}
}

type Gateway struct {
	cfg       GatewayConfig
	server    *tc.Server
	address   tc.Addr
	http      *http.Server
	listener  net.Listener
	hop       *http.Transport
	mu        sync.Mutex
	stopMu    sync.Mutex // serializes upstream disconnect with shutdown
	peers     map[key.NodePublic]*deviceState
	closed    bool
	stopWatch context.CancelFunc
	lookups   chan struct{}
}

func silent(string, ...any) {}

func quietLog() *log.Logger { return log.New(io.Discard, "", 0) }

func StartGateway(ctx context.Context, c GatewayConfig) (*Gateway, error) {
	if (c.Mode != Enroll && c.Mode != Work) || c.Workspace == "" || c.Identity.Node.IsZero() || c.Identity.PSK.IsZero() ||
		(c.Region == nil && c.Contributor == nil) || (c.Region != nil && len(c.Region.Nodes) == 0) {
		return nil, errors.New("invalid gateway configuration")
	}
	g := &Gateway{cfg: c, peers: make(map[key.NodePublic]*deviceState)}
	if c.Contributor != nil {
		if runtime.GOOS != "linux" || c.LocalIngress != nil || c.Contributor.HostedRegionID < 0 ||
			(c.Region != nil && (!localRegion(c.Region) || c.Contributor.HostedRegionID != 0)) ||
			!bindingID.MatchString(c.Workspace) || !browserOrigin(c.Contributor.Origin) || len(c.WorkPeers) != 0 || len(c.EnrollPeers) > 32 {
			return nil, errors.New("invalid contributor gateway configuration")
		}
		var err error
		g.hop, err = privateHop(c.Contributor.Hop)
		if err != nil {
			return nil, err
		}
		g.lookups = make(chan struct{}, 8)
	}
	if c.LocalIngress != nil {
		if !localRegion(c.Region) || !bindingID.MatchString(c.Workspace) {
			return nil, errors.New("local ingress requires a Linux loopback relay")
		}
		var err error
		g.hop, err = privateHop(*c.LocalIngress)
		if err != nil {
			return nil, err
		}
	}
	add := func(k key.NodePublic, app ed25519.PublicKey) bool {
		if k.IsZero() || g.peers[k] != nil {
			return false
		}
		g.peers[k] = &deviceState{app: app, conns: make(map[*tracked]struct{})}
		return true
	}
	for _, k := range c.EnrollPeers {
		if c.Mode != Enroll || !add(k, nil) {
			return nil, errors.New("invalid enrollment peer")
		}
	}
	for _, d := range c.WorkPeers {
		if c.Mode != Work || len(d.Application) != ed25519.PublicKeySize || !add(d.Node, append(ed25519.PublicKey(nil), d.Application...)) {
			return nil, errors.New("invalid workspace peer")
		}
	}
	region := c.Region
	hosted := region == nil
	if hosted {
		var err error
		region, err = resolveHostedRegion(ctx, c.Contributor.HostedRegionID)
		if err != nil {
			return nil, err
		}
	}
	g.server = &tc.Server{Key: c.Identity.Node, PresharedKey: c.Identity.PSK, Region: region, Logf: silent, AllowClient: g.admits}
	if err := g.server.StartContext(ctx); err != nil {
		return nil, errors.New("gateway start failed")
	}
	g.address = g.server.TailcatAddr()
	if hosted {
		var err error
		g.address, err = hostedAddress(g.address, region.RegionID)
		if err != nil {
			g.server.Close()
			return nil, errors.New("gateway address creation failed")
		}
	}
	l, err := g.server.Listen(ctx, "tcp", ":8080")
	if err != nil {
		g.server.Close()
		return nil, errors.New("gateway listen failed")
	}
	g.listener = l
	g.http = &http.Server{Handler: http.HandlerFunc(g.route), ReadHeaderTimeout: 3 * time.Second, ReadTimeout: 5 * time.Second, IdleTimeout: 10 * time.Second, MaxHeaderBytes: 8 << 10, ErrorLog: quietLog(), ConnContext: func(ctx context.Context, c net.Conn) context.Context {
		return context.WithValue(ctx, peerContext{}, c.(*tracked))
	}}
	go g.http.Serve(&boundListener{Listener: l, g: g})
	if c.Contributor != nil && c.Mode == Work {
		watch, cancel := context.WithCancel(context.Background())
		g.stopWatch = cancel
		go g.watchBindings(watch)
	}
	return g, nil
}

func (g *Gateway) Address() tc.Addr { return g.address }

func (g *Gateway) admits(k key.NodePublic) bool {
	if g.cfg.Contributor != nil && g.cfg.Mode == Work {
		return g.checkBinding(context.Background(), k)
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	s := g.peers[k]
	return !g.closed && s != nil && !s.denied
}

// Revoke denies before canceling requests and closing tracked HTTP connections,
// including hijacked upgrade connections. Give already-sent FINs a short chance
// to traverse the tunnel before removing its route; denial is already effective.
func (g *Gateway) Revoke(k key.NodePublic) {
	g.mu.Lock()
	s := g.peers[k]
	if s == nil || s.denied || g.closed {
		g.mu.Unlock()
		return
	}
	s.denied, s.active, s.pending = true, false, challenge{}
	s.session = [sha256.Size]byte{}
	s.proofs = nil
	conns := make([]*tracked, 0, len(s.conns))
	for c := range s.conns {
		conns = append(conns, c)
	}
	g.mu.Unlock()
	for _, c := range conns {
		c.Close()
	}
	time.AfterFunc(250*time.Millisecond, func() {
		g.stopMu.Lock()
		defer g.stopMu.Unlock()
		g.mu.Lock()
		closed := g.closed
		g.mu.Unlock()
		if !closed {
			g.server.DisconnectClient(k)
		}
	})
}

func (g *Gateway) Close() {
	g.mu.Lock()
	if g.closed {
		g.mu.Unlock()
		return
	}
	g.closed = true
	if g.stopWatch != nil {
		g.stopWatch()
	}
	var conns []*tracked
	for _, s := range g.peers {
		for c := range s.conns {
			conns = append(conns, c)
		}
	}
	g.mu.Unlock()
	for _, c := range conns {
		c.Close()
	}
	g.http.Close()
	if g.hop != nil {
		g.hop.CloseIdleConnections()
	}
	g.stopMu.Lock()
	defer g.stopMu.Unlock()
	g.server.Close()
}

type peerContext struct{}
type tracked struct {
	net.Conn
	g      *Gateway
	peer   key.NodePublic
	done   context.Context
	cancel context.CancelFunc
	once   sync.Once
}

func (c *tracked) Close() error {
	c.once.Do(func() {
		c.cancel()
		c.Conn.Close()
		c.g.mu.Lock()
		delete(c.g.peers[c.peer].conns, c)
		c.g.mu.Unlock()
	})
	return nil
}

type boundListener struct {
	net.Listener
	g *Gateway
}

func (l *boundListener) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		g := l.g
		peer, ok := g.server.PeerKey(c.RemoteAddr())
		if ok && g.cfg.Contributor != nil && g.cfg.Mode == Work {
			ok = g.admits(peer)
		}
		g.mu.Lock()
		s := g.peers[peer]
		if ok && !g.closed && s != nil && !s.denied && len(s.conns) < 16 {
			ctx, cancel := context.WithCancel(context.Background())
			t := &tracked{Conn: c, g: g, peer: peer, done: ctx, cancel: cancel}
			s.conns[t] = struct{}{}
			g.mu.Unlock()
			return t, nil
		}
		g.mu.Unlock()
		c.Close()
	}
}

func exact(r *http.Request) bool {
	return r.URL.RawPath == "" && r.URL.RawQuery == "" && !r.URL.ForceQuery && !r.URL.IsAbs()
}

func publicRoute(mode, path string) bool {
	if mode == Enroll {
		return path == "/f1/discover" || path == "/f1/diagnostics"
	}
	return path == "/f1/whoami" || path == "/f1/events" || path == "/f1/socket"
}

func (g *Gateway) route(w http.ResponseWriter, r *http.Request) {
	if r.Host != upstreamHost || (g.hop == nil && !exact(r)) {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	c, ok := r.Context().Value(peerContext{}).(*tracked)
	if !ok || !g.admits(c.peer) {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	if g.cfg.Mode == Work && r.Method == http.MethodPost && (r.RequestURI == challengePath || r.RequestURI == activatePath) {
		if g.hop != nil && (len(r.Header.Values("Origin")) != 0 || len(r.Header.Values("Sec-Fetch-Site")) != 0 || len(r.Header.Values("Cookie")) != 0 || len(r.Header.Values("Authorization")) != 0) {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		g.activate(w, r, c.peer)
		return
	}
	if g.cfg.Contributor != nil {
		g.serveContributor(w, r, c)
		return
	}
	if g.hop != nil {
		g.serveLive(w, r, c)
		return
	}
	if r.Method != http.MethodGet || r.ContentLength != 0 || !publicRoute(g.cfg.Mode, r.URL.Path) {
		http.NotFound(w, r)
		return
	}
	if g.cfg.Mode == Work {
		_, active := g.activeApplication(r, c.peer)
		if !active {
			w.WriteHeader(http.StatusForbidden)
			return
		}
	}
	ctx, cancel := context.WithCancel(r.Context())
	stop := context.AfterFunc(c.done, cancel)
	defer stop()
	defer cancel()
	serveFixture(w, r.WithContext(ctx), c.peer)
}

func (g *Gateway) activeApplication(r *http.Request, peer key.NodePublic) (ed25519.PublicKey, bool) {
	values := r.Header.Values(sessionHeader)
	if len(values) != 1 || !tokenPattern.MatchString(values[0]) {
		return nil, false
	}
	sum := sha256.Sum256([]byte(values[0]))
	g.mu.Lock()
	defer g.mu.Unlock()
	s := g.peers[peer]
	if s != nil && s.active && !s.denied && !g.closed {
		if g.cfg.Contributor != nil {
			if time.Now().Before(s.proofs[sum]) {
				return s.app, true
			}
		} else if subtle.ConstantTimeCompare(sum[:], s.session[:]) == 1 {
			return s.app, true
		}
	}
	return nil, false
}

func (g *Gateway) activate(w http.ResponseWriter, r *http.Request, k key.NodePublic) {
	var sig []byte
	if r.URL.Path == activatePath {
		r.Body = http.MaxBytesReader(w, r.Body, 1024)
		d := json.NewDecoder(r.Body)
		if d.Decode(&sig) != nil || d.Decode(new(any)) != io.EOF || len(sig) != ed25519.SignatureSize {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
	} else if r.ContentLength != 0 {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	g.mu.Lock()
	s := g.peers[k]
	if s == nil || s.denied || g.closed {
		g.mu.Unlock()
		w.WriteHeader(http.StatusForbidden)
		return
	}
	if r.URL.Path == challengePath {
		p := challenge{Nonce: make([]byte, 32), Workspace: g.cfg.Workspace, Peer: k, Gateway: g.cfg.Identity.Node.Public()}
		rand.Read(p.Nonce)
		s.pending, s.expires = p, time.Now().Add(30*time.Second)
		g.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(p)
		return
	}
	p := s.pending
	s.pending = challenge{}
	ok := len(p.Nonce) != 0 && time.Now().Before(s.expires) && ed25519.Verify(s.app, p.transcript(), sig)
	var token string
	if ok {
		var secret [32]byte
		rand.Read(secret[:])
		token = base64.RawURLEncoding.EncodeToString(secret[:])
		digest := sha256.Sum256([]byte(token))
		if g.cfg.Contributor == nil {
			s.session = digest
		} else {
			if s.proofs == nil {
				s.proofs = make(map[[sha256.Size]byte]time.Time)
			}
			var oldest [sha256.Size]byte
			var expiry time.Time
			for k, end := range s.proofs {
				if !time.Now().Before(end) {
					delete(s.proofs, k)
				} else if expiry.IsZero() || end.Before(expiry) {
					oldest, expiry = k, end
				}
			}
			if len(s.proofs) >= 8 {
				delete(s.proofs, oldest)
			}
			s.proofs[digest] = time.Now().Add(8 * time.Hour)
		}
		s.active = true
	}
	g.mu.Unlock()
	if !ok {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(token)
}
