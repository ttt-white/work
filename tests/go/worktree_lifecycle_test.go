package backend_test

import (
	"os"
	"path/filepath"
	"testing"
	"ttjl/work/internal/backend"
)

func TestReviewWorktreePreflight(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	base := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, ".git", "info", "exclude"), []byte("local.txt\n"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, branch := range []string{"one", "two"} {
		if _, err := backend.Git(ctx, root, "worktree", "add", "-b", branch, filepath.Join(base, branch), "main"); err != nil {
			t.Fatal(err)
		}
	}
	second := filepath.Join(base, "two", "local.txt")
	if err := os.WriteFile(second, []byte("local data"), 0600); err != nil {
		t.Fatal(err)
	}
	board, err := s.ListWorktrees(ctx, root)
	if err != nil {
		t.Fatal(err)
	}
	trees := map[string]backend.GitWorktree{}
	for _, w := range board.Worktrees {
		if !w.Primary {
			trees[w.Branch] = w
			t.Logf("before action: branch=%s dirty=%v locked=%v current=%v", w.Branch, w.Dirty, w.Locked, w.Current)
			if w.Dirty || w.Current || w.Locked || w.RemovalKey == "" {
				t.Fatal("not eligible for clean-up")
			}
		}
	}
	if len(trees) != 2 {
		t.Fatal("invalid fixture")
	}
	var batch []backend.CleanupTarget
	for _, name := range []string{"one", "two"} {
		w := trees[name]
		batch = append(batch, backend.CleanupTarget{Repository: root, ID: w.ID, RemovalKey: w.RemovalKey})
	}
	if err := s.PreflightWorktrees(ctx, batch[:1]); err != nil {
		t.Fatal(err)
	}
	if err := s.PreflightWorktrees(ctx, batch); err == nil {
		t.Fatal("ignored data must block the batch")
	}
	if _, err := os.Stat(filepath.Join(base, "one")); err != nil {
		t.Fatal(err)
	}
	if row, err := s.InspectWorkspaceSpace(ctx, root, trees["two"].ID, false); err != nil || row.Life == nil || row.Life.Block == "" || row.Life.Created == 0 {
		t.Fatal(err, row)
	}
	if data, err := os.ReadFile(second); err != nil || string(data) != "local data" {
		t.Fatal("ignored file changed")
	}
}
