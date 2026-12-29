package backend_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

func TestApplicationName(t *testing.T) {
	if name := new(backend.AppService).Info().Name; name != "Work" {
		t.Fatalf("unexpected application name %q", name)
	}
}

func repository(t *testing.T) (*backend.AppService, string) {
	t.Helper()
	dir := t.TempDir()
	for _, args := range [][]string{{"init", "-b", "main"}, {"-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "initial"}, {"branch", "dev"}} {
		if _, err := backend.Git(t.Context(), dir, args...); err != nil {
			t.Fatal(err)
		}
	}
	return &backend.AppService{Projects: &backend.ProjectStore{Paths: []string{dir}, Current: dir}, Models: &backend.ModelCatalog{}}, dir
}

func TestWorkspaceBranches(t *testing.T) {
	s, dir := repository(t)
	ctx := t.Context()
	w, err := s.Workspace(ctx, "")
	if err != nil || w.Branch != "main" || len(w.Branches) != 2 {
		t.Fatalf("%+v: %v", w, err)
	}
	if _, err = s.Workspace(ctx, t.TempDir()); err == nil {
		t.Fatal("accepted unselected directory")
	}
	for _, bad := range []string{"-", "--force", "a..b", "@{-1}", "bad name"} {
		if _, err := s.SwitchBranch(ctx, dir, "main", bad, "create"); err == nil {
			t.Fatal("accepted invalid branch", bad)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "未提交.txt"), []byte("work"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SwitchBranch(ctx, dir, "main", "dev", "local"); err == nil {
		t.Fatal("switched dirty repo")
	}
	w, _ = s.Workspace(ctx, "")
	if w.Branch != "main" || !slices.Contains(w.Files, "未提交.txt") {
		t.Fatalf("unexpected project: %+v", w)
	}
	if err := os.Remove(filepath.Join(dir, "未提交.txt")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SwitchBranch(ctx, dir, "other", "dev", "local"); err == nil {
		t.Fatal("stale switch")
	}
	for _, step := range [][4]string{{"main", "dev", "local", "dev"}, {"dev", "feature/中文", "create", "feature/中文"}} {
		w, err = s.SwitchBranch(ctx, dir, step[0], step[1], step[2])
		if err != nil || w.Branch != step[3] {
			t.Fatalf("%v: %v (%s)", step, err, w.Branch)
		}
	}
	for _, args := range [][]string{{"remote", "add", "origin", dir}, {"update-ref", "refs/remotes/origin/next", "HEAD"}} {
		if _, err := backend.Git(ctx, dir, args...); err != nil {
			t.Fatal(err)
		}
	}
	w, err = s.SwitchBranch(ctx, dir, w.Branch, "origin/next", "remote")
	if err != nil || w.Branch != "next" {
		t.Fatalf("remote checkout: %v, %s", err, w.Branch)
	}
}

func TestWriteFileSafeAtomicText(t *testing.T) {
	s, dir := repository(t)
	ctx := t.Context()
	path := filepath.Join(dir, "src", "edit.txt")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("before\n"), 0640); err != nil {
		t.Fatal(err)
	}
	// Windows reports a read-only flag instead of POSIX owner/group bits.
	original, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.WriteFile(ctx, dir, "src/edit.txt", "before\n", "after\n第二行"); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(path)
	if err != nil || string(got) != "after\n第二行" {
		t.Fatalf("saved content = %q, err = %v", got, err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != original.Mode().Perm() {
		t.Fatalf("file mode not preserved: %v, %v", info, err)
	}
	if err := s.WriteFile(ctx, dir, "src/edit.txt", "before\n", "stale"); err == nil {
		t.Fatal("saved over a newer revision")
	}
	if current, err := os.ReadFile(path); err != nil || string(current) != "after\n第二行" {
		t.Fatalf("stale save changed file: %q, %v", current, err)
	}
	for _, test := range []struct {
		name    string
		content string
	}{
		{name: ".GIT/config", content: "blocked"},
		{name: ".git/config", content: "blocked"},
		{name: "../outside.txt", content: "blocked"},
		{name: "src/edit.txt", content: string([]byte{0xff})},
		{name: "src/edit.txt", content: "nul\x00byte"},
		{name: "src/edit.txt", content: strings.Repeat("x", (2<<20)+1)},
		{name: "missing.txt", content: "blocked"},
	} {
		if err := s.WriteFile(ctx, dir, test.name, "after\n第二行", test.content); err == nil {
			t.Fatalf("accepted unsafe or unsupported save %q", test.name)
		}
	}
	if err := os.WriteFile(path, []byte("before symlink\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" {
		outside := filepath.Join(t.TempDir(), "outside.txt")
		if err := os.WriteFile(outside, []byte("outside"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(outside, path); err != nil {
			t.Fatal(err)
		}
		if err := s.WriteFile(ctx, dir, "src/edit.txt", "outside", "must not escape"); err == nil {
			t.Fatal("accepted symlink escaping project root")
		}
		got, err := os.ReadFile(outside)
		if err != nil || string(got) != "outside" {
			t.Fatalf("outside target changed: %q, %v", got, err)
		}
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("before symlink\n"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	s.Projects.Turns = map[string]int{dir: 1}
	if err := s.WriteFile(ctx, dir, "src/edit.txt", "before symlink\n", "blocked while working"); err == nil {
		t.Fatal("saved file while an agent turn was active")
	}
}

func TestProjectSelection(t *testing.T) {
	s, dir := repository(t)
	other, second := repository(t)
	_ = other
	s.Projects.Paths = []string{dir, second}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", home)
	t.Setenv("AppData", home)
	configDir, err := os.UserConfigDir()
	if err != nil {
		t.Fatal(err)
	}
	s.Projects.File = filepath.Join(configDir, "com.ttjl.work", "projects.json")
	if err := os.WriteFile(filepath.Join(second, "note.txt"), []byte("pending\n"), 0600); err != nil {
		t.Fatal(err)
	}
	w, err := s.SelectWorkspace(t.Context(), second)
	if err != nil || w.Path != second || w.Branch != "main" || len(w.Files) != 0 || len(w.Changes) != 0 {
		t.Fatalf("selection should not scan files: %+v (%v)", w, err)
	}
	if len(w.Recent) != 2 || w.Recent[0].Path != dir || w.Recent[1].Path != second {
		t.Fatalf("selected row moved: %+v", w.Recent)
	}
	reloaded := backend.NewProjectStore()
	if reloaded.Current != second || !slices.Equal(reloaded.Paths[:2], []string{dir, second}) {
		t.Fatalf("selection did not survive restart without moving: %q, %v", reloaded.Current, reloaded.Paths)
	}
	if _, err := s.WorkspaceDetails(t.Context(), dir, "main", false); err == nil {
		t.Fatal("loaded details for obsolete selection")
	}
	if _, err := s.WorkspaceDetails(t.Context(), second, "dev", false); err == nil {
		t.Fatal("loaded details for obsolete branch")
	}
	details, err := s.WorkspaceDetails(t.Context(), second, "main", false)
	if err != nil || !slices.Equal(details.Files, []string{"note.txt"}) || len(details.Changes) != 1 {
		t.Fatalf("missing deferred file/status details: %+v (%v)", details, err)
	}
	if _, err := s.StageChange(t.Context(), dir, "note.txt", true, details.Changes[0].ReviewVersion); err == nil {
		t.Fatal("allowed Git mutation in inactive first row")
	}
	if _, err := s.StageChange(t.Context(), second, "note.txt", true, details.Changes[0].ReviewVersion); err != nil {
		t.Fatalf("rejected Git mutation in selected second row: %v", err)
	}
	s.Projects.Turns = map[string]int{second: 1}
	if _, err = s.SwitchBranch(t.Context(), second, "main", "dev", "local"); err == nil {
		t.Fatal("switched during active turn")
	}
	if w, err = s.SelectWorkspace(t.Context(), dir); err != nil || w.Path != dir {
		t.Fatalf("could not open a different project during an active turn: %+v, %v", w, err)
	}
	if _, err = s.SwitchBranch(t.Context(), dir, "main", "dev", "local"); err != nil {
		t.Fatalf("a turn in another project blocked this checkout: %v", err)
	}
}

func TestHistorySelectionRequiresMatchingRef(t *testing.T) {
	s, first := repository(t)
	_, second := repository(t)
	s.Projects.Paths = []string{first, second}
	s.Projects.File = filepath.Join(t.TempDir(), "projects.json")
	ctx := t.Context()
	w, err := s.SelectWorkspaceAtRef(ctx, second, "main", false)
	if err != nil || w.Path != second || w.Branch != "main" || w.Detached || len(w.Files) != 0 {
		t.Fatalf("did not confirm the matching history location: %+v (%v)", w, err)
	}
	if _, err := backend.Git(ctx, first, "switch", "--detach"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SelectWorkspaceAtRef(ctx, first, "main", false); err == nil || s.Projects.Current != second {
		t.Fatalf("changed selection on stale HEAD: %v, %q", err, s.Projects.Current)
	}
	branch, _ := backend.CurrentBranch(ctx, first)
	if _, err := s.SelectWorkspaceAtRef(ctx, first, branch, false); err == nil {
		t.Fatal("ignored detached HEAD identity")
	}
	if _, err := s.SelectWorkspaceAtRef(ctx, t.TempDir(), "", false); err == nil {
		t.Fatal("history registered an unknown folder")
	}
	s.Projects.Turns = map[string]int{second: 1}
	w, err = s.SelectWorkspaceAtRef(ctx, first, branch, true)
	if err != nil || w.Path != first || w.Branch != branch || !w.Detached || !slices.Equal(s.Projects.Paths, []string{first, second}) {
		t.Fatalf("did not restore matching detached location without reordering: %+v (%v)", w, err)
	}
}

func TestSecondarySelectionProtectsOpenProjectsFromEviction(t *testing.T) {
	var p backend.ProjectStore
	for range backend.MaxRecentProjects {
		p.Paths = append(p.Paths, t.TempDir())
	}
	p.Current = p.Paths[len(p.Paths)-2]
	secondary := p.Paths[len(p.Paths)-1]
	unopened := p.Paths[len(p.Paths)-3]
	p.WindowPaths = map[int]string{2: secondary}
	registered := t.TempDir()
	p.File = filepath.Join(t.TempDir(), "projects.json")
	if err := p.SelectPath(0, registered); err != nil {
		t.Fatal(err)
	}
	if p.Paths[0] != registered || len(p.Paths) != backend.MaxRecentProjects || slices.Contains(p.Paths, unopened) || !slices.Contains(p.Paths, secondary) || p.WindowPath(2) != secondary {
		t.Fatalf("registered a folder at the expense of an open window: %v", p.Paths)
	}
}

func TestProjectSelectionPersistenceFailure(t *testing.T) {
	s, dir := repository(t)
	second := t.TempDir()
	// A directory at the target path forces an atomic rename failure on all platforms.
	s.Projects.File = t.TempDir()
	if err := s.Projects.SelectPath(0, second); err == nil || s.Projects.Current != dir || !slices.Equal(s.Projects.Paths, []string{dir}) {
		t.Fatalf("failed write changed selection: %q %v (%v)", s.Projects.Current, s.Projects.Paths, err)
	}
}

// The executables below implement only the local protocols, without connecting
// to any account. Tests use an isolated PATH and HOME, never the host catalogs.
func TestCatalogAndTurn(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX fixtures")
	}
	s, dir := repository(t)
	bin := t.TempDir()
	t.Setenv("HOME", t.TempDir())
	gitPath, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Symlink(gitPath, filepath.Join(bin, "git")); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin)
	// Prevent the GUI's Homebrew fallback from probing the developer's DSH.
	writePickerFixture(t, filepath.Join(bin, "dsh"), "#!/bin/sh\nexit 1\n")
	for name, body := range map[string]string{
		"pi": `read -r req
case "$req" in
 *get_state*)
 read -r _
 echo '{"type":"response","command":"get_state","data":{"model":{"provider":"vendor","id":"org/a"},"thinkingLevel":"high"}}'
 echo '{"type":"response","command":"get_available_models","data":{"models":[{"provider":"vendor","id":"org/a","name":"模型 A","reasoning":true,"contextWindow":5000,"thinkingLevelMap":{"off":null,"max":"max"}}]}}';;
 *set_model*)
 case "$req" in *'"modelId":"org/a"'*'"provider":"vendor"'*) ;; *) exit 1;; esac
 echo '{"type":"response","command":"set_model","success":true}'
 read -r req
 case "$req" in *'"level":"high"'*) ;; *) exit 1;; esac
 echo '{"type":"response","command":"set_thinking_level","success":true}'
 read -r req
 case "$req" in *等待*) while read -r line;do :;done;exit;; esac
 echo '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"回答"}}'
 echo '{"type":"message_end","message":{"role":"assistant","usage":{"totalTokens":30},"content":[{"type":"text","text":"回答"}]}}'
 echo '{"type":"agent_end"}';;
esac`,
		"claude": `read -r req
case "$req" in
 *list_models*) echo '{"type":"control_response","response":{"subtype":"success","response":{"models":[{"value":"default","resolvedModel":"alias-model"},{"value":"opus","resolvedModel":"alias-model"},{"value":"old","disabled":true}]}}}';;
 *) case "$*" in *'--model alias-model'*) echo '{"type":"result","subtype":"success","result":"回答"}';; esac;;
esac`,
		"codex": `if [ "$1" = app-server ];then
 read -r _; echo '{"id":1,"result":{}}';read -r _;read -r request
 case "$request" in *thread/start*) echo '{"id":2,"error":{"code":-32601,"message":"legacy server"}}'; exit;; esac
 echo '{"id":2,"result":{"data":[{"model":"first","hidden":true}],"nextCursor":"more"}}'
 read -r _;echo '{"id":3,"result":{"data":[{"model":"second","displayName":"模型 B","isDefault":true}]}}'
else
 read -r _;echo '{"type":"item.completed","item":{"type":"agent_message","text":"回答"}}';echo '{"type":"turn.completed"}'
fi`,
	} {
		if err := os.WriteFile(filepath.Join(bin, name), []byte("#!/bin/sh\n"+body+"\n"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	catalog, err := s.Catalog(ctx)
	if err != nil || len(catalog.Models) != 3 || !slices.Equal(catalog.Unavailable, []string{"dsh"}) {
		t.Fatal(catalog, err)
	}
	for _, m := range catalog.Models {
		req := backend.TurnRequest{Path: dir, Branch: "main", Agent: m.Agent, Model: m.Value, Effort: m.DefaultEffort, Prompt: "你好"}
		var got strings.Builder
		legacyWarning := false
		usage, err := backend.RunTurn(s, ctx, req, func(text string) error {
			if strings.HasPrefix(text, backend.CodexWarningPrefix) {
				legacyWarning = strings.Contains(text, "单次执行")
				return nil
			}
			_, err := got.WriteString(text)
			return err
		}, nil)
		if err != nil || got.String() != "回答" || legacyWarning != (m.Agent == "codex") {
			t.Fatal(m, got.String(), err)
		}
		if m.Agent == "pi" && (slices.Contains(m.Efforts, "off") || usage.Tokens != 30 || usage.Window != 5000) {
			t.Fatal(m, usage)
		}
	}
	if _, err := s.Models.Lookup("pi", "vendor/org/a", "off"); err == nil {
		t.Fatal("unsupported effort")
	}
	if _, err := s.Models.Lookup("pi", "missing", ""); err == nil {
		t.Fatal("unknown model")
	}
	req := backend.TurnRequest{Path: dir, Branch: "dev", Agent: "pi", Model: "vendor/org/a", Effort: "high", Prompt: "等待"}
	if _, err := backend.RunTurn(s, ctx, req, nil, nil); err == nil || !strings.Contains(err.Error(), "分支") {
		t.Fatal("stale branch not rejected", err)
	}
	req.Branch = "main"
	short, stop := context.WithTimeout(ctx, 200*time.Millisecond)
	defer stop()
	if _, err := backend.RunTurn(s, short, req, nil, nil); err == nil || short.Err() == nil || len(s.Projects.Turns) != 0 {
		t.Fatal("cancellation", err)
	}
}

func TestSourceControlStageAndCommit(t *testing.T) {
	s, dir := repository(t)
	ctx := t.Context()
	if _, err := backend.Git(ctx, dir, "config", "user.name", "Test"); err != nil {
		t.Fatal(err)
	}
	if _, err := backend.Git(ctx, dir, "config", "user.email", "test@example.invalid"); err != nil {
		t.Fatal(err)
	}
	if _, err := backend.Git(ctx, dir, "config", "commit.gpgsign", "false"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "hello.txt"), []byte("line1\nline2\n"), 0600); err != nil {
		t.Fatal(err)
	}
	w, err := s.Workspace(ctx, "")
	if err != nil || len(w.Changes) != 1 || w.Changes[0].Added != 2 || w.Changes[0].Staged {
		t.Fatalf("unexpected untracked change: %+v (%v)", w.Changes, err)
	}
	w, err = s.StageChange(ctx, dir, "hello.txt", true, w.Changes[0].ReviewVersion)
	if err != nil || len(w.Changes) != 1 || !w.Changes[0].Staged || w.Changes[0].Added != 2 {
		t.Fatalf("stage failed: %+v (%v)", w.Changes, err)
	}
	w, err = s.StageChange(ctx, dir, "hello.txt", false, w.Changes[0].ReviewVersion)
	if err != nil || len(w.Changes) != 1 || w.Changes[0].Staged {
		t.Fatalf("unstage failed: %+v (%v)", w.Changes, err)
	}
	w, err = s.StageAllChanges(ctx, dir, true, stageEntries(w, true))
	if err != nil || len(w.Changes) != 1 || !w.Changes[0].Staged {
		t.Fatalf("stage all failed: %+v (%v)", w.Changes, err)
	}
	w, err = s.CommitChanges(ctx, dir, "feat: add hello", w.IndexVersion)
	if err != nil || len(w.Changes) != 0 {
		t.Fatalf("commit failed: %+v (%v)", w.Changes, err)
	}
}

func TestSessionHistoryIndexing(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	piDir := filepath.Join(home, ".pi", "agent", "sessions", "proj")
	if err := os.MkdirAll(piDir, 0700); err != nil {
		t.Fatal(err)
	}
	sample := strings.Join([]string{
		`{"type":"session","id":"sess-1","cwd":"/tmp/demo-repo"}`,
		`{"type":"model_change","provider":"magpie","modelId":"gemini-4-neon"}`,
		`{"type":"message","message":{"role":"user","content":[{"type":"text","text":"请帮我检查工作区结构"}]}}`,
		`{"type":"message","message":{"role":"assistant","content":[{"type":"text","text":"已完成工作区检查，没有发现问题。"}]}}`,
	}, "\n")
	if err := os.WriteFile(filepath.Join(piDir, "sess-1.jsonl"), []byte(sample), 0600); err != nil {
		t.Fatal(err)
	}
	s := &backend.AppService{Projects: &backend.ProjectStore{}, Models: &backend.ModelCatalog{}}
	records, err := s.SessionHistory(t.Context())
	if err != nil || len(records) != 1 {
		t.Fatalf("expected 1 session, got %+v (%v)", records, err)
	}
	rec := records[0]
	if rec.Agent != "pi" || rec.MessageCount != 2 || rec.Model != "magpie/gemini-4-neon" || rec.ProjectName != "demo-repo" {
		t.Fatalf("unexpected record: %+v", rec)
	}
	if rec.FilePath == "" || rec.FirstPrompt == "" {
		t.Fatalf("expected filePath and firstPrompt to be populated: %+v", rec)
	}
}

func TestSessionDetailFullTranscript(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	piPath := testSessionLogPath(t, "pi", "pi-skill-session.jsonl")
	longSkill := "<skill name=\"tcase-designer\" location=\"/tmp/SKILL.md\">\nReferences are relative to /tmp.\n\n# 研发测试用例设计\n\n第1步：拉取需求\n第2步：分析场景\n第3步：输出用例\n第4步：评审校验\n第5步：上传 TAPD\n第6步：总结回归\n第7步：收尾归档\n第8步：完成\n</skill>\n请帮我分析需求 1068708"
	piLines := []string{
		`{"type":"session","id":"sess-skill","cwd":"/tmp/demo","timestamp":"2026-04-16T08:00:00.000Z"}`,
		`{"type":"model_change","provider":"a","modelId":"gemini-4-neon","timestamp":"2026-04-16T08:00:01.000Z"}`,
		`{"type":"message","timestamp":"2026-04-16T08:00:02.000Z","message":{"role":"user","content":[{"type":"text","text":` + strconvQuote(longSkill) + `}]}}`,
		`{"type":"message","timestamp":"2026-04-16T08:00:03.000Z","message":{"role":"assistant","content":[{"type":"thinking","thinking":"先查看项目结构和需求详情"},{"type":"toolCall","id":"c1","name":"bash","arguments":{"command":"ls -la"}},{"type":"toolCall","id":"c2","name":"mcp_tapd_get_stories","arguments":{"id":"1068708"}}]}}`,
		`{"type":"message","timestamp":"2026-04-16T08:00:04.000Z","message":{"role":"toolResult","toolCallId":"c1","content":[{"type":"text","text":"ok"}]}}`,
		`{"type":"message","timestamp":"2026-04-16T08:00:05.000Z","message":{"role":"assistant","content":[{"type":"thinking","thinking":"已拿到需求内容，准备输出结论"},{"type":"text","text":"这是完整的分析结论，包含全部细节。"}]}}`,
	}
	if err := os.WriteFile(piPath, []byte(strings.Join(piLines, "\n")), 0600); err != nil {
		t.Fatal(err)
	}
	s := &backend.AppService{Projects: &backend.ProjectStore{}, Models: &backend.ModelCatalog{}}
	detail, err := s.SessionDetail(t.Context(), piPath, "pi")
	if err != nil {
		t.Fatalf("SessionDetail pi failed: %v", err)
	}
	if detail.Title != "请帮我分析需求 1068708" {
		t.Fatalf("expected clean title without <skill> XML, got %q", detail.Title)
	}
	if len(detail.Messages) != 2 {
		t.Fatalf("expected 2 merged messages (user + assistant), got %d: %+v", len(detail.Messages), detail.Messages)
	}
	if detail.Messages[0].Markdown != longSkill {
		t.Fatalf("expected full untruncated user skill markdown")
	}
	asst := detail.Messages[1]
	if len(asst.Blocks) != 4 {
		t.Fatalf("expected 4 interleaved assistant blocks (reasoning, tool-run, reasoning, text), got %d: %+v", len(asst.Blocks), asst.Blocks)
	}
	if asst.Blocks[0].Kind != "reasoning" || asst.Blocks[1].Kind != "tool-run" || len(asst.Blocks[1].ToolLines) != 2 || asst.Blocks[2].Kind != "reasoning" || asst.Blocks[3].Kind != "text" {
		t.Fatalf("unexpected block sequence: %+v", asst.Blocks)
	}
	if asst.Timestamp == 0 {
		t.Fatalf("expected parsed timestamp on assistant message")
	}

	// Claude .jsonl: skip tool_result-only user wrapper
	claudePath := testSessionLogPath(t, "claude", "claude-session.jsonl")
	claudeLines := []string{
		`{"type":"user","sessionId":"cl-1","cwd":"/tmp/demo","timestamp":"2026-04-16T09:00:00Z","message":{"role":"user","content":"检查 README"}}`,
		`{"type":"assistant","sessionId":"cl-1","timestamp":"2026-04-16T09:00:01Z","message":{"role":"assistant","model":"claude-sonnet-4-6","content":[{"type":"thinking","thinking":"读取 README"},{"type":"tool_use","name":"Read","input":{"file_path":"README.md"}}]}}`,
		`{"type":"user","sessionId":"cl-1","timestamp":"2026-04-16T09:00:02Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"readme body"}]}}`,
		`{"type":"assistant","sessionId":"cl-1","timestamp":"2026-04-16T09:00:03Z","message":{"role":"assistant","content":[{"type":"text","text":"README 已检查完毕"}]}}`,
	}
	if err := os.WriteFile(claudePath, []byte(strings.Join(claudeLines, "\n")), 0600); err != nil {
		t.Fatal(err)
	}
	clDetail, err := s.SessionDetail(t.Context(), claudePath, "claude")
	if err != nil {
		t.Fatalf("SessionDetail claude failed: %v", err)
	}
	if len(clDetail.Messages) != 2 || len(clDetail.Messages[1].Blocks) != 3 {
		t.Fatalf("unexpected claude detail: %+v", clDetail.Messages)
	}

	// Codex .jsonl: session_meta UUID + bootstrap AGENTS.md/environment_context filtered + user + reasoning + function_call + assistant
	codexPath := testSessionLogPath(t, "codex", "rollout-2026-12-23T10-19-57-01a2a0b2-b9d4-76e1-8e85-51fe048ae884.jsonl")
	codexLines := []string{
		`{"type":"session_meta","timestamp":"2026-04-16T09:59:59Z","payload":{"id":"01a2a0b2-b9d4-76e1-8e85-51fe048ae884","cwd":"/tmp/demo"}}`,
		`{"type":"response_item","timestamp":"2026-04-16T09:59:59Z","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"# AGENTS.md instructions for /tmp/demo\n\n<INSTRUCTIONS>\nDo not leak me\n</INSTRUCTIONS>"},{"type":"input_text","text":"<environment_context>\n  <cwd>/tmp/demo</cwd>\n</environment_context>"}]}}`,
		`{"type":"response_item","timestamp":"2026-04-16T10:00:00Z","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"运行测试"}]}}`,
		`{"type":"response_item","timestamp":"2026-04-16T10:00:01Z","payload":{"type":"reasoning","summary":[{"type":"summary_text","text":"准备运行 go test"}]}}`,
		`{"type":"response_item","timestamp":"2026-04-16T10:00:02Z","payload":{"type":"function_call","name":"exec_command","arguments":"{\"cmd\":\"go test ./...\"}"}}`,
		`{"type":"response_item","timestamp":"2026-04-16T10:00:03Z","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"全部测试通过"}]}}`,
	}
	if err := os.WriteFile(codexPath, []byte(strings.Join(codexLines, "\n")), 0600); err != nil {
		t.Fatal(err)
	}
	cxRec, ok := backend.ParseSessionPreview(strings.NewReader(strings.Join(codexLines, "\n")), backend.SessionCandidate{Agent: "codex", Path: codexPath, ModTime: time.Now().UnixMilli()})
	if !ok {
		t.Fatalf("parseSessionFile codex failed")
	}
	if cxRec.ID != "codex:01a2a0b2-b9d4-76e1-8e85-51fe048ae884" {
		t.Fatalf("expected Codex session_meta UUID, got %q", cxRec.ID)
	}
	if cxRec.Title != "运行测试" || cxRec.FirstPrompt != "运行测试" {
		t.Fatalf("expected bootstrap instructions filtered from Codex title/firstPrompt, got title=%q firstPrompt=%q", cxRec.Title, cxRec.FirstPrompt)
	}
	cxDetail, err := s.SessionDetail(t.Context(), codexPath, "codex")
	if err != nil {
		t.Fatalf("SessionDetail codex failed: %v", err)
	}
	if cxDetail.ID != "codex:01a2a0b2-b9d4-76e1-8e85-51fe048ae884" || cxDetail.Title != "运行测试" {
		t.Fatalf("unexpected codex detail metadata: id=%q title=%q", cxDetail.ID, cxDetail.Title)
	}
	if len(cxDetail.Messages) != 2 || cxDetail.Messages[0].Markdown != "运行测试" || len(cxDetail.Messages[1].Blocks) != 3 {
		t.Fatalf("unexpected codex detail: %+v", cxDetail.Messages)
	}
}

func strconvQuote(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

func TestBuildWindowURL(t *testing.T) {
	cases := map[string]string{
		"":              "/",
		"?transfer=abc": "/?transfer=abc",
		"transfer=abc":  "/?transfer=abc",
		"/custom":       "/custom",
		"#hash":         "#hash",
	}
	for input, want := range cases {
		if got := backend.BuildWindowURL(input); got != want {
			t.Fatalf("buildWindowURL(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestReasoningAndToolStreaming(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses POSIX shell scripts")
	}
	_, dir := repository(t)
	bin := t.TempDir()
	writeExe := func(name, body string) {
		t.Helper()
		p := filepath.Join(bin, name)
		if err := os.WriteFile(p, []byte(body), 0700); err != nil {
			t.Fatal(err)
		}
	}
	writeExe("pi", `#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"set_model"'*)
      printf '%s\n' '{"type":"response","command":"set_model","success":true}'
      ;;
    *'"prompt"'*)
      printf '%s\n' '{"type":"tool_execution_start","toolName":"read","args":{"path":"main.go"}}'
      printf '%s\n' '{"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","delta":"先检查 main.go"}}'
      printf '%s\n' '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"已完成检查"}}'
      printf '%s\n' '{"type":"message_end","message":{"role":"assistant","stopReason":"stop","usage":{"totalTokens":42}}}'
      printf '%s\n' '{"type":"agent_end"}'
      exit 0
      ;;
  esac
done
`)
	writeExe("claude", `#!/bin/sh
cat >/dev/null
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","name":"Edit"}}}'
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"file_path\":\"src/app.ts\"}"}}}'
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_stop","index":0}}'
printf '%s\n' '{"type":"stream_event","event":{"delta":{"type":"thinking_delta","thinking":"分析改动"}}}'
printf '%s\n' '{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"已更新"}}}'
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"已更新","modelUsage":{"claude-sonnet":{"contextWindow":200000,"inputTokens":10,"outputTokens":20}}}'
`)
	writeExe("codex", `#!/bin/sh
cat >/dev/null
printf '%s\n' '{"type":"item.completed","item":{"type":"reasoning","text":"整理命令输出"}}'
printf '%s\n' '{"type":"item.completed","item":{"type":"command_execution","command":"go test ./..."}}'
printf '%s\n' '{"type":"item.completed","item":{"type":"file_change","changes":[{"path":"app.go","kind":"modified"}]}}'
printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"测试通过"}}'
printf '%s\n' '{"type":"turn.completed"}'
`)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	ctx := t.Context()

	// Pi turn
	var piChunks []string
	var piUsage backend.TurnUsage
	if err := backend.PiTurn(ctx, backend.TurnRequest{Path: dir, Model: "demo/m1", Prompt: "hi"}, func(s string) error {
		piChunks = append(piChunks, s)
		return nil
	}, &piUsage); err != nil {
		t.Fatalf("piTurn failed: %v", err)
	}
	if piUsage.Tokens != 42 || len(piChunks) != 3 ||
		!strings.HasPrefix(piChunks[0], backend.ToolChunkPrefix) ||
		piChunks[1] != backend.ReasoningChunkPrefix+"先检查 main.go" ||
		piChunks[2] != "已完成检查" {
		t.Fatalf("unexpected pi chunks/usage: %+v %+v", piChunks, piUsage)
	}

	// Claude turn
	var claudeChunks []string
	var claudeUsage backend.TurnUsage
	if err := backend.ClaudeTurn(ctx, backend.TurnRequest{Path: dir, Model: "claude-sonnet", Prompt: "hi"}, func(s string) error {
		claudeChunks = append(claudeChunks, s)
		return nil
	}, &claudeUsage); err != nil {
		t.Fatalf("claudeTurn failed: %v", err)
	}
	if claudeUsage.Tokens != 30 || claudeUsage.Window != 200000 || len(claudeChunks) != 3 ||
		!strings.HasPrefix(claudeChunks[0], backend.ToolChunkPrefix) ||
		!strings.Contains(claudeChunks[0], `"detail":"src/app.ts"`) ||
		claudeChunks[1] != backend.ReasoningChunkPrefix+"分析改动" ||
		claudeChunks[2] != "已更新" {
		t.Fatalf("unexpected claude chunks/usage: %+v %+v", claudeChunks, claudeUsage)
	}

	// Codex turn
	var codexChunks []string
	if err := backend.CodexTurn(ctx, backend.TurnRequest{Path: dir, Model: "gpt-5.3-codex", Prompt: "hi"}, backend.Model{}, func(s string) error {
		codexChunks = append(codexChunks, s)
		return nil
	}); err != nil {
		t.Fatalf("codexTurn failed: %v", err)
	}
	if len(codexChunks) != 4 ||
		codexChunks[0] != backend.ReasoningChunkPrefix+"整理命令输出" ||
		!strings.HasPrefix(codexChunks[1], backend.ToolChunkPrefix) ||
		!strings.HasPrefix(codexChunks[2], backend.ToolChunkPrefix) ||
		codexChunks[3] != "测试通过" {
		t.Fatalf("unexpected codex chunks: %+v", codexChunks)
	}
}

func TestSlashCommandsDiscovery(t *testing.T) {
	home := t.TempDir()
	workspace := t.TempDir()
	t.Setenv("HOME", home)
	bin := t.TempDir()
	t.Setenv("PATH", bin)
	for _, key := range []string{"CODEX_HOME", "PI_CODING_AGENT_DIR", "CLAUDE_CONFIG_DIR"} {
		t.Setenv(key, "")
	}
	for _, name := range []string{"codex", "claude", "pi"} {
		if err := os.WriteFile(filepath.Join(bin, name), []byte("#!/bin/sh\nexit 1\n"), 0700); err != nil {
			t.Fatal(err)
		}
	}

	// Seed Codex project skill, home skill, and bundled (.system) skill.
	writeSkill := func(dir, name, desc string) {
		t.Helper()
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		content := "---\nname: " + name + "\ndescription: " + desc + "\n---\n# Skill\n"
		if err := os.WriteFile(filepath.Join(dir, "SKILL.md"), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	writeSkill(filepath.Join(workspace, ".agents", "skills", "web-page-dev"), "web-page-dev", "开发与审查页面")
	writeSkill(filepath.Join(home, ".codex", "skills", "my-personal-skill"), "my-personal-skill", "个人技能")
	writeSkill(filepath.Join(home, ".codex", "skills", ".system", "imagegen"), "imagegen", "Generate or edit images")

	// Seed Claude custom command.
	claudeCmdDir := filepath.Join(workspace, ".claude", "commands")
	if err := os.MkdirAll(claudeCmdDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(claudeCmdDir, "deploy-check.md"), []byte("---\ndescription: 检查部署前置条件\n---\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	svc := &backend.AppService{Commands: backend.NewCommandCatalog()}

	codexCat, err := svc.SlashCommands(context.Background(), "codex", workspace)
	if err != nil {
		t.Fatalf("codex SlashCommands error: %v", err)
	}
	if len(codexCat.Commands) != 0 {
		t.Fatalf("disk discovery invented Codex commands: %+v", codexCat.Commands)
	}
	scopes := map[string]string{}
	for _, sk := range codexCat.Skills {
		scopes[sk.Name] = sk.Scope
	}
	if scopes["web-page-dev"] != "repo" || scopes["my-personal-skill"] != "home" || scopes["imagegen"] != "bundled" {
		t.Fatalf("unexpected codex skill scopes: %+v", scopes)
	}

	claudeCat, err := svc.SlashCommands(context.Background(), "claude", workspace)
	if err != nil {
		t.Fatalf("claude SlashCommands error: %v", err)
	}
	foundCustom := false
	for _, c := range claudeCat.Commands {
		if c.Name == "deploy-check" && c.Description == "检查部署前置条件" {
			foundCustom = true
		}
	}
	if !foundCustom {
		t.Fatalf("expected custom claude command deploy-check in %+v", claudeCat.Commands)
	}

	piCat, err := svc.SlashCommands(context.Background(), "pi", workspace)
	if err != nil {
		t.Fatalf("pi SlashCommands error: %v", err)
	}
	if len(piCat.Commands) != 0 || len(piCat.Skills) == 0 || !strings.HasPrefix(piCat.Skills[0].Name, "skill:") {
		t.Fatalf("unexpected pi catalog: %+v", piCat)
	}
}

func TestMcpServersDiscovery(t *testing.T) {
	t.Setenv("CODEX_HOME", "")
	home := t.TempDir()
	workspace := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", "")

	// Seed Pi mcp-adapter.json + mcp.json (with enabled: false overrides).
	piDir := filepath.Join(home, ".pi", "agent")
	if err := os.MkdirAll(piDir, 0o755); err != nil {
		t.Fatal(err)
	}
	adapterJSON := `{"mcpServers":{"antd":{"command":"npx"},"context7":{"url":"https://mcp.context7.com/mcp"},"cps-knowledge":{"command":"node"},"masterlink-ops":{"url":"https://ops.example.com"}}}`
	mcpJSON := `{"mcpServers":{"cps-knowledge":{"command":"node","enabled":false},"masterlink-ops":{"url":"https://ops.example.com","enabled":false}}}`
	if err := os.WriteFile(filepath.Join(piDir, "mcp-adapter.json"), []byte(adapterJSON), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(piDir, "mcp.json"), []byte(mcpJSON), 0o644); err != nil {
		t.Fatal(err)
	}

	piCat := backend.DiscoverMCPServers(home, workspace, "pi")
	if piCat.ReportsStatus {
		t.Fatalf("expected Pi reportsStatus=false")
	}
	if len(piCat.Servers) != 4 {
		t.Fatalf("expected 4 Pi MCP servers, got %d: %+v", len(piCat.Servers), piCat.Servers)
	}
	byName := map[string]backend.McpServerEntry{}
	for _, entry := range piCat.Servers {
		byName[entry.Name] = entry
	}
	if byName["cps-knowledge"].Enabled || byName["cps-knowledge"].Status != "disabled" {
		t.Fatalf("expected cps-knowledge disabled, got %+v", byName["cps-knowledge"])
	}
	if !byName["antd"].Enabled || byName["antd"].Status != "unreported" {
		t.Fatalf("expected antd enabled/unreported, got %+v", byName["antd"])
	}

	// Test toggleLocalMcpServer persists enabled=true in ~/.pi/agent/mcp.json.
	if err := backend.ToggleLocalMCPServer(home, workspace, "pi", "cps-knowledge", true); err != nil {
		t.Fatalf("toggleLocalMcpServer failed: %v", err)
	}
	piCatAfter := backend.DiscoverMCPServers(home, workspace, "pi")
	for _, entry := range piCatAfter.Servers {
		if entry.Name == "cps-knowledge" && !entry.Enabled {
			t.Fatalf("expected cps-knowledge enabled after toggle, got %+v", entry)
		}
	}

	// Seed Codex config.toml.
	codexDir := filepath.Join(home, ".codex")
	if err := os.MkdirAll(codexDir, 0o755); err != nil {
		t.Fatal(err)
	}
	codexToml := "[mcp_servers.tapd]\ncommand = \"tapd-mcp\"\n\n[mcp_servers.disabled_srv]\nurl = \"https://example.com\"\nenabled = false\n"
	if err := os.WriteFile(filepath.Join(codexDir, "config.toml"), []byte(codexToml), 0o644); err != nil {
		t.Fatal(err)
	}
	codexCat := backend.DiscoverMCPServers(home, workspace, "codex")
	if len(codexCat.Servers) != 2 {
		t.Fatalf("expected 2 Codex MCP servers, got %+v", codexCat.Servers)
	}
}

func TestBuildTerminalResumeCommand(t *testing.T) {
	home := t.TempDir()
	piSessionDir := filepath.Join(home, ".pi", "agent", "sessions", "--demo--")
	if err := os.MkdirAll(piSessionDir, 0o755); err != nil {
		t.Fatal(err)
	}
	piFile := filepath.Join(piSessionDir, "2026-04-16T00-00-00_sess-abc123.jsonl")
	if err := os.WriteFile(piFile, []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	gotPi := backend.BuildTerminalResumeCommand(home, backend.ContinueInTerminalRequest{
		WorkspacePath: "/tmp/my app",
		Agent:         "pi",
		SessionID:     "sess-abc123",
	})
	if !strings.Contains(gotPi, "cd '/tmp/my app' && pi --session '") || !strings.Contains(gotPi, "sess-abc123.jsonl'") {
		t.Fatalf("unexpected pi resume command: %q", gotPi)
	}

	gotPiFresh := backend.BuildTerminalResumeCommand(home, backend.ContinueInTerminalRequest{
		WorkspacePath: "/tmp/demo",
		Agent:         "pi",
		Model:         "a/gemini-4-neon",
	})
	if gotPiFresh != "cd '/tmp/demo' && pi --model 'a/gemini-4-neon'" {
		t.Fatalf("unexpected fresh pi command: %q", gotPiFresh)
	}

	gotClaude := backend.BuildTerminalResumeCommand(home, backend.ContinueInTerminalRequest{
		WorkspacePath: "/tmp/demo",
		Agent:         "claude",
		SessionID:     "11111111-2222-3333-4444-555555555555",
	})
	if gotClaude != "cd '/tmp/demo' && claude --resume '11111111-2222-3333-4444-555555555555'" {
		t.Fatalf("unexpected claude resume command: %q", gotClaude)
	}

	gotCodex := backend.BuildTerminalResumeCommand(home, backend.ContinueInTerminalRequest{
		WorkspacePath: "/tmp/demo",
		Agent:         "codex",
		SessionID:     "11111111-2222-3333-4444-555555555555",
	})
	if gotCodex != "cd '/tmp/demo' && codex resume '11111111-2222-3333-4444-555555555555'" {
		t.Fatalf("unexpected codex resume command: %q", gotCodex)
	}

	// Verify Claude & Codex resume also handle real .jsonl file paths and prefixed IDs cleanly.
	claudeSessionDir := filepath.Join(home, ".claude", "projects", "-tmp-demo")
	if err := os.MkdirAll(claudeSessionDir, 0o755); err != nil {
		t.Fatal(err)
	}
	claudeFile := filepath.Join(claudeSessionDir, "22222222-3333-4444-5555-666666666666.jsonl")
	if err := os.WriteFile(claudeFile, []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	gotClaudeFromPath := backend.BuildTerminalResumeCommand(home, backend.ContinueInTerminalRequest{
		WorkspacePath: "/tmp/demo",
		Agent:         "claude",
		SessionID:     claudeFile,
	})
	if gotClaudeFromPath != "cd '/tmp/demo' && claude --resume '22222222-3333-4444-5555-666666666666'" {
		t.Fatalf("unexpected claude resume command from file path: %q", gotClaudeFromPath)
	}

	codexSessionDir := filepath.Join(home, ".codex", "sessions", "2026", "12", "23")
	if err := os.MkdirAll(codexSessionDir, 0o755); err != nil {
		t.Fatal(err)
	}
	codexFile := filepath.Join(codexSessionDir, "rollout-2026-12-23T10-19-57-01a2a0b2-b9d4-76e1-8e85-51fe048ae884.jsonl")
	if err := os.WriteFile(codexFile, []byte(`{"type":"session_meta","payload":{"id":"01a2a0b2-b9d4-76e1-8e85-51fe048ae884"}}`+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	gotCodexFromPath := backend.BuildTerminalResumeCommand(home, backend.ContinueInTerminalRequest{
		WorkspacePath: "/tmp/demo",
		Agent:         "codex",
		SessionID:     codexFile,
	})
	if gotCodexFromPath != "cd '/tmp/demo' && codex resume '01a2a0b2-b9d4-76e1-8e85-51fe048ae884'" {
		t.Fatalf("unexpected codex resume command from file path: %q", gotCodexFromPath)
	}
	gotCodexPrefixed := backend.BuildTerminalResumeCommand(home, backend.ContinueInTerminalRequest{
		WorkspacePath: "/tmp/demo",
		Agent:         "codex",
		SessionID:     "codex:01a2a0b2-b9d4-76e1-8e85-51fe048ae884",
	})
	if gotCodexPrefixed != "cd '/tmp/demo' && codex resume '01a2a0b2-b9d4-76e1-8e85-51fe048ae884'" {
		t.Fatalf("unexpected codex resume command from prefixed id: %q", gotCodexPrefixed)
	}
}

func TestInAppPtyTerminalLifecycle(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("PTY test requires POSIX")
	}
	dir := t.TempDir()
	svc := &backend.AppService{
		Projects:  &backend.ProjectStore{Paths: []string{dir}},
		Models:    &backend.ModelCatalog{},
		Terminals: backend.NewTerminalManager(),
	}
	res, err := svc.TerminalStart(t.Context(), backend.TerminalStartRequest{
		WorkspacePath: dir,
		Command:       `echo READY_PTY; read line; echo "ECHO:$line"`,
		Cols:          100,
		Rows:          30,
	})
	if err != nil {
		t.Fatalf("TerminalStart failed: %v", err)
	}
	if res.ID == "" {
		t.Fatalf("expected non-empty PTY ID")
	}
	defer func() { _ = svc.TerminalClose(t.Context(), res.ID) }()

	if err := svc.TerminalResize(t.Context(), res.ID, 120, 40); err != nil {
		t.Fatalf("TerminalResize failed: %v", err)
	}

	svc.Terminals.Mu.Lock()
	sess := svc.Terminals.Sessions[res.ID]
	svc.Terminals.Mu.Unlock()
	if sess == nil {
		t.Fatalf("expected active PTY session %q", res.ID)
	}
	subID, initial, ch, closed := sess.Subscribe()
	var output strings.Builder
	if initial != "" {
		if b, decErr := base64.StdEncoding.DecodeString(initial); decErr == nil {
			output.Write(b)
		}
	}
	if err := svc.TerminalWrite(t.Context(), res.ID, "hello-pty\r"); err != nil {
		t.Fatalf("TerminalWrite failed: %v", err)
	}
	if !closed && ch != nil {
		defer sess.Unsubscribe(subID)
		deadline := time.After(4 * time.Second)
		for !strings.Contains(output.String(), "ECHO:hello-pty") {
			select {
			case chunk, ok := <-ch:
				if !ok {
					goto done
				}
				if b, decErr := base64.StdEncoding.DecodeString(chunk); decErr == nil {
					output.Write(b)
				}
			case <-deadline:
				t.Fatalf("timed out waiting for PTY echo, got %q", output.String())
			}
		}
	}
done:
	if !strings.Contains(output.String(), "READY_PTY") || !strings.Contains(output.String(), "ECHO:hello-pty") {
		t.Fatalf("unexpected PTY output: %q", output.String())
	}
	if err := svc.TerminalClose(t.Context(), res.ID); err != nil {
		t.Fatalf("TerminalClose failed: %v", err)
	}
}

func TestCodexPluginAndBundledSkillDiscovery(t *testing.T) {
	t.Setenv("CODEX_HOME", "")
	home := t.TempDir()
	workspace := t.TempDir()

	// Seed ~/.codex/config.toml with one enabled plugin and one disabled plugin.
	codexDir := filepath.Join(home, ".codex")
	if err := os.MkdirAll(codexDir, 0o755); err != nil {
		t.Fatal(err)
	}
	tomlBody := `
[plugins."template-creator@openai-primary-runtime"]
enabled = true

[plugins."disabled-plugin@openai-curated"]
enabled = false
`
	if err := os.WriteFile(filepath.Join(codexDir, "config.toml"), []byte(tomlBody), 0o644); err != nil {
		t.Fatal(err)
	}

	// Seed plugin cache skills (with two versions to verify latest version selection).
	pluginSkillDir := filepath.Join(codexDir, "plugins", "cache", "openai-primary-runtime", "template-creator", "26.1221.11919", "skills", "template-creator")
	if err := os.MkdirAll(pluginSkillDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pluginSkillDir, "SKILL.md"), []byte("---\nname: template-creator\ndescription: Create reusable templates\n---\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	disabledSkillDir := filepath.Join(codexDir, "plugins", "cache", "openai-curated", "disabled-plugin", "1.0.0", "skills", "hidden")
	if err := os.MkdirAll(disabledSkillDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(disabledSkillDir, "SKILL.md"), []byte("---\nname: hidden\ndescription: Should not appear\n---\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Seed bundled .system skill.
	bundledDir := filepath.Join(codexDir, "skills", ".system", "skill-creator")
	if err := os.MkdirAll(bundledDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bundledDir, "SKILL.md"), []byte("---\nname: skill-creator\ndescription: Guide for creating effective skills\n---\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	cat := backend.DiscoverCodexSlashCatalog(workspace, home)
	foundPlugin := false
	foundBundled := false
	for _, sk := range cat.Skills {
		if sk.Name == "template-creator:template-creator" && sk.Scope == "plugin" {
			foundPlugin = true
		}
		if sk.Name == "skill-creator" && sk.Scope == "bundled" {
			foundBundled = true
		}
		if strings.Contains(sk.Name, "disabled-plugin") || strings.Contains(sk.Name, "hidden") {
			t.Fatalf("disabled plugin skill should not be discovered: %+v", sk)
		}
	}
	if !foundPlugin {
		t.Fatalf("expected template-creator:template-creator (plugin) in skills: %+v", cat.Skills)
	}
	if !foundBundled {
		t.Fatalf("expected skill-creator (bundled) in skills: %+v", cat.Skills)
	}

	if len(cat.Commands) != 0 {
		t.Fatal("disk scan advertised host or terminal-only commands")
	}

}

func makeTestPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{R: 40, G: 120, B: 220, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestRemoveRecentProject(t *testing.T) {
	s, active := repository(t)
	other := t.TempDir()
	third := t.TempDir()
	s.Projects.Paths = []string{other, active, third}
	s.Projects.File = filepath.Join(t.TempDir(), "projects.json")
	if err := os.WriteFile(s.Projects.File, []byte("before"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := s.RemoveRecentProject(active); err == nil {
		t.Fatal("removed the active project")
	}
	s.Projects.Turns = map[string]int{other: 1}
	if err := s.RemoveRecentProject(other); err == nil {
		t.Fatal("removed a recent project during an active turn")
	}
	s.Projects.Turns = map[string]int{active: 1}
	if err := s.RemoveRecentProject(filepath.Join(t.TempDir(), "unknown")); err == nil {
		t.Fatal("removed an unregistered project")
	}
	if err := s.RemoveRecentProject(other); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(s.Projects.Paths, []string{active, third}) {
		t.Fatalf("unexpected in-memory recent list: %v", s.Projects.Paths)
	}
	data, err := os.ReadFile(s.Projects.File)
	if err != nil {
		t.Fatal(err)
	}
	var persisted backend.SavedProjects
	if err := json.Unmarshal(data, &persisted); err != nil || persisted.Current != active || !slices.Equal(persisted.Paths, []string{active, third}) {
		t.Fatalf("unexpected persisted recent list %q (%v)", data, err)
	}
}

func TestOpenProjectItemRejectsUnregisteredAndEscapingPaths(t *testing.T) {
	project := t.TempDir()
	outside := t.TempDir()
	insideFile := filepath.Join(project, "inside.txt")
	if err := os.WriteFile(insideFile, []byte("safe"), 0600); err != nil {
		t.Fatal(err)
	}
	s := &backend.AppService{Projects: &backend.ProjectStore{Paths: []string{project}}, Models: &backend.ModelCatalog{}}
	for _, tc := range []struct {
		projectPath string
		source      string
	}{
		{project, filepath.Join(outside, "outside.txt")},
		{outside, filepath.Join(outside, "outside.txt")},
		{project, "../outside.txt"},
		{project, "missing.txt"},
	} {
		if err := s.OpenProjectItem(tc.projectPath, tc.source, false); err == nil {
			t.Errorf("OpenProjectItem(%q, %q) accepted an unapproved target", tc.projectPath, tc.source)
		}
	}
	if runtime.GOOS != "windows" {
		if err := os.Symlink(outside, filepath.Join(project, "escape")); err != nil {
			t.Fatal(err)
		}
		if err := s.OpenProjectItem(project, "escape", false); err == nil {
			t.Fatal("OpenProjectItem accepted a symlink escaping the project")
		}
	}
	if err := os.WriteFile(filepath.Join(outside, "outside.txt"), []byte("unchanged"), 0600); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(filepath.Join(outside, "outside.txt")); err != nil || string(got) != "unchanged" {
		t.Fatalf("outside file changed: %q, %v", got, err)
	}
}

func TestReadTranscriptImageSecurityAndFormats(t *testing.T) {
	project := t.TempDir()
	outside := t.TempDir()
	pngBytes := makeTestPNG(t, 12, 8)

	// Valid images inside project root, .docs/ subfolder, and os.TempDir().
	projectImg := filepath.Join(project, "shot.png")
	docsImg := filepath.Join(project, ".docs", "1068708", "preview.png")
	if err := os.MkdirAll(filepath.Dir(docsImg), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(projectImg, pngBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(docsImg, pngBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	// Rejected files: sensitive dotdir, SVG, corrupt payload, and traversal/outside root.
	gitImg := filepath.Join(project, ".git", "leak.png")
	if err := os.MkdirAll(filepath.Dir(gitImg), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(gitImg, pngBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	svgPath := filepath.Join(project, "xss.svg")
	if err := os.WriteFile(svgPath, []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`), 0o600); err != nil {
		t.Fatal(err)
	}
	corruptPath := filepath.Join(project, "fake.png")
	if err := os.WriteFile(corruptPath, []byte("not-a-png"), 0o600); err != nil {
		t.Fatal(err)
	}
	outsideImg := filepath.Join(outside, "escape.png")
	if err := os.WriteFile(outsideImg, pngBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	// Note: t.TempDir() lives under os.TempDir(), so test a non-temp outside path via symlink inside project.
	nonTempOutside := "/etc/hosts"
	symlinkPath := filepath.Join(project, "link.png")
	_ = os.Symlink(nonTempOutside, symlinkPath)

	s := &backend.AppService{Projects: &backend.ProjectStore{Paths: []string{project}}, Models: &backend.ModelCatalog{}}

	for _, src := range []string{projectImg, "shot.png", ".docs/1068708/preview.png", "file://" + projectImg, outsideImg} {
		dataURL, err := s.ReadTranscriptImage(t.Context(), project, src)
		if err != nil {
			t.Fatalf("ReadTranscriptImage(%q) failed: %v", src, err)
		}
		if !strings.HasPrefix(dataURL, "data:image/png;base64,") {
			t.Fatalf("ReadTranscriptImage(%q) returned unexpected prefix: %.40s", src, dataURL)
		}
	}

	for _, denied := range []string{gitImg, ".git/leak.png", svgPath, corruptPath, symlinkPath, nonTempOutside, "../etc/passwd", "https://example.com/a.png"} {
		if _, err := s.ReadTranscriptImage(t.Context(), project, denied); err == nil {
			t.Fatalf("ReadTranscriptImage(%q) should have failed", denied)
		}
	}
}

func TestSessionDetailToolResultsAndImages(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	b64PNG := base64.StdEncoding.EncodeToString(makeTestPNG(t, 10, 10))
	s := &backend.AppService{Projects: &backend.ProjectStore{}, Models: &backend.ModelCatalog{}}

	// Pi: user image, bash command + output, read tool + viewed image + FilePath.
	piPath := testSessionLogPath(t, "pi", "pi-rich.jsonl")
	piLines := []string{
		`{"type":"session","id":"pi-rich-1","cwd":"/tmp/demo"}`,
		`{"type":"message","id":"u1","timestamp":"2026-04-16T08:00:00Z","message":{"role":"user","content":[{"type":"text","text":"看看图和命令"},{"type":"image","mimeType":"image/png","data":"` + b64PNG + `"}]}}`,
		`{"type":"message","id":"a1","timestamp":"2026-04-16T08:00:01Z","message":{"role":"assistant","content":[{"type":"toolCall","id":"c1","name":"bash","arguments":{"command":"cd frontend; echo 'hello'"}},{"type":"toolCall","id":"c2","name":"read","arguments":{"path":"/tmp/demo/shot.png"}}]}}`,
		`{"type":"message","id":"r1","timestamp":"2026-04-16T08:00:02Z","message":{"role":"toolResult","toolCallId":"c1","isError":true,"content":[{"type":"text","text":"hello\nexit 1"}]}}`,
		`{"type":"message","id":"r2","timestamp":"2026-04-16T08:00:03Z","message":{"role":"toolResult","toolCallId":"c2","content":[{"type":"text","text":"Read image file"},{"type":"image","mimeType":"image/png","data":"` + b64PNG + `"}]}}`,
		`{"type":"message","id":"a2","timestamp":"2026-04-16T08:00:04Z","message":{"role":"assistant","content":[{"type":"text","text":"完成"}]}}`,
	}
	if err := os.WriteFile(piPath, []byte(strings.Join(piLines, "\n")), 0o600); err != nil {
		t.Fatal(err)
	}
	piDetail, err := s.SessionDetail(t.Context(), piPath, "pi")
	if err != nil {
		t.Fatalf("SessionDetail pi failed: %v", err)
	}
	if len(piDetail.Messages) != 2 {
		t.Fatalf("expected 2 pi messages, got %d", len(piDetail.Messages))
	}
	if len(piDetail.Messages[0].Images) != 1 || !strings.HasPrefix(piDetail.Messages[0].Images[0], "data:image/png;base64,") {
		t.Fatalf("expected user image on pi message, got %+v", piDetail.Messages[0].Images)
	}
	lines := piDetail.Messages[1].ToolLines
	if len(lines) != 2 {
		t.Fatalf("expected 2 pi tool lines, got %+v", lines)
	}
	if lines[0].Command != "cd frontend; echo 'hello'" || lines[0].Output != "hello\nexit 1" || !lines[0].IsError {
		t.Fatalf("unexpected pi bash tool line: %+v", lines[0])
	}
	if lines[1].FilePath != "/tmp/demo/shot.png" || len(lines[1].Images) != 1 {
		t.Fatalf("unexpected pi read tool line: %+v", lines[1])
	}

	// Claude: user image + tool_use/tool_result pairing (output + is_error + base64 image).
	claudePath := testSessionLogPath(t, "claude", "claude-rich.jsonl")
	claudeLines := []string{
		`{"type":"user","sessionId":"cl-rich","cwd":"/tmp/demo","timestamp":"2026-04-16T09:00:00Z","message":{"role":"user","content":[{"type":"text","text":"排查"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"` + b64PNG + `"}}]}}`,
		`{"type":"assistant","sessionId":"cl-rich","timestamp":"2026-04-16T09:00:01Z","message":{"role":"assistant","content":[{"type":"tool_use","id":"tu-1","name":"Bash","input":{"command":"ls -la"}},{"type":"tool_use","id":"tu-2","name":"Read","input":{"file_path":"/tmp/demo/shot.png"}}]}}`,
		`{"type":"user","sessionId":"cl-rich","timestamp":"2026-04-16T09:00:02Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu-1","is_error":true,"content":"permission denied"},{"type":"tool_result","tool_use_id":"tu-2","content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":"` + b64PNG + `"}}]}]}}`,
		`{"type":"assistant","sessionId":"cl-rich","timestamp":"2026-04-16T09:00:03Z","message":{"role":"assistant","content":[{"type":"text","text":"完毕"}]}}`,
	}
	if err := os.WriteFile(claudePath, []byte(strings.Join(claudeLines, "\n")), 0o600); err != nil {
		t.Fatal(err)
	}
	clDetail, err := s.SessionDetail(t.Context(), claudePath, "claude")
	if err != nil {
		t.Fatalf("SessionDetail claude failed: %v", err)
	}
	if len(clDetail.Messages) != 2 || len(clDetail.Messages[0].Images) != 1 {
		t.Fatalf("expected claude user image, got %+v", clDetail.Messages)
	}
	clTools := clDetail.Messages[1].ToolLines
	if len(clTools) != 2 || clTools[0].Output != "permission denied" || !clTools[0].IsError || clTools[1].FilePath != "/tmp/demo/shot.png" || len(clTools[1].Images) != 1 {
		t.Fatalf("unexpected claude tool lines: %+v", clTools)
	}

	// Codex: user input_image + function_call / function_call_output pairing.
	codexPath := testSessionLogPath(t, "codex", "codex-rich.jsonl")
	codexLines := []string{
		`{"type":"session_meta","timestamp":"2026-04-16T10:00:00Z","payload":{"id":"cx-rich","cwd":"/tmp/demo"}}`,
		`{"type":"response_item","timestamp":"2026-04-16T10:00:01Z","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"检查构建"},{"type":"input_image","image_url":"data:image/png;base64,` + b64PNG + `"}]}}`,
		`{"type":"response_item","timestamp":"2026-04-16T10:00:02Z","payload":{"type":"function_call","call_id":"call-9","name":"exec_command","arguments":"{\"cmd\":\"pnpm typecheck\"}"}}`,
		`{"type":"response_item","timestamp":"2026-04-16T10:00:03Z","payload":{"type":"function_call_output","call_id":"call-9","output":"Exit code: 0\nok"}}`,
		`{"type":"response_item","timestamp":"2026-04-16T10:00:04Z","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"构建正常"}]}}`,
	}
	if err := os.WriteFile(codexPath, []byte(strings.Join(codexLines, "\n")), 0o600); err != nil {
		t.Fatal(err)
	}
	cxDetail, err := s.SessionDetail(t.Context(), codexPath, "codex")
	if err != nil {
		t.Fatalf("SessionDetail codex failed: %v", err)
	}
	if len(cxDetail.Messages) != 2 || len(cxDetail.Messages[0].Images) != 1 {
		t.Fatalf("expected codex user image, got %+v", cxDetail.Messages)
	}
	cxTools := cxDetail.Messages[1].ToolLines
	if len(cxTools) != 1 || cxTools[0].Command != "pnpm typecheck" || cxTools[0].Output != "Exit code: 0\nok" {
		t.Fatalf("unexpected codex tool lines: %+v", cxTools)
	}
}
