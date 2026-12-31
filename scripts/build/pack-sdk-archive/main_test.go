package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestArchiveReceiptAndCheck(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "packages/plugin-sdk"), 0755); err != nil {
		t.Fatal(err)
	}
	t.Chdir(root)
	if err := build(false); err != nil {
		t.Fatal(err)
	}
	const archive = "packages/plugin-sdk/sdk_gen.zip"
	want, err := os.ReadFile(archive)
	if err != nil {
		t.Fatal(err)
	}
	if err := build(true); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{archive, "packages/plugin-sdk/sdk_gen.json"} {
		if err := os.WriteFile(path, []byte("stale"), 0644); err != nil {
			t.Fatal(err)
		}
		if err := build(true); err == nil {
			t.Fatal("check accepted stale output", path)
		}
		got, err := os.ReadFile(path)
		if err != nil || string(got) != "stale" {
			t.Fatal("check rewrote stale output", err)
		}
		if err := build(false); err != nil {
			t.Fatal(err)
		}
	}
	again, err := os.ReadFile(archive)
	if err != nil || !bytes.Equal(again, want) {
		t.Fatal("archive generation was not reproducible", err)
	}
}
