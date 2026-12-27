package backend_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"ttjl/work/internal/backend"
)

func testGitWorkspace(t *testing.T) (*backend.AppService, string, func(...string) string, func(string, string)) {
	t.Helper()
	s, root := repository(t)
	run := func(args ...string) string {
		t.Helper()
		out, err := backend.Git(t.Context(), root, args...)
		if err != nil {
			t.Fatalf("git %v: %v", args, err)
		}
		return out
	}
	run("config", "user.email", "test@example.invalid")
	run("config", "user.name", "Test")
	run("config", "commit.gpgsign", "false")
	write := func(path, content string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(root, path), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return s, root, run, write
}

func TestSourceControlPartialAndLiteralPaths(t *testing.T) {
	s, root, run, write := testGitWorkspace(t)
	ctx := t.Context()
	write("[a].txt", "base\n")
	write("a.txt", "other\n")
	run("add", "-A")
	run("commit", "-m", "baseline")
	write("[a].txt", "++added\n")
	write("a.txt", "another\n")
	if _, err := s.CommitChanges(ctx, root, "must not stage", ""); err == nil || run("diff", "--cached", "--name-only") != "" {
		t.Fatal("implicit commit")
	}
	if _, err := s.StageChange(ctx, root, "[a].txt", true, reviewedWorkspace(t, s, root).Changes[0].ReviewVersion); err != nil {
		t.Fatal(err)
	}
	if run("diff", "--cached", "--name-only") != "[a].txt" {
		t.Fatal("staged unrelated file")
	}
	write("[a].txt", "++added\nworktree\n")
	w, _ := s.Workspace(ctx, root)
	if len(w.Changes) != 3 || !w.Changes[0].Staged || w.Changes[0].Removed != 1 || w.Changes[1].Staged || w.Changes[1].Added != 1 {
		t.Fatal(w.Changes)
	}
	staged, err := s.ReadWorkspaceDiff(ctx, root, "[a].txt", true)
	if err != nil || staged.Added != 1 || strings.Contains(staged.Patch, "worktree") {
		t.Fatal(staged, err)
	}
	unstaged, err := s.ReadWorkspaceDiff(ctx, root, "[a].txt", false)
	if err != nil || !strings.Contains(unstaged.Patch, "+worktree") || strings.Contains(unstaged.Patch, "another") {
		t.Fatal(unstaged, err)
	}
	if _, err := s.StageSelectedChanges(ctx, root, []backend.GitStageEntry{{Path: "a.txt", ReviewVersion: w.Changes[2].ReviewVersion}, {Path: "gone", ReviewVersion: "stale"}}, true); err == nil || run("diff", "--cached", "--name-only") != "[a].txt" {
		t.Fatal("stale selection partly applied")
	}
	if _, err := s.CommitChanges(ctx, root, "include staged only", w.IndexVersion); err != nil {
		t.Fatal(err)
	}
	if run("show", "HEAD:[a].txt") != "++added" || run("show", "HEAD:a.txt") != "other" {
		t.Fatal("wrong commit scope")
	}
	run("restore", "--worktree", "--", ".")
	run("mv", "a.txt", "renamed 文件.txt")
	w, _ = s.Workspace(ctx, root)
	if len(w.Changes) != 1 || w.Changes[0].OldPath != "a.txt" {
		t.Fatal(w.Changes)
	}
	renamed, err := s.ReadWorkspaceDiff(ctx, root, "renamed 文件.txt", true)
	if err != nil || !strings.Contains(renamed.Patch, "rename from a.txt") {
		t.Fatal(renamed, err)
	}
	if _, err := s.StageChange(ctx, root, "renamed 文件.txt", false, renamed.ReviewVersion); err != nil || run("diff", "--cached", "--name-only") != "" {
		t.Fatal(err)
	}
}

func TestSourceControlReviewIsBoundToDiskAndIndex(t *testing.T) {
	s, root, run, write := testGitWorkspace(t)
	ctx := t.Context()
	write("a", "staged\n")
	run("add", "a")
	write("a", "worktree\n")
	w, _ := s.Workspace(ctx, root)
	apply := func(action backend.GitChangeAction, version string) error {
		t.Helper()
		_, err := backend.ApplyGitChanges(s, ctx, root, action, version, func(string) error { t.Fatal("unexpected trash"); return nil })
		return err
	}
	action := backend.GitChangeAction{Operation: "discard", Entries: w.Changes[1:]}
	version, err := s.ReviewGitChanges(ctx, root, action)
	if err != nil {
		t.Fatal(err)
	}
	write("a", "newer\n")
	if apply(action, version) == nil {
		t.Fatal("stale worktree accepted")
	}
	version, _ = s.ReviewGitChanges(ctx, root, action)
	run("add", "a")
	if apply(action, version) == nil {
		t.Fatal("stale index accepted")
	}
	write("a", "latest\n")
	version, _ = s.ReviewGitChanges(ctx, root, action)
	if err := apply(action, version); err != nil || run("diff", "--name-only") != "" || run("show", ":a") != "newer" {
		t.Fatal(err)
	}
	write("a", "preserved\n")
	action.Entries = w.Changes[:1]
	version, _ = s.ReviewGitChanges(ctx, root, action)
	if err := apply(action, version); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(filepath.Join(root, "a")); string(data) != "preserved\n" || run("diff", "--cached", "--name-only") != "" {
		t.Fatal("partial change not preserved")
	}
	w, _ = s.Workspace(ctx, root)
	action.Entries = w.Changes
	version, _ = s.ReviewGitChanges(ctx, root, action)
	dest := filepath.Join(t.TempDir(), "trash")
	if _, err := backend.ApplyGitChanges(s, ctx, root, action, version, func(path string) error { return os.Rename(path, dest) }); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(dest); string(data) != "preserved\n" {
		t.Fatal("trash did not receive selected file")
	}
}

func TestSourceControlConflictsAreExplicit(t *testing.T) {
	s, root, run, write := testGitWorkspace(t)
	ctx := t.Context()
	write("clash", "base\n")
	run("add", ".")
	run("commit", "-m", "common")
	run("switch", "-c", "other")
	write("clash", "theirs\n")
	run("commit", "-am", "theirs")
	run("switch", "main")
	write("clash", "ours\n")
	run("commit", "-am", "ours")
	if _, err := backend.Git(ctx, root, "merge", "other"); err == nil {
		t.Fatal("merge should conflict")
	}
	write("safe", "ok\n")
	w, err := s.StageAllChanges(ctx, root, true, stageEntries(reviewedWorkspace(t, s, root), true))
	if err != nil || len(w.Changes) != 2 || w.Changes[0].Conflict != "UU" || !w.Changes[1].Staged {
		t.Fatal(w, err)
	}
	if _, err := s.StageChange(ctx, root, "clash", true, w.Changes[0].ReviewVersion); err == nil {
		t.Fatal("implicit resolution")
	}
	if _, err := s.CommitChanges(ctx, root, "oops", w.IndexVersion); err == nil {
		t.Fatal("committed unresolved")
	}
	if diff, err := s.ReadWorkspaceDiff(ctx, root, "clash", false); err != nil || !strings.Contains(diff.Patch, "<<<<<<<") {
		t.Fatal(diff, err)
	}
	write("clash", "resolved\n")
	action := backend.GitChangeAction{Operation: "resolve", Entries: w.Changes[:1]}
	ver, err := s.ReviewGitChanges(ctx, root, action)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ApplyGitChanges(ctx, root, action, ver); err != nil || run("ls-files", "--unmerged") != "" || run("show", ":clash") != "resolved" {
		t.Fatal(err)
	}
}

func TestLocalGitHistoryAndCommitDiff(t *testing.T) {
	s, root, run, write := testGitWorkspace(t)
	ctx := t.Context()
	write("hello 你好", "++action\n")
	run("add", ".")
	run("commit", "-m", "Study [fix]")
	batch, err := s.GitHistory(ctx, root, backend.GitHistoryRequest{Mode: "head"})
	rows := batch.Items
	if err != nil || len(rows) != 2 || rows[0].Subject != "Study [fix]" || rows[0].Parents[0] != rows[1].Hash {
		t.Fatal(rows, err)
	}
	hits, err := s.GitHistory(ctx, root, backend.GitHistoryRequest{Mode: "chosen", Refs: []string{"refs/heads/dev"}})
	if err != nil || len(hits.Items) != 1 || hits.Items[0].Hash != rows[1].Hash {
		t.Fatal(hits, err)
	}
	if page, err := s.GitHistory(ctx, root, backend.GitHistoryRequest{Mode: "head", Offset: 1, Token: batch.Token}); err != nil || len(page.Items) != 1 || page.Items[0].Hash != rows[1].Hash {
		t.Fatal(page, err)
	}
	diff, err := s.ReadCommitDiff(ctx, root, rows[0].Hash)
	if err != nil || diff.Added != 1 || !strings.Contains(diff.Patch, "hello 你好") {
		t.Fatal(diff, err)
	}
	if _, err := s.ReadCommitDiff(ctx, root, "--output=bad"); err == nil {
		t.Fatal("accepted invalid hash")
	}
	if _, err := s.GitHistory(ctx, t.TempDir(), backend.GitHistoryRequest{Mode: "all"}); err == nil {
		t.Fatal("history outside active root")
	}
}
