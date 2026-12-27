package backend

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRemoteCredentialNamespace(t *testing.T) {
	for _, tc := range []struct {
		profile          string
		dev              bool
		service, account string
	}{
		{"com.ttjl.work", false, "", "work.remote.key.v1"},
		{"com.ttjl.work", true, "", "work.remote.key.v1"},
		{"com.ttjl.chat", false, "com.ttjl.chat", "chat.remote.key.v1"},
		{"com.ttjl.chat", true, "com.ttjl.chat.dev", "chat.remote.key.v1"},
	} {
		path := remoteSettingsPath(filepath.Join(t.TempDir(), tc.profile, "projects.json"), tc.dev)
		if service, account := remoteCredential(path, tc.dev); service != tc.service || account != tc.account {
			t.Fatalf("unexpected namespace %q/%q for %s", service, account, path)
		}
	}
}

func TestRemoteHostSetup(t *testing.T) {
	dir := t.TempDir()
	projects := filepath.Join(dir, "projects.json")
	path := remoteSettingsPath(projects, false)
	if path != filepath.Join(dir, "remote.v1") || remoteSettingsPath(projects, true) == path || remoteSettingsPath("", true) != "" {
		t.Fatal("development and release keychain identities must have different paths")
	}
	if InitializeRelayHost(nil, nil) == nil {
		t.Fatal("missing arguments")
	}
	if err := initializeRelayHost(path, "", "", strings.NewReader(strings.Repeat("a", 515))); err == nil {
		t.Fatal("accepted oversized input")
	}
	block, _ := aes.NewCipher(make([]byte, 32))
	aead, _ := cipher.NewGCMWithRandomNonce(block)
	store := &remoteStore{path: path, aead: aead, createOnly: true}
	plain := []byte("test host configuration")
	if err := store.Save(plain); err != nil {
		t.Fatal(err)
	}
	if err := store.Save([]byte("other")); !errors.Is(err, os.ErrExist) {
		t.Fatalf("concurrent initialization must fail, got %v", err)
	}
	if err := initializeRelayHost(path, "", "", nil); err == nil {
		t.Fatal("existing config must be rejected before reading from stdin")
	}
	sealed, err := os.ReadFile(path)
	if err != nil || bytes.Contains(sealed, plain) {
		t.Fatal("missing or unprotected settings")
	}
	opened, err := aead.Open(nil, nil, sealed, []byte(remoteKey))
	if err != nil || !bytes.Equal(opened, plain) {
		t.Fatal("could not recover original configuration")
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 1 {
		t.Fatal("temporary settings were left on disk")
	}
}
