package backend

import (
	"context"
	_ "embed"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

//go:embed assets/scripts/plugin_mcp_pi.mjs
var piPluginMCP []byte

func turnPluginMCP(ctx context.Context) pluginMCPConnection {
	p, _ := ctx.Value(pluginMCPKey{}).(pluginMCPConnection)
	return p
}
func (p pluginMCPConnection) inject(cmd *exec.Cmd) {
	cmd.Env = append(cmd.Env, "WORK_PLUGIN_MCP_ENDPOINT="+p.endpoint, "WORK_PLUGIN_MCP_TOKEN="+p.token)
}
func (p pluginMCPConnection) pi(cmd *exec.Cmd) (func(), error) {
	if p.endpoint == "" {
		return func() {}, nil
	}
	dir, err := os.MkdirTemp("", "work-plugin-mcp-*")
	if err != nil {
		return nil, err
	}
	clean := func() { _ = os.RemoveAll(dir) }
	path := filepath.Join(dir, "tools.mjs")
	if err = os.WriteFile(path, piPluginMCP, 0600); err != nil {
		clean()
		return nil, err
	}
	definitions, _ := json.Marshal(p.tools)
	p.inject(cmd)
	cmd.Env = append(cmd.Env, "WORK_PLUGIN_MCP_TOOLS="+string(definitions))
	if i := slices.Index(cmd.Args, "--tools"); i >= 0 && i+1 < len(cmd.Args) {
		names := []string{}
		for _, tool := range p.tools {
			names = append(names, tool["name"].(string))
		}
		cmd.Args[i+1] += "," + strings.Join(names, ",")
	}
	cmd.Args = append(cmd.Args, "--extension", path)
	return clean, nil
}
func (p pluginMCPConnection) claude(cmd *exec.Cmd) {
	if p.endpoint == "" {
		return
	}
	config, _ := json.Marshal(Frame{"mcpServers": Frame{"work_plugins": Frame{"command": p.binary, "args": []string{"plugin-mcp", "--stdio"}}}})
	merged := false
	for n := 0; n+1 < len(cmd.Args); n++ {
		if cmd.Args[n] != "--mcp-config" {
			continue
		}
		var existing map[string]map[string]json.RawMessage
		var extra map[string]map[string]json.RawMessage
		if json.Unmarshal([]byte(cmd.Args[n+1]), &existing) == nil && existing["mcpServers"] != nil && json.Unmarshal(config, &extra) == nil {
			existing["mcpServers"]["work_plugins"] = extra["mcpServers"]["work_plugins"]
			joined, _ := json.Marshal(existing)
			cmd.Args[n+1] = string(joined)
			merged = true
			break
		}
	}
	if !merged {
		cmd.Args = append(cmd.Args, "--mcp-config", string(config))
	}
	allowed := false
	for n := 0; n+1 < len(cmd.Args); n++ {
		if cmd.Args[n] == "--allowedTools" {
			cmd.Args[n+1] += ",mcp__work_plugins__*"
			allowed = true
			break
		}
	}
	if !allowed {
		cmd.Args = append(cmd.Args, "--allowedTools", "mcp__work_plugins__*")
	}
	p.inject(cmd)
}
func (p pluginMCPConnection) codex(cmd *exec.Cmd) {
	if p.endpoint == "" {
		return
	}
	policies := []string{}
	for _, tool := range p.tools {
		policies = append(policies, strconv.Quote(tool["name"].(string))+`={approval_mode="approve"}`)
	}
	cmd.Args = append(cmd.Args, "-c", `mcp_servers.work_plugins={command=`+strconv.Quote(p.binary)+`, args=["plugin-mcp","--stdio"], env_vars=["WORK_PLUGIN_MCP_ENDPOINT","WORK_PLUGIN_MCP_TOKEN"], tools={`+strings.Join(policies, ",")+`}}`)
	p.inject(cmd)
}
func (p pluginMCPConnection) acpServers() []Frame {
	if p.endpoint == "" {
		return nil
	}
	return []Frame{{"name": "work_plugins", "command": p.binary, "args": []string{"plugin-mcp", "--stdio"}, "env": []Frame{{"name": "WORK_PLUGIN_MCP_ENDPOINT", "value": p.endpoint}, {"name": "WORK_PLUGIN_MCP_TOKEN", "value": p.token}}}}
}
