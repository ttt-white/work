package backend

import (
	"encoding/json"
	"os/exec"
	"slices"
	"strings"
	"testing"
)

func TestPluginMCPProvidersKeepOrchestration(t *testing.T) {
	cmd := exec.Command("claude")
	providerCLI{binary: "/work", root: "/tmp", capability: "opaque"}.claude(cmd)
	p := pluginMCPConnection{binary: "/work", endpoint: "http://127.0.0.1:123/mcp", token: "private", tools: []Frame{{"name": "work_notes_search"}}}
	p.claude(cmd)
	index := slices.Index(cmd.Args, "--mcp-config")
	var config struct{ MCPServers map[string]json.RawMessage }
	if index < 0 || json.Unmarshal([]byte(cmd.Args[index+1]), &config) != nil || len(config.MCPServers) != 2 {
		t.Fatal(cmd.Args)
	}
	count := 0
	for _, arg := range cmd.Args {
		if arg == "--mcp-config" {
			count++
		}
		if strings.Contains(arg, p.token) {
			t.Fatal("credential in argv")
		}
	}
	if count != 1 {
		t.Fatal(cmd.Args)
	}
	allowed := cmd.Args[slices.Index(cmd.Args, "--allowedTools")+1]
	if !strings.Contains(allowed, "mcp__work_local__orchestration") || !strings.Contains(allowed, "mcp__work_plugins__*") {
		t.Fatal(allowed)
	}
	codex := exec.Command("codex", "app-server")
	p.codex(codex)
	if !strings.Contains(strings.Join(codex.Args, " "), "approval_mode") {
		t.Fatal("read-only conversation cannot call explicitly enabled plugin tools")
	}
	if len(p.acpServers()) != 1 {
		t.Fatal("ACP tools missing")
	}
}
