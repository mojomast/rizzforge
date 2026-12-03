package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"unicode/utf8"
)

const inputLimit = 64 << 10

var errPrivate = errors.New("Use an owned mode-0700 directory and owned mode-0600 files without links. Stdin must be a protected pipe.")

func directory(path string) (*os.File, error) {
	fd, err := syscall.Open(path, syscall.O_DIRECTORY|syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
	if err != nil {
		return nil, errPrivate
	}
	var st syscall.Stat_t
	if syscall.Fstat(fd, &st) != nil || st.Uid != uint32(os.Geteuid()) || st.Mode&07777 != 0700 {
		syscall.Close(fd)
		return nil, errPrivate
	}
	return os.NewFile(uintptr(fd), "private directory"), nil
}

func secureRead(dir *os.File, name string) ([]byte, error) {
	fd, err := syscall.Openat(int(dir.Fd()), name, syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK|syscall.O_CLOEXEC, 0)
	if err != nil {
		return nil, errPrivate
	}
	f := os.NewFile(uintptr(fd), "private file")
	defer f.Close()
	var st syscall.Stat_t
	if syscall.Fstat(fd, &st) != nil || st.Mode&syscall.S_IFMT != syscall.S_IFREG || st.Uid != uint32(os.Geteuid()) || st.Nlink != 1 || st.Mode&07777 != 0600 || st.Size > inputLimit {
		return nil, errPrivate
	}
	return bounded(f)
}

func bounded(r io.Reader) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(r, inputLimit+1))
	if err != nil || len(b) > inputLimit || !utf8.Valid(b) {
		clear(b)
		return nil, errors.New("Invalid or oversized protected input.")
	}
	return b, nil
}

func readInput(path string, stdin *os.File) ([]byte, error) {
	if path == "-" {
		var st syscall.Stat_t
		// Linux procfs reports pipe:[inode] for anonymous pipes; named
		// FIFOs report a path, even if unlinked after opening.
		link, err := os.Readlink("/proc/self/fd/" + strconv.Itoa(int(stdin.Fd())))
		if err != nil || !strings.HasPrefix(link, "pipe:[") || syscall.Fstat(int(stdin.Fd()), &st) != nil || st.Mode&syscall.S_IFMT != syscall.S_IFIFO {
			return nil, errPrivate
		}
		return bounded(stdin)
	}
	path = filepath.Clean(path)
	dir, err := directory(filepath.Dir(path))
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	return secureRead(dir, filepath.Base(path))
}

func decode(b []byte, out any) error {
	defer clear(b)
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if d.Decode(out) != nil || d.Decode(new(any)) != io.EOF {
		return errors.New("Invalid protected JSON input.")
	}
	return nil
}

func absent(dir *os.File, name string) bool {
	// Reject existing links as well as already-written output files.
	fd, err := syscall.Openat(int(dir.Fd()), name, syscall.O_NOFOLLOW|syscall.O_NONBLOCK|syscall.O_RDONLY|syscall.O_CLOEXEC, 0)
	if err == nil {
		syscall.Close(fd)
	}
	return err == syscall.ENOENT
}

func writeNew(dir *os.File, name string, data []byte) error {
	fd, err := syscall.Openat(int(dir.Fd()), name, syscall.O_WRONLY|syscall.O_CREAT|syscall.O_EXCL|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0600)
	if err != nil {
		return errPrivate
	}
	f := os.NewFile(uintptr(fd), "private output")
	_, writeErr := f.Write(data)
	syncErr := f.Sync()
	closeErr := f.Close()
	if writeErr != nil || syncErr != nil || closeErr != nil {
		syscall.Unlinkat(int(dir.Fd()), name)
		return errors.New("Could not persist protected output.")
	}
	return nil
}

func writeJSON(dir *os.File, name string, value any) error {
	b, err := json.Marshal(value)
	if err != nil {
		return errors.New("Could not encode protected state.")
	}
	defer clear(b)
	if err := writeNew(dir, name, b); err != nil {
		return err
	}
	if dir.Sync() != nil {
		return errors.New("Could not persist protected output.")
	}
	return nil
}
