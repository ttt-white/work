package backend_test

import (
	"os"
	"path/filepath"
	"testing"

	"ttjl/work/internal/backend"
)

func TestGraphBranchAndCheckout(t *testing.T) {
	s, root, git, write := testGitWorkspace(t)
	ctx := t.Context()
	base := git("rev-parse", "HEAD")
	git("commit", "--allow-empty", "-m", "two")
	req := backend.GitCommitAction{Action: "create-branch", Hash: base, Head: git("rev-parse", "HEAD"), Branch: "main"}
	for _, name := range []string{"", "-f", "HEAD", "@{-1}", "main", "one..two", "a.lock", "a///b", "a b"} {
		req.Name = name
		if _, err := s.ApplyCommitAction(ctx, root, req); err == nil {
			t.Fatal(name)
		}
	}
	req.Name = "feature/one"
	result, err := s.ApplyCommitAction(ctx, root, req)
	if err != nil || result.Outcome != "landed" || git("branch", "--show-current") != "main" || git("rev-parse", req.Name) != base || git("for-each-ref", "--format=%(upstream)", "refs/heads/feature/one") != "" {
		t.Fatal(result, err)
	}
	req.Action = "checkout-branch"
	req.Name = "refs/heads/feature/one"
	req.Hash = req.Head
	if _, err = s.ApplyCommitAction(ctx, root, req); err == nil {
		t.Fatal("accepted moved ref")
	}
	req.Hash = base
	result, err = s.ApplyCommitAction(ctx, root, req)
	if err != nil || result.Workspace.Branch != "feature/one" || result.Workspace.Detached {
		t.Fatal(result, err)
	}
	req.Action = "checkout"
	req.Hash = req.Head
	if _, err = s.ApplyCommitAction(ctx, root, req); err == nil {
		t.Fatal("accepted changed HEAD")
	}
	req.Head = base
	req.Branch = "feature/one"
	write("dirty", "abc")
	if _, err = s.ApplyCommitAction(ctx, root, req); err == nil {
		t.Fatal("accepted dirty checkout")
	}
	if err = os.Remove(filepath.Join(root, "dirty")); err != nil {
		t.Fatal(err)
	}
	result, err = s.ApplyCommitAction(ctx, root, req)
	if err != nil || !result.Workspace.Detached || git("rev-parse", "HEAD") != req.Hash {
		t.Fatal(result, err)
	}
}
func TestGraphPickAndRevert(t *testing.T) {
	s, root, git, write := testGitWorkspace(t)
	ctx := t.Context()
	git("switch", "dev")
	write("one", "from dev")
	git("add", ".")
	git("commit", "-m", "dev only")
	target := git("rev-parse", "HEAD")
	git("switch", "main")
	git("commit", "--allow-empty", "-m", "main only")
	req := backend.GitCommitAction{Action: "cherry-pick", Hash: target, Head: git("rev-parse", "HEAD"), Branch: "main"}
	for _, action := range []string{"reset", "--abort", "clean", "merge"} {
		bad := req
		bad.Action = action
		if _, err := s.ApplyCommitAction(ctx, root, bad); err == nil {
			t.Fatal(action)
		}
	}
	for _, hash := range []string{"-f", "HEAD", target[:7], git("rev-parse", "HEAD^{tree}")} {
		bad := req
		bad.Hash = hash
		if _, err := s.ApplyCommitAction(ctx, root, bad); err == nil {
			t.Fatal(hash)
		}
	}
	for _, operation := range []string{"cherry-pick", "revert"} {
		req.Action = operation
		result, err := s.ApplyCommitAction(ctx, root, req)
		if err != nil || result.Outcome != "landed" || result.Workspace.Operation != nil {
			t.Fatal(result, err)
		}
		if operation == "cherry-pick" && git("show", "HEAD:one") != "from dev" {
			t.Fatal("missing cherry-picked file")
		}
		if operation == "revert" && git("ls-files", "one") != "" {
			t.Fatal("revert did not remove change")
		}
		req.Head = git("rev-parse", "HEAD")
		result, err = s.ApplyCommitAction(ctx, root, req)
		if err != nil || result.Outcome != "empty" || result.Workspace.Operation != nil || git("rev-parse", "HEAD") != req.Head {
			t.Fatal(result, err)
		}
	}
	git("merge", "--no-ff", "--no-edit", "dev")
	req.Head = git("rev-parse", "HEAD")
	req.Hash = req.Head
	for _, action := range []string{"cherry-pick", "revert"} {
		req.Action = action
		if _, err := s.ApplyCommitAction(ctx, root, req); err == nil {
			t.Fatal("accepted merge", action)
		}
	}
}
func TestGraphConflictRecovery(t *testing.T) {
	s, root, git, write := testGitWorkspace(t)
	ctx := t.Context()
	git("switch", "dev")
	write("clash", "dev\n")
	git("add", ".")
	git("commit", "-m", "one")
	target := git("rev-parse", "HEAD")
	git("switch", "main")
	write("clash", "main\n")
	git("add", ".")
	git("commit", "-m", "two")
	req := backend.GitCommitAction{Action: "cherry-pick", Hash: target, Head: git("rev-parse", "HEAD"), Branch: "main"}
	start := func() *backend.GitOperation {
		t.Helper()
		result, err := s.ApplyCommitAction(ctx, root, req)
		op := result.Workspace.Operation
		if err != nil || result.Outcome != "conflicted" || op == nil || op.Identity == "" || op.Kind != "cherry-pick" || !op.CanContinue || len(result.Workspace.Changes) != 1 || result.Workspace.Changes[0].Conflict != "AA" {
			t.Fatal(result, op, err)
		}
		return op
	}
	op := start()
	if _, err := s.ApplyCommitAction(ctx, root, req); err == nil {
		t.Fatal("accepted concurrent operation")
	}
	if _, err := s.RecoverGitOperation(ctx, root, op.Kind, op.Identity, "continue"); err == nil {
		t.Fatal("accepted unresolved conflict")
	}
	if _, err := s.RecoverGitOperation(ctx, root, op.Kind, "", "abort"); err == nil {
		t.Fatal("accepted missing identity")
	}
	res, err := s.RecoverGitOperation(ctx, root, op.Kind, op.Identity, "abort")
	if err != nil || res.Workspace.Operation != nil || git("show", ":clash") != "main" {
		t.Fatal(res, err)
	}
	current := start()
	if _, err := s.RecoverGitOperation(ctx, root, op.Kind, op.Identity, "abort"); err == nil {
		t.Fatal("aborted replacement operation")
	}
	write("clash", "resolved\n")
	git("add", "clash")
	res, err = s.RecoverGitOperation(ctx, root, current.Kind, current.Identity, "continue")
	if err != nil || res.Outcome != "landed" || res.Workspace.Operation != nil || git("show", "HEAD:clash") != "resolved" {
		t.Fatal(res, err)
	}
}

func TestGraphMergeAndRebaseRecovery(t *testing.T) {
	for _, kind := range []string{"merge", "rebase"} {
		t.Run(kind, func(t *testing.T) {
			service, root, run, write := testGitWorkspace(t)
			ctx := t.Context()
			run("switch", "dev")
			write("clash", "dev\n")
			run("add", ".")
			run("commit", "-m", "dev")
			run("switch", "main")
			write("clash", "main\n")
			run("add", ".")
			run("commit", "-m", "main")
			original := run("rev-parse", "HEAD")
			start := func() *backend.GitOperation {
				t.Helper()
				if _, err := backend.Git(ctx, root, kind, "dev"); err == nil {
					t.Fatal("expected conflict")
				}
				op, err := backend.ReadGitOperation(ctx, root)
				if err != nil || op == nil || op.Kind != kind || op.Identity == "" || !op.CanContinue {
					t.Fatal(op, err)
				}
				if kind == "rebase" && op.Branch != "main" {
					t.Fatal(op.Branch)
				}
				if _, err := service.RecoverGitOperation(ctx, root, kind, op.Identity, "continue"); err == nil {
					t.Fatal("continued with unresolved changes")
				}
				return op
			}
			op := start()
			abort, err := service.RecoverGitOperation(ctx, root, kind, op.Identity, "abort")
			if err != nil || abort.Outcome != "aborted" || abort.Workspace.Operation != nil || run("rev-parse", "HEAD") != original || run("show", ":clash") != "main" {
				t.Fatal(abort, err)
			}
			next := start()
			if _, err := service.RecoverGitOperation(ctx, root, kind, op.Identity, "abort"); err == nil {
				t.Fatal("aborted a replacement operation")
			}
			write("clash", "resolved\n")
			run("add", "clash")
			res, err := service.RecoverGitOperation(ctx, root, kind, next.Identity, "continue")
			if err != nil || res.Outcome != "landed" || res.Workspace.Operation != nil || run("show", "HEAD:clash") != "resolved" || res.Workspace.Branch != "main" || res.Workspace.Detached {
				t.Fatal(res, err)
			}
		})
	}
}

func TestGraphWorkspaceBranchChange(t *testing.T) {
	s, root, run, _ := testGitWorkspace(t)
	ctx := t.Context()
	read := func() string {
		t.Helper()
		w, err := s.WorkspaceDetails(ctx, root, "main", false)
		if err != nil || w.BranchVersion == "" {
			t.Fatal(w, err)
		}
		return w.BranchVersion
	}
	before := read()
	if read() != before {
		t.Fatal("unstable version")
	}
	run("commit", "--allow-empty", "-m", "new tip")
	if read() == before {
		t.Fatal("did not observe new tip on the same branch")
	}
	created, err := s.CreateWorktree(ctx, root, "peer", "main", backend.WorkspaceStatusTodo)
	if err != nil {
		t.Fatal(err)
	}
	defer run("worktree", "remove", "--", created.Path)
	if _, err := s.SelectWorktreeAtBranch(ctx, root, created.ID, "main"); err == nil {
		t.Fatal("stale badge allowed")
	}
	if got, err := s.SelectWorktreeAtBranch(ctx, root, created.ID, "peer"); err != nil || got.Path != created.Path || got.Branch != "peer" {
		t.Fatal(got, err)
	}
	if _, err := backend.Git(ctx, created.Path, "switch", "--detach"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SelectWorktreeAtBranch(ctx, root, created.ID, "peer"); err == nil {
		t.Fatal("detached badge allowed")
	}
	if got, err := s.SelectWorkspace(ctx, root); err != nil || got.Path != root {
		t.Fatal(got, err)
	}
}
