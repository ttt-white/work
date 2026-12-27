package backend_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"ttjl/work/internal/backend"
)

func TestRemoveWorktreePreservesMainBranchAndRejectsDirtyTargets(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	created, err := s.CreateWorktree(ctx, root, "feature/remove-safe", "main", backend.WorkspaceStatusInProgress)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(filepath.Dir(created.Path)) })
	s.Projects.Mu.Lock()
	s.Projects.WindowPaths = map[int]string{99: created.Path}
	s.Projects.Mu.Unlock()
	selectedBoard, err := s.ListWorktrees(ctx, root)
	if err != nil {
		t.Fatal(err)
	}
	for _, worktree := range selectedBoard.Worktrees {
		if worktree.ID == created.ID && !worktree.Current {
			t.Fatal("worktree selected in another app window was not marked current")
		}
	}
	if _, err := s.RemoveWorktree(ctx, root, created.ID, created.RemovalKey); err == nil {
		t.Fatal("removed worktree selected by another app window")
	}
	// A window can open a subfolder after the confirmation dialog was shown.
	// Even if the folder has since disappeared, its window still owns the tree.
	s.Projects.WindowPaths[99] = filepath.Join(created.Path, "sub")
	if err := s.Projects.RemoveLinkedWorktree(ctx, root, created); err == nil {
		t.Fatal("removed the parent of another window's selection")
	}
	s.Projects.Mu.Lock()
	s.Projects.WindowPaths = nil
	s.Projects.Mu.Unlock()
	if err := os.WriteFile(filepath.Join(created.Path, "dirty.txt"), []byte("dirty"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RemoveWorktree(ctx, root, created.ID, created.RemovalKey); err == nil {
		t.Fatal("removed dirty worktree")
	}
	if err := os.Remove(filepath.Join(created.Path, "dirty.txt")); err != nil {
		t.Fatal(err)
	}
	board, err := s.RemoveWorktree(ctx, root, created.ID, created.RemovalKey)
	if err != nil || len(board.Worktrees) != 1 || board.Worktrees[0].Branch != "main" {
		t.Fatalf("remove linked worktree: %+v, %v", board, err)
	}
	if _, err := backend.Git(ctx, root, "show-ref", "--verify", "refs/heads/feature/remove-safe"); err != nil {
		t.Fatal("worktree removal deleted the branch", err)
	}
	if _, err := s.RemoveWorktree(ctx, root, board.Worktrees[0].ID, board.Worktrees[0].RemovalKey); err == nil {
		t.Fatal("removed project root worktree")
	}
}

func TestCreateWorktreeUsesLocalBaseAndStatus(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	created, err := s.CreateWorktree(ctx, root, "feature/ui", "main", backend.WorkspaceStatusInProgress)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if created.Path != "" {
			_, _ = backend.Git(context.Background(), root, "worktree", "remove", "--", created.Path)
			_ = os.Remove(filepath.Dir(created.Path))
		}
	})
	if created.Path == "" || created.Branch != "feature/ui" || created.Current || created.Dirty || created.Status != backend.WorkspaceStatusInProgress {
		t.Fatalf("unexpected created worktree: %+v", created)
	}
	canonicalRoot, err := backend.CanonicalPath(root)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Dir(created.Path) != filepath.Join(filepath.Dir(canonicalRoot), filepath.Base(canonicalRoot)+"-worktrees") {
		t.Fatalf("worktree escaped expected sibling container: %s", created.Path)
	}
	if branch, detached := backend.CurrentBranch(ctx, created.Path); branch != "feature/ui" || detached {
		t.Fatalf("created worktree branch: %q detached=%t", branch, detached)
	}
	board, err := s.ListWorktrees(ctx, root)
	if err != nil || len(board.Worktrees) != 2 {
		t.Fatalf("board after create: %+v, %v", board, err)
	}
	if _, err := s.CreateWorktree(ctx, root, "feature/ui", "main", backend.WorkspaceStatusTodo); err == nil {
		t.Fatal("created an already existing branch/worktree")
	}
	if _, err := s.CreateWorktree(ctx, root, "../outside", "main", backend.WorkspaceStatusTodo); err == nil {
		t.Fatal("accepted an invalid branch name")
	}
	if _, err := s.CreateWorktree(ctx, root, "feature/bad-base", "missing", backend.WorkspaceStatusTodo); err == nil {
		t.Fatal("accepted a missing base branch")
	}
}

func TestCreateWorktreeRollsBackWhenStatusCannotPersist(t *testing.T) {
	s, root := repository(t)
	s.Projects.File = root
	if _, err := s.CreateWorktree(t.Context(), root, "feature/rollback", "main", backend.WorkspaceStatusInReview); err == nil {
		t.Fatal("accepted status persistence failure")
	}
	board, err := s.ListWorktrees(t.Context(), root)
	if err != nil || len(board.Worktrees) != 1 {
		t.Fatalf("worktree was not removed after safe rollback: %+v, %v", board, err)
	}
	if _, err := backend.Git(t.Context(), root, "show-ref", "--verify", "--quiet", "refs/heads/feature/rollback"); err == nil {
		t.Fatal("rollback left the newly created branch")
	}
}

func TestParseGitWorktreeList(t *testing.T) {
	entries := backend.ParseGitWorktreeList("worktree /tmp/main\x00HEAD abc\x00branch refs/heads/main\x00\x00worktree /tmp/feature\x00HEAD def\x00branch refs/heads/feature/ui\x00locked in use\x00\x00worktree /tmp/gone\x00prunable stale\x00\x00")
	if len(entries) != 3 {
		t.Fatalf("expected 3 entries, got %+v", entries)
	}
	if entries[0].Path != "/tmp/main" || entries[0].Branch != "main" || entries[0].Detached {
		t.Fatalf("unexpected main entry: %+v", entries[0])
	}
	if entries[1].Path != "/tmp/feature" || entries[1].Branch != "feature/ui" || !entries[1].Locked {
		t.Fatalf("unexpected linked entry: %+v", entries[1])
	}
	if entries[2].Path != "/tmp/gone" || !entries[2].Prunable {
		t.Fatalf("unexpected prunable entry: %+v", entries[2])
	}
}

func TestWorktreeBoardIdentityAndStatusPersistence(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	linkedPath := filepath.Join(t.TempDir(), "linked-feature")
	if _, err := backend.Git(ctx, root, "worktree", "add", "-b", "feature/board", linkedPath, "main"); err != nil {
		t.Fatal(err)
	}
	configPath := filepath.Join(t.TempDir(), "projects.json")
	s.Projects.File = configPath

	board, err := s.ListWorktrees(ctx, root)
	if err != nil || len(board.Worktrees) != 2 {
		t.Fatalf("worktrees: %+v, %v", board, err)
	}
	var mainTree, featureTree backend.GitWorktree
	for _, worktree := range board.Worktrees {
		if worktree.Current {
			mainTree = worktree
		}
		if worktree.Branch == "feature/board" {
			featureTree = worktree
		}
	}
	if mainTree.ID == "" || featureTree.ID == "" || mainTree.ID == featureTree.ID || !mainTree.Current || featureTree.Current {
		t.Fatalf("worktree identity/current selection: %+v", board.Worktrees)
	}
	if len(mainTree.ID) != 64 || featureTree.Status != backend.WorkspaceStatusInProgress {
		t.Fatalf("unexpected identity or default status: %+v %+v", mainTree, featureTree)
	}

	moved, err := s.MoveWorktrees(ctx, root, []string{featureTree.ID}, backend.WorkspaceStatusInReview)
	if err != nil {
		t.Fatal(err)
	}
	for _, worktree := range moved.Worktrees {
		if worktree.ID == featureTree.ID && worktree.Status != backend.WorkspaceStatusInReview {
			t.Fatalf("status did not move: %+v", worktree)
		}
	}

	if _, err := backend.Git(ctx, linkedPath, "switch", "dev"); err != nil {
		t.Fatal(err)
	}
	afterSwitch, err := s.ListWorktrees(ctx, root)
	if err != nil {
		t.Fatal(err)
	}
	var found *backend.GitWorktree
	for i := range afterSwitch.Worktrees {
		if afterSwitch.Worktrees[i].ID == featureTree.ID {
			found = &afterSwitch.Worktrees[i]
		}
	}
	if found == nil || found.ID != featureTree.ID || found.Branch != "dev" || found.Status != backend.WorkspaceStatusInReview {
		t.Fatalf("branch change altered worktree identity/status: %+v", found)
	}

	data, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatal(err)
	}
	var saved backend.SavedProjects
	if err := json.Unmarshal(data, &saved); err != nil {
		t.Fatal(err)
	}
	if saved.WorktreeStatuses[featureTree.ID] != backend.WorkspaceStatusInReview {
		t.Fatalf("status was not persisted: %+v", saved.WorktreeStatuses)
	}
}

func TestMoveWorktreesGuardsAndRollback(t *testing.T) {
	s, root := repository(t)
	board, err := s.ListWorktrees(t.Context(), root)
	if err != nil || len(board.Worktrees) != 1 {
		t.Fatalf("worktrees: %+v, %v", board, err)
	}
	id := board.Worktrees[0].ID
	if _, err := s.MoveWorktrees(t.Context(), root, []string{id}, "unknown"); err == nil {
		t.Fatal("accepted unknown status")
	}
	if _, err := s.MoveWorktrees(t.Context(), root, []string{"not-a-worktree"}, backend.WorkspaceStatusCompleted); err == nil {
		t.Fatal("accepted stale worktree ID")
	}
	if _, err := s.MoveWorktrees(t.Context(), root, []string{id, id}, backend.WorkspaceStatusCompleted); err == nil {
		t.Fatal("accepted duplicate worktree ID")
	}
	if _, err := s.MoveWorktrees(t.Context(), filepath.Join(root, "..", "unregistered"), []string{id}, backend.WorkspaceStatusCompleted); err == nil {
		t.Fatal("accepted unregistered repository")
	}

	s.Projects.File = root // Renaming a temporary file over the repository directory must fail.
	if _, err := s.MoveWorktrees(t.Context(), root, []string{id}, backend.WorkspaceStatusCompleted); err == nil {
		t.Fatal("accepted persistence failure")
	}
	current, err := s.ListWorktrees(t.Context(), root)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(current.Worktrees, func(worktree backend.GitWorktree) bool {
		return worktree.ID == id && worktree.Status == backend.WorkspaceStatusInProgress
	}) {
		t.Fatalf("failed persistence did not roll status back: %+v", current.Worktrees)
	}
}

func TestSelectWorktreeChecksMembershipAndPreservesBranches(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "linked")
	if _, err := backend.Git(ctx, root, "worktree", "add", path, "dev"); err != nil {
		t.Fatal(err)
	}
	board, err := s.ListWorktrees(ctx, root)
	canonical, _ := backend.CanonicalPath(root)
	if err != nil || board.RootPath != canonical || len(board.Worktrees) != 2 || !board.Worktrees[0].Primary || board.Worktrees[1].Primary || len(board.Branches) != 2 {
		t.Fatalf("board: %+v %v", board, err)
	}
	other, _ := repository(t)
	target := board.Worktrees[1]
	selectionOnly, err := backend.ReadWorktrees(s, ctx, root, target.ID)
	if err != nil || len(selectionOnly.Branches) != 0 || len(selectionOnly.Worktrees) != 1 || selectionOnly.Worktrees[0].Path != target.Path || selectionOnly.Worktrees[0].RemovalKey != "" {
		t.Fatalf("selection unexpectedly collected board data: %+v, %v", selectionOnly, err)
	}
	if _, err := other.SelectWorktree(ctx, other.Projects.Current, target.ID); err == nil {
		t.Fatal("accepted an ID from another repository")
	}
	if _, err := s.SelectWorktree(ctx, root, target.Path); err == nil {
		t.Fatal("accepted raw path instead of worktree ID")
	}
	s.Projects.Turns = map[string]int{root: 1}
	selected, err := s.SelectWorktree(ctx, root, target.ID)
	if err != nil || selected.Path != target.Path || selected.Branch != "dev" || !slices.Contains(s.Projects.Paths, selected.Path) {
		t.Fatalf("worktree selection: %+v %v", selected, err)
	}
	order := slices.Clone(s.Projects.Paths)
	if _, err := s.RemoveWorktree(ctx, target.Path, board.Worktrees[0].ID, board.Worktrees[0].RemovalKey); err == nil {
		t.Fatal("allowed removal of main tree through a linked worktree")
	}
	selected, err = s.SelectWorktree(ctx, target.Path, board.Worktrees[0].ID)
	if err != nil || selected.Path != root || selected.Branch != "main" || !slices.Equal(order, s.Projects.Paths) {
		t.Fatalf("unexpected checkout or reordered project list: %+v %v", selected, err)
	}
	s.Projects.WindowPaths = map[int]string{71: target.Path}
	if err := s.Projects.RemoveLinkedWorktree(ctx, root, target); err == nil {
		t.Fatal("removed after another window selected a stale board's card")
	}
	delete(s.Projects.WindowPaths, 71)
	if _, err := s.RemoveWorktree(ctx, root, target.ID, target.RemovalKey); err != nil || slices.Contains(s.Projects.Paths, target.Path) {
		t.Fatalf("stale recent path after removal: %v %v", s.Projects.Paths, err)
	}
	if _, err := s.SelectWorktree(ctx, root, target.ID); err == nil {
		t.Fatal("selected a deleted worktree")
	}
}

func TestWorktreeRejectsParentRepositoryAndIgnoredFileLoss(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	sub := filepath.Join(root, "sub")
	if err := os.Mkdir(sub, 0700); err != nil {
		t.Fatal(err)
	}
	s.Projects.Paths = append(s.Projects.Paths, sub)
	if _, err := s.ListWorktrees(ctx, sub); err == nil {
		t.Fatal("listed parent of registered subdirectory")
	}
	if _, err := s.CreateWorktree(ctx, sub, "example", "main", backend.WorkspaceStatusTodo); err == nil {
		t.Fatal("created under parent of registered subdirectory")
	}
	path := filepath.Join(t.TempDir(), "linked")
	if _, err := backend.Git(ctx, root, "worktree", "add", path, "dev"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, ".git", "info", "exclude"), []byte("local.txt\n"), 0600); err != nil {
		t.Fatal(err)
	}
	local := filepath.Join(path, "local.txt")
	if err := os.WriteFile(local, []byte("keep me"), 0600); err != nil {
		t.Fatal(err)
	}
	board, err := s.ListWorktrees(ctx, root)
	if err != nil || len(board.Worktrees) != 2 {
		t.Fatal(err)
	}
	if _, err := s.RemoveWorktree(ctx, root, board.Worktrees[1].ID, board.Worktrees[1].RemovalKey); err == nil {
		t.Fatal("deleted a worktree containing ignored files")
	}
	if data, err := os.ReadFile(local); err != nil || string(data) != "keep me" {
		t.Fatal("ignored file was lost")
	}
}

func TestWorktreeAliasUsesRegisteredSpelling(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "linked")
	if _, err := backend.Git(ctx, root, "worktree", "add", path, "dev"); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(t.TempDir(), "alias")
	if err := os.Symlink(path, alias); err != nil {
		t.Skip(err)
	}
	s.Projects.Paths = append(s.Projects.Paths, alias)
	board, err := s.ListWorktrees(ctx, alias)
	resolved, _ := backend.CanonicalPath(path)
	if err != nil || board.RootPath != resolved || board.RepositoryPath != alias || len(board.Worktrees) != 2 {
		t.Fatalf("alias board: %+v %v", board, err)
	}
	selection, err := s.SelectWorktree(ctx, root, board.Worktrees[1].ID)
	if err != nil || selection.Path != alias || len(selection.Recent) != 2 || selection.Recent[0].Path != root {
		t.Fatalf("alias selected: %+v %v", selection, err)
	}
}

func TestWorktreeRemovalRequiresConfirmedInstance(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	linked := filepath.Join(t.TempDir(), "linked")
	run := func(dir string, args ...string) {
		t.Helper()
		if _, err := backend.Git(ctx, dir, args...); err != nil {
			t.Fatalf("git %v: %v", args, err)
		}
	}
	listed := func() backend.GitWorktree {
		t.Helper()
		board, err := s.ListWorktrees(ctx, root)
		if err != nil || len(board.Worktrees) != 2 || board.Worktrees[1].RemovalKey == "" {
			t.Fatalf("missing linked worktree: %+v %v", board, err)
		}
		return board.Worktrees[1]
	}
	run(root, "worktree", "add", linked, "dev")
	original := listed()
	if listed().RemovalKey != original.RemovalKey {
		t.Fatal("refresh invalidated an unchanged confirmation")
	}
	if _, err := s.RemoveWorktree(ctx, root, original.ID, ""); err == nil {
		t.Fatal("accepted a missing confirmation")
	}
	run(linked, "switch", "-c", "feature/replacement")
	if err := s.Projects.RemoveLinkedWorktree(ctx, root, original); err == nil {
		t.Fatal("accepted a branch change after the service scan")
	}
	if _, err := s.RemoveWorktree(ctx, root, original.ID, original.RemovalKey); err == nil {
		t.Fatal("accepted a stale branch confirmation")
	}
	replaced := listed()
	run(root, "worktree", "remove", "--", linked)
	run(root, "worktree", "add", linked, replaced.Branch)
	if _, err := s.RemoveWorktree(ctx, root, replaced.ID, replaced.RemovalKey); err == nil {
		t.Fatal("removed a same-path replacement on an earlier confirmation")
	}
	fresh := listed()
	if fresh.ID != original.ID || fresh.RemovalKey == replaced.RemovalKey {
		t.Fatal("expected stable status ID but fresh instance after replacement")
	}
	run(linked, "switch", "--detach")
	run(linked, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "detached-only")
	detached := listed()
	if _, err := s.RemoveWorktree(ctx, root, detached.ID, detached.RemovalKey); err == nil {
		t.Fatal("lost a detached commit without a local branch or tag")
	}
	run(linked, "branch", "preserve-detached", "HEAD")
	if _, err := s.RemoveWorktree(ctx, root, detached.ID, detached.RemovalKey); err != nil {
		t.Fatal(err)
	}
}

func TestListWorktreesCancellation(t *testing.T) {
	s, root := repository(t)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := s.ListWorktrees(ctx, root); err == nil {
		t.Fatal("accepted cancelled worktree request")
	}
}
