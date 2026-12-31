package backend

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

func TestCLIVersionParsing(t *testing.T) {
	for text, want := range map[string]string{
		"codex-cli 0.180.0\n": "0.180.0", "2.1.348 (Claude Code)": "2.1.348",
		"agy v1.6.4-rc.1+dev": "1.6.4-rc.1+dev", "pi version unknown": "", "1.2": "", "1.02.3": "",
	} {
		if got := parseCLIVersion(text); got != want {
			t.Errorf("%q -> %q, want %q", text, got, want)
		}
	}
	for body, want := range map[string]string{
		"2.1.358\n": "2.1.358", `{"version":"1.6.4"}`: "1.6.4", `{"versions":{"stable":"1.11.0"}}`: "1.11.0",
		`{"tag_name":"rust-v0.180.0"}`: "0.180.0", `{"tag_name":"1.2.3"}`: "", `{"version":"1.2.3 --extra"}`: "",
		`{"version":`: "", "1.0": "", "<html>1.2.3</html>": "",
	} {
		if got := parseCLIRelease([]byte(body)); got != want {
			t.Errorf("release %q -> %q, want %q", body, got, want)
		}
	}
}

func TestCLIReleaseChannel(t *testing.T) {
	home := t.TempDir()
	t.Setenv("CLAUDE_CONFIG_DIR", home)
	managed := filepath.Join(home, "managed-settings.json")
	t.Setenv("CLAUDE_CODE_MANAGED_SETTINGS_PATH", managed)
	if err := os.WriteFile(filepath.Join(home, "settings.json"), []byte(`{"autoUpdatesChannel":"stable"}`), 0600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		agent, path, version, suffix, command string
		manual                                bool
	}{
		{"pi", "Cellar/pi-coding-agent/1.1.0/bin/pi", "1.1.0", "pi-coding-agent", "brew upgrade --formula pi-coding-agent", false},
		{"pi", "node_modules/@earendil-works/pi-coding-agent/cli.js", "1.1.0", "/@earendil-works%2fpi-coding-agent/latest", "npm install -g @earendil-works/pi-coding-agent@latest", true},
		{"claude", "bin/claude", "2.1.0", "/claude-code-releases/stable", "claude update", false},
		{"claude", "node_modules/@anthropic-ai/claude-code/cli.js", "2.1.0", "/@anthropic-ai%2fclaude-code/stable", "npm install -g @anthropic-ai/claude-code@stable", true},
		{"claude", "Caskroom/claude-code@latest/2.1.0/claude", "2.1.0", "/cask/claude-code@latest.json", "brew upgrade --cask claude-code@latest", false},
		{"codex", "Caskroom/codex/0.180.0/codex", "0.180.0", "/cask/codex.json", "brew upgrade --cask codex", false},
		{"codex", "Codex.app/Contents/Resources/codex", "0.180.0", "/openai/codex/releases/latest", "", true},
		{"codex", "node_modules/@openai/codex/bin/codex.js", "0.125.0", "/@openai%2fcodex/latest", "npm install -g @openai/codex@latest", true},
		{"codex", "WinGet/Packages/OpenAI.Codex_123/codex.exe", "0.180.0", "/openai/codex/releases/latest", "winget upgrade --id OpenAI.Codex -e", true},
		{"antigravity", "bin/agy", "1.6.4", ".json", "agy update", false},
		{"antigravity", "Caskroom/antigravity-cli/1.6.5,6320729260687360/.homebrew-command-wrappers/agy", "1.6.5", "/cask/antigravity-cli.json", "brew upgrade --cask antigravity-cli", false},
	} {
		row := AgentCLI{Agent: tc.agent, Version: tc.version, Path: filepath.Join(home, tc.path)}
		source := cliRelease(&row, home)
		if !strings.HasSuffix(source.url, tc.suffix) && source.formula != tc.suffix || row.Manual != tc.manual || row.UpdateCommand != tc.command {
			t.Errorf("%s -> %+v, %+v", tc.path, source, row)
		}
	}
	if err := os.WriteFile(managed, []byte(`{"autoUpdatesChannel":"latest"}`), 0600); err != nil {
		t.Fatal(err)
	}
	if got := claudeChannel(home); got != "latest" {
		t.Fatal(got)
	}
}

func TestCLIAntigravityCaskRelease(t *testing.T) {
	const feed = "https://formulae.brew.sh/api/cask/antigravity-cli.json"
	previous := cliReleaseClient
	t.Cleanup(func() { cliReleaseClient = previous })
	for version, want := range map[string]string{
		"1.6.6,5246849309868032": "1.6.6", "1.6.6": "1.6.6",
		"1.6.6,": "", "1.6.6,1,2": "", "1.6.6,abc": "", "1.6.x,42": "", "1.6.6,1 --flag": "",
	} {
		body := `{"version":"` + version + `"}`
		cliReleaseClient = &http.Client{Transport: cliFeed(func(r *http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
		})}
		if got := cliLatest(t.Context(), feed); got != want {
			t.Errorf("%q -> %q, want %q", version, got, want)
		}
		if strings.Contains(version, ",") && cliLatest(t.Context(), "https://formulae.brew.sh/api/cask/codex.json") != "" {
			t.Errorf("unexpected composite version accepted for Codex: %s", version)
		}
	}
}

func TestCLIReleaseRetry(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		if r.URL.Path == "/gone" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		io.WriteString(w, "2.1.358")
	}))
	defer server.Close()
	if got := cliLatest(t.Context(), server.URL); got != "2.1.358" || calls.Load() != 2 {
		t.Fatal(got, calls.Load())
	}
	if got := cliLatest(t.Context(), server.URL+"/gone"); got != "" || calls.Load() != 3 {
		t.Fatal(got, calls.Load())
	}
}

type cliFeed func(*http.Request) (*http.Response, error)

func (f cliFeed) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestCLIInventoryAndUpdate(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX test launchers")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("PATH", home)
	t.Setenv("CLAUDE_CONFIG_DIR", home)
	t.Setenv("CLAUDE_CODE_MANAGED_SETTINGS_PATH", home)
	write := func(name, script string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(home, name), []byte("#!/bin/sh\n"+script), 0700); err != nil {
			t.Fatal(err)
		}
	}
	// GUI lookup also searches Homebrew. Mask installed CLIs outside this fixture.
	for _, spec := range agentSpecs {
		write(spec.CLI, "exit 1")
	}
	write("pi", "echo 1.9.0")
	write("codex", "echo 'Warning from node 24.1.0' >&2; echo codex-cli 0.180.0")
	write("agy", "echo unknown")
	write("claude", `case "$1" in
 --version) if [ -f updated ]; then echo 2.1.10; else echo '2.1.9 (Claude Code)'; fi ;;
 update) case "$TEST_UPDATE_RESULT" in fail) exit 1;; unchanged) exit 0;; esac; echo ok > updated ;;
 *) exit 2 ;;
esac`)
	var calls atomic.Int32
	client := cliReleaseClient
	t.Cleanup(func() { cliReleaseClient = client })
	cliReleaseClient = &http.Client{Transport: cliFeed(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		body := map[string]string{"registry.npmjs.org": `{"version":"1.8.0"}`, "api.github.com": `{"tag_name":"rust-v0.180.0"}`, "downloads.claude.ai": "2.1.10"}[r.URL.Host]
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	s := &AppService{}
	ctx := t.Context()
	local, err := s.CheckAgentCLIs(ctx, false)
	if err != nil || len(local) != len(agentSpecs) || local[2].Version != "0.180.0" || calls.Load() != 0 {
		t.Fatal(local, err, calls.Load())
	}
	for i, name := range []string{"pi", "claude", "codex", "antigravity"} {
		if local[i].Agent != name || local[i].Path != filepath.Join(home, agentBinary(name)) || local[i].Latest != "" {
			t.Fatal(local[i])
		}
	}
	rows, err := s.CheckAgentCLIs(ctx, true)
	if err != nil || calls.Load() != 3 || rows[0].UpdateAvailable || !rows[1].UpdateAvailable || rows[2].UpdateAvailable || rows[3].Problem == "" {
		t.Fatal(rows, err, calls.Load())
	}
	target := rows[1].UpdateTarget
	if _, err := s.UpdateAgentCLI(ctx, "cursor", "", ""); err == nil {
		t.Fatal("unsupported agent")
	}
	if _, err := s.UpdateAgentCLI(context.WithValue(ctx, remoteOwnerKey{}, true), "claude", "2.1.9", target); err == nil {
		t.Fatal("remote update")
	}
	s.cliUpdate.Lock()
	_, err = s.UpdateAgentCLI(ctx, "claude", "2.1.9", target)
	s.cliUpdate.Unlock()
	if err == nil {
		t.Fatal("concurrent update")
	}
	if _, err := s.UpdateAgentCLI(ctx, "claude", "2.1.8", target); err == nil {
		t.Fatal("stale request")
	}
	for _, wrong := range []string{"", rows[0].UpdateTarget} {
		if _, err := s.UpdateAgentCLI(ctx, "claude", "2.1.9", wrong); err == nil || !strings.Contains(err.Error(), "请刷新") {
			t.Fatal("missing or mismatched update target", err)
		}
	}
	for result, want := range map[string]string{"fail": "更新失败", "unchanged": "未检测到版本变化"} {
		t.Setenv("TEST_UPDATE_RESULT", result)
		if _, err := s.UpdateAgentCLI(ctx, "claude", "2.1.9", target); err == nil || !strings.Contains(err.Error(), want) {
			t.Fatal(err)
		}
	}
	t.Setenv("TEST_UPDATE_RESULT", "ok")
	updated, err := s.UpdateAgentCLI(ctx, "claude", "2.1.9", target)
	if err != nil || updated.Version != "2.1.10" || updated.UpdateAvailable || updated.Problem != "" {
		t.Fatal(updated, err)
	}
	t.Setenv("TEST_UPDATE_RESULT", "fail")
	if _, err := s.UpdateAgentCLI(ctx, "claude", "2.1.9", target); err != nil {
		t.Fatal("already up-to-date", err)
	}
	if _, err := s.UpdateAgentCLI(ctx, "claude", "2.1.11", target); err == nil || !strings.Contains(err.Error(), "请刷新") {
		t.Fatal("a lower local version with no available update must not be reported as a successful upgrade", err)
	}
}

func TestCLITerminalArguments(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires a POSIX pseudo-terminal")
	}
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("PATH", dir)
	if err := os.WriteFile(filepath.Join(dir, "claude"), []byte("#!/bin/sh\nread -r line\n"), 0700); err != nil {
		t.Fatal(err)
	}
	s := &AppService{Terminals: NewTerminalManager()}
	req := TerminalStartRequest{WorkspacePath: dir, Agent: "claude", AgentArgs: "--settings 'file with spaces.json' --permission-mode acceptEdits"}
	result, err := s.TerminalStart(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	s.Terminals.Mu.Lock()
	session := s.Terminals.Sessions[result.ID]
	s.Terminals.Mu.Unlock()
	if err := s.TerminalClose(t.Context(), result.ID); err != nil {
		t.Fatal(err)
	}
	if session == nil || !slices.Equal(session.Cmd.Args[1:], []string{"--settings", "file with spaces.json", "--permission-mode", "acceptEdits"}) {
		t.Fatal(result.Command)
	}
	for _, bad := range []string{"--settings 'broken", "--settings x\nextra", "--settings x\x00"} {
		req.AgentArgs = bad
		if started, err := s.TerminalStart(t.Context(), req); err == nil {
			_ = s.TerminalClose(t.Context(), started.ID)
			t.Fatal("invalid arguments accepted")
		}
	}
	req.AgentArgs = "--verbose"
	req.SessionID = "existing"
	if started, err := s.TerminalStart(t.Context(), req); err == nil {
		_ = s.TerminalClose(t.Context(), started.ID)
		t.Fatal("resume must not apply new-session arguments")
	}
}

func TestCLIHomebrewPi(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX test launchers")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("PATH", home)
	pi := filepath.Join(home, "Cellar", "pi-coding-agent", "1.11.0", "bin", "pi")
	if err := os.MkdirAll(filepath.Dir(pi), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(pi, []byte("#!/bin/sh\necho 1.11.0\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(pi, filepath.Join(home, "pi")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "brew"), []byte(`#!/bin/sh
case "$*" in
  '--cellar') echo "$BREW_TEST_CELLAR" ;;
  'info --json=v2 --formula pi-coding-agent')
    [ "$HOMEBREW_NO_AUTO_UPDATE" = 1 ] || exit 1
    [ "$INFO" != fail ] || exit 1
    if [ -e upgraded ]; then echo "$AFTER"; else echo "$INFO"; fi ;;
  'upgrade --formula pi-coding-agent') echo ok > upgraded ;;
  *) exit 1 ;;
esac
`), 0700); err != nil {
		t.Fatal(err)
	}
	client := cliReleaseClient
	t.Cleanup(func() { cliReleaseClient = client })
	cliReleaseClient = &http.Client{Transport: cliFeed(func(r *http.Request) (*http.Response, error) {
		t.Errorf("Homebrew formula must not use the public feed: %s", r.URL)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"versions":{"stable":"1.12.0"}}`))}, nil
	})}
	t.Setenv("BREW_TEST_CELLAR", filepath.Join(home, "Cellar"))
	const current = `{"formulae":[{"name":"pi-coding-agent","versions":{"stable":"1.11.0"},"outdated":false}]}`
	const upgrade = `{"formulae":[{"name":"pi-coding-agent","versions":{"stable":"1.12.0"},"outdated":true}]}`
	for _, tc := range []struct {
		info, latest       string
		available, problem bool
	}{
		{current, "1.11.0", false, false},
		{upgrade, "1.12.0", true, false},
		{strings.Replace(upgrade, "true", "false", 1), "1.12.0", false, false},
		{strings.Replace(upgrade, "true", `true,"pinned":true`, 1), "1.12.0", false, true},
		{strings.Replace(upgrade, "true", `true,"disabled":true`, 1), "1.12.0", false, true},
		{strings.Replace(upgrade, "1.12.0", "1.11.0", 1), "1.11.0", false, false},
		{strings.Replace(upgrade, "pi-coding-agent", "other", 1), "", false, true},
		{"fail", "", false, true},
		{"{}", "", false, true},
	} {
		t.Setenv("INFO", tc.info)
		row := inspectCLI(t.Context(), "pi", home, true)
		if row.Version != "1.11.0" || row.Latest != tc.latest || row.UpdateAvailable != tc.available || (row.Problem != "") != tc.problem {
			t.Errorf("info %s -> %+v", tc.info, row)
		}
	}
	s := &AppService{}
	t.Setenv("INFO", current)
	target := inspectCLI(t.Context(), "pi", home, false).UpdateTarget
	row, err := s.UpdateAgentCLI(t.Context(), "pi", "1.11.0", target)
	if err != nil || row.UpdateAvailable || row.Version != "1.11.0" {
		t.Fatal(row, err)
	}
	if _, err := os.Stat(filepath.Join(home, "upgraded")); !os.IsNotExist(err) {
		t.Fatal("stale update request ran brew upgrade")
	}
	t.Setenv("INFO", upgrade)
	t.Setenv("AFTER", current)
	other := t.TempDir()
	t.Setenv("BREW_TEST_CELLAR", other)
	if _, err = s.UpdateAgentCLI(t.Context(), "pi", "1.11.0", target); err == nil || !strings.Contains(err.Error(), "Homebrew") {
		t.Errorf("wrong Homebrew prefix accepted: %v", err)
	}
	if _, err = os.Stat(filepath.Join(home, "upgraded")); !os.IsNotExist(err) {
		t.Fatal("upgrade ran against another Homebrew installation")
	}
	t.Setenv("BREW_TEST_CELLAR", filepath.Join(home, "Cellar"))
	row, err = s.UpdateAgentCLI(t.Context(), "pi", "1.11.0", target)
	if err != nil || row.UpdateAvailable || row.Latest != "1.11.0" || row.Problem != "" {
		t.Fatal(row, err)
	}
}
