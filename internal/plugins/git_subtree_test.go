package plugins

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestPluginGitSubtreeFiles(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("no git")
	}
	repo := t.TempDir()
	run := func(in string, args ...string) string {
		t.Helper()
		b, err := gitOutput(t.Context(), repo, 1024, in, args...)
		if err != nil {
			t.Fatal(err)
		}
		return strings.TrimSpace(string(b))
	}
	run("", "init", "--bare", "--quiet", "--template=")
	id := run("abc", "hash-object", "-w", "--stdin")
	other := run("other package", "hash-object", "-w", "--stdin")
	pkg := run("100644 blob "+id+"\ta.txt\n100755 blob "+id+"\tb.txt\n", "mktree")
	tree := run("040000 tree "+pkg+"\t日历\n100644 blob "+other+"\tother.txt\n", "mktree")
	link := run("120000 blob "+id+"\tlink\n", "mktree")
	for _, sizes := range []bool{false, true} {
		paths, ids, n, err := gitFiles(t.Context(), repo, tree+":日历", sizes)
		if err != nil || strings.Join(paths, ",") != "a.txt,b.txt" || ids != strings.Repeat(id+"\n", 2) || sizes && n != 6 || !sizes && n != 0 {
			t.Fatal("wrong subtree entries", paths, ids, n, err)
		}
		if _, _, _, err := gitFiles(t.Context(), repo, link, sizes); err == nil {
			t.Fatal("accepted a symbolic link")
		}
	}
}

// Stand in for the network and check which requests the host makes, including
// old clients refusing filters and servers refusing object-ID fetches.
func TestPluginGitSubtreeFetch(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell fixture")
	}
	const script = `#!/bin/sh
set -eu
case "$1" in
  config|init) exit 0 ;;
  fetch)
    case " $* " in
      *' --filter=blob:none '*) phase=tree ;;
      *' --stdin '*) phase=blobs; read -r oid; test "$oid" = "$BLOB" ;;
      *) phase=full ;;
    esac
    if [ "$phase" != blobs ]; then for rev do :; done; test "$rev" = "$PIN"; fi
    echo "$phase" >> "$TRACE"
    test "$FAIL_AT" != "$phase" ;;
  rev-parse) if [ "$FAIL_AT" = pin ]; then echo "$BLOB"; else echo "$PIN"; fi ;;
  ls-tree)
    for root do :; done
    test "$root" = "$PIN:日历/src"
    if [ "$FAIL_AT" = link ]; then printf '120000 blob %s\tlink\0' "$BLOB"; exit; fi
    size=''
    if [ "$4" = -l ]; then
      size=' 3'
      if [ "$FAIL_AT" = too-large ]; then size=' 52428801'; fi
    fi
    printf '100644 blob %s%s\ta.txt\0' "$BLOB" "$size" ;;
  cat-file) printf '%s blob 3\nabc\n' "$BLOB" ;;
  *) exit 2 ;;
esac
`
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "git"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin)
	pin := strings.Repeat("a", 40)
	t.Setenv("PIN", pin)
	t.Setenv("BLOB", strings.Repeat("b", 40))
	for _, tc := range []struct {
		fail, want string
		invalid    bool
	}{
		{"supported", "tree blobs", false}, {"tree", "tree full", false}, {"blobs", "tree blobs full", false},
		{"pin", "tree", true}, {"link", "tree", true}, {"too-large", "tree blobs", true},
		{"other-host", "full", false}, {"direct-git", "full", false},
	} {
		t.Run("fetch-"+tc.fail, func(t *testing.T) {
			trace := filepath.Join(t.TempDir(), "requests")
			t.Setenv("TRACE", trace)
			t.Setenv("FAIL_AT", tc.fail)
			s := Source{Kind: "catalog", URL: "https://github.com/team/tools.git", Path: "日历/src", Commit: pin}
			if tc.fail == "direct-git" {
				s.Kind = "git"
			}
			if tc.fail == "other-host" {
				s.URL = "https://example.org/team/tools.git"
			}
			tree, commit, err := gitTree(t.Context(), s)
			if (err != nil) != tc.invalid || err == nil && (commit != pin || string(tree.Files["a.txt"]) != "abc") {
				t.Fatal(tree, commit, err)
			}
			requests, err := os.ReadFile(trace)
			if err != nil || strings.Join(strings.Fields(string(requests)), " ") != tc.want {
				t.Fatal(string(requests), err)
			}
		})
	}
}
