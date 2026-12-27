package backend_test

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"ttjl/work/internal/backend"
)

func explorerFixture(t *testing.T, dir, name, body string) string {
	t.Helper()
	file := filepath.Join(dir, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(file), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(body), 0644); err != nil {
		t.Fatal(err)
	}
	return file
}

func TestExplorerNestedCreateAndNotebook(t *testing.T) {
	s, dir := repository(t)
	ctx := t.Context()
	scope := fileScope(dir)
	edit := func(kind, name string) (backend.WorkspaceFileResult, error) {
		return s.EditWorkspaceItem(ctx, scope, backend.WorkspaceFileAction{Kind: kind, Path: name})
	}
	notebook, err := edit("create-file", "研究/子目录/示例.IPYNB")
	if err != nil {
		t.Fatal(err)
	}
	text, err := s.ReadFile(ctx, dir, notebook.Path)
	var doc struct {
		Cells []struct {
			ID   string `json:"id"`
			Kind string `json:"cell_type"`
		} `json:"cells"`
		Version int `json:"nbformat"`
	}
	if err != nil || json.Unmarshal([]byte(text), &doc) != nil || doc.Version != 4 || len(doc.Cells) != 1 || doc.Cells[0].ID != "cell-1" || doc.Cells[0].Kind != "code" || !strings.HasSuffix(text, "\n") {
		t.Fatal(text, err)
	}
	if _, err = edit("create-folder", "研究/另一层/空目录"); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{notebook.Path, "研究/.git/x", "../outside", "研究//bad", "/bad", "研究/子目录/示例.IPYNB/x"} {
		if _, err := edit("create-file", bad); err == nil {
			t.Fatal("accepted", bad)
		}
	}
	explorerFixture(t, dir, notebook.Path, "newer")
	r := workspaceRows(t, s, dir, "研究/子目录")[notebook.Path]
	if _, err := backend.EditWorkspaceItem(s, ctx, scope, backend.WorkspaceFileAction{Kind: "trash", Path: r.Path, Version: r.Version, UndoCreate: true}, func(string) (string, error) { t.Fatal("trashed changed notebook"); return "", nil }); !errors.Is(err, backend.ErrWorkspaceFileStale) {
		t.Fatal(err)
	}
}

func TestExplorerDropAuthorizationAndCollision(t *testing.T) {
	s, dir := repository(t)
	scope := fileScope(dir)
	ctx := t.Context()
	outside := t.TempDir()
	source := explorerFixture(t, outside, "sample.txt", "incoming")
	explorerFixture(t, outside, "pkg.v1/sub/one.txt", "one")
	explorerFixture(t, dir, "target/sample.txt", "existing")
	explorerFixture(t, dir, "target/pkg.v1/old.txt", "old")
	sources := []string{source, filepath.Join(outside, "pkg.v1"), source}
	drop := func(window int) string { return backend.RecordWorkspaceDrop(s, window, scope, sources) }
	consume := func(token string) (backend.WorkspaceImportResult, error) {
		return s.ImportWorkspaceDrop(ctx, scope, "target", token)
	}
	if _, err := consume("anything"); err == nil {
		t.Fatal("unapproved drop")
	}
	if _, err := consume(drop(5)); err == nil {
		t.Fatal("other window")
	}
	old := drop(0)
	token := drop(0)
	if _, err := consume(old); err == nil {
		t.Fatal("replaced drop")
	}
	result, err := consume(token)
	if err != nil || len(result.Failures) > 0 || !slices.Equal(result.Imported, []string{"target/sample copy.txt", "target/pkg.v1 copy", "target/sample copy 2.txt"}) {
		t.Fatal(result, err)
	}
	if _, err := consume(token); err == nil {
		t.Fatal("repeated drop")
	}
	for name, want := range map[string]string{"sample.txt": "existing", "sample copy.txt": "incoming", "sample copy 2.txt": "incoming", "pkg.v1/old.txt": "old", "pkg.v1 copy/sub/one.txt": "one"} {
		text, err := s.ReadFile(ctx, dir, "target/"+name)
		if err != nil || text != want {
			t.Fatal(name, text, err)
		}
	}
	if _, err := s.ImportWorkspaceDrop(ctx, scope, ".git", drop(0)); err == nil {
		t.Fatal(".git target")
	}
	if _, err := s.ImportWorkspaceDrop(ctx, backend.WorkspaceFileScope{Path: dir, Branch: "dev"}, "target", drop(0)); err == nil {
		t.Fatal("other branch")
	}
	s.Projects.Turns = map[string]int{dir: 1}
	if result, err := consume(drop(0)); err == nil && len(result.Imported) > 0 {
		t.Fatal("import while busy")
	}
}

func TestExplorerDropRejectsLinksAndPartialTrees(t *testing.T) {
	s, dir := repository(t)
	scope := fileScope(dir)
	outside := t.TempDir()
	source := explorerFixture(t, outside, "drop/safe.txt", "safe")
	explorerFixture(t, outside, "other/.git/config", "never")
	if err := os.Symlink(source, filepath.Join(outside, "drop/link")); err != nil {
		t.Skip(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "link")); err != nil {
		t.Fatal(err)
	}
	paths := []string{filepath.Dir(source), filepath.Join(outside, "other"), filepath.Join(outside, "drop/link"), dir, source}
	drop := func() string { return backend.RecordWorkspaceDrop(s, 0, scope, paths) }
	result, err := s.ImportWorkspaceDrop(t.Context(), scope, "", drop())
	if err != nil || len(result.Failures) != 4 || !slices.Equal(result.Imported, []string{"safe.txt"}) {
		t.Fatal(result, err)
	}
	for name := range workspaceRows(t, s, dir, "") {
		if name != "safe.txt" && name != "link" {
			t.Fatal("published failed import", name)
		}
	}
	result, err = s.ImportWorkspaceDrop(t.Context(), scope, "link", drop())
	if err == nil && len(result.Imported) > 0 {
		t.Fatal("wrote through link")
	}
}

func TestExplorerActivatedLinks(t *testing.T) {
	s, dir := repository(t)
	explorerFixture(t, dir, "real/f.txt", "hello")
	ctx := t.Context()
	for name, target := range map[string]string{"link": "real", "self": ".", "blocked": ".git", "outside": t.TempDir(), "file": "real/f.txt", "broken": "missing"} {
		if err := os.Symlink(target, filepath.Join(dir, name)); err != nil {
			t.Skip(err)
		}
	}
	rows := workspaceRows(t, s, dir, "")
	if _, err := s.ListLinkedWorkspaceDirectory(ctx, dir, "link"); err == nil {
		t.Fatal("implicit grant")
	}
	for _, path := range []string{"outside", "self", "blocked", "broken", "real"} {
		if _, err := s.OpenWorkspaceLink(ctx, dir, path, rows[path].Version); err == nil {
			t.Fatal(path)
		}
	}
	if _, err := s.OpenWorkspaceLink(ctx, dir, "link", "stale"); err == nil {
		t.Fatal("stale link")
	}
	if folder, err := s.OpenWorkspaceLink(ctx, dir, "link", rows["link"].Version); err != nil || !folder {
		t.Fatal(folder, err)
	}
	list, err := s.ListLinkedWorkspaceDirectory(ctx, dir, "link")
	if err != nil || len(list) != 1 || list[0].Path != "link/f.txt" || !list[0].Linked {
		t.Fatal(list, err)
	}
	if folder, err := s.OpenWorkspaceLink(ctx, dir, "file", rows["file"].Version); err != nil || folder {
		t.Fatal(folder, err)
	}
	for _, path := range []string{"link/f.txt", "file"} {
		doc, err := s.ReadEditorDocument(ctx, dir, path, "")
		if err != nil || doc.Content != "hello" || !doc.Linked {
			t.Fatal(doc, err)
		}
		if err := s.WriteFile(ctx, dir, path, "hello", "changed"); err == nil {
			t.Fatal("wrote through link")
		}
	}
	if err := os.Remove(filepath.Join(dir, "link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(".git", filepath.Join(dir, "link")); err != nil {
		t.Fatal(err)
	}
	if _, err = s.ListLinkedWorkspaceDirectory(ctx, dir, "link"); err == nil {
		t.Fatal("retargeted link")
	}
	if _, err = s.ReadEditorDocument(ctx, dir, "link/config", ""); err == nil {
		t.Fatal("read through retargeted link")
	}
}

func TestExplorerSparseCheckout(t *testing.T) {
	s, dir := repository(t)
	ctx := t.Context()
	for _, file := range []string{"root.txt", "唯一/inside.txt", "elsewhere/absent.txt"} {
		explorerFixture(t, dir, file, "x")
	}
	for _, args := range [][]string{{"add", "."}, {"-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "paths"}, {"sparse-checkout", "init", "--cone"}, {"sparse-checkout", "set", "唯一"}} {
		if _, err := backend.Git(ctx, dir, args...); err != nil {
			t.Fatal(args, err)
		}
	}
	details, err := s.WorkspaceDetails(ctx, dir, "main", false)
	if err != nil || !details.IsSparse || !slices.Equal(details.SparseDirectories, []string{"唯一"}) || slices.Contains(details.Files, "elsewhere/absent.txt") || !slices.Contains(details.Files, "root.txt") {
		t.Fatal(details, err)
	}
}

func TestExplorerNestedLinksAndOrdinaryReplacement(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	explorerFixture(t, root, "real/target/value.txt", "old")
	if e := os.Symlink("real", filepath.Join(root, "outer")); e != nil {
		t.Skip(e)
	}
	if e := os.Symlink("target", filepath.Join(root, "real/inner")); e != nil {
		t.Fatal(e)
	}
	activate := func(path, version string) {
		t.Helper()
		if dir, err := s.OpenWorkspaceLink(ctx, root, path, version); err != nil || !dir {
			t.Fatal(path, err)
		}
	}
	outer := workspaceRows(t, s, root, "")["outer"]
	activate("outer", outer.Version)
	rows, err := s.ListLinkedWorkspaceDirectory(ctx, root, "outer")
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if row.Path == "outer/inner" {
			activate(row.Path, row.Version)
		}
	}
	if rows, err = s.ListLinkedWorkspaceDirectory(ctx, root, "outer/inner"); err != nil || len(rows) != 1 || !rows[0].Linked {
		t.Fatal(rows, err)
	}
	// The inner link and its target retain their inodes, only the outer grant has changed.
	if err = os.Rename(filepath.Join(root, "outer"), filepath.Join(root, "old-outer")); err != nil {
		t.Fatal(err)
	}
	if err = os.Symlink("real", filepath.Join(root, "outer")); err != nil {
		t.Fatal(err)
	}
	if _, err = s.ListLinkedWorkspaceDirectory(ctx, root, "outer/inner"); !errors.Is(err, backend.ErrWorkspaceFileStale) {
		t.Fatal("accepted child of replaced link", err)
	}
	if _, err = s.ListLinkedWorkspaceDirectory(ctx, root, "outer/inner"); err == nil {
		t.Fatal("stale child survived")
	}
	activate("outer", workspaceRows(t, s, root, "")["outer"].Version)
	if err = os.Remove(filepath.Join(root, "outer")); err != nil {
		t.Fatal(err)
	}
	explorerFixture(t, root, "outer/value.txt", "replacement")
	doc, err := s.ReadEditorDocument(ctx, root, "outer/value.txt", "")
	if err != nil || doc.Linked || doc.Content != "replacement" {
		t.Fatal(doc, err)
	}
}

func TestExplorerFolderReviewAndDropExpireOnSwitch(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	scope := fileScope(root)
	explorerFixture(t, root, "child/note.txt", "demo")
	review, err := s.ReviewWorkspaceFolder(ctx, root, "child")
	if err != nil || review.Git || review.Version == "" {
		t.Fatal(review, err)
	}
	source := explorerFixture(t, t.TempDir(), "incoming.txt", "data")
	token := backend.RecordWorkspaceDrop(s, 0, scope, []string{source})
	for _, path := range []string{t.TempDir(), root} {
		if err := s.Projects.SelectPath(0, path); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.AddWorkspaceFolder(ctx, root, review); !errors.Is(err, backend.ErrWorkspaceFileStale) {
		t.Fatal(err)
	}
	if _, err := s.ImportWorkspaceDrop(ctx, scope, "child", token); err == nil {
		t.Fatal("accepted a stale file drop")
	}
	if _, err := s.ReviewWorkspaceFolder(ctx, root, "../"); err == nil {
		t.Fatal("outside folder")
	}
	review, err = s.ReviewWorkspaceFolder(ctx, root, "child")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := backend.Git(ctx, filepath.Join(root, "child"), "init", "-b", "nested"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AddWorkspaceFolder(ctx, root, review); !errors.Is(err, backend.ErrWorkspaceFileStale) {
		t.Fatal("folder became a repository", err)
	}
	review, err = s.ReviewWorkspaceFolder(ctx, root, "child")
	if err != nil || !review.Git {
		t.Fatal(review, err)
	}
	workspace, err := s.AddWorkspaceFolder(ctx, root, review)
	if err != nil || workspace.Path != filepath.Join(root, "child") || workspace.Branch != "nested" {
		t.Fatal(workspace.Path, err)
	}
}

func TestExplorerGitSearchListing(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	scope := fileScope(root)
	explorerFixture(t, root, ".gitignore", "vendor/\n*.tmp\n")
	for _, name := range []string{"a[1]/file.ts", "a1/wrong.ts", "a[1]/hidden/.local.txt", "a[1]/.dot/file.txt", "a[1]/vendor/generated.ts", "a[1]/keep.tmp", "a[1]/track.tmp", "a[1]/.work-save-draft", "a[1]/node_modules/no.js", "a[1]/removed.ts"} {
		explorerFixture(t, root, name, "needle")
	}
	if _, err := backend.Git(ctx, root, "--literal-pathspecs", "add", "-f", "a[1]/track.tmp", "a[1]/removed.ts"); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(root, "a[1]/removed.ts")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(root, "a1"), filepath.Join(root, "a[1]/alias")); err != nil {
		t.Skip(err)
	}
	visible, err := s.ListExplorerFiles(ctx, scope, "a[1]", false, false)
	if err != nil || len(visible.Paths) != 2 || !slices.Contains(visible.Paths, "a[1]/file.ts") || !slices.Contains(visible.Paths, "a[1]/track.tmp") || len(visible.Ignored) > 0 || visible.Truncated {
		t.Fatal(visible, err)
	}
	all, err := s.ListExplorerFiles(ctx, scope, "a[1]", true, true)
	if err != nil || len(all.Paths) != 6 || slices.Contains(all.Paths, "a[1]/node_modules/no.js") || len(all.Ignored) != 2 || !slices.Contains(all.Ignored, "a[1]/vendor/generated.ts") || !slices.Contains(all.Ignored, "a[1]/keep.tmp") || all.Truncated {
		t.Fatal(all, err)
	}
	if _, err := s.ListExplorerFiles(ctx, scope, "a[1]/alias", true, true); err == nil {
		t.Fatal("followed link")
	}
	if _, err := s.ListExplorerFiles(ctx, scope, ".git", true, true); err == nil {
		t.Fatal("internal listing")
	}
}

func TestExplorerSearchDirectoryScopeAndIgnoredPaths(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	explorerFixture(t, root, ".gitignore", "node_modules/\n*.log\n")
	for _, path := range []string{"node_modules/pkg/dep.ts", "src/a.ts", "src/one/a.ts", "docs/src/one/a.ts", "src/output.log", ".github/config.md", ".cache/generated.ts", ".local/share/runtime.ts"} {
		explorerFixture(t, root, path, "project-fixture-word")
	}
	branch, detached := backend.CurrentBranch(ctx, root)
	scope := backend.WorkspaceFileScope{Path: root, Branch: branch, Detached: detached}
	listed, err := s.ListExplorerFiles(ctx, scope, "", true, true)
	if err != nil || !slices.Contains(listed.Paths, ".github/config.md") || !slices.Contains(listed.Ignored, "src/output.log") {
		t.Fatal(listed, err)
	}
	for _, blocked := range []string{"node_modules/pkg/dep.ts", ".cache/generated.ts", ".local/share/runtime.ts"} {
		if slices.Contains(listed.Paths, blocked) {
			t.Fatal(blocked)
		}
	}
	visible, err := s.ListWorkspaceDirectory(ctx, root, "node_modules/pkg")
	if err != nil || len(visible) != 1 || !visible[0].Ignored {
		t.Fatal(visible, err)
	}
	for pattern, want := range map[string]int{"src/one/**": 1, "src/**": 3, "*.ts": 5, "node_modules": 1, "*.log": 1, "**/*": 8, ".git/**": 0} {
		result, err := s.SearchWorkspaceText(ctx, root, "project-fixture-word", backend.WorkspaceTextOptions{Explorer: true, IncludePattern: pattern})
		if err != nil || len(result.Matches) != want {
			t.Errorf("filter %s: want %d, got %+v, %v", pattern, want, result, err)
		}
	}
}

func TestExplorerPlainFolderInsideRepositoryHasIndependentSearch(t *testing.T) {
	_, root := repository(t)
	for _, name := range []string{"folder/a.txt", "folder/child/a.txt", "folder/.hidden/file.txt", "folder/node_modules/pkg/file.txt"} {
		explorerFixture(t, root, name, "folder-fixture-word")
	}
	dir := filepath.Join(root, "folder")
	s := &backend.AppService{Projects: &backend.ProjectStore{Current: dir, Paths: []string{dir}}}
	listed, err := s.ListExplorerFiles(t.Context(), backend.WorkspaceFileScope{Path: dir}, "", true, true)
	if err != nil || len(listed.Paths) != 3 || slices.Contains(listed.Paths, "node_modules/pkg/file.txt") {
		t.Fatal(listed, err)
	}
	result, err := s.SearchWorkspaceContent(t.Context(), dir, "folder-fixture-word")
	if err != nil || len(result.Matches) != 1 || result.Matches[0].Path != "a.txt" {
		t.Fatal(result, err)
	}
	result, err = s.SearchWorkspaceText(t.Context(), dir, "folder-fixture-word", backend.WorkspaceTextOptions{Explorer: true, IncludePattern: "child/**"})
	if err != nil || len(result.Matches) != 1 || result.Matches[0].Path != "child/a.txt" {
		t.Fatal(result, err)
	}
}

func TestExplorerGlobsAndTextBudget(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	for _, file := range []string{"src/a.ts", "src/b.tsx", "src/c.ts", "src/generated/b.ts", "src/skip.ts", "docs/src/b.ts", "docs/README.md", "a,b/ok.txt", "cafe\u0301/readme.txt"} {
		explorerFixture(t, root, file, "needle")
	}
	for _, q := range []struct {
		include, exclude string
		want             int
	}{
		{"./src/**/[a-c].{ts,tsx}", "generated,src/c.ts", 2},
		{"src, !src/generated, !src/skip.ts", "", 4},
		{"./src/", "", 5},
		{"a\\,b/**, café", "", 2},
		{"a[,]b", "", 1},
		{"!src", "", 3},
		{"/", "", 0},
	} {
		got, err := s.SearchWorkspaceText(ctx, root, "needle", backend.WorkspaceTextOptions{Explorer: true, IncludePattern: q.include, ExcludePattern: q.exclude})
		if err != nil || len(got.Matches) != q.want {
			t.Errorf("%q minus %q: want %d, got %d, %v", q.include, q.exclude, q.want, len(got.Matches), err)
		}
	}
	explorerFixture(t, root, "long.txt", strings.Repeat("长", 110000)+"\n"+strings.Repeat("many\n", 2002))
	result, err := s.SearchWorkspaceText(ctx, root, "many", backend.WorkspaceTextOptions{Explorer: true})
	if err != nil || !result.Truncated || len(result.Matches) != 2000 || result.Matches[1999].Line != 2001 {
		t.Fatal(err, result.Truncated, len(result.Matches))
	}
}

func TestExplorerFilterListing(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	scope := fileScope(root)
	explorerFixture(t, root, ".gitignore", "*.log\n")
	for _, path := range []string{"test/Cafe\u0301 目标.ts", "test/İstanbul.txt", "test/目标.log", "test/.hidden/目标.ts", "test/node_modules/目标.ts", "else/目标.ts"} {
		explorerFixture(t, root, path, "match")
	}
	for _, example := range []struct {
		query              string
		dot, ignored       bool
		want, ignoredCount int
	}{
		{"test café 目标", false, false, 1, 0}, {"TEST\uFEFF目标", true, true, 3, 1}, {"目标", false, true, 2, 1}, {"i\u0307stan", true, false, 1, 0}, {"miss", true, true, 0, 0},
	} {
		got, err := s.FilterExplorerFiles(ctx, scope, "test", example.dot, example.ignored, example.query)
		if err != nil || got.Truncated || len(got.Paths) != example.want || len(got.Ignored) != example.ignoredCount {
			t.Errorf("%q: %+v %v", example.query, got, err)
		}
	}
	for _, invalid := range []string{"", "\t  ", "\x00", strings.Repeat("中", 683)} {
		if _, err := s.FilterExplorerFiles(ctx, scope, "test", true, true, invalid); err == nil {
			t.Errorf("accepted %d bytes", len(invalid))
		}
	}
	if _, err := s.FilterExplorerFiles(ctx, scope, "../test", true, true, "目标"); err == nil {
		t.Fatal("escaped display root")
	}
	scope.Branch = "stale"
	if _, err := s.FilterExplorerFiles(ctx, scope, "", true, true, "目标"); err == nil {
		t.Fatal("stale branch")
	}
	dir := filepath.Join(root, "test")
	plain := &backend.AppService{Projects: &backend.ProjectStore{Current: dir, Paths: []string{dir}}}
	got, err := plain.FilterExplorerFiles(ctx, backend.WorkspaceFileScope{Path: dir}, "", false, true, "目标 É")
	if err != nil || len(got.Paths) != 1 || !strings.HasSuffix(got.Paths[0], "目标.ts") {
		t.Fatal(got, err)
	}
}
