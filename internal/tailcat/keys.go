package tailcat

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"os"
	"runtime"

	tc "github.com/tailscale/tailcat"
	"tailscale.com/types/key"
)

type Identity struct {
	Node    key.NodePrivate
	AppSeed []byte
	PSK     tc.PresharedKey
}

func NewIdentity(gateway bool) Identity {
	k := Identity{Node: key.NewNode()}
	if gateway {
		k.PSK = tc.NewPresharedKey()
	} else {
		k.AppSeed = make([]byte, ed25519.SeedSize)
		rand.Read(k.AppSeed)
	}
	return k
}

func (k Identity) AppPublic() ed25519.PublicKey {
	return ed25519.NewKeyFromSeed(k.AppSeed).Public().(ed25519.PublicKey)
}

// WritePrivate creates a new file, never overwriting an existing identity or
// following a final symlink. Use an operator-controlled directory.
func WritePrivate(path string, v any) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return errors.New("cannot create private file")
	}
	err = json.NewEncoder(f).Encode(v)
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		return errors.New("cannot persist private file")
	}
	return nil
}

func ReadPrivate(path string, v any) error {
	bad := errors.New("cannot read private file")
	st, err := os.Lstat(path)
	if err != nil || !st.Mode().IsRegular() {
		return bad
	}
	f, err := os.Open(path)
	if err != nil {
		return bad
	}
	defer f.Close()
	actual, err := f.Stat()
	if err != nil || !os.SameFile(st, actual) || actual.Size() > 1<<20 ||
		(runtime.GOOS != "windows" && actual.Mode().Perm()&0077 != 0) {
		return bad
	}
	d := json.NewDecoder(io.LimitReader(f, 1<<20))
	d.DisallowUnknownFields()
	if err := d.Decode(v); err != nil || d.Decode(new(any)) != io.EOF {
		return bad
	}
	return nil
}
