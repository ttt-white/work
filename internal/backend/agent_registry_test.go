package backend

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func TestAgentProfilesAndSessionBoundary(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HERMES_HOME", filepath.Join(home, "hermes"))
	root := agentHome("hermes", home)
	profile := filepath.Join(root, "profiles", "research")
	if err := os.MkdirAll(profile, 0700); err != nil {
		t.Fatal(err)
	}
	active := filepath.Join(root, "active_profile")
	if err := os.WriteFile(active, []byte("\ufeffResearch\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := agentHome("hermes", home); got != profile {
		t.Fatal(got, profile)
	}
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	ref := AgentSessionRef{Agent: "hermes", ID: "opaque", Workspace: home, Profile: profile}
	if err := ref.validate("hermes", home); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(active, []byte("default"), 0600); err != nil {
		t.Fatal(err)
	}
	if ref.validate("hermes", home) == nil {
		t.Fatal("session moved between profiles")
	}
	t.Setenv("OMP_PROFILE", "research")
	t.Setenv("PI_CODING_AGENT_DIR", filepath.Join(home, "another-agent"))
	if got := agentHome("omp", home); got != filepath.Join(home, ".omp", "profiles", "research", "agent") {
		t.Fatal(got)
	}
}

func TestOmpNativeMCPHonorsOptOutsAndPrecedence(t *testing.T) {
	home, cwd := t.TempDir(), t.TempDir()
	dir := filepath.Join(home, "agent")
	t.Setenv("PI_CODING_AGENT_DIR", dir)
	t.Setenv("PI_PROFILE", "")
	t.Setenv("OMP_PROFILE", "")
	write := func(path, body string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(dir, "config.yml"), "disabledExtensions: ['mcp:extension']\nmcp:\n  allowedServers: [same, blocked, extension, forced, cwd]\n")
	write(filepath.Join(dir, "mcp.json"), "{\"disabledServers\":[\"blocked\"],\"enabledServers\":[\"forced\"],\"mcpServers\":{\"same\":{\"command\":\"user\"},\"forced\":{\"command\":\"forced\",\"enabled\":false}}}")
	write(filepath.Join(cwd, ".omp", "mcp.json"), "{\"mcpServers\":{\"same\":{\"command\":\"project\",\"env\":{\"DIR\":\"$"+"{PI_CODING_AGENT_DIR}\"}},\"blocked\":{\"command\":\"no\"},\"extension\":{\"command\":\"no\"},\"cwd\":{\"command\":\"no\",\"cwd\":\"/other\"},\"unlisted\":{\"command\":\"no\"}}}")
	before, err := os.ReadFile(filepath.Join(dir, "mcp.json"))
	if err != nil {
		t.Fatal(err)
	}
	servers := readOmpMCP(home, cwd, "19.3.0")
	if len(servers) != 2 {
		t.Fatal(servers)
	}
	for _, s := range servers {
		if s["name"] == "same" && (s["command"] != "project" || !strings.Contains(string(mustJSON(t, s)), dir)) {
			t.Fatal(s)
		}
	}
	if readOmpMCP(home, cwd, "17.0.5") != nil {
		t.Fatal("older MCP failure rejects session/new")
	}
	write(filepath.Join(dir, "config.yml"), "mcp:\n  enableProjectConfig: false\n")
	servers = readOmpMCP(home, cwd, "19.3.0")
	if len(servers) != 2 {
		t.Fatal(servers)
	}
	for _, s := range servers {
		if s["name"] == "same" && s["command"] != "user" {
			t.Fatal(s)
		}
	}
	write(filepath.Join(dir, "config.yml"), "disabledProviders: [native]\n")
	if len(readOmpMCP(home, cwd, "19.3.0")) != 0 {
		t.Fatal("native provider opt-out ignored")
	}
	after, _ := os.ReadFile(filepath.Join(dir, "mcp.json"))
	if string(before) != string(after) {
		t.Fatal("native config was rewritten")
	}
}

func mustJSON(t *testing.T, value any) []byte {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestAgentWireModelAndToolDialects(t *testing.T) {
	choices := []acpChoice{{Value: "[\"one\",\"model\"]"}, {Value: "[\"two\",\"other\"]"}}
	if got := dshModelID("one/model", choices); got != choices[0].Value {
		t.Fatal(got)
	}
	if got := dshModelID("model", append(choices, acpChoice{Value: "[\"two\",\"model\"]"})); got != "model" {
		t.Fatal("ambiguous provider picked", got)
	}
	option := acpOption{ID: "reasoning_effort", Category: "thought_level", Type: "select", CurrentValue: "", Options: []acpChoice{{Value: ""}, {Value: "high"}}}
	model := modelWithOptions("dsh", choices[0], []acpOption{option}, false)
	if !slices.Equal(model.Efforts, []string{"", "high"}) {
		t.Fatal(model)
	}
	u := normalizeHermesTool(acpUpdate{SessionUpdate: "tool_call", Kind: "execute", Content: json.RawMessage("[{\"type\":\"content\",\"content\":{\"type\":\"text\",\"text\":\"$ echo fixture\"}}]")})
	if u.RawInput["command"] != "echo fixture" {
		t.Fatal(u)
	}
	output := []Frame{{"type": "content", "content": Frame{"type": "text", "text": "terminal result\n- **output:** fixture\n- **exit_code:** 2"}}}
	u = normalizeHermesTool(acpUpdate{SessionUpdate: "tool_call_update", Status: "completed", Content: mustJSON(t, output)})
	var result struct {
		Stdout   string
		ExitCode int
	}
	_ = json.Unmarshal(u.RawOutput, &result)
	if result.Stdout != "fixture" || result.ExitCode != 2 {
		t.Fatal(result, string(u.RawOutput))
	}
}

func TestRegisteredTerminalLaunchUsesNativeArguments(t *testing.T) {
	home := t.TempDir()
	for _, tc := range []struct {
		id   string
		args []string
	}{
		{"dsh", []string{"--profile", "web"}}, {"hermes", []string{"--tui"}}, {"openclaw", []string{"tui"}}, {"stepcode", nil},
	} {
		_, args := buildTerminalResumeParts(home, ContinueInTerminalRequest{Agent: tc.id})
		if !slices.Equal(args, tc.args) {
			t.Fatal(tc.id, args)
		}
	}
	for _, tc := range []struct {
		id   string
		args []string
	}{
		{"dsh", []string{"--profile", "web"}}, {"hermes", []string{"--tui", "--resume", "session"}}, {"kimi", []string{"--session", "session"}}, {"opencode", []string{"--session", "session"}}, {"qoder-cn", []string{"--resume", "session"}},
	} {
		_, args := buildTerminalResumeParts(home, ContinueInTerminalRequest{Agent: tc.id, SessionID: "session"})
		if !reflect.DeepEqual(args, tc.args) {
			t.Fatal(tc.id, args)
		}
	}
}

func TestRegisteredBackgroundModesRequireNativeReadonly(t *testing.T) {
	for _, agent := range []string{"gemini", "opencode", "omp", "hermes", "kimi", "grokbuild", "codebuddy", "qoder-cn"} {
		c := &acpClient{agent: agent}
		c.session.Modes.CurrentModeID = "agent"
		if err := c.configureMode(context.Background(), TurnRequest{}); err == nil {
			t.Errorf("%s allowed a writable background mode", agent)
		}
		c.session.Modes.CurrentModeID = "plan"
		if err := c.configureMode(context.Background(), TurnRequest{}); err != nil {
			t.Errorf("%s rejected native readonly: %v", agent, err)
		}
	}
}
