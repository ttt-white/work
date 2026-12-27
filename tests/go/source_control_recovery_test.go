package backend_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"ttjl/work/internal/backend"
)

func TestSourceControlFailedCommitRecovery(t *testing.T) {
	s, root, run, write := testGitWorkspace(t)
	ctx := t.Context()
	write("ready", "stage 1")
	w, err := s.StageAllChanges(ctx, root, true, stageEntries(reviewedWorkspace(t, s, root), true))
	if err != nil || w.IndexVersion == "" {
		t.Fatal(w, err)
	}
	head := run("rev-parse", "HEAD")
	run("config", "commit.gpgsign", "true")
	run("config", "gpg.program", filepath.Join(root, "no-such-signer"))
	if _, err := s.CommitChanges(ctx, root, "keep this draft", w.IndexVersion); err == nil || !strings.Contains(strings.ToLower(err.Error()), "sign") {
		t.Fatal(err)
	}
	target := backend.GitRecoveryTarget{Branch: w.Branch, IndexVersion: w.IndexVersion, Action: "fixCommitFailure"}
	check := func(v backend.GitRecoveryTarget, allowed bool) {
		t.Helper()
		if err := s.CheckGitRecovery(ctx, root, v); (err == nil) != allowed {
			t.Fatal(err, v, allowed)
		}
	}
	check(target, true)
	bad := target
	bad.Action = "resolveConflicts"
	check(bad, false)
	bad = target
	bad.Branch = "dev"
	check(bad, false)
	bad = target
	bad.IndexVersion = ""
	check(bad, false)
	if err := s.CheckGitRecovery(ctx, t.TempDir(), target); err == nil {
		t.Fatal("accepted another worktree")
	}
	write(".git/index.lock", "locked")
	check(target, false)
	if err := os.Remove(filepath.Join(root, ".git", "index.lock")); err != nil {
		t.Fatal(err)
	}
	write("ready", "stage 2")
	check(target, true)
	run("add", "ready")
	check(target, false)
	if run("show", ":ready") != "stage 2" || run("rev-parse", "HEAD") != head {
		t.Fatal("changed the index or HEAD")
	}
}

func TestSourceControlConflictAdmission(t *testing.T) {
	s, root, run, write := testGitWorkspace(t)
	ctx := t.Context()
	run("switch", "dev")
	write("clash", "from dev\n")
	run("add", ".")
	run("commit", "-m", "dev")
	run("switch", "main")
	write("clash", "main\n")
	run("add", ".")
	run("commit", "-m", "main")
	if _, err := backend.Git(ctx, root, "merge", "dev"); err == nil {
		t.Fatal("expected conflict")
	}
	w, err := s.Workspace(ctx, root)
	if err != nil || w.Operation == nil || w.IndexVersion == "" {
		t.Fatal(w, err)
	}
	target := backend.GitRecoveryTarget{Action: "resolveConflicts", Branch: w.Branch, IndexVersion: w.IndexVersion, Operation: w.Operation.Kind, Identity: w.Operation.Identity}
	if err := s.CheckGitRecovery(ctx, root, target); err != nil {
		t.Fatal(err)
	}
	bad := target
	bad.Identity = "old"
	if err := s.CheckGitRecovery(ctx, root, bad); err == nil {
		t.Fatal("stale run accepted")
	}
	write("clash", "resolved\n")
	run("add", "clash")
	if err := s.CheckGitRecovery(ctx, root, target); err == nil {
		t.Fatal("already resolved")
	}
	if _, err := s.CommitChanges(ctx, root, "stale", w.IndexVersion); err == nil {
		t.Fatal("regular commit during paused merge")
	}
}
