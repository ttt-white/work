package backend_test

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

func TestAutoRenamePromptAndSlug(t *testing.T) {
	if v := backend.BranchSlug("team/name/Fix café login flow UI", "Team/name"); v != "fix-cafe-login-flow" {
		t.Fatal(v)
	}
	if v := backend.BranchSlug("团队/修复登录超时", "团队"); v != "修复登录超时" {
		t.Fatal(v)
	}
	if v := backend.BranchSlug("team/name", "team/name"); v != "" {
		t.Fatal(v)
	}
	req := backend.WorktreeNameRequest{Template: "{basePrompt}\n{firstPrompt} + {assistantMessage}", FirstPrompt: "Fix {assistantMessage}", AssistantMessage: "reply"}
	prompt, err := backend.WorktreeNamePrompt(req)
	if err != nil || !strings.HasSuffix(prompt, "Fix {assistantMessage} + reply") || !strings.Contains(prompt, "智能体的首次回复\nreply") {
		t.Fatal(prompt, err)
	}
	req.Template = strings.Repeat("{basePrompt}", 19)
	if _, err = backend.WorktreeNamePrompt(req); err == nil {
		t.Fatal("accepted unbounded expansion")
	}
}

func TestAutoRenameIdentityAndPublishedBranch(t *testing.T) {
	s, root, run := namingFixture(t)
	ctx := t.Context()
	created, err := s.CreateWorkspaceWorktree(ctx, root, backend.WorktreeCreation{BaseRef: "refs/heads/main"})
	if err != nil {
		t.Fatal(err)
	}
	w, err := s.SelectWorktree(ctx, root, created.ID)
	if err != nil || w.GeneratedWorktreeID != created.ID {
		t.Fatal(w, err)
	}
	if _, _, ok := s.Projects.GeneratedTarget(ctx, created.ID, created.Path, created.Branch); !ok {
		t.Fatal("generated target disabled")
	}
	reg := s.Projects.GeneratedWorktrees[created.ID]
	change := func() {
		t.Helper()
		s.Projects.BranchProposals = map[string]backend.BranchProposal{created.ID: {Tree: reg, Name: "new-name", Started: time.Now()}}
	}
	skip := func() {
		t.Helper()
		w, err := s.RenameGeneratedBranch(ctx, created.ID, "new-name")
		if err != nil || w.Path != "" {
			t.Fatalf("unexpected rename %+v / %v", w, err)
		}
	}
	change()
	run("config", "branch."+created.Branch+".merge", "refs/heads/published")
	skip()
	run("config", "--unset", "branch."+created.Branch+".merge")
	change()
	run("update-ref", "refs/remotes/origin/"+created.Branch, "HEAD")
	skip()
	run("update-ref", "-d", "refs/remotes/origin/"+created.Branch)
	change()
	run("branch", "new-name")
	skip()
	run("branch", "-d", "new-name")
	change()
	s.Projects.Turns = map[string]int{created.Path: 1}
	skip()
	s.Projects.Turns = nil
	change()
	if _, err = backend.Git(ctx, created.Path, "branch", "-m", "chosen"); err != nil {
		t.Fatal(err)
	}
	skip()
	if _, err = backend.Git(ctx, created.Path, "branch", "-m", created.Branch); err != nil {
		t.Fatal(err)
	}
	change()
	marker := filepath.Join(created.Path, ".git")
	later := time.Now().Add(time.Hour)
	if err = os.Chtimes(marker, later, later); err != nil {
		t.Fatal(err)
	}
	skip()
	if branch, _ := backend.CurrentBranch(ctx, created.Path); branch != created.Branch {
		t.Fatal(branch)
	}
}

func TestAutoRenameLocalFixture(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("test uses a POSIX fixture executable")
	}
	s, root, run := namingFixture(t)
	ctx := t.Context()
	bin := t.TempDir()
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	script := "#!/bin/sh\n[ \"$1\" = '--print' ] || exit 1\nread -r line\n[ \"$line\" = 'Fix account' ] || exit 2\necho 'orca.name/修复-账户-列表-筛选-异常'\n"
	if err := os.WriteFile(filepath.Join(bin, "pi"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	s.Models.Models = []backend.Model{{Agent: "pi", Value: "local/mock", Default: true}}
	run("branch", "orca.name/修复-账户-列表-筛选")
	created, err := s.CreateWorkspaceWorktree(ctx, root, backend.WorktreeCreation{BaseRef: "refs/heads/main"})
	if err != nil {
		t.Fatal(err)
	}
	w, err := s.SelectWorktree(ctx, root, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	req := backend.WorktreeNameRequest{Path: w.Path, WorktreeID: created.ID, Branch: w.Branch, Agent: "pi", Template: "{firstPrompt}", FirstPrompt: "Fix account"}
	proposed, err := s.SuggestWorktreeBranch(ctx, req)
	if err != nil || proposed != "orca.name/修复-账户-列表-筛选-2" {
		t.Fatal(proposed, err)
	}
	if dup, err := s.SuggestWorktreeBranch(ctx, req); err != nil || dup != "" {
		t.Fatal(dup, err)
	}
	if bad, err := s.RenameGeneratedBranch(ctx, created.ID, "unrelated"); err != nil || bad.Path != "" {
		t.Fatal(bad, err)
	}
	renamed, err := s.RenameGeneratedBranch(ctx, created.ID, proposed)
	if err != nil || renamed.Path != w.Path || renamed.RenamedFrom != w.Branch || renamed.GeneratedWorktreeID != "" || renamed.Branch != proposed {
		t.Fatal(renamed, err)
	}
	board, err := s.ListWorktrees(ctx, root)
	if err != nil || len(board.Worktrees) != 2 || board.Worktrees[1].Name != "修复 账户 列表 筛选 2" {
		t.Fatal(board, err)
	}
	if next, err := s.SuggestWorktreeBranch(ctx, req); err != nil || next != "" {
		t.Fatal(next, err)
	}
}
