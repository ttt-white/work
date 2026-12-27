package backend_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

func fileScope(dir string) backend.WorkspaceFileScope {
	return backend.WorkspaceFileScope{Path: dir, Branch: "main"}
}
func workspaceRows(t *testing.T, s *backend.AppService, root, dir string) map[string]backend.WorkspaceFileEntry {
	t.Helper()
	rows, e := s.ListWorkspaceDirectory(t.Context(), root, dir)
	if e != nil {
		t.Fatal(e)
	}
	out := map[string]backend.WorkspaceFileEntry{}
	for _, row := range rows {
		out[row.Path] = row
	}
	return out
}
func TestWorkspaceDirectoryAndCopy(t *testing.T) {
	s, dir := repository(t)
	ctx := t.Context()
	scope := fileScope(dir)
	edit := func(kind, path, target, version string) backend.WorkspaceFileResult {
		t.Helper()
		r, e := s.EditWorkspaceItem(ctx, scope, backend.WorkspaceFileAction{Kind: kind, Path: path, Target: target, Version: version})
		if e != nil {
			t.Fatal(e)
		}
		return r
	}
	for _, folder := range []string{"folder", "empty", ".docs"} {
		edit("create-folder", folder, "", "")
	}
	name := "folder/中文 [a].txt"
	edit("create-file", name, "", "")
	if e := s.WriteFile(ctx, dir, name, "", "hello"); e != nil {
		t.Fatal(e)
	}
	if err := os.WriteFile(filepath.Join(dir, ".gitignore"), []byte("empty/\n"), 0600); err != nil {
		t.Fatal(err)
	}
	root := workspaceRows(t, s, dir, "")
	if _, ok := root[".git"]; ok || !root["empty"].Directory || !root["empty"].Ignored || root["folder"].Ignored || !root[".docs"].Directory {
		t.Fatalf("invalid listing %+v", root)
	}
	row := workspaceRows(t, s, dir, "folder")[name]
	if row.Version == "" {
		t.Fatal("missing file", row)
	}
	copy1 := edit("duplicate", name, "folder", row.Version)
	copy2 := edit("duplicate", name, "folder", row.Version)
	if copy1.Path != "folder/中文 [a] copy.txt" || copy2.Path != "folder/中文 [a] copy 2.txt" {
		t.Fatal(copy1, copy2)
	}
	for _, action := range []backend.WorkspaceFileAction{{Kind: "move", Path: name, Target: copy1.Path, Version: row.Version}, {Kind: "create-file", Path: name}, {Kind: "move", Path: name, Target: ".git/config", Version: row.Version}, {Kind: "move", Path: "folder", Target: "folder/sub", Version: root["folder"].Version}} {
		if _, e := s.EditWorkspaceItem(ctx, scope, action); e == nil {
			t.Fatalf("allowed %+v", action)
		}
	}
	if text, e := s.ReadFile(ctx, dir, copy1.Path); e != nil || text != "hello" {
		t.Fatal(text, e)
	}
	moved := edit("move", name, ".docs/moved.txt", row.Version)
	if text, e := s.ReadFile(ctx, dir, moved.Path); e != nil || text != "hello" {
		t.Fatal(text, e)
	}
	if e := s.WriteFile(ctx, dir, moved.Path, "hello", "different"); e != nil {
		t.Fatal(e)
	}
	if _, e := s.EditWorkspaceItem(ctx, scope, backend.WorkspaceFileAction{Kind: "move", Path: moved.Path, Target: name, Version: moved.Version}); !errors.Is(e, backend.ErrWorkspaceFileStale) {
		t.Fatal(e)
	}
	edit("move", "folder", "archive", workspaceRows(t, s, dir, "")["folder"].Version)
	if len(workspaceRows(t, s, dir, "archive")) != 2 {
		t.Fatal("directory move failed")
	}
}
func TestWorkspaceFileScopeAndLinks(t *testing.T) {
	s, dir := repository(t)
	ctx := t.Context()
	scope := fileScope(dir)
	other := t.TempDir()
	for name, path := range map[string]string{"link": other, "内部": ".git"} {
		if e := os.Symlink(path, filepath.Join(dir, name)); e != nil {
			t.Skip(e)
		}
	}
	for _, path := range []string{".git", ".GiT", "../", "link", "内部", other} {
		if _, e := s.ListWorkspaceDirectory(ctx, dir, path); e == nil {
			t.Fatal("listed", path)
		}
		if _, e := s.EditWorkspaceItem(ctx, scope, backend.WorkspaceFileAction{Kind: "create-file", Path: path + "/data"}); e == nil {
			t.Fatal("wrote", path)
		}
	}
	if _, e := s.ReadFile(ctx, dir, "内部/config"); e == nil {
		t.Fatal("read .git through link")
	}
	if _, e := s.ListWorkspaceDirectory(ctx, other, ""); e == nil {
		t.Fatal("listed unapproved path")
	}
	for _, wrong := range []backend.WorkspaceFileScope{{Path: other}, {Path: dir}, {Path: dir, Branch: "dev"}, {Path: dir, Branch: "main", Detached: true}} {
		if _, e := s.EditWorkspaceItem(ctx, wrong, backend.WorkspaceFileAction{Kind: "create-file", Path: "x"}); e == nil {
			t.Fatal("created under stale workspace", wrong)
		}
	}
	s.Projects.Turns = map[string]int{dir: 1}
	if _, e := s.CreateMarkdown(ctx, scope, ""); e == nil {
		t.Fatal("created file while busy")
	}
	s.Projects.Turns = nil
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, e := s.CreateMarkdown(cancelled, scope, ""); e == nil {
		t.Fatal("created while cancelled")
	}
}
func TestWorkspaceFileTrashUndo(t *testing.T) {
	s, dir := repository(t)
	ctx := t.Context()
	scope := fileScope(dir)
	trash := filepath.Join(t.TempDir(), "item")
	created, e := s.EditWorkspaceItem(ctx, scope, backend.WorkspaceFileAction{Kind: "create-file", Path: "file"})
	if e != nil {
		t.Fatal(e)
	}
	trashItem := func(path string) (string, error) { return trash, os.Rename(path, trash) }
	req := backend.WorkspaceFileAction{Kind: "trash", Path: "file", Version: "bad"}
	if _, e := backend.EditWorkspaceItem(s, ctx, scope, req, trashItem); !errors.Is(e, backend.ErrWorkspaceFileStale) {
		t.Fatal(e)
	}
	req.Version = created.Version
	result, e := backend.EditWorkspaceItem(s, ctx, scope, req, trashItem)
	if e != nil || result.RestoreID == "" {
		t.Fatal(result, e)
	}
	restore := backend.WorkspaceFileAction{Kind: "restore", Path: "file", Version: result.RestoreID}
	if e := os.WriteFile(filepath.Join(dir, "file"), []byte("other"), 0600); e != nil {
		t.Fatal(e)
	}
	if _, e := s.EditWorkspaceItem(ctx, scope, restore); e == nil {
		t.Fatal("overwrote external file")
	}
	if text, _ := s.ReadFile(ctx, dir, "file"); text != "other" {
		t.Fatal(text)
	}
	if e := os.Remove(filepath.Join(dir, "file")); e != nil {
		t.Fatal(e)
	}
	if _, e := s.EditWorkspaceItem(ctx, scope, restore); e != nil {
		t.Fatal(e)
	}
	if _, e := s.EditWorkspaceItem(ctx, scope, restore); e == nil {
		t.Fatal("reused receipt")
	}
}
func TestWorkspaceMarkdownTemplates(t *testing.T) {
	s, dir := repository(t)
	ctx := t.Context()
	scope := fileScope(dir)
	if templates, e := s.MarkdownTemplates(ctx, dir); e != nil || len(templates) > 0 {
		t.Fatal(templates, e)
	}
	for _, name := range []string{"daily/diary.MDX", "node_modules/invalid.md", "not.txt", ".git/blocked.md", "a.markdown", strings.Repeat("deep/", 9) + "hidden.md"} {
		file := filepath.Join(dir, backend.MarkdownTemplateRoot, name)
		if e := os.MkdirAll(filepath.Dir(file), 0700); e != nil {
			t.Fatal(e)
		}
		if e := os.WriteFile(file, []byte("# {{ title }}\n{{filename}} {{unknown}}"), 0600); e != nil {
			t.Fatal(e)
		}
	}
	_ = os.Symlink("a.markdown", filepath.Join(dir, backend.MarkdownTemplateRoot, "link.md"))
	if templates, e := s.MarkdownTemplates(ctx, dir); e != nil || strings.Join(templates, ",") != "a.markdown,daily/diary.MDX" {
		t.Fatal(templates, e)
	}
	for _, invalid := range []string{"link.md", "not.txt", "node_modules/invalid.md", ".git/blocked.md", "../../notes.md"} {
		if _, e := s.CreateMarkdown(ctx, scope, invalid); e == nil {
			t.Fatal("used invalid template", invalid)
		}
	}
	blank, e := s.CreateMarkdown(ctx, scope, "")
	if e != nil || blank.Path != "untitled.md" || blank.Receipt == "" {
		t.Fatal(blank, e)
	}
	doc, e := s.CreateMarkdown(ctx, scope, "daily/diary.MDX")
	if e != nil || doc.Path != "untitled-2.md" || doc.Receipt != "" {
		t.Fatal(doc, e)
	}
	if text, e := s.ReadFile(ctx, dir, doc.Path); e != nil || text != "# Untitled 2\nuntitled-2.md {{unknown}}" {
		t.Fatal(text, e)
	}
	if text := backend.ApplyMarkdownTemplate("{{date}} {{ time }} {{datetime}}", "untitled.md", time.Date(2026, 1, 2, 3, 4, 5, 0, time.Local)); text != "2026-01-02 03:04 2026-01-02 03:04" {
		t.Fatal(text)
	}
	if e := s.FinishBlankMarkdown(ctx, blank.Receipt, true); e != nil {
		t.Fatal(e)
	}
	if _, e := os.Stat(filepath.Join(dir, blank.Path)); !errors.Is(e, os.ErrNotExist) {
		t.Fatal("blank still present", e)
	}
	for _, external := range []string{"", "external"} {
		next, e := s.CreateMarkdown(ctx, scope, "")
		if e != nil {
			t.Fatal(e)
		}
		name := filepath.Join(dir, next.Path)
		if e := os.Rename(name, name+".old"); e != nil {
			t.Fatal(e)
		}
		if e := os.WriteFile(name, []byte(external), 0600); e != nil {
			t.Fatal(e)
		}
		if e := s.FinishBlankMarkdown(ctx, next.Receipt, true); e != nil {
			t.Fatal(e)
		}
		if got, e := s.ReadFile(ctx, dir, next.Path); e != nil || got != external {
			t.Fatal("lost external replacement", e)
		}
	}
	canonical, _ := filepath.EvalSymlinks(dir)
	root, _ := os.OpenRoot(canonical)
	defer root.Close()
	if path, e := backend.SelectedMarkdownPath(root, filepath.Join(dir, doc.Path)); e != nil || path != doc.Path {
		t.Fatal(path, e)
	}
	out := filepath.Join(t.TempDir(), "outside.md")
	if e := os.WriteFile(out, nil, 0600); e != nil {
		t.Fatal(e)
	}
	if _, e := backend.SelectedMarkdownPath(root, out); e == nil {
		t.Fatal("outside file")
	}
}

func TestWorkspaceMarkdownImageImport(t *testing.T) {
	s, root, run, write := testGitWorkspace(t)
	ctx := t.Context()
	if err := os.Mkdir(filepath.Join(root, "docs"), 0755); err != nil {
		t.Fatal(err)
	}
	write("docs/note.md", "test")
	write("docs/图 1.png", "keep")
	source := filepath.Join(t.TempDir(), "图 1.png")
	data := makeTestPNG(t, 4, 4)
	if err := os.WriteFile(source, data, 0644); err != nil {
		t.Fatal(err)
	}
	name, err := backend.ImportMarkdownImage(s, ctx, fileScope(root), "docs/note.md", source)
	if err != nil || name != "图 1 copy.png" {
		t.Fatal(name, err)
	}
	if bytes, err := os.ReadFile(filepath.Join(root, "docs", name)); err != nil || string(bytes) != string(data) {
		t.Fatal("wrong bytes", err)
	}
	if bytes, err := os.ReadFile(filepath.Join(root, "docs", "图 1.png")); err != nil || string(bytes) != "keep" {
		t.Fatal("existing image changed", err)
	}
	for _, doc := range []string{"docs/../docs/note.md", "missing.md", "docs/图 1.png"} {
		if _, err := backend.ImportMarkdownImage(s, ctx, fileScope(root), doc, source); err == nil {
			t.Errorf("unexpected target %q", doc)
		}
	}
	run("switch", "dev")
	if _, err := backend.ImportMarkdownImage(s, ctx, fileScope(root), "docs/note.md", source); err == nil {
		t.Fatal("accepted stale branch")
	}
}
