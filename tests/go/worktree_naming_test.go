package backend_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"ttjl/work/internal/backend"
)

func TestWorktreeNamePool(t *testing.T) {
	if len(backend.CreaturePool) != 552 {
		t.Fatalf("pool size %d", len(backend.CreaturePool))
	}
	first := func(int) int { return 0 }
	r := backend.RetiredWorktreeNames{Names: []string{"starfish", "nautilus-3"}}
	name, tier, _ := backend.SuggestedWorkspaceName(r, []string{`C:\dev\NAUTILUS\`, "/other/seahorse////"}, first)
	if name != "coral" || tier != 1 {
		t.Fatalf("%q tier %d", name, tier)
	}
	for _, n := range backend.CreaturePool {
		if n != "starfish" {
			r = r.Spend(n)
		}
	}
	if r.Exhausted != 1 || !slices.Equal(r.Names, []string{"nautilus-3"}) {
		t.Fatalf("compaction: %+v", r)
	}
	name, tier, _ = backend.SuggestedWorkspaceName(r, []string{"/other/nautilus-2"}, first)
	if name != "seahorse" || tier != 2 {
		t.Fatalf("%q tier %d", name, tier)
	}
	for _, invalid := range []string{".hidden", "team../demo", "-test", "a.lock/b", "a/@{b", "a b", "a*", "b\\c", "~c", "a\x7f", "a\n"} {
		if backend.ValidWorktreePrefix(invalid) {
			t.Errorf("accepted %q", invalid)
		}
	}
	if got := backend.WorktreeBranchSegments(" 开发/归档.lock/调 试... "); got != "开发/归档-lock/调-试" {
		t.Fatal(got)
	}
}

func namingFixture(t *testing.T) (*backend.AppService, string, func(...string) string) {
	t.Helper()
	s, root := repository(t)
	s.Projects.File = filepath.Join(t.TempDir(), "projects.json")
	run := func(args ...string) string {
		t.Helper()
		v, err := backend.Git(t.Context(), root, args...)
		if err != nil {
			t.Fatalf("git %v: %v", args, err)
		}
		return v
	}
	run("config", "github.user", "123+orca.name@example.invalid")
	run("config", "user.username", "alt")
	t.Cleanup(func() { _ = os.RemoveAll(root + "-worktrees") })
	return s, root, run
}

func TestWorktreeNameDefaultAndRetirement(t *testing.T) {
	s, root, run := namingFixture(t)
	ctx := t.Context()
	board, err := s.ListWorktrees(ctx, root)
	if err != nil || board.GitUsername != "orca.name" {
		t.Fatal(board.GitUsername, err)
	}
	run("config", "github.user", "invalid name")
	if v := backend.WorkspaceGitUsername(ctx, root); v != "alt" {
		t.Fatal(v)
	}
	run("config", "user.username", "-bad")
	run("config", "user.name", "Full Name")
	if v := backend.WorkspaceGitUsername(ctx, root); v != "" {
		t.Fatal(v)
	}
	run("config", "user.name", "author")
	req := backend.WorktreeCreation{BaseRef: "refs/heads/main", Status: backend.WorkspaceStatusTodo}
	created, err := s.CreateWorkspaceWorktree(ctx, root, req)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(backend.CreaturePool, created.Name) || created.Branch != "author/"+created.Name || filepath.Base(created.Path) != created.Name || !created.GeneratedBranch {
		t.Fatalf("%+v", created)
	}
	if _, err = s.RemoveWorktree(ctx, root, created.ID, created.RemovalKey); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(s.Projects.File)
	if err != nil {
		t.Fatal(err)
	}
	var saved backend.SavedProjects
	if err := json.Unmarshal(raw, &saved); err != nil {
		t.Fatal(err)
	}
	key := backend.ProjectFingerprint(filepath.Dir(created.Path))
	if len(saved.GeneratedWorktrees) != 0 || !slices.Contains(saved.RetiredNames[key].Names, created.Name) {
		t.Fatal(string(raw))
	}
	// An explicit creature label has no eligibility, even if it matches a spent name.
	run("branch", "-d", created.Branch)
	req.Name = created.Name
	req.BranchPrefix = "none"
	explicit, err := s.CreateWorkspaceWorktree(ctx, root, req)
	if err != nil || explicit.Branch != created.Name || explicit.GeneratedBranch {
		t.Fatal(explicit, err)
	}
}

func TestWorktreeNameCollisionsAndManualOverrides(t *testing.T) {
	s, root, run := namingFixture(t)
	ctx := t.Context()
	req := backend.WorktreeCreation{Name: "修复 入口", BaseRef: "refs/heads/main", BranchPrefix: "custom", BranchPrefixCustom: " //team///bug/ "}
	run("branch", "team/bug/修复-入口")
	run("update-ref", "refs/remotes/origin/team/bug/修复-入口-2", "HEAD")
	if err := os.MkdirAll(filepath.Join(root+"-worktrees", "修复-入口-3"), 0700); err != nil {
		t.Fatal(err)
	}
	tree, err := s.CreateWorkspaceWorktree(ctx, root, req)
	if err != nil || tree.Branch != "team/bug/修复-入口-4" || filepath.Base(tree.Path) != "修复-入口-4" {
		t.Fatal(tree, err)
	}
	req.Name = "sprint"
	req.BranchPrefixCustom = "dev/t"
	tree, err = s.CreateWorkspaceWorktree(ctx, root, req)
	if err != nil || tree.Branch != "dev-t/sprint" {
		t.Fatal(tree, err)
	}
	req.Name = "other"
	req.BranchPrefixCustom = "broken prefix"
	if _, err = s.CreateWorkspaceWorktree(ctx, root, req); err == nil || !strings.Contains(err.Error(), "前缀") {
		t.Fatal(err)
	}
	req.BranchNameOverride = "team/foo"
	tree, err = s.CreateWorkspaceWorktree(ctx, root, req)
	if err != nil || tree.GeneratedBranch || tree.Branch != "team/foo" {
		t.Fatal(tree, err)
	}
	for _, bad := range []string{"--detach", "../escape", "@{-1}", "branch name"} {
		req.BranchNameOverride = bad
		if _, err = s.CreateWorkspaceWorktree(ctx, root, req); err == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
}

func TestWorktreeReusePreservesBranch(t *testing.T) {
	s, root, run := namingFixture(t)
	ctx := t.Context()
	req := backend.WorktreeCreation{Name: "dev", BranchNameOverride: "dev", BaseRef: "refs/heads/dev", ReuseBranch: true}
	existing := run("rev-parse", "refs/heads/dev")
	file := s.Projects.File
	s.Projects.File = root
	if _, err := s.CreateWorkspaceWorktree(ctx, root, req); err == nil {
		t.Fatal("missing rollback")
	}
	if run("rev-parse", "refs/heads/dev") != existing {
		t.Fatal("changed original branch")
	}
	s.Projects.File = file
	tree, err := s.CreateWorkspaceWorktree(ctx, root, req)
	if err != nil || tree.Branch != "dev" || tree.GeneratedBranch {
		t.Fatal(tree, err)
	}
	if _, err = s.CreateWorkspaceWorktree(ctx, root, req); err == nil {
		t.Fatal("allowed double checkout")
	}
	req.BaseRef = "refs/heads/main"
	if _, err = s.CreateWorkspaceWorktree(ctx, root, req); err == nil {
		t.Fatal("accepted different ref")
	}
	req.ReuseBranch = false
	req.BranchNameOverride = ""
	req.BranchPrefix = "none"
	req.ParentID = "stale"
	if _, err = s.CreateWorkspaceWorktree(ctx, root, req); err == nil {
		t.Fatal("accepted stale parent")
	}
	req.ParentID = tree.ID
	fresh, err := s.CreateWorkspaceWorktree(ctx, root, req)
	if err != nil || fresh.Branch != "dev-2" || fresh.GeneratedBranch {
		t.Fatal(fresh, err)
	}
	if run("branch", "--show-current") != "main" {
		t.Fatal("modified source checkout")
	}
}
