package backend_test

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"ttjl/work/internal/backend"
)

func TestSearchPreviewTruncatesByRunes(t *testing.T) {
	preview := backend.SearchPreview("  你好世界  ", 3)
	if preview != "你好世…" {
		t.Fatalf("unexpected preview: %q", preview)
	}
	if got := backend.SearchPreview(" short ", 20); got != "short" {
		t.Fatalf("unexpected short preview: %q", got)
	}
}

func TestSearchWorkspaceContentFindsNamesAndLinesSafely(t *testing.T) {
	s, root := repository(t)
	if err := os.WriteFile(filepath.Join(root, "note.txt"), []byte("first line\nUnique Needle lives here\nlast line\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "secret-name.txt"), []byte("no matching body"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(root, ".git", "private"), 0700); err != nil && !os.IsExist(err) {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, ".git", "private", "hidden.txt"), []byte("Unique Needle secret"), 0600); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(t.TempDir(), "outside.txt")
	if err := os.WriteFile(outside, []byte("Unique Needle outside"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(root, "outside-link.txt")); err != nil {
		t.Fatal(err)
	}

	nameResults, err := s.SearchWorkspaceContent(t.Context(), root, "secret-name")
	if err != nil || len(nameResults.Matches) != 1 || nameResults.Matches[0].Kind != "name" {
		t.Fatalf("filename result: %+v, %v", nameResults, err)
	}
	contentResults, err := s.SearchWorkspaceContent(t.Context(), root, "unique needle")
	if err != nil {
		t.Fatal(err)
	}
	if len(contentResults.Matches) != 1 || contentResults.Matches[0].Path != "note.txt" || contentResults.Matches[0].Line != 2 || contentResults.Matches[0].Kind != "content" {
		t.Fatalf("unexpected content results: %+v", contentResults)
	}
	if _, err := s.SearchWorkspaceContent(t.Context(), root, " "); err == nil {
		t.Fatal("accepted empty query")
	}
	if _, err := s.SearchWorkspaceContent(t.Context(), root, strings.Repeat("x", backend.MaxSearchQueryBytes+1)); err == nil {
		t.Fatal("accepted oversized query")
	}
}

func TestSearchWorkspaceContentBoundsAndUnregisteredPaths(t *testing.T) {
	s, root := repository(t)
	if err := os.WriteFile(filepath.Join(root, "large.txt"), []byte(strings.Repeat("term ", backend.MaxWorkspaceSearchFile/4)), 0600); err != nil {
		t.Fatal(err)
	}
	result, err := s.SearchWorkspaceContent(t.Context(), root, "absent")
	if err != nil || !result.Truncated {
		t.Fatalf("expected large file to be reported as truncated: %+v, %v", result, err)
	}
	if _, err := s.SearchWorkspaceContent(t.Context(), t.TempDir(), "term"); err == nil {
		t.Fatal("searched an unregistered directory")
	}
}

func TestWorkspaceTextLocationsAndFilters(t *testing.T) {
	s, root := repository(t)
	for _, rel := range []string{"docs/needle.txt", "docs/ignore.txt", "docs/nested/file.txt", "src/main.ts"} {
		name := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(name), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(name, []byte("one\rtwo\r\n📍 Needle needle needle_2 甲needle\n"+strings.Repeat("山", 460)+" needle"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	opts := backend.WorkspaceTextOptions{WholeWord: true, IncludePattern: "docs/**/*.txt, *.md", ExcludePattern: "ignore.*, **/nested/**"}
	result, err := s.SearchWorkspaceText(t.Context(), root, "needle", opts)
	if err != nil || len(result.Matches) != 3 || result.ScannedFiles != 1 {
		t.Fatalf("text results: %+v, %v", result, err)
	}
	for i, col := range []int{4, 11, 462} {
		hit := result.Matches[i]
		if hit.Path != "docs/needle.txt" || hit.Column != col || hit.Line != 3+i/2 || hit.PreviewLength != 6 || !strings.Contains(strings.ToLower(hit.Preview), "needle") || !utf8.ValidString(hit.Preview) {
			t.Fatalf("hit %d: %+v", i, hit)
		}
	}
	if result.Matches[0].PreviewStart != 3 || !strings.HasPrefix(result.Matches[2].Preview, "…") {
		t.Fatalf("preview offsets: %+v", result.Matches)
	}
	opts.CaseSensitive = true
	opts.UseRegex = true
	result, err = s.SearchWorkspaceText(t.Context(), root, `N[e]{2}dle`, opts)
	if err != nil || len(result.Matches) != 1 || result.Matches[0].Column != 4 {
		t.Fatalf("case and regex: %+v, %v", result, err)
	}
	if _, err = s.SearchWorkspaceText(t.Context(), root, "[x", opts); err == nil {
		t.Fatal("invalid regex accepted")
	}
	opts.IncludePattern = strings.Repeat("a", backend.MaxSearchQueryBytes+1)
	if _, err = s.SearchWorkspaceText(t.Context(), root, "hello", opts); err == nil {
		t.Fatal("oversize glob accepted")
	}
	all, err := s.SearchWorkspaceContent(t.Context(), root, "needle")
	if err != nil || len(all.Matches) != 21 {
		t.Fatalf("name and text should both match: %+v %v", all, err)
	}
}

func TestWorkspaceTextOrdinaryFolderScopeAndSnapshot(t *testing.T) {
	root := t.TempDir()
	s := &backend.AppService{Projects: &backend.ProjectStore{Paths: []string{root}, Current: root}}
	if err := os.Mkdir(filepath.Join(root, "child"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"visible.txt", ".hidden.txt", "child/nested.txt"} {
		if err := os.WriteFile(filepath.Join(root, path), []byte("needle"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(filepath.Join(root, ".hidden.txt"), filepath.Join(root, "alias")); err != nil {
		t.Fatal(err)
	}
	result, err := s.SearchWorkspaceText(t.Context(), root, "needle", backend.WorkspaceTextOptions{})
	if err != nil || len(result.Matches) != 1 || result.Matches[0].Path != "visible.txt" {
		t.Fatalf("ordinary folder: %+v, %v", result, err)
	}
	dir, err := os.OpenRoot(root)
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()
	info, err := dir.Stat("visible.txt")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "visible.txt"), []byte("larger needle"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, ok := backend.ReadSearchFile(dir, "visible.txt", info); ok {
		t.Fatal("read file after its size changed")
	}
	for _, path := range []string{".GIT/config", "dir/.Git/HEAD", "../other", "a/../b", "a/./b", ".", "a//b", "a/"} {
		if backend.SearchablePath(path) {
			t.Errorf("invalid path accepted: %q", path)
		}
	}
}

func TestWorkspaceSearchRejectsStaleOwnerAndMetadataAlias(t *testing.T) {
	s, root := repository(t)
	if err := os.Symlink(filepath.Join(root, ".git", "HEAD"), filepath.Join(root, "alias")); err != nil {
		t.Fatal(err)
	}
	result, err := s.SearchWorkspaceText(t.Context(), root, "refs/heads", backend.WorkspaceTextOptions{})
	if err != nil || len(result.Matches) != 0 {
		t.Fatalf("metadata leaked: %+v, %v", result, err)
	}
	s.Projects.Current = t.TempDir()
	if _, err = s.SearchWorkspaceContent(t.Context(), root, "alias"); err == nil {
		t.Fatal("searched inactive directory")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err = s.SearchWorkspaceText(ctx, root, "alias", backend.WorkspaceTextOptions{}); err != context.Canceled {
		t.Fatalf("cancel: %v", err)
	}
}

func TestSearchSessionContentFindsFullMessageAndToolOutput(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	path := filepath.Join(home, ".pi", "agent", "sessions", "fixture", "session.jsonl")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	rows := []string{
		`{"type":"session","id":"session-search-1","cwd":"/tmp/search-fixture"}`,
		`{"type":"message","message":{"role":"user","content":[{"type":"text","text":"` + strings.Repeat("📎", 350) + `Find the full search needle"}]}}`,
		`{"type":"message","message":{"role":"assistant","content":[{"type":"toolCall","id":"call-search-1","name":"bash","arguments":{"command":"printf local-output"}}]}}`,
		`{"type":"message","message":{"role":"toolResult","toolCallId":"call-search-1","content":[{"type":"text","text":"tool-only-search-needle"}]}}`,
		`{"type":"message","message":{"role":"assistant","content":[{"type":"text","text":"A short visible preview"}]}}`,
	}
	if err := os.WriteFile(path, []byte(strings.Join(rows, "\n")), 0600); err != nil {
		t.Fatal(err)
	}
	service := &backend.AppService{Projects: &backend.ProjectStore{}, Models: &backend.ModelCatalog{}}
	result, err := service.SearchSessionContent(t.Context(), "full search needle")
	if err != nil || len(result.Matches) != 1 || result.Matches[0].Role != "user" || result.Matches[0].Message != 1 {
		t.Fatalf("full message search: %+v, %v", result, err)
	}
	if !strings.Contains(result.Matches[0].Preview, "full search needle") || !utf8.ValidString(result.Matches[0].Preview) {
		t.Fatalf("missing long message hit: %q", result.Matches[0].Preview)
	}
	result, err = service.SearchSessionContent(t.Context(), "tool-only-search-needle")
	if err != nil || len(result.Matches) != 1 || result.Matches[0].Role != "assistant" || result.Matches[0].Message != 2 || !strings.Contains(result.Matches[0].Preview, "tool-only-search-needle") {
		t.Fatalf("tool output search: %+v, %v", result, err)
	}
	indexed := result.Matches[0].UpdatedAt
	detail, err := service.SessionDetail(t.Context(), path, "pi")
	if err != nil || detail.UpdatedAt != indexed {
		t.Fatalf("detail version: %v, %v", detail.UpdatedAt, err)
	}
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		t.Fatal(err)
	}
	changed := info.ModTime().Add(2 * time.Second)
	if err := os.Chtimes(path, changed, changed); err != nil {
		t.Fatal(err)
	}
	if _, err := backend.ParseSessionSnapshot(file, path, "pi", info); err == nil {
		t.Fatal("accepted a change during snapshot parsing")
	}
	if current, err := service.SessionDetail(t.Context(), path, "pi"); err != nil || current.UpdatedAt == indexed {
		t.Fatalf("stale detail version: %v, %v", current.UpdatedAt, err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := service.SearchSessionContent(ctx, "needle"); err == nil {
		t.Fatal("accepted cancelled search")
	}
}
