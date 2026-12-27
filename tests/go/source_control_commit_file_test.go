package backend_test

import (
	"context"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCommitFileDiffSnapshots(t *testing.T) {
	s, root, git, write := testGitWorkspace(t)
	ctx := t.Context()
	before := strings.Repeat("不变的上下文\n", 70) + "before\n"
	after := strings.Replace(before, "before\n", "after", 1)
	from, to := "old name.txt", "[a] 文档.txt"
	write(from, before)
	write("a 文档.txt", "另外一个文件")
	write("delete.txt", "gone")
	git("add", "-A")
	git("commit", "-m", "before")
	git("mv", from, to)
	write(to, after)
	write("a 文档.txt", "不同")
	git("rm", "delete.txt")
	write("empty.txt", "")
	write("binary", "\x00raw")
	png := makeTestPNG(t, 6, 9)
	write("preview.png", string(png))
	write("big.txt", strings.Repeat("x", 6_000_001))
	git("add", "-A")
	git("commit", "-m", "rename")
	hash := git("rev-parse", "HEAD")
	write(to, "private staged changes")
	git("add", "--", to)
	write(to, "working copy")
	for _, tc := range []struct{ path, old, kind, left, right string }{
		{to, from, "text", before, after}, {"a 文档.txt", "", "text", "另外一个文件", "不同"},
		{"empty.txt", "", "text", "", ""}, {"delete.txt", "", "text", "gone", ""},
		{"binary", "", "binary", "", ""}, {"big.txt", "", "large", "", ""},
		{"preview.png", "", "image", "", "data:image/png;base64," + base64.StdEncoding.EncodeToString(png)},
	} {
		diff, err := s.ReadCommitFileDiff(ctx, root, hash, tc.path, tc.old)
		if err != nil || diff.Original != tc.left || diff.Modified != tc.right || diff.Kind != tc.kind {
			t.Errorf("%s: %s %d %d %v", tc.path, diff.Kind, len(diff.Original), len(diff.Modified), err)
		}
	}
	if git("show", ":"+to) != "private staged changes" {
		t.Fatal("changed staging area")
	}
	for _, args := range [][4]string{{root, hash, "../file", ""}, {root, hash, to, "../x"}, {root, hash, "missing", ""}, {root, "--bad", to, ""}, {t.TempDir(), hash, to, ""}, {root, hash, ".git/config", ""}} {
		if _, err := s.ReadCommitFileDiff(ctx, args[0], args[1], args[2], args[3]); err == nil {
			t.Fatalf("accepted invalid %q", args)
		}
	}
	cancelled, stop := context.WithCancel(ctx)
	stop()
	if _, err := s.ReadCommitFileDiff(cancelled, root, hash, to, from); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestCommitFileDiffRootAndFirstParent(t *testing.T) {
	s, root, git, write := testGitWorkspace(t)
	ctx := t.Context()
	write("root.txt", "initial\n")
	git("add", "root.txt")
	git("commit", "--amend", "--no-edit")
	diff, err := s.ReadCommitFileDiff(ctx, root, git("rev-parse", "HEAD"), "root.txt", "")
	if err != nil || diff.Original != "" || diff.Modified != "initial\n" || diff.OriginalMode != "000000" {
		t.Fatal(diff, err)
	}
	git("switch", "-c", "feature")
	write("root.txt", "feature\n")
	git("commit", "-am", "feature")
	git("switch", "main")
	write("other.txt", "main change")
	git("add", "other.txt")
	git("commit", "-m", "other")
	git("merge", "--no-ff", "-m", "merge feature", "feature")
	hash := git("rev-parse", "HEAD")
	diff, err = s.ReadCommitFileDiff(ctx, root, hash, "root.txt", "")
	if err != nil || diff.Original != "initial\n" || diff.Modified != "feature\n" {
		t.Fatal(diff, err)
	}
	if _, err = s.ReadCommitFileDiff(ctx, root, hash, "other.txt", ""); err == nil {
		t.Fatal("included a second-parent change")
	}
	if err := os.Symlink("../outside", filepath.Join(root, "link")); err == nil {
		git("add", "link")
		git("commit", "-m", "link")
		diff, err = s.ReadCommitFileDiff(ctx, root, git("rev-parse", "HEAD"), "link", "")
		if err != nil || diff.Modified != "../outside" || diff.ModifiedMode != "120000" {
			t.Fatal(diff, err)
		}
	}
}
