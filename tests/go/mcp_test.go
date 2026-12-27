package backend_test

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"ttjl/work/internal/backend"
)

func mcpFixture(t *testing.T) (home, project string, write func(string, string) string) {
	t.Helper()
	home, project = t.TempDir(), t.TempDir()
	for _, key := range []string{"CODEX_HOME", "CLAUDE_CONFIG_DIR", "PI_CODING_AGENT_DIR", "CURSOR_CONFIG_DIR", "XDG_CONFIG_HOME", "OPENCODE_CONFIG_DIR", "OPENCODE_CONFIG", "CLAUDE_CODE_CUSTOM_OAUTH_URL"} {
		t.Setenv(key, "")
	}
	return home, project, func(name, body string) string {
		t.Helper()
		path := filepath.Join(home, name)
		if strings.HasPrefix(name, "project/") {
			path = filepath.Join(project, strings.TrimPrefix(name, "project/"))
		}
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
}

func TestMcpAgentConfigSources(t *testing.T) {
	home, project, write := mcpFixture(t)
	t.Setenv("CODEX_HOME", filepath.Join(home, "codex"))
	t.Setenv("CURSOR_CONFIG_DIR", filepath.Join(home, "cursor"))
	write("codex/config.toml", `[mcp_servers."a.b"] # quoted name
url = "https://example.invalid/#demo"
enabled = false
[mcp_servers."a.b".env]
ignored = "value"
`)
	write("project/.codex/config.toml", `[mcp_servers.project]
command = "demo"`)
	write(".config/opencode/opencode.jsonc", `// OpenCode 2
 {"mcp":{"servers":{"r":{"url":"http://example.invalid",},},}}`)
	write("project/.opencode/opencode.json", `{"mcp":{"servers":{"type":"local","command":["node"]}}}`)
	write(".gemini/config/mcp_config.json", `{"mcpServers":{"agy":{"serverUrl":"https://example.invalid"}}}`)
	write("project/.mcp.json", `{"mcpServers":{"project-claude":{"command":"demo"}}}`)
	write("cursor/mcp.json", `{"mcpServers":{"cursor":{"command":"demo"}}}`)
	write("project/.cursor/mcp.json", `{"mcpServers":{"cursor":{"command":"project"}}}`)
	key, _ := json.Marshal(project)
	write(".claude.json", `{"mcpServers":{"user":{"command":"hidden"}},"projects":{`+string(key)+`:{"disabledMcpServers":["user"],"mcpServers":{"local":{"command":"node"}}}}}`)
	write(".pi/agent/mcp.json", `{"mcpServers":{"aa":{},"bb":{},"cc":{}}}`)
	write("project/.pi/mcp.json", `{"mcpServers":{"aa":{"enabled":false}}}`)
	for agent, want := range map[string]string{
		"pi":          "project/aa/off,user/aa/toggle,user/bb/toggle,user/cc/toggle",
		"codex":       "project/project,user/a.b/http/off",
		"claude":      "project/local,project/project-claude,user/user/off",
		"cursor":      "project/cursor,user/cursor/toggle",
		"antigravity": "user/agy/http",
		"opencode":    "project/servers,user/r/http",
		"unsupported": "",
	} {
		catalog := backend.DiscoverMCPServers(home, project, agent)
		var got []string
		for _, row := range catalog.Servers {
			text := row.Source + "/" + row.Name
			if row.Transport != "stdio" {
				text += "/" + row.Transport
			}
			if !row.Enabled {
				text += "/off"
			}
			if row.CanToggle {
				text += "/toggle"
			}
			got = append(got, text)
		}
		if strings.Join(got, ",") != want || catalog.Warning != "" {
			t.Errorf("%s: got %v want %s, warning %q", agent, got, want, catalog.Warning)
		}
	}
}

func TestMcpChangesDoNotReplaceProjectOrUnrelatedSettings(t *testing.T) {
	home, project, write := mcpFixture(t)
	write(".pi/agent/mcp-adapter.json", `{"mcpServers":{"read-only":{"command":"node"}}}`)
	user := write(".pi/agent/mcp.json", `{"other":9007199254740993,"mcpServers":{"one":{},"two":{}}}`)
	const original = `{"mcpServers":{"one":{"command":"test"}}}`
	local := write("project/.pi/mcp.json", original)
	if err := backend.ToggleLocalMCPServer(home, project, "pi", "read-only", true); err == nil {
		t.Fatal("expected an error for a missing user server")
	}
	var jobs sync.WaitGroup
	for _, name := range []string{"one", "two"} {
		jobs.Go(func() {
			if err := backend.ToggleLocalMCPServer(home, project, "pi", name, false); err != nil {
				t.Error(err)
			}
		})
	}
	jobs.Wait()
	data, err := os.ReadFile(user)
	if err != nil || !bytes.Contains(data, []byte("9007199254740993")) || bytes.Count(data, []byte(`"enabled": false`)) != 2 {
		t.Errorf("unexpected user file: %s %v", data, err)
	}
	if data, err := os.ReadFile(local); err != nil || string(data) != original {
		t.Errorf("modified project: %s %v", data, err)
	}
	const jsonc = `{/*keep*/"mcpServers":{"one":{}}}`
	write(".pi/agent/mcp.json", jsonc)
	if err := backend.ToggleLocalMCPServer(home, project, "pi", "one", false); err == nil {
		t.Fatal("should not rewrite JSONC")
	}
	if data, _ := os.ReadFile(user); string(data) != jsonc {
		t.Fatal("comments were lost")
	}
	write(".pi/agent/mcp.json", `{"invalid": secret-value`)
	got := backend.DiscoverMCPServers(home, project, "pi")
	if got.Warning == "" || strings.Contains(got.Warning, "secret-value") || len(got.Servers) != 2 {
		t.Errorf("invalid file should not hide the other files or leak contents: %+v", got)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := new(backend.AppService).McpServers(ctx, project, "pi"); err == nil {
		t.Fatal("did not cancel")
	}
}
