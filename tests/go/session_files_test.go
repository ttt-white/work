package backend_test

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"ttjl/work/internal/backend"
)

func testSessionLogPath(t *testing.T, agent, name string) string {
	t.Helper()
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range backend.LocalSessionRoots(home) {
		if entry.Agent == agent {
			path := filepath.Join(entry.Dir, name)
			if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
				t.Fatal(err)
			}
			return path
		}
	}
	t.Fatalf("unknown agent %s", agent)
	return ""
}

func TestSessionProjectFoldersRequireGitCommonDirectory(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	root := t.TempDir()
	repo := filepath.Join(root, "main", "same-name")
	unrelated := filepath.Join(root, "unrelated", "same-name")
	linked := filepath.Join(root, "linked-worktree")
	unregistered := filepath.Join(root, "not-registered")
	plain := filepath.Join(root, "plain")
	for _, dir := range []string{repo, unrelated, plain} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	run := func(dir string, args ...string) {
		t.Helper()
		if out, err := backend.Git(t.Context(), dir, args...); err != nil {
			t.Fatalf("git %v: %v (%s)", args, err, out)
		}
	}
	run(repo, "init")
	run(unrelated, "init")
	run(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "Fixture")
	run(repo, "worktree", "add", "--detach", linked, "HEAD")
	run(repo, "worktree", "add", "--detach", unregistered, "HEAD")
	s := &backend.AppService{Projects: &backend.ProjectStore{Paths: []string{repo, unrelated, linked, plain}}}
	for path, want := range map[string][]string{repo: {repo, linked}, linked: {linked, repo}, unrelated: {unrelated}, plain: {plain}, unregistered: {}} {
		if got := s.SessionProjectFolders(t.Context(), path); !slices.Equal(got, want) {
			t.Fatalf("project folders for %s = %v, want %v", path, got, want)
		}
	}
	groups := s.SessionProjectGroups(t.Context())
	if len(groups) != 4 || groups[repo] != repo || groups[linked] != repo || groups[unrelated] != unrelated || groups[plain] != plain {
		t.Fatalf("incorrect project representatives: %+v", groups)
	}
}

func TestSessionHistoryDepthAndEmptySessions(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	now := time.Now()
	for i := range 263 {
		path := testSessionLogPath(t, "pi", fmt.Sprintf("example-%d.jsonl", i))
		data := fmt.Sprintf(`{"type":"session","id":"sample-%d","cwd":"/tmp/example"}`+"\n", i)
		switch i {
		case 0: // Verified session metadata without any messages.
		case 1:
			data += `{"type":"message","message":{"role":"user","content":[{"type":"image","data":"fixture"}]}}` + "\n"
		default:
			data += `{"type":"message","message":{"role":"user","content":"sample text"}}` + "\n"
		}
		if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
		stamp := now.Add(-time.Duration(i) * time.Second)
		if err := os.Chtimes(path, stamp, stamp); err != nil {
			t.Fatal(err)
		}
	}
	svc := &backend.AppService{}
	for _, test := range []struct{ depth, total int }{{250, 250}, {500, 263}, {750, 263}, {260, 250}, {-100, 250}, {1000, 263}, {1250, 250}} {
		rows, err := svc.SessionHistoryDepth(t.Context(), test.depth)
		if err != nil || len(rows) != test.total {
			t.Fatalf("depth %d yielded %d rows, error %v", test.depth, len(rows), err)
		}
		if rows[0].ID != "pi:sample-0" || rows[0].MessageCount != 0 || rows[1].MessageCount != 1 {
			t.Fatalf("empty and image-only previews were not distinguished: %+v", rows[:2])
		}
	}
}

const previewFixture = `{"type":"session","id":"fixture-id","cwd":"/tmp/example"}` + "\n" +
	`{"type":"message","message":{"role":"user","content":[{"type":"text","text":"hello <literal>"}]}}` + "\n"

func TestSessionLogAccess(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	path := testSessionLogPath(t, "pi", "nested/preview.jsonl")
	outside := filepath.Join(t.TempDir(), "outside.jsonl")
	for name, data := range map[string]string{path: previewFixture + strings.Repeat("示例", 100000), outside: previewFixture} {
		if err := os.WriteFile(name, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	link := filepath.Join(filepath.Dir(path), "escape.jsonl")
	if err := os.Symlink(outside, link); err != nil {
		t.Logf("cannot create symlink: %v", err)
	}
	s := &backend.AppService{}
	const id = "pi:fixture-id"
	log, err := s.ReadSessionLog("pi", id, path)
	if err != nil || !log.Truncated || !strings.HasPrefix(log.Text, previewFixture) || !utf8.ValidString(log.Text) {
		t.Fatalf("unexpected bounded snapshot: len=%d, truncated=%v, err=%v", len(log.Text), log.Truncated, err)
	}
	for _, test := range []struct{ agent, id, path string }{
		{"pi", id, outside}, {"pi", id, link}, {"pi", id, "preview.jsonl"}, {"claude", id, path}, {"pi", "pi:not-the-record", path},
	} {
		if _, err := s.ReadSessionLog(test.agent, test.id, test.path); err == nil {
			t.Fatalf("accepted unauthorized log: %+v", test)
		}
	}
	for _, untrusted := range []string{outside, link} {
		if _, err := s.SessionDetail(t.Context(), untrusted, "pi"); err == nil {
			t.Fatalf("detail followed untrusted log: %q", untrusted)
		}
	}
	records, err := s.SessionHistory(t.Context())
	if err != nil || len(records) != 1 || records[0].FilePath != path {
		t.Fatalf("index escaped session root: %+v (%v)", records, err)
	}
}

func TestSessionLogRefreshReadsCurrentBoundedSnapshot(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	path := testSessionLogPath(t, "pi", "nested/refresh.jsonl")
	if err := os.WriteFile(path, []byte(previewFixture+`{"type":"message","message":{"role":"assistant","content":"first"}}`+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	s := &backend.AppService{}
	const id = "pi:fixture-id"
	first, err := s.ReadSessionLog("pi", id, path)
	if err != nil || !strings.Contains(first.Text, `"content":"first"`) || first.Truncated {
		t.Fatalf("unexpected initial snapshot: truncated=%v, err=%v", first.Truncated, err)
	}

	changed := previewFixture + `{"type":"message","message":{"role":"assistant","content":"externally updated"}}` + "\n"
	if err := os.WriteFile(path, []byte(changed), 0o600); err != nil {
		t.Fatal(err)
	}
	second, err := s.ReadSessionLog("pi", id, path)
	if err != nil || !strings.Contains(second.Text, `"content":"externally updated"`) || strings.Contains(second.Text, `"content":"first"`) {
		t.Fatalf("refresh did not read the current file: truncated=%v, err=%v", second.Truncated, err)
	}

	replacement := `{"type":"session","id":"replacement-id","cwd":"/tmp/example"}` + "\n" +
		`{"type":"message","message":{"role":"assistant","content":"replacement"}}` + "\n"
	if err := os.WriteFile(path, []byte(replacement), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ReadSessionLog("pi", id, path); err == nil || !strings.Contains(err.Error(), "会话已变更") {
		t.Fatalf("refresh accepted a different session at the same path: %v", err)
	}
	if err := os.WriteFile(path, []byte(changed), 0o600); err != nil {
		t.Fatal(err)
	}

	const maxPreview = 512 << 10
	large := previewFixture + strings.Repeat("中", maxPreview/3+1)
	if err := os.WriteFile(path, []byte(large), 0o600); err != nil {
		t.Fatal(err)
	}
	bounded, err := s.ReadSessionLog("pi", id, path)
	if err != nil || !bounded.Truncated || len(bounded.Text) > maxPreview+len(string(utf8.RuneError)) || !utf8.ValidString(bounded.Text) {
		t.Fatalf("unexpected bounded refresh: len=%d, truncated=%v, valid=%v, err=%v", len(bounded.Text), bounded.Truncated, utf8.ValidString(bounded.Text), err)
	}

	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ReadSessionLog("pi", id, path); err == nil {
		t.Fatal("refresh accepted a missing session log")
	}
}

func TestTrashSessionLogGuardsAndMovesOnlySelectedLog(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	path := testSessionLogPath(t, "pi", "selected.jsonl")
	sibling := testSessionLogPath(t, "pi", "keep.jsonl")
	for _, name := range []string{path, sibling} {
		if err := os.WriteFile(name, []byte(previewFixture), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	canonical, err := filepath.EvalSymlinks(path)
	if err != nil {
		t.Fatal(err)
	}
	trashDest := filepath.Join(t.TempDir(), "trashed.jsonl")
	s := &backend.AppService{Projects: &backend.ProjectStore{}, Terminals: backend.NewTerminalManager()}
	move := func(target string) error {
		if target != canonical {
			t.Fatalf("expected %s, got %s", canonical, target)
		}
		return os.Rename(target, trashDest)
	}
	const id = "pi:fixture-id"
	indexedAt := info.ModTime().UnixMilli()
	assertBlocked := func(reason string, stamp int64) {
		t.Helper()
		if err := backend.TrashSessionLog(s, "pi", id, path, stamp, move); err == nil || !strings.Contains(err.Error(), reason) {
			t.Fatalf("expected %q, got %v", reason, err)
		}
	}
	s.Projects.Turns = map[string]int{t.TempDir(): 1}
	assertBlocked("正在运行的对话", indexedAt)
	s.Projects.Turns = nil
	s.Terminals.Sessions["active"] = &backend.PTYSession{Agent: "pi"}
	assertBlocked("内置终端", indexedAt)
	delete(s.Terminals.Sessions, "active")
	if err := os.Chtimes(path, time.Now(), info.ModTime().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	assertBlocked("日志已变更", indexedAt)
	indexedAt += 1000
	failure := errors.New("trash unavailable")
	if err := backend.TrashSessionLog(s, "pi", id, path, indexedAt, func(string) error { return failure }); !errors.Is(err, failure) {
		t.Fatalf("trash failure should not trigger permanent deletion: %v", err)
	}
	if err := backend.TrashSessionLog(s, "pi", id, path, indexedAt, move); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("selected log remains: %v", err)
	}
	for _, name := range []string{sibling, trashDest} {
		if data, err := os.ReadFile(name); err != nil || string(data) != previewFixture {
			t.Fatalf("file %s was unexpectedly altered: %v", name, err)
		}
	}
}
