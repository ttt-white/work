package backend

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRemoteHostSetup(t *testing.T) {
	dir := t.TempDir()
	projects := filepath.Join(dir, "projects.json")
	path := remoteSettingsPath(projects, false)
	if path != filepath.Join(dir, "remote.v2.json") || remoteSettingsPath(projects, true) != filepath.Join(dir, "remote.dev.v2.json") || remoteSettingsPath("", true) != "" {
		t.Fatal("development, release and old keychain identities must have different paths")
	}
	if InitializeRelayHost(nil, nil) == nil {
		t.Fatal("missing arguments")
	}
	if err := initializeRelayHost(path, "", "", strings.NewReader(strings.Repeat("a", 515))); err == nil {
		t.Fatal("accepted oversized input")
	}
	store := &remoteStore{path: path, createOnly: true}
	plain := []byte(`{"host":"test host configuration"}`)
	if err := store.Save(plain); err != nil {
		t.Fatal(err)
	}
	if err := store.Save([]byte(`{"host":"other"}`)); !errors.Is(err, os.ErrExist) {
		t.Fatalf("concurrent initialization must fail, got %v", err)
	}
	if err := initializeRelayHost(path, "", "", nil); err == nil {
		t.Fatal("existing config must be rejected before reading from stdin")
	}
	opened, err := (&remoteStore{path: path}).Load()
	if err != nil || !bytes.Equal(opened, plain) {
		t.Fatal("could not recover original configuration")
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 1 {
		t.Fatal("temporary settings were left on disk")
	}
}
