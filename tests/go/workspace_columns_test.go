package backend_test

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"ttjl/work/internal/backend"
)

func TestWorkspaceColumnsMigrateWorktreesAtomically(t *testing.T) {
	s, root := repository(t)
	home := t.TempDir()
	for _, key := range []string{"HOME", "XDG_CONFIG_HOME", "AppData"} {
		t.Setenv(key, home)
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "com.ttjl.work", "projects.json")
	s.Projects.File = file
	ctx := t.Context()
	original := s.WorkspaceColumns()
	custom := backend.WorkspaceColumn{ID: "status-5", Label: "待验证", Color: "violet", Icon: "flag"}
	columns := append(slices.Clone(original), custom)
	if err := s.UpdateWorkspaceColumns(ctx, original, columns); err != nil {
		t.Fatal(err)
	}
	if err := s.UpdateWorkspaceColumns(ctx, original, original[:1]); err == nil {
		t.Fatal("stale editor overwrote another window")
	}
	created, err := s.CreateWorktree(ctx, root, "feature/custom", "main", custom.ID)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = backend.Git(context.Background(), root, "worktree", "remove", "--", created.Path)
		_ = os.Remove(filepath.Dir(created.Path))
	})
	if created.Status != custom.ID {
		t.Fatal(created)
	}
	s.Projects = backend.NewProjectStore()
	if !slices.Equal(s.WorkspaceColumns(), columns) || s.Projects.WorktreeStatuses[created.ID] != custom.ID {
		t.Fatal("status definitions or assignments lost after restart")
	}
	s.Projects.File = root
	if err := s.UpdateWorkspaceColumns(ctx, columns, original); err == nil || !slices.Equal(s.WorkspaceColumns(), columns) || s.Projects.WorktreeStatuses[created.ID] != custom.ID {
		t.Fatal("failed save did not roll back both columns and assignments")
	}
	s.Projects.File = file
	if err := s.UpdateWorkspaceColumns(ctx, columns, original); err != nil {
		t.Fatal(err)
	}
	if _, err := s.MoveWorktrees(ctx, root, []string{created.ID}, custom.ID); err == nil {
		t.Fatal("moved into deleted column")
	}
	if _, err := s.CreateWorktree(ctx, root, "invalid", "main", custom.ID); err == nil {
		t.Fatal("created in deleted column")
	}
	withoutDefault := []backend.WorkspaceColumn{original[0], original[2], original[3]}
	if err := s.UpdateWorkspaceColumns(ctx, original, withoutDefault); err != nil {
		t.Fatal(err)
	}
	s.Projects = backend.NewProjectStore()
	board, err := s.ListWorktrees(ctx, root)
	if err != nil || len(board.Worktrees) != 2 || board.Worktrees[0].Status != backend.WorkspaceStatusInReview || board.Worktrees[1].Status != backend.WorkspaceStatusCompleted {
		t.Fatalf("deleted column must fall back to right neighbor or previous last: %+v %v", board, err)
	}
}

func TestWorkspaceColumnsValidation(t *testing.T) {
	s := &backend.AppService{Projects: &backend.ProjectStore{}}
	initial := s.WorkspaceColumns()
	for _, bad := range [][]backend.WorkspaceColumn{
		nil,
		{initial[0], initial[0]},
		{{ID: "pin", Label: "A", Color: "neutral", Icon: "circle"}},
		{{ID: "status-4", Label: "  ", Color: "neutral", Icon: "circle"}},
		{{ID: "status-4", Label: strings.Repeat("🌐", 17), Color: "neutral", Icon: "circle"}},
		{{ID: "todo", Label: "A", Color: "missing", Icon: "circle"}},
		{{ID: "todo", Label: "A", Color: "neutral", Icon: "none"}},
	} {
		if err := s.UpdateWorkspaceColumns(t.Context(), initial, bad); err == nil {
			t.Fatalf("accepted malformed columns %+v", bad)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := s.UpdateWorkspaceColumns(ctx, initial, initial[:1]); err == nil {
		t.Fatal("accepted canceled write")
	}
	if !slices.Equal(initial, s.WorkspaceColumns()) {
		t.Fatal("changed definitions after rejection")
	}
	if err := s.UpdateWorkspaceColumns(t.Context(), initial, initial[:1]); err != nil {
		t.Fatal(err)
	}
	initial[0].Label = "changed"
	if s.WorkspaceColumns()[0].Label == "changed" {
		t.Fatal("retained caller's slice")
	}
}
