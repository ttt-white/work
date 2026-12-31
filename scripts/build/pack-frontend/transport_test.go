package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"
	"ttjl/work/internal/frontend"
)

func TestInstallerRoundTrip(t *testing.T) {
	dist := fstest.MapFS{
		".vite/manifest.json": {Data: []byte("{\"index.html\":{\"file\":\"app.js\"}}")},
		"index.html":          {Data: []byte("<!doctype html>")},
		"app.js":              {Data: []byte("main()")},
		"editor.worker.js":    {Data: bytes.Repeat([]byte("function run(){}\n"), 70000)},
		"font.woff2":          {Data: []byte("woff2")},
		"empty.txt":           {},
	}
	for _, compressEntry := range []bool{false, true} {
		var b bytes.Buffer
		if err := packWithEntryCompression(dist, &b, compressEntry); err != nil {
			t.Fatal(err)
		}
		checkTransport(t, b.Bytes())
	}
}

func TestProductionInstallerRoundTrip(t *testing.T) {
	if os.Getenv("WORK_TEST_PACKAGED") == "" {
		t.Skip("requires a production frontend.zip")
	}
	data, err := os.ReadFile("../../../build/frontend.zip")
	if err != nil {
		t.Fatal(err)
	}
	checkTransport(t, data)
}

func checkTransport(t *testing.T, data []byte) {
	t.Helper()
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	var raw bytes.Buffer
	if err = frontend.WriteTransport(&raw, z); err != nil {
		t.Fatal(err)
	}
	digest := func(input []byte) string { return fmt.Sprintf("%x", sha256.Sum256(input)) }
	dir := t.TempDir()
	path := filepath.Join(dir, "frontend.zip")
	if err = os.WriteFile(path, raw.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	if err = frontend.Prepare(dir, "invalid", digest(data)); err == nil {
		t.Fatal("accepted unverified transport")
	}
	if err = frontend.Prepare(dir, digest(raw.Bytes()), "invalid"); err == nil {
		t.Fatal("replaced with unexpected output")
	}
	unchanged, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(unchanged, raw.Bytes()) {
		t.Fatal("modified original on error", err)
	}
	for range 2 {
		if err = frontend.Prepare(dir, digest(raw.Bytes()), digest(data)); err != nil {
			t.Fatal(err)
		}
	}
	got, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(got, data) {
		t.Fatal("inconsistent output", err)
	}
}
