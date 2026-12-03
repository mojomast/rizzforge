package tailcat

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

var errContributor = errors.New("contributor request unavailable")
var fingerprintPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)

type JoinInput struct{ InviteID, InviteProof, Fingerprint string }
type JoinAttempt struct{ AttemptID, Challenge, ExpiresAt, DeviceFingerprint string }
type JoinedDevice struct{ DeviceID, ActorID, ProjectID, ActorType string }

func randomToken() string {
	var b [32]byte
	rand.Read(b[:])
	return base64.RawURLEncoding.EncodeToString(b[:])
}

func (c *Companion) contributorCall(ctx context.Context, method, target string, payload any) (*http.Response, error) {
	if c.cfg.Contributor == "" || !contributorRoute(c.cfg.Mode, c.cfg.Contributor, method, target, "", true) {
		return nil, errContributor
	}
	var body io.Reader
	if payload != nil {
		b, err := json.Marshal(payload)
		if err != nil {
			return nil, errContributor
		}
		body = bytes.NewReader(b)
	}
	r, err := http.NewRequestWithContext(ctx, method, "http://"+upstreamHost+target, body)
	if err != nil {
		return nil, errContributor
	}
	if payload != nil {
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Idempotency-Key", randomToken())
	}
	if c.cfg.Mode == Work {
		c.mu.RLock()
		session := c.session
		c.mu.RUnlock()
		if session == "" {
			return nil, errContributor
		}
		r.Header.Set(sessionHeader, session)
	}
	resp, err := c.transport.RoundTrip(r)
	if err != nil {
		return nil, errContributor
	}
	if !validContributorResponse(resp, target) {
		resp.Body.Close()
		return nil, errContributor
	}
	return resp, nil
}

type ContributorStatus int

func (s ContributorStatus) Error() string {
	return "contributor request denied (HTTP " + http.StatusText(int(s)) + ")"
}
func decodeContributor(resp *http.Response, status int, out any) error {
	defer resp.Body.Close()
	if resp.StatusCode != status {
		return ContributorStatus(resp.StatusCode)
	}
	if resp.Header.Get("Content-Type") == "" || !strings.HasPrefix(resp.Header.Get("Content-Type"), "application/json") {
		return errContributor
	}
	d := json.NewDecoder(io.LimitReader(resp.Body, 8192))
	d.DisallowUnknownFields()
	if d.Decode(out) != nil || d.Decode(new(any)) != io.EOF {
		return errContributor
	}
	return nil
}

func (c *Companion) BeginJoin(ctx context.Context, in JoinInput) (JoinAttempt, error) {
	var out JoinAttempt
	if c.cfg.Mode != Enroll || !bindingID.MatchString(in.InviteID) || !tokenPattern.MatchString(in.InviteProof) || !fingerprintPattern.MatchString(in.Fingerprint) {
		return out, errContributor
	}
	resp, err := c.contributorCall(ctx, "GET", "/enroll/v1/protocol", nil)
	if err != nil {
		return out, err
	}
	var p struct {
		Versions            []string
		InstanceFingerprint string
	}
	if err = decodeContributor(resp, 200, &p); err != nil {
		return out, err
	}
	if len(p.Versions) != 1 || p.Versions[0] != "1" || p.InstanceFingerprint != in.Fingerprint {
		return out, errors.New("workspace fingerprint mismatch")
	}
	der, _ := x509.MarshalPKIXPublicKey(c.cfg.Identity.AppPublic())
	resp, err = c.contributorCall(ctx, "POST", "/enroll/v1/attempts", map[string]string{"inviteId": in.InviteID, "inviteProof": in.InviteProof, "applicationPublicKey": base64.RawURLEncoding.EncodeToString(der)})
	if err != nil {
		return out, err
	}
	if err = decodeContributor(resp, 201, &out); err != nil {
		return out, err
	}
	if !c.validAttempt(out, in.Fingerprint, in.InviteID) {
		return JoinAttempt{}, errContributor
	}
	fingerprint := sha256.Sum256(der)
	out.DeviceFingerprint = hex.EncodeToString(fingerprint[:])
	return out, nil
}

func (c *Companion) validAttempt(at JoinAttempt, instance, invite string) bool {
	var parts []string
	der, _ := x509.MarshalPKIXPublicKey(c.cfg.Identity.AppPublic())
	end, err := time.Parse(time.RFC3339, at.ExpiresAt)
	if err != nil || !time.Now().Before(end) || time.Until(end) > 601*time.Second || !bindingID.MatchString(at.AttemptID) || json.Unmarshal([]byte(at.Challenge), &parts) != nil || len(parts) != 12 {
		return false
	}
	return parts[0] == "rizzforge-tailcat-enrollment-v1" && fingerprintPattern.MatchString(parts[1]) && (instance == "" || parts[1] == instance) && parts[2] == c.cfg.Workspace && bindingID.MatchString(parts[3]) && bindingID.MatchString(parts[4]) && (invite == "" || parts[4] == invite) && parts[5] == at.AttemptID && parts[8] == c.cfg.Contributor+"_device" && parts[9] == c.cfg.Identity.Node.Public().String() && parts[10] == base64.RawURLEncoding.EncodeToString(der) && tokenPattern.MatchString(parts[11])
}

func (c *Companion) CompleteJoin(ctx context.Context, attempt JoinAttempt, receipt string) (JoinedDevice, error) {
	var out JoinedDevice
	if c.cfg.Mode != Enroll || !tokenPattern.MatchString(receipt) || !c.validAttempt(attempt, "", "") {
		return out, errContributor
	}
	sig := ed25519.Sign(ed25519.NewKeyFromSeed(c.cfg.Identity.AppSeed), []byte(attempt.Challenge))
	resp, err := c.contributorCall(ctx, "POST", "/enroll/v1/attempts/"+attempt.AttemptID+"/confirm", map[string]string{"possessionProof": base64.RawURLEncoding.EncodeToString(sig), "authorizationReceipt": receipt})
	if err != nil {
		return out, err
	}
	if err = decodeContributor(resp, 201, &out); err != nil {
		return out, err
	}
	var parts []string
	_ = json.Unmarshal([]byte(attempt.Challenge), &parts)
	if !bindingID.MatchString(out.DeviceID) || !bindingID.MatchString(out.ActorID) || out.ActorType != c.cfg.Contributor || out.ProjectID != parts[3] {
		return JoinedDevice{}, errContributor
	}
	return out, nil
}

type AgentCredential struct{ AccessToken, TokenType, ExpiresAt string }

func (c *Companion) ContributorAgentCredential(ctx context.Context) (AgentCredential, error) {
	var out AgentCredential
	if c.cfg.Mode != Work || c.cfg.Contributor != "agent" {
		return out, errContributor
	}
	resp, err := c.contributorCall(ctx, "POST", "/_net/credential", struct{}{})
	if err != nil {
		return out, err
	}
	if err = decodeContributor(resp, 200, &out); err != nil {
		return out, err
	}
	if !tokenPattern.MatchString(out.AccessToken) || out.TokenType != "Bearer" {
		return AgentCredential{}, errContributor
	}
	return out, nil
}

const pairPath = "/_rizzforge/pair"
const pairPage = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Pair with your workspace</title><h1>Pair with your workspace</h1><p>Use a separate browser profile for each workspace. Paste the one-time code from your companion’s protected pairing file.</p><form method="post" action="/_rizzforge/pair"><label>Pairing code <input type="password" name="code" autocomplete="off" required></label><button>Open workspace</button></form></html>`

// ListenContributor serves only a single loopback origin. A human receives a
// pairing code via a protected file, never URL or stdout. An agent listener has
// no pairing page and never injects a bearer; callers supply their own.
func (c *Companion) ListenContributor(origin, pairOutput string) (string, error) {
	if !browserOrigin(origin) || c.cfg.Mode != Work || c.cfg.Contributor == "" || c.listener != nil {
		return "", errContributor
	}
	human := c.cfg.Contributor == "human"
	if human != (pairOutput != "") {
		return "", errContributor
	}
	host := strings.TrimPrefix(origin, "http://")
	l, err := net.Listen("tcp4", host)
	if err != nil {
		return "", errors.New("loopback listen failed")
	}
	code := ""
	var mu sync.Mutex
	deadline := time.Now().Add(5 * time.Minute)
	if human {
		code = randomToken()
		if err = WritePrivate(pairOutput, struct{ Code string }{code}); err != nil {
			l.Close()
			return "", err
		}
	}
	proxy := c.contributorProxy()
	c.listener = l
	c.server = &http.Server{ReadHeaderTimeout: 3 * time.Second, ReadTimeout: 5 * time.Second, IdleTimeout: 10 * time.Second, MaxHeaderBytes: 8192, ErrorLog: quietLog(), Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.Host != host {
			w.WriteHeader(403)
			return
		}
		if human && r.RequestURI == pairPath {
			w.Header().Set("Content-Security-Policy", "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
			w.Header().Set("Referrer-Policy", "no-referrer")
			o := r.Header.Values("Origin")
			f := r.Header.Values("Sec-Fetch-Site")
			if (len(f) > 0 && (len(f) != 1 || f[0] != "none" && f[0] != "same-origin")) || len(o) > 1 || (len(o) == 1 && o[0] != origin) {
				w.WriteHeader(403)
				return
			}
			if r.Method == "GET" && r.ContentLength == 0 {
				w.Header().Set("Content-Type", "text/html; charset=utf-8")
				io.WriteString(w, pairPage)
				return
			}
			if r.Method != "POST" || len(o) != 1 || r.Header.Get("Content-Type") != "application/x-www-form-urlencoded" || r.ContentLength < 1 || r.ContentLength > 128 {
				w.WriteHeader(403)
				return
			}
			r.Body = http.MaxBytesReader(w, r.Body, 128)
			if r.ParseForm() != nil || len(r.PostForm) != 1 || len(r.PostForm["code"]) != 1 {
				w.WriteHeader(400)
				return
			}
			mu.Lock()
			valid := code != "" && time.Now().Before(deadline) && subtle.ConstantTimeCompare([]byte(code), []byte(r.PostForm.Get("code"))) == 1
			if valid {
				code = ""
			}
			mu.Unlock()
			if !valid {
				w.WriteHeader(403)
				return
			}
			resp, err := c.contributorCall(r.Context(), "POST", "/_net/credential", struct{}{})
			if err != nil {
				ingressProblem(w, 502, "pairing_unavailable")
				return
			}
			defer resp.Body.Close()
			cookies := resp.Cookies()
			if resp.StatusCode != 200 || len(cookies) != 1 || !validParticipantCookie(cookies[0]) {
				ingressProblem(w, 403, "pairing_denied")
				return
			}
			http.SetCookie(w, cookies[0])
			w.Header().Set("Location", "/")
			w.WriteHeader(303)
			return
		}
		if !contributorRoute(Work, c.cfg.Contributor, r.Method, r.RequestURI, "", false) || !contributorRequest(r, 256<<10, origin, c.cfg.Contributor) {
			http.NotFound(w, r)
			return
		}
		if !human {
			a := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
			if len(a) != 43 || !tokenPattern.MatchString(a) || !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") {
				w.WriteHeader(401)
				return
			}
		}
		proxy.ServeHTTP(w, r)
	})}
	go c.server.Serve(l)
	if human {
		return origin + pairPath, nil
	}
	return origin, nil
}

func validParticipantCookie(c *http.Cookie) bool {
	return c.Name == "rizzforge_session" && tokenPattern.MatchString(c.Value) && c.HttpOnly && c.SameSite == http.SameSiteStrictMode && c.Domain == "" && c.Path == "/" && c.MaxAge > 0 && !c.Secure
}
