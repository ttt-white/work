package backend_test

import (
	"os"
	"path/filepath"
	"testing"
	"ttjl/work/internal/backend"
)

func TestReviewBranchSave(t *testing.T) {
	s, dir := repository(t)
	ctx := t.Context()
	file := filepath.Join(dir, "notes.md")
	row := func(args ...string) string {
		x, err := backend.Git(ctx, dir, args...)
		if err != nil {
			t.Fatal(err)
		}
		return x
	}
	if err := os.WriteFile(file, []byte("base"), 0644); err != nil {
		t.Fatal(err)
	}
	row("add", "notes.md")
	row("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "base")
	row("branch", "feature")
	doc, err := s.ReadEditorDocument(ctx, dir, "notes.md", "")
	if err != nil || doc.Identity == "" {
		t.Fatal(err)
	}
	scope := backend.EditorScope{Workspace: backend.WorkspaceFileScope{Path: dir, Branch: "main"}, Identity: doc.Identity}
	if d, e := s.ReadRecoverySource(ctx, scope, "notes.md"); e != nil || d.Version != doc.Version {
		t.Fatal(d, e)
	}
	if e := s.RecoverEditorCopy(ctx, scope, "notes.copy", "draft"); e != nil {
		t.Fatal(e)
	}
	for _, p := range []string{"notes.copy", "notes.md", "../outside", ".git/config"} {
		if e := s.RecoverEditorCopy(ctx, scope, p, "overwrite"); e == nil {
			t.Fatal(p)
		}
	}
	if err := os.Remove(filepath.Join(dir, "notes.copy")); err != nil {
		t.Fatal(err)
	}
	if _, err = s.SwitchBranch(ctx, dir, "main", "feature", "local"); err != nil {
		t.Fatal(err)
	}
	if _, err = s.SaveEditorText(ctx, scope, "notes.md", doc.Content, "draft"); err == nil {
		t.Fatal("cross branch write")
	}
	if _, err = s.ReadRecoverySource(ctx, scope, "notes.md"); err == nil {
		t.Fatal("cross branch recovery")
	}
	if err = s.RecoverEditorCopy(ctx, scope, "more.md", "draft"); err == nil {
		t.Fatal("cross branch copy")
	}
	if now, e := os.ReadFile(file); e != nil || string(now) != "base" {
		t.Fatal(e, string(now))
	}
	scope.Workspace.Branch = "feature"
	stale := scope
	stale.Identity = "different"
	if _, err = s.SaveEditorText(ctx, stale, "notes.md", doc.Content, "draft"); err == nil {
		t.Fatal("changed directory")
	}
	if _, err = s.SaveEditorText(ctx, scope, "notes.md", "changed", "draft"); err == nil {
		t.Fatal("changed content")
	}
	if _, err = s.SaveEditorText(ctx, scope, "notes.md", doc.Content, "draft"); err != nil {
		t.Fatal(err)
	}
}
