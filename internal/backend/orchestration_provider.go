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
)

// This capability is passed only to processes launched for a live dispatch or
// a single coordinator turn. Keep it out of prompts, argv, saved config and history.
type providerCLIKey struct{}
type providerCLI struct{ binary, root, capability string }

func (o *orchestrationStore) withCLI(ctx context.Context, capability string) context.Context {
	if o.cliBinary == "" || capability == "" {
		return ctx
	}
	return context.WithValue(ctx, providerCLIKey{}, providerCLI{o.cliBinary, o.path, capability})
}
func turnCLI(ctx context.Context) providerCLI {
	p, _ := ctx.Value(providerCLIKey{}).(providerCLI)
	return p
}
func (p providerCLI) inject(cmd *exec.Cmd) {
	if p.binary != "" {
		addCLIEnv(cmd, p.binary, p.root, "WORK_ORCHESTRATION_CAPABILITY", p.capability)
	}
}

//go:embed assets/scripts/orchestration_pi.mjs
var piOrchestrationTool []byte

// Pi keeps extension discovery, user MCP servers and Bash disabled. Its single
// extra tool is a private copy of the bundled adapter, removed after the turn.
func (p providerCLI) pi(cmd *exec.Cmd) (func(), error) {
	dir, err := os.MkdirTemp(p.root, ".pi-*")
	if err != nil {
		return nil, err
	}
	clean := func() { _ = os.RemoveAll(dir) }
	path := filepath.Join(dir, "work-orchestration.mjs")
	if err = os.WriteFile(path, piOrchestrationTool, 0600); err != nil {
		clean()
		return nil, err
	}
	if i := slices.Index(cmd.Args, "--tools"); i >= 0 && i+1 < len(cmd.Args) {
		cmd.Args[i+1] += ",work_orchestration"
	}
	cmd.Args = append(cmd.Args, "--extension", path)
	p.inject(cmd)
	return clean, nil
}
func (p providerCLI) claude(cmd *exec.Cmd) {
	if p.binary == "" {
		return
	}
	config, _ := json.Marshal(Frame{"mcpServers": Frame{"work_local": Frame{"command": p.binary, "args": []string{"orchestration", "--stdio"}}}})
	cmd.Args = append(cmd.Args, "--mcp-config", string(config), "--allowedTools", "mcp__work_local__orchestration")
	p.inject(cmd)
}
func (p providerCLI) codex(cmd *exec.Cmd) {
	if p.binary == "" {
		return
	}
	// Keep the selected sandbox and all other tool approval policies intact.
	// Read-only Codex sessions otherwise reject the bundled MCP tool up front.
	cmd.Args = append(cmd.Args, "-c", `mcp_servers.work_local={ command = `+strconv.Quote(p.binary)+`, args = ["orchestration","--stdio"], env_vars = ["WORK_ORCHESTRATION_CAPABILITY","WORK_ORCHESTRATION_PROFILE"], enabled_tools = ["orchestration"], tools = { orchestration = { approval_mode = "approve" } } }`)
	p.inject(cmd)
}
func (p providerCLI) acpServers() []Frame {
	if p.binary == "" {
		return []Frame{}
	}
	// ACP implementations need not inherit the host environment when
	// starting a supplied MCP server. Send only the two CLI variables for
	// this session on the private process pipe, including on session/load.
	return []Frame{{"name": "work_local", "command": p.binary, "args": []string{"orchestration", "--stdio"}, "env": []Frame{
		{"name": "WORK_ORCHESTRATION_CAPABILITY", "value": p.capability},
		{"name": "WORK_ORCHESTRATION_PROFILE", "value": p.root},
	}}}
}
