package backend_test

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"ttjl/work/internal/backend"
)

func TestSourceControlCompareAndScopeHistory(t *testing.T) {
	s, root, run, write := testGitWorkspace(t)
	ctx := t.Context()
	run("switch", "dev")
	write("[a] test.txt", "new\n")
	write("other.txt", "other\n")
	run("add", "-A")
	run("commit", "-m", "first on branch")
	head := run("rev-parse", "HEAD")
	write("[a] test.txt", "second\n")
	run("add", "-A")
	write("[a] test.txt", "last\n")
	summary, err := s.SourceControlComparison(ctx, root, "", false)
	if err != nil || summary.Base != "refs/heads/main" || summary.Head != head || summary.MergeBase != run("rev-parse", "main") || len(summary.Entries) != 2 || !summary.BranchHistory || summary.Ahead != 1 || summary.Behind != 0 {
		t.Fatalf("summary: %+v %v", summary, err)
	}
	if !slices.Contains(summary.Tracked, backend.GitPathStat{Path: "[a] test.txt", Added: 1}) {
		t.Fatalf("counted overlapping edits twice: %+v", summary.Tracked)
	}
	branch, err := s.SourceControlHistory(ctx, root, summary.Base)
	if err != nil || len(branch) != 1 || branch[0].Hash != head {
		t.Fatal(branch, err)
	}
	recent, err := s.SourceControlHistory(ctx, root, "")
	if err != nil || len(recent) != 2 {
		t.Fatal(recent, err)
	}
	files, err := s.CommitFiles(ctx, root, head)
	if err != nil || len(files) != 2 || files[0].Added != 1 || files[0].Status != "added" {
		t.Fatal(files, err)
	}
	initial, err := s.CommitFiles(ctx, root, recent[1].Hash)
	if err != nil || len(initial) != 0 {
		t.Fatal(initial, err)
	}
	for _, base := range []string{"", summary.Base} {
		hash := head
		if base != "" {
			hash = ""
		}
		diff, err := s.ReadRevisionDiff(ctx, root, base, hash, "[a] test.txt", "")
		if err != nil || diff.Added != 1 || !strings.Contains(diff.Patch, "+new") || strings.Contains(diff.Patch, "other.txt") {
			t.Fatal(diff, err)
		}
	}
	run("mv", "other.txt", "new name.txt")
	run("commit", "-m", "rename")
	files, err = s.CommitFiles(ctx, root, run("rev-parse", "HEAD"))
	if err != nil || !slices.Contains(files, backend.FileChange{Path: "new name.txt", OldPath: "other.txt", Status: "renamed"}) {
		t.Fatal(files, err)
	}
	diff, err := s.ReadRevisionDiff(ctx, root, "", run("rev-parse", "HEAD"), "new name.txt", "other.txt")
	if err != nil || !strings.Contains(diff.Patch, "rename from other.txt") || strings.Contains(diff.Patch, "[a]") {
		t.Fatal(diff, err)
	}
}

func TestSourceControlFileDiffIndependentOfCombinedPatch(t *testing.T) {
	s, root, run, write := testGitWorkspace(t)
	ctx := t.Context()
	write("huge.txt", strings.Repeat("0123456789\n", 210000))
	write("small.go", "hello\n")
	run("add", "-A")
	run("commit", "-m", "big patch")
	oid := run("rev-parse", "HEAD")
	if _, err := s.ReadCommitDiff(ctx, root, oid); err == nil {
		t.Fatal("combined diff should exceed limit")
	}
	if diff, err := s.ReadRevisionDiff(ctx, root, "", oid, "small.go", ""); err != nil || diff.Added != 1 || !strings.Contains(diff.Patch, "+hello") {
		t.Fatal(diff.Added, err)
	}
	if files, err := s.CommitFiles(ctx, root, oid); err != nil || len(files) != 2 {
		t.Fatal(files, err)
	}
	for _, ref := range []string{"--help", "refs/heads/main...HEAD", "HEAD", "refs/heads/missing", "refs/heads/main\x00"} {
		if _, err := s.SourceControlComparison(ctx, root, ref, true); err == nil {
			t.Errorf("invalid base: %q", ref)
		}
		if _, err := s.SourceControlHistory(ctx, root, ref); err == nil {
			t.Errorf("invalid history base: %q", ref)
		}
	}
	if _, err := s.ReadRevisionDiff(ctx, root, "", oid, "../other", ""); err == nil {
		t.Error("allowed outside workspace")
	}
	if _, err := s.CommitFiles(ctx, t.TempDir(), oid); err == nil {
		t.Error("unselected project")
	}
	if err := s.OpenWorkspaceFileIn(ctx, root, "../outside", "fake"); err == nil {
		t.Error("unregistered file opened")
	}
}

func TestSourceControlUntrackedLineStats(t *testing.T) {
	_, root, _, write := testGitWorkspace(t)
	ctx := t.Context()
	for i := range 44 {
		write(fmt.Sprintf("new-%02d.txt", i), "a\nb\n")
	}
	write("z-big.txt", strings.Repeat("a", 300<<10)+"\nb\n")
	write("z-binary.dat", "a\x00b")
	changes, err := backend.WorkspaceChanges(ctx, root)
	if err != nil || len(changes) != 46 {
		t.Fatal(err, len(changes))
	}
	backend.PopulateChangeLineStats(ctx, root, changes)
	for _, c := range changes {
		if c.Path == "z-binary.dat" && c.Added != 0 || c.Path != "z-binary.dat" && c.Added != 2 {
			t.Fatal(c)
		}
	}
}

func TestSourceControlBasePreference(t *testing.T) {
	s, root, run, _ := testGitWorkspace(t)
	ctx := t.Context()
	run("switch", "dev")
	check := func(pin string, up bool, base, def string, ahead int) {
		t.Helper()
		got, err := s.SourceControlComparison(ctx, root, pin, up)
		if err != nil || got.Base != base || got.DefaultBase != def || got.Ahead != ahead {
			t.Fatalf("base %q upstream %t: %+v %v", pin, up, got, err)
		}
	}
	check("", true, "refs/heads/main", "refs/heads/main", 0)
	run("remote", "add", "origin", root)
	run("update-ref", "refs/remotes/origin/main", "main")
	run("update-ref", "refs/remotes/origin/stable", "main")
	run("commit", "--allow-empty", "-m", "first")
	run("update-ref", "refs/remotes/origin/dev", "dev")
	run("branch", "--set-upstream-to=origin/dev", "dev")
	run("commit", "--allow-empty", "-m", "second")
	check("", false, "refs/remotes/origin/main", "refs/remotes/origin/main", 2)
	run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/stable")
	check("", true, "refs/remotes/origin/dev", "refs/remotes/origin/stable", 1)
	check("refs/heads/main", true, "refs/heads/main", "refs/remotes/origin/stable", 2)
	check("refs/heads/dev", true, "refs/heads/dev", "refs/remotes/origin/stable", 0)
	run("update-ref", "-d", "refs/remotes/origin/dev")
	check("", true, "refs/remotes/origin/stable", "refs/remotes/origin/stable", 2)
	run("switch", "--detach")
	check("", true, "refs/remotes/origin/stable", "refs/remotes/origin/stable", 2)
}

func TestSourceControlPrimaryCheckoutDefault(t *testing.T) {
	s, root, run, _ := testGitWorkspace(t)
	run("branch", "-m", "trunk")
	run("config", "init.defaultBranch", "no-such-branch")
	created, err := s.CreateWorktree(t.Context(), root, "child", "refs/heads/dev", backend.WorkspaceStatusTodo)
	if err != nil {
		t.Fatal(err)
	}
	defer run("worktree", "remove", "--", created.Path)
	check := func(path, want string) {
		t.Helper()
		if got, err := backend.ScopeBase(t.Context(), path, ""); err != nil || got != want {
			t.Fatalf("want %s got %s %v", want, got, err)
		}
	}
	check(root, "refs/heads/trunk")
	check(created.Path, "refs/heads/trunk")
	run("config", "init.defaultBranch", "dev")
	check(created.Path, "refs/heads/dev")
	run("remote", "add", "origin", root)
	check(created.Path, "")
}

func TestSourceControlQualifiedBase(t *testing.T) {
	s, root, run, _ := testGitWorkspace(t)
	run("remote", "add", "origin", root)
	run("update-ref", "refs/remotes/origin/main", "HEAD")
	run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	run("commit", "--allow-empty", "-m", "local only")
	run("branch", "origin/main")
	board, err := s.ListWorktrees(t.Context(), root)
	if err != nil || board.DefaultBase != "refs/remotes/origin/main" {
		t.Fatal(board, err)
	}
	for _, bad := range []string{"refs/tags/tag", "refs/remotes/origin/HEAD", "refs/heads/../main", "--help", "main~1"} {
		if _, err := s.CreateWorktree(t.Context(), root, "bad", bad, backend.WorkspaceStatusTodo); err == nil {
			t.Fatal(bad)
		}
	}
	created, err := s.CreateWorktree(t.Context(), root, "child", "refs/remotes/origin/main", backend.WorkspaceStatusTodo)
	if err != nil {
		t.Fatal(err)
	}
	defer run("worktree", "remove", "--", created.Path)
	if run("rev-parse", "child") != run("rev-parse", "refs/remotes/origin/main") || run("rev-parse", "child") == run("rev-parse", "refs/heads/origin/main") {
		t.Fatal("used ambiguous selector")
	}
	if run("for-each-ref", "--format=%(upstream)", "refs/heads/child") != "" {
		t.Fatal("implicitly changed upstream")
	}
}

func TestSourceControlEditorBaseUsesLiteralHEAD(t *testing.T) {
	s, root, run, write := testGitWorkspace(t)
	ctx := t.Context()
	name := "[a] file.txt"
	write(name, "original  \r\n\n")
	write("a file.txt", "do not match a pattern")
	write("binary.dat", "a\x00b")
	run("add", "-A")
	run("commit", "-m", "base")
	write(name, "in the index")
	run("add", "-A")
	write(name, "on disk")
	got, err := s.ReadEditorBase(ctx, root, name)
	if err != nil || got != "original  \r\n\n" {
		t.Fatalf("expected untrimmed HEAD, got %q %v", got, err)
	}
	if content, err := s.ReadEditorBase(ctx, root, "new-file.txt"); err != nil || content != "" {
		t.Fatal(content, err)
	}
	for _, path := range []string{".git/config", "d/../../a", "/absolute", "binary.dat"} {
		if _, err := s.ReadEditorBase(ctx, root, path); err == nil {
			t.Fatal("accepted", path)
		}
	}
	if _, err := s.ReadEditorBase(ctx, t.TempDir(), name); err == nil {
		t.Fatal("inactive directory")
	}
	if run("show", ":"+name) != "in the index" {
		t.Fatal("editor changed index")
	}
}
