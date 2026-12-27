package backend_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

func writePickerFixture(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0700); err != nil {
		t.Fatal(err)
	}
}

func isolatePicker(t *testing.T) (string, string, string) {
	t.Helper()
	home, cwd, bin := t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("PATH", bin)
	for _, key := range []string{"CODEX_HOME", "PI_CODING_AGENT_DIR", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "OPENCODE_CONFIG_DIR"} {
		t.Setenv(key, "")
	}
	for _, agent := range []string{"pi", "codex", "claude"} {
		writePickerFixture(t, filepath.Join(bin, agent), "#!/bin/sh\nexit 1\n")
	}
	return home, cwd, bin
}

func TestSlashFoldersByAgent(t *testing.T) {
	home, cwd, _ := isolatePicker(t)
	seed := func(parent, path, name string) {
		writePickerFixture(t, filepath.Join(parent, path, name, "SKILL.md"), "---\nname: "+name+"\n---\n")
	}
	seed(home, ".agents/skills", "shared")
	seed(cwd, ".agents/skills", "workspace")
	seed(home, ".claude/skills", "claude")
	seed(cwd, ".claude/skills", "claude-repo")
	seed(home, ".codex/skills", "codex")
	seed(home, ".codex/skills/.system", "system")
	seed(cwd, ".codex/skills", "codex-repo")
	seed(home, ".pi/agent/skills", "pi")
	seed(home, ".grok/skills", "grok")
	seed(home, ".cursor/skills-cursor", "cursor-builtin")
	seed(cwd, ".cursor/skills", "cursor")
	seed(home, ".config/opencode/skills", "opencode")
	seed(cwd, ".opencode/skills", "open-repo")
	seed(home, ".gemini/skills", "gemini")
	seed(home, ".gemini/config/skills", "agy")
	seed(home, ".gemini/antigravity-cli/skills", "agy-cli")
	seed(cwd, ".agents/skills/.trash", "trash")
	seed(cwd, ".agents/skills/.staging", "staging")
	seed(cwd, ".agents/skills/a/b/c/d", "deep")
	cases := map[string]string{
		"codex":       "workspace shared codex codex-repo system",
		"claude":      "claude claude-repo",
		"pi":          "workspace shared pi",
		"opencode":    "shared workspace claude claude-repo opencode open-repo",
		"cursor":      "workspace shared claude claude-repo codex codex-repo grok cursor-builtin cursor",
		"antigravity": "shared workspace gemini agy agy-cli",
	}
	for agent, names := range cases {
		rows := backend.ScanSkillRoots(backend.AgentSkillRoots(agent, cwd, home))
		var got []string
		for _, row := range rows {
			got = append(got, row.Name)
		}
		want := strings.Fields(names)
		slices.Sort(want)
		slices.Sort(got)
		if !slices.Equal(got, want) {
			t.Errorf("%s: got %q, want %q", agent, got, want)
		}
	}
}

func TestSlashConfigRootsAndInterface(t *testing.T) {
	home, cwd, _ := isolatePicker(t)
	for agent, key := range map[string]string{"pi": "PI_CODING_AGENT_DIR", "claude": "CLAUDE_CONFIG_DIR", "codex": "CODEX_HOME", "opencode": "OPENCODE_CONFIG_DIR"} {
		dir := filepath.Join(home, "relocated", agent)
		t.Setenv(key, dir)
		prefix := filepath.Join(dir, "skills", "pack", "nested")
		writePickerFixture(t, filepath.Join(prefix, "SKILL.md"), "\ufeff---\nname: report\ndescription: >-\n  a long\n  description\nargument-hint: '[issue]'\n---\nname: ignored\n")
		writePickerFixture(t, filepath.Join(prefix, "agents", "openai.yaml"), "interface:\n  display_name: 'Weekly Report'\n  short_description: \"Review: status\" # ignored\n")
		rows := backend.ScanSkillRoots(backend.AgentSkillRoots(agent, cwd, home))
		if len(rows) != 1 {
			t.Fatalf("%s %+v", agent, rows)
		}
		row := rows[0]
		if row.Name != "report" || row.ArgumentHint != "[issue]" || row.Scope != "home" {
			t.Errorf("%s %+v", agent, row)
		}
		if agent == "codex" {
			if row.DisplayName != "Weekly Report" || row.Description != "Review: status" {
				t.Fatal(row)
			}
		} else if row.Description != "a long description" || row.DisplayName != "" {
			t.Fatal(row)
		}
	}
	// Borrowing Cursor sees neither relocated provider homes nor their bundled entries.
	if rows := backend.ScanSkillRoots(backend.AgentSkillRoots("cursor", cwd, home)); len(rows) != 0 {
		t.Fatalf("unexpected borrowed roots %+v", rows)
	}
}

func TestSlashCodexReportAndReopen(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX fixture")
	}
	_, cwd, bin := isolatePicker(t)
	path := filepath.Join(cwd, ".agents", "skills", "disk", "SKILL.md")
	writePickerFixture(t, path, "---\nname: disk\n---\n")
	log := filepath.Join(bin, "calls")
	t.Setenv("REPORT_LOG", log)
	writePickerFixture(t, filepath.Join(bin, "codex"), `#!/bin/sh
set -eu
[ "$1" = app-server ] || exit 1
read_request(){ IFS= read -r msg;printf '%s\n' "$msg" >> "$REPORT_LOG"; }
read_request
echo '{"id":1,"result":{}}'
read_request
read_request
printf '%s\n' "$REPORT"
`)
	svc := backend.AppService{Commands: backend.NewCommandCatalog()}
	discover := func(report backend.Frame) backend.SlashCatalog {
		t.Helper()
		raw, err := json.Marshal(report)
		if err != nil {
			t.Fatal(err)
		}
		t.Setenv("REPORT", string(raw))
		result, err := svc.SlashCommands(t.Context(), "codex", cwd)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	report := func(skills []backend.Frame) backend.Frame {
		return backend.Frame{"id": 5, "result": backend.Frame{"data": []backend.Frame{{"cwd": "/other", "skills": []backend.Frame{{"name": "other", "path": "/other/SKILL.md"}}}, {"cwd": cwd, "skills": skills}}}}
	}
	rows := discover(report([]backend.Frame{
		{"name": "one", "path": path, "interface": backend.Frame{"displayName": "First", "shortDescription": "short"}, "description": "long", "shortDescription": "second"},
		{"name": "one", "path": "/also/SKILL.md", "shortDescription": "second", "description": "long", "scope": "system"},
		{"name": "disabled", "path": "/disabled/SKILL.md", "enabled": false},
		{"name": "invalid name", "path": "/space/SKILL.md"}, {"name": "empty"}, {"name": "relative", "path": "a/SKILL.md"},
	}))
	if len(rows.Commands) != 0 || len(rows.Skills) != 2 {
		t.Fatalf("unexpected rows %+v", rows)
	}
	first, second := rows.Skills[0], rows.Skills[1]
	if first.Description != "short" || first.DisplayName != "First" || first.Scope != "repo" || !first.Reported || second.Description != "second" || second.Scope != "bundled" {
		t.Fatalf("metadata %+v", rows.Skills)
	}
	if empty := discover(report([]backend.Frame{})); len(empty.Skills) != 0 {
		t.Fatalf("authoritative empty report ignored %+v", empty)
	}
	if fallback := discover(backend.Frame{"id": 5, "error": backend.Frame{"code": -32601}}); len(fallback.Skills) != 1 || fallback.Skills[0].Name != "disk" || fallback.Skills[0].Reported {
		t.Fatalf("fallback %+v", fallback)
	}
	raw, err := os.ReadFile(log)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(string(raw), `"method":"skills/list"`) != 3 || strings.Count(string(raw), `"forceReload":true`) != 3 || strings.Contains(string(raw), "thread/") || strings.Contains(string(raw), "turn/") {
		t.Fatalf("unexpected calls %s", raw)
	}
	cancelCtx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := svc.SlashCommands(cancelCtx, "codex", cwd); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if _, err := svc.SlashCommands(t.Context(), "other", cwd); err == nil {
		t.Fatal("unknown agent accepted")
	}
}

func TestSlashClaudeAndPiReports(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX fixture")
	}
	_, cwd, bin := isolatePicker(t)
	for _, file := range []string{".claude/skills/work/SKILL.md", ".claude/skills/hidden/SKILL.md", ".agents/skills/shared/SKILL.md", ".claude/commands/extras/local.md"} {
		writePickerFixture(t, filepath.Join(cwd, file), "---\ndescription: long\n---\n")
	}
	writePickerFixture(t, filepath.Join(bin, "claude"), `#!/bin/sh
IFS= read -r request
echo '{"type":"control_response","response":{"subtype":"success","request_id":"work-init","response":{"commands":[{"name":"other","builtin":true},{"name":"work","description":"short","aliases":["task"],"argumentHint":"<file>"}]}}}'
`)
	svc := backend.AppService{Commands: backend.NewCommandCatalog()}
	claude, err := svc.SlashCommands(t.Context(), "claude", cwd)
	if err != nil {
		t.Fatal(err)
	}
	if len(claude.Commands) != 2 || len(claude.Skills) != 1 || claude.Skills[0].Name != "work" || !claude.Commands[0].Builtin || !claude.Commands[1].KindUnspecified || claude.Commands[1].ArgumentHint != "<file>" || !slices.Equal(claude.Commands[1].Aliases, []string{"task"}) {
		t.Fatalf("%+v", claude)
	}
	writePickerFixture(t, filepath.Join(bin, "pi"), `#!/bin/sh
IFS= read -r request
printf '%s\n' "$PI_COMMANDS"
`)
	t.Setenv("PI_COMMANDS", `{"type":"response","command":"get_commands","success":true,"data":{"commands":[{"name":"skill:work","source":"skill","sourceInfo":{"scope":"project"}},{"name":"addon","source":"extension"}]}}`)
	pi, err := svc.SlashCommands(t.Context(), "pi", cwd)
	if err != nil || len(pi.Skills) != 1 || len(pi.Commands) != 1 || pi.Skills[0].Name != "skill:work" || pi.Skills[0].Scope != "repo" || pi.Commands[0].Name != "addon" {
		t.Fatalf("%+v %v", pi, err)
	}
	t.Setenv("PI_COMMANDS", `{"type":"response","command":"get_commands","success":true,"data":{"commands":[]}}`)
	empty, err := svc.SlashCommands(t.Context(), "pi", cwd)
	if err != nil || len(empty.Skills) != 0 || len(empty.Commands) != 0 {
		t.Fatalf("%+v %v", empty, err)
	}
}

func TestSlashCodexRevalidatesSkillOnSend(t *testing.T) {
	svc, req, log := codexOpenFixture(t, `
printf '%s\n' "$SKILLS_REPORT"
read_request
printf '%s\n' "$THREAD_OPEN"
read_request
printf '%s\n' "$SESSION_META" > "$JOURNAL"
echo '{"id":3,"result":{"turn":{"id":"t"}}}'
printf '{"method":"item/agentMessage/delta","params":{"threadId":"%s","turnId":"t","itemId":"a","delta":"ok"}}\n' "$THREAD_ID"
printf '{"method":"turn/completed","params":{"threadId":"%s","turn":{"id":"t","status":"completed"}}}\n' "$THREAD_ID"
`)
	// Use the ordinary thread fixture with a separate skills/list exchange before thread/start.
	t.Setenv("HOME", t.TempDir())
	t.Setenv("CODEX_HOME", "")
	journal := testSessionLogPath(t, "codex", "rollout-"+testCodexThread+".jsonl")
	meta := backend.Frame{"cwd": req.Path, "path": journal, "id": testCodexThread}
	packet := func(name string, body backend.Frame) {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		t.Setenv(name, string(raw))
	}
	packet("SKILLS_REPORT", backend.Frame{"id": 5, "result": backend.Frame{"data": []backend.Frame{{"cwd": req.Path, "skills": []backend.Frame{{"name": "one", "path": "/one/SKILL.md"}, {"name": "gone", "path": "/gone/SKILL.md", "enabled": false}, {"name": "old", "path": "/old/SKILL.md"}}}}}})
	packet("THREAD_OPEN", backend.Frame{"id": 2, "result": backend.Frame{"thread": meta}})
	packet("SESSION_META", backend.Frame{"type": "session_meta", "payload": meta})
	t.Setenv("JOURNAL", journal)
	t.Setenv("THREAD_ID", testCodexThread)

	req.Prompt = "请用 $one, $gone $old-suffix $bad"
	req.Skills = []backend.TurnSkill{
		{Name: "one", Path: "/one/SKILL.md"},
		{Name: "one", Path: "/one/SKILL.md"},
		{Name: "gone", Path: "/gone/SKILL.md"},
		{Name: "bad", Path: "/private"},
		{Name: "bad", Path: "/one/SKILL.md"},
		{Name: "old", Path: "/old/SKILL.md"},
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if _, err := backend.RunTurn(svc, ctx, req, func(string) error { return nil }, nil); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(log)
	if err != nil {
		t.Fatal(err)
	}
	requests := string(raw)
	if strings.Count(requests, `"type":"skill"`) != 1 || !strings.Contains(requests, `"path":"/one/SKILL.md"`) || strings.Contains(requests, "private") || strings.Contains(requests, "/gone/") || strings.Contains(requests, "/old/") || strings.Count(requests, "turn/start") != 1 {
		t.Fatal(requests)
	}
}
