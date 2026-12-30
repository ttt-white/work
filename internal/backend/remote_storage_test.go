package backend

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"ttjl/work/internal/remote"
)

func TestRemoteLocalCredentialsSurviveRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "profile", "remote.v2.json")
	first, err := remote.New(&remoteStore{path: path}, nil)
	if err != nil {
		t.Fatal(err)
	}
	before := first.Status()
	settings := before.Settings
	settings.Name = "Saved local device"
	if err := first.Configure(settings, ""); err != nil {
		t.Fatal(err)
	}
	first.Close()
	second, err := remote.New(&remoteStore{path: path}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	after := second.Status()
	if after.Self.ID != before.Self.ID || after.Settings.Name != settings.Name || after.Settings.Enabled {
		t.Fatal("restart lost the local identity or settings")
	}
	if runtime.GOOS != "windows" {
		for file, mode := range map[string]os.FileMode{path: 0600, filepath.Dir(path): 0700} {
			info, err := os.Stat(file)
			if err != nil || info.Mode().Perm() != mode {
				t.Fatalf("unexpected permissions for %s: %v, %v", file, info, err)
			}
		}
	}
}

func TestRemoteLocalCredentialsDoNotOverwriteNewIdentity(t *testing.T) {
	path := filepath.Join(t.TempDir(), "remote.v2.json")
	first, second := &remoteStore{path: path}, &remoteStore{path: path}
	for _, store := range []*remoteStore{first, second} {
		if raw, err := store.Load(); err != nil || raw != nil {
			t.Fatalf("expected first use, got %q, %v", raw, err)
		}
	}
	winner := []byte(`{"identity":"first"}`)
	if err := first.Save(winner); err != nil {
		t.Fatal(err)
	}
	if err := second.Save([]byte(`{"identity":"second"}`)); !errors.Is(err, os.ErrExist) {
		t.Fatalf("concurrent initialization overwrote identity: %v", err)
	}
	if raw, err := second.Load(); err != nil || !bytes.Equal(raw, winner) {
		t.Fatalf("original identity changed: %q, %v", raw, err)
	}
}

func TestRemoteLocalCredentialsRejectCorruptionAndSymlinks(t *testing.T) {
	path := filepath.Join(t.TempDir(), "remote.v2.json")
	for _, raw := range []string{"", "not json", `{"Seed":"invalid"}`} {
		if err := os.WriteFile(path, []byte(raw), 0600); err != nil {
			t.Fatal(err)
		}
		if node, err := remote.New(&remoteStore{path: path}, nil); err == nil {
			node.Close()
			t.Fatal("corruption must not regenerate identity")
		}
		if saved, _ := os.ReadFile(path); string(saved) != raw {
			t.Fatal("corrupt config was replaced")
		}
	}
	if runtime.GOOS != "windows" {
		link := path + ".link"
		if err := os.Symlink(path, link); err != nil {
			t.Fatal(err)
		}
		if _, err := (&remoteStore{path: link}).Load(); err == nil {
			t.Fatal("followed a credential symlink")
		}
	}
	if _, err := (&remoteStore{}).Load(); err == nil {
		t.Fatal("missing profile must fail")
	}
}

func TestRemoteUpgradeLeavesKeychainConfigurationUntouched(t *testing.T) {
	for _, dev := range []bool{false, true} {
		dir := t.TempDir()
		old := "remote.v1"
		if dev {
			old = "remote.dev.v1"
		}
		legacy := filepath.Join(dir, old)
		sealed := []byte("old keychain-encrypted configuration")
		if err := os.WriteFile(legacy, sealed, 0600); err != nil {
			t.Fatal(err)
		}
		service := &RemoteService{path: remoteSettingsPath(filepath.Join(dir, "projects.json"), dev)}
		status, err := service.Status(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		service.shutdown()
		if status.Settings.Enabled || !strings.Contains(status.Warning, "重新配对") || len(status.Hosts) != 0 || len(status.Authorized) != 0 {
			t.Fatalf("unsafe or unexplained upgrade: %+v", status)
		}
		if saved, _ := os.ReadFile(legacy); !bytes.Equal(saved, sealed) {
			t.Fatal("old keychain configuration was modified")
		}
	}
}
