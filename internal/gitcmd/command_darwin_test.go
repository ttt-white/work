package gitcmd

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestGitLauncher(t *testing.T) {
	original := translated
	t.Cleanup(func() { translated = original })
	t.Setenv("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
	args := []string{"status", "--", "应用/space [1].txt"}
	check := func(path string, prefix ...string) {
		t.Helper()
		cmd := CommandContext(t.Context(), "git", args...)
		if cmd.Err != nil || cmd.Path != path || !slices.Equal(cmd.Args, append(prefix, args...)) {
			t.Fatalf("unexpected Git command: path=%q args=%q err=%v", cmd.Path, cmd.Args, cmd.Err)
		}
	}
	translated = false
	check("/usr/bin/git", "git")
	translated = true
	check("/usr/bin/arch", "/usr/bin/arch", "-arm64", "/usr/bin/git")

	bin := t.TempDir()
	t.Setenv("PATH", bin)
	if cmd := CommandContext(t.Context(), "git"); cmd.Err == nil {
		t.Fatal("missing Git was replaced with the system Git")
	}
	custom := filepath.Join(bin, "git")
	if err := os.WriteFile(custom, []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
		t.Fatal(err)
	}
	check(custom, "git")
}
