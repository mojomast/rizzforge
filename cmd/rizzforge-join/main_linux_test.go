package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func TestLiteralOrigin(t *testing.T) {
	for _, value := range []string{"http://127.0.0.1:1", "http://127.0.0.1:65535"} {
		if !safeOrigin(value) {
			t.Fatal("canonical loopback denied")
		}
	}
	for _, value := range []string{"https://127.0.0.1:5173", "http://127.0.0.1:05173", "http://127.0.0.1:0", "http://127.0.0.1:80", "http://127.0.0.1:65536", "http://127.1:4190", "http://localhost:4190", "http://[::1]:4190", "http://127.0.0.1:4190/", "http://127.0.0.1:4190?a", "http://127.0.0.1:4190#b", "http://127.0.0.1:4190@outside:4190"} {
		if safeOrigin(value) {
			t.Fatalf("accepted unsafe origin %q", value)
		}
	}
}

func TestPrivateHandoff(t *testing.T) {
	path := t.TempDir()
	if err := os.Chmod(path, 0700); err != nil {
		t.Fatal(err)
	}
	f := filepath.Join(path, "source")
	if err := os.WriteFile(f, []byte("synthetic"), 0600); err != nil {
		t.Fatal(err)
	}
	if b, err := readInput(f, nil); err != nil || string(b) != "synthetic" {
		t.Fatal("private input denied")
	}
	if err := os.Chmod(f, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := readInput(f, nil); err == nil {
		t.Fatal("public file accepted")
	}
	if err := os.Chmod(f, 0600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(path, "link")
	if err := os.Symlink(f, link); err != nil {
		t.Fatal(err)
	}
	if _, err := readInput(link, nil); err == nil {
		t.Fatal("symlink accepted")
	}
	if err := os.Link(f, filepath.Join(path, "hard")); err != nil {
		t.Fatal(err)
	}
	if _, err := readInput(f, nil); err == nil {
		t.Fatal("hardlink accepted")
	}
	fifo := filepath.Join(path, "fifo")
	if err := syscall.Mkfifo(fifo, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := readInput(fifo, nil); err == nil {
		t.Fatal("FIFO file accepted")
	}
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	w.WriteString("synthetic")
	w.Close()
	if b, err := readInput("-", r); err != nil || string(b) != "synthetic" {
		t.Fatal("anonymous pipe denied")
	}
	if b, err := bounded(strings.NewReader(strings.Repeat("a", inputLimit+1))); err == nil || b != nil {
		t.Fatal("oversized input accepted")
	}
}

func TestStateExclusive(t *testing.T) {
	state := filepath.Join(t.TempDir(), "device")
	if run(context.Background(), []string{"prepare", state}) != nil {
		t.Fatal("prepare failed")
	}
	if run(context.Background(), []string{"prepare", state}) == nil {
		t.Fatal("overwrote state")
	}
	dir, err := directory(state)
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()
	if err := syscall.Flock(int(dir.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		t.Fatal(err)
	}
	if err := run(context.Background(), []string{"serve", state}); err == nil || !strings.Contains(err.Error(), "Another companion") {
		t.Fatal("concurrent command accepted")
	}
	if err := writeNew(dir, "agent.token", []byte("synthetic")); err != nil {
		t.Fatal(err)
	}
	if err := writeNew(dir, "agent.token", nil); err == nil {
		t.Fatal("overwrote token")
	}
	if b, err := secureRead(dir, "agent.token"); err != nil || string(b) != "synthetic" {
		t.Fatal("output not private or changed")
	}
}
