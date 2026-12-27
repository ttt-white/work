package appinfo

import (
	"os"
	"path/filepath"
	"testing"
)

func TestProfileSelection(t *testing.T) {
	home := t.TempDir()
	for _, key := range []string{"HOME", "XDG_CONFIG_HOME", "AppData"} {
		t.Setenv(key, home)
	}
	base, err := os.UserConfigDir()
	if err != nil {
		t.Fatal(err)
	}
	check := func(want string) {
		t.Helper()
		if dir, err := ConfigDir(); err != nil || dir != filepath.Join(base, want) {
			t.Fatalf("expected %s profile, got %q (%v)", want, dir, err)
		}
	}
	check("com.ttjl.work")
	for _, profile := range []string{"com.ttjl.chat", "com.ttjl.work"} {
		if err := os.MkdirAll(filepath.Join(base, profile), 0700); err != nil {
			t.Fatal(err)
		}
		check(profile)
	}
}
