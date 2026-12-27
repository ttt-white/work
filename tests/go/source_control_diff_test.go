package backend_test

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"ttjl/work/internal/backend"
)

func TestReadBranchDiffShowsLocalBaseComparison(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	if _, err := backend.Git(ctx, root, "switch", "dev"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "branch-only.txt"), []byte("feature branch content\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := backend.Git(ctx, root, "add", "--", "branch-only.txt"); err != nil {
		t.Fatal(err)
	}
	if _, err := backend.Git(ctx, root, "commit", "-m", "feature change"); err != nil {
		t.Fatal(err)
	}
	diff, err := s.ReadBranchDiff(ctx, root, "main")
	if err != nil || diff.BaseBranch != "main" || !strings.Contains(diff.Patch, "+feature branch content") {
		t.Fatalf("branch diff: %+v, %v", diff, err)
	}
	if _, err := s.ReadBranchDiff(ctx, root, "--output=/tmp/unsafe"); err == nil {
		t.Fatal("accepted an option-like branch name")
	}
	unselected := t.TempDir()
	if _, err := backend.Git(ctx, unselected, "init", "-b", "main"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ReadBranchDiff(ctx, unselected, "main"); err == nil || !strings.Contains(err.Error(), "项目已变更") {
		t.Fatalf("branch diff inspected an unselected project: %v", err)
	}
}

func TestReadBranchDiffHandlesMissingBaseAndDetachedHead(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	if _, err := backend.Git(ctx, root, "switch", "dev"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "branch-only.txt"), []byte("feature branch content\\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := backend.Git(ctx, root, "add", "--", "branch-only.txt"); err != nil {
		t.Fatal(err)
	}
	if _, err := backend.Git(ctx, root, "commit", "-m", "feature change"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ReadBranchDiff(ctx, root, "missing-base"); err == nil || !strings.Contains(err.Error(), "基础分支不存在") {
		t.Fatalf("missing base branch was not rejected clearly: %v", err)
	}
	if _, err := backend.Git(ctx, root, "switch", "--detach", "HEAD"); err != nil {
		t.Fatal(err)
	}
	diff, err := s.ReadBranchDiff(ctx, root, "main")
	if err != nil || !strings.Contains(diff.Patch, "+feature branch content") {
		t.Fatalf("detached HEAD diff: %+v, %v", diff, err)
	}
}

func TestReadBranchDiffReportsNoChangesAgainstCurrentBase(t *testing.T) {
	s, root := repository(t)
	if _, err := s.ReadBranchDiff(t.Context(), root, "main"); err == nil || !strings.Contains(err.Error(), "没有可查看的差异") {
		t.Fatalf("expected empty branch comparison to be rejected: %v", err)
	}
}

func TestReadWorkspaceDiffForUntrackedUnstagedAndStagedFiles(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	untrackedPath := filepath.Join(root, "untracked file.txt")
	if err := os.WriteFile(untrackedPath, []byte("first\nnew needle\n"), 0600); err != nil {
		t.Fatal(err)
	}
	untracked, err := s.ReadWorkspaceDiff(ctx, root, "untracked file.txt", false)
	if err != nil || !strings.Contains(untracked.Patch, "+new needle") || untracked.Added != 2 || untracked.Staged {
		t.Fatalf("untracked diff: %+v, %v", untracked, err)
	}

	trackedPath := filepath.Join(root, "tracked.txt")
	if err := os.WriteFile(trackedPath, []byte("old\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := backend.Git(ctx, root, "add", "--", "tracked.txt"); err != nil {
		t.Fatal(err)
	}
	if _, err := backend.Git(ctx, root, "commit", "-m", "add tracked file"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(trackedPath, []byte("old\nworktree change\n"), 0600); err != nil {
		t.Fatal(err)
	}
	unstaged, err := s.ReadWorkspaceDiff(ctx, root, "tracked.txt", false)
	if err != nil || !strings.Contains(unstaged.Patch, "+worktree change") || unstaged.Staged {
		t.Fatalf("unstaged diff: %+v, %v", unstaged, err)
	}
	if _, err := backend.Git(ctx, root, "add", "--", "tracked.txt"); err != nil {
		t.Fatal(err)
	}
	staged, err := s.ReadWorkspaceDiff(ctx, root, "tracked.txt", true)
	if err != nil || !strings.Contains(staged.Patch, "+worktree change") || !staged.Staged {
		t.Fatalf("staged diff: %+v, %v", staged, err)
	}
}

func TestReadWorkspaceDiffRejectsPathsAndBoundsOutput(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	if _, err := s.ReadWorkspaceDiff(ctx, root, "../outside", false); err == nil {
		t.Fatal("accepted an escaping path")
	}
	if _, err := s.ReadWorkspaceDiff(ctx, root, ".git/config", false); err == nil {
		t.Fatal("accepted a Git internal path")
	}
	largePath := filepath.Join(root, "large.txt")
	large := strings.Repeat("old line\n", backend.MaxWorkspaceDiffBytes)
	if err := os.WriteFile(largePath, []byte(large), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := backend.Git(ctx, root, "add", "--", "large.txt"); err != nil {
		t.Fatal(err)
	}
	if _, err := backend.Git(ctx, root, "commit", "-m", "add large file"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(largePath, []byte(strings.Repeat("new line\n", backend.MaxWorkspaceDiffBytes)), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ReadWorkspaceDiff(ctx, root, "large.txt", false); err == nil {
		t.Fatal("accepted oversized diff")
	}
	ctx, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := s.ReadWorkspaceDiff(ctx, root, "large.txt", false); err == nil {
		t.Fatal("accepted cancelled diff read")
	}
}
