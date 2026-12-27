package backend_test

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestExplorerNameFilterPastInputCap(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fixture uses a POSIX executable")
	}
	s, root := repository(t)
	ctx := t.Context()
	scope := fileScope(root)
	explorerFixture(t, root, "end/目标.ts", "item")
	// Simulate a long prefix returned by Git without creating 100,000 files
	// on every test run. The initial listing caps even before hidden names are
	// removed. A filtered scan must keep reading after that point.
	bin := t.TempDir()
	real, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("ORIGINAL_TEST_GIT", real)
	rows := filepath.Join(bin, "rows")
	t.Setenv("LISTING_FIXTURE", rows)
	f, err := os.Create(rows)
	if err != nil {
		t.Fatal(err)
	}
	block := strings.Repeat("."+strings.Repeat("x", 126)+"\x00", 512)
	for range 257 {
		if _, err = f.WriteString(block); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = f.WriteString("end/目标.ts\x00"); err != nil {
		t.Fatal(err)
	}
	if err = f.Close(); err != nil {
		t.Fatal(err)
	}
	writePickerFixture(t, filepath.Join(bin, "git"), "#!/bin/sh\ncase \" $* \" in *' ls-files '*) exec cat \"$LISTING_FIXTURE\";; esac\nexec \"$ORIGINAL_TEST_GIT\" \"$@\"\n")
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	base, err := s.ListExplorerFiles(ctx, scope, "", false, false)
	if err != nil || !base.Truncated || len(base.Paths) > 0 {
		t.Fatal(base, err)
	}
	got, err := s.FilterExplorerFiles(ctx, scope, "", false, false, "目标 END")
	if err != nil || got.Truncated || !slices.Equal(got.Paths, []string{"end/目标.ts"}) {
		t.Fatal(got, err)
	}
}
