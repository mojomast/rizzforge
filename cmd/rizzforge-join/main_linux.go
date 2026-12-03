// rizzforge-join enrolls and runs a participant of the disposable Linux profile.
package main

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/mojomast/rizzforge/internal/tailcat"
	tc "github.com/tailscale/tailcat"
	"tailscale.com/types/key"
)

const usage = `Usage:
  rizzforge-join prepare NEW_STATE_DIR
  rizzforge-join start STATE_DIR INSTANCE_FINGERPRINT TRANSPORT_FILE INVITE_FILE|-
  rizzforge-join confirm STATE_DIR RECEIPT_FILE|-
  rizzforge-join serve STATE_DIR

Use files or a protected anonymous pipe for secrets. No invitation URLs.`

var (
	idPattern     = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$`)
	fingerprint   = regexp.MustCompile(`^[a-f0-9]{64}$`)
	originPattern = regexp.MustCompile(`^http://127\.0\.0\.1:([1-9][0-9]{0,4})$`)
	errTransport  = errors.New("Invalid transport handoff or gateway pin. Ask the operator to verify the protected handoff.")
	errConfirm    = errors.New("Confirmation did not finish. Do not repeat it: ask the owner to check devices, revoke any device created by this attempt, and issue a fresh invitation.")
)

type transport struct {
	Workspace         string         `json:"workspace"`
	Kind              string         `json:"kind"`
	Origin            string         `json:"origin"`
	EnrollmentAddress tc.Addr        `json:"enrollmentAddress"`
	EnrollmentGateway key.NodePublic `json:"enrollmentGateway"`
	WorkAddress       tc.Addr        `json:"workAddress"`
	WorkGateway       key.NodePublic `json:"workGateway"`
}

type invitation struct {
	ID    string `json:"inviteId"`
	Proof string `json:"inviteProof"`
}

type pending struct {
	Transport transport
	Instance  string
	Attempt   tailcat.JoinAttempt
}

type approved struct {
	Transport transport
	Device    tailcat.JoinedDevice
}

func safeOrigin(raw string) bool {
	m := originPattern.FindStringSubmatch(raw)
	if m == nil {
		return false
	}
	port, _ := strconv.Atoi(m[1])
	return port != 80 && port <= 65535
}

func token(s string) bool {
	b, err := base64.RawURLEncoding.Strict().DecodeString(s)
	defer clear(b)
	return err == nil && len(b) == 32 && len(s) == 43
}

func (t transport) validated() bool {
	if !safeOrigin(t.Origin) || !idPattern.MatchString(t.Workspace) || (t.Kind != "agent" && t.Kind != "human") || t.EnrollmentGateway.IsZero() || t.WorkGateway.IsZero() || t.EnrollmentGateway == t.WorkGateway {
		return false
	}
	e, eErr := tc.ParseAddr(t.EnrollmentAddress)
	w, wErr := tc.ParseAddr(t.WorkAddress)
	return eErr == nil && wErr == nil && e.ServerPublic.NodePublic == t.EnrollmentGateway && w.ServerPublic.NodePublic == t.WorkGateway &&
		!e.PresharedKey.IsZero() && !w.PresharedKey.IsZero() && !e.PresharedKey.Equal(w.PresharedKey)
}

func (t transport) companion(id tailcat.Identity, mode string) (*tailcat.Companion, error) {
	cfg := tailcat.CompanionConfig{Mode: mode, Workspace: t.Workspace, Identity: id, Contributor: t.Kind}
	if mode == tailcat.Enroll {
		cfg.Address, cfg.Gateway = t.EnrollmentAddress, t.EnrollmentGateway
	} else {
		cfg.Address, cfg.Gateway = t.WorkAddress, t.WorkGateway
	}
	c, err := tailcat.NewCompanion(cfg)
	if err != nil {
		return nil, errTransport
	}
	return c, nil
}

func load(dir *os.File, name string, out any) error {
	b, err := secureRead(dir, name)
	if err != nil {
		return err
	}
	return decode(b, out)
}

func prepare(path string) error {
	if os.Mkdir(path, 0700) != nil {
		return errors.New("Cannot create a new private state directory.")
	}
	dir, err := directory(path)
	if err != nil {
		return err
	}
	defer dir.Close()
	id := tailcat.NewIdentity(false)
	if err := writeJSON(dir, "identity.json", id); err != nil {
		return err
	}
	der, err := x509.MarshalPKIXPublicKey(id.AppPublic())
	if err != nil {
		return errors.New("Could not derive a device fingerprint.")
	}
	fmt.Printf("Enrollment node (public): %s\nDevice fingerprint: %x\n", id.Node.Public(), sha256.Sum256(der))
	return nil
}

func start(ctx context.Context, dir *os.File, id tailcat.Identity, fp, contact, invite string) error {
	if !fingerprint.MatchString(fp) {
		return errors.New("Supply the exact 64-character lowercase instance fingerprint verified separately with the owner.")
	}
	if !absent(dir, "pending.json") || !absent(dir, "approved.json") || !absent(dir, "confirmation-sent") {
		return errors.New("This state already has an enrollment. Use a fresh state directory for a new identity.")
	}
	raw, err := readInput(contact, os.Stdin)
	if err != nil {
		return err
	}
	var t transport
	if decode(raw, &t) != nil || !t.validated() {
		return errTransport
	}
	// Validate the working companion's local-only transport parameters too,
	// without dialing it before owner approval.
	w, err := t.companion(id, tailcat.Work)
	if err != nil {
		return err
	}
	w.Close()
	c, err := t.companion(id, tailcat.Enroll)
	if err != nil {
		return err
	}
	defer c.Close()
	raw, err = readInput(invite, os.Stdin)
	if err != nil {
		return err
	}
	var in invitation
	if decode(raw, &in) != nil || !idPattern.MatchString(in.ID) || !token(in.Proof) {
		return errors.New("Use protected invitation JSON containing inviteId and inviteProof (not a link).")
	}
	call, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	attempt, err := c.BeginJoin(call, tailcat.JoinInput{InviteID: in.ID, InviteProof: in.Proof, Fingerprint: fp})
	if err != nil {
		if err.Error() == "workspace fingerprint mismatch" {
			return errors.New("Workspace fingerprint mismatch. Stop and verify the workspace with the owner.")
		}
		var status tailcat.ContributorStatus
		if errors.As(err, &status) && (int(status) == 401 || int(status) == 410) {
			return errors.New("Invitation unavailable or expired. Ask the owner for a new invitation.")
		}
		return errors.New("Could not start enrollment. Ask the operator to verify your enrollment node and the Tailcat relay.")
	}
	if !fingerprint.MatchString(attempt.DeviceFingerprint) {
		return errors.New("Invalid device fingerprint in enrollment response.")
	}
	if err := writeJSON(dir, "pending.json", pending{t, fp, attempt}); err != nil {
		return err
	}
	fmt.Printf("Waiting for owner approval. Verify this device fingerprint separately with the owner:\n%s\n", attempt.DeviceFingerprint)
	return nil
}

func confirm(ctx context.Context, dir *os.File, id tailcat.Identity, path string) error {
	if !absent(dir, "approved.json") {
		return errors.New("Enrollment already confirmed. Run serve.")
	}
	if !absent(dir, "confirmation-sent") {
		return errConfirm
	}
	var p pending
	if err := load(dir, "pending.json", &p); err != nil {
		return err
	}
	var challenge []string
	expiry, err := time.Parse(time.RFC3339, p.Attempt.ExpiresAt)
	if err != nil || !time.Now().Before(expiry) {
		return errors.New("Approval window expired. Ask the owner for a new invitation.")
	}
	if !p.Transport.validated() || !fingerprint.MatchString(p.Instance) || json.Unmarshal([]byte(p.Attempt.Challenge), &challenge) != nil || len(challenge) != 12 || challenge[1] != p.Instance {
		return errors.New("Protected enrollment state is invalid.")
	}
	c, err := p.Transport.companion(id, tailcat.Enroll)
	if err != nil {
		return err
	}
	defer c.Close()
	raw, err := readInput(path, os.Stdin)
	if err != nil {
		return err
	}
	receipt := strings.TrimSuffix(strings.TrimSuffix(string(raw), "\n"), "\r")
	clear(raw)
	if !token(receipt) {
		return errors.New("Use the separate one-use owner receipt as a single line of text.")
	}
	// Persist a local no-replay marker before issuing the single mutation. It
	// also covers response loss and storage failure after a committed approval.
	if writeNew(dir, "confirmation-sent", nil) != nil || dir.Sync() != nil {
		return errConfirm
	}
	call, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	device, err := c.CompleteJoin(call, p.Attempt, receipt)
	if err != nil {
		return errConfirm
	}
	if writeJSON(dir, "approved.json", approved{p.Transport, device}) != nil {
		return errConfirm
	}
	syscall.Unlinkat(int(dir.Fd()), "pending.json")
	fmt.Println("Enrollment confirmed. Run serve to connect.")
	return nil
}

func serve(ctx context.Context, dir *os.File, id tailcat.Identity) error {
	var a approved
	if err := load(dir, "approved.json", &a); err != nil {
		return err
	}
	if !a.Transport.validated() || a.Device.ActorType != a.Transport.Kind || !idPattern.MatchString(a.Device.ProjectID) {
		return errors.New("Protected approval state is invalid.")
	}
	name := "agent.token"
	if a.Transport.Kind == "human" {
		name = "pairing.json"
	}
	if !absent(dir, name) {
		return errors.New("A protected pairing or token file already exists. Stop the old companion and remove the stale file before restarting.")
	}
	c, err := a.Transport.companion(id, tailcat.Work)
	if err != nil {
		return err
	}
	defer c.Close()
	call, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if c.Activate(call) != nil {
		return errors.New("Cannot connect this device. Ask the operator to check the Tailcat relay and the owner to verify that access is still active.")
	}
	pairPath := ""
	if a.Transport.Kind == "human" {
		pairPath = fmt.Sprintf("/proc/self/fd/%d/%s", dir.Fd(), name)
	}
	local, err := c.ListenContributor(a.Transport.Origin, pairPath)
	if err != nil {
		return errors.New("Could not open the local companion listener. Check whether the port is already in use.")
	}
	if a.Transport.Kind == "agent" {
		cred, err := c.ContributorAgentCredential(call)
		expiry, parseErr := time.Parse(time.RFC3339, cred.ExpiresAt)
		if err != nil || parseErr != nil || !time.Now().Before(expiry) || !token(cred.AccessToken) || cred.TokenType != "Bearer" {
			return errors.New("Could not obtain an agent credential. Verify the owner approved an agent device.")
		}
		b := []byte(cred.AccessToken + "\n")
		err = writeNew(dir, name, b)
		clear(b)
		if err != nil {
			return err
		}
		fmt.Printf("Agent API ready at %s (this machine only), project %s. Use the protected agent.token file.\n", a.Transport.Origin, a.Device.ProjectID)
	} else {
		if local != a.Transport.Origin+"/_rizzforge/pair" {
			return errors.New("Unexpected local pairing origin.")
		}
		fmt.Printf("Open workspace in a dedicated browser profile: %s\nUse the code in the protected pairing.json file.\n", local)
	}
	defer syscall.Unlinkat(int(dir.Fd()), name)
	<-ctx.Done()
	return nil
}

func run(ctx context.Context, args []string) error {
	if len(args) == 1 && args[0] == "--help" {
		fmt.Println(usage)
		return nil
	}
	if len(args) < 2 {
		return errors.New(usage)
	}
	limits := map[string]int{"prepare": 2, "start": 5, "confirm": 3, "serve": 2}
	if limits[args[0]] != len(args) || (args[0] == "start" && args[3] == "-") {
		return errors.New(usage)
	}
	if args[0] == "prepare" {
		return prepare(args[1])
	}
	dir, err := directory(args[1])
	if err != nil {
		return err
	}
	defer dir.Close()
	if syscall.Flock(int(dir.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		return errors.New("Another companion command is using this state directory.")
	}
	var id tailcat.Identity
	if load(dir, "identity.json", &id) != nil || id.Node.IsZero() || len(id.AppSeed) != ed25519.SeedSize || !id.PSK.IsZero() {
		return errors.New("Cannot read the protected companion identity.")
	}
	defer clear(id.AppSeed)
	switch args[0] {
	case "start":
		return start(ctx, dir, id, args[2], args[3], args[4])
	case "confirm":
		return confirm(ctx, dir, id, args[2])
	default:
		return serve(ctx, dir, id)
	}
}

func main() {
	// Disable core dumps containing transient protected inputs.
	if syscall.Setrlimit(syscall.RLIMIT_CORE, &syscall.Rlimit{}) != nil {
		fmt.Fprintln(os.Stderr, "Could not disable process core dumps.")
		os.Exit(1)
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := run(ctx, os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
