package backend

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"ttjl/work/internal/orchestration"
)

// Emulate the ACP peer's side of session/new and session/load, starting the
// actual stdio CLI with only the environment in the registration. No installed
// provider, login or model is needed.
func TestOrchestrationAntigravityRegistration(t *testing.T) {
	root := t.TempDir()
	cli := buildOrchestrationTestCLI(t, root)
	stop, err := orchestration.Serve(t.Context(), root, func(_ context.Context, c orchestration.Command) (json.RawMessage, error) {
		if c.Name != "run-current" || c.Capability != "scoped-turn" || c.Terminal != "" {
			return nil, errors.New("wrong identity")
		}
		return json.RawMessage(`{"runId":"run_acp"}`), nil
	})
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	o := orchestrationStore{cliBinary: cli, path: root}
	for _, tc := range []struct {
		name, id string
		scoped   bool
	}{{"ordinary", "", false}, {"new", "", true}, {"resume", "session-A", true}} {
		t.Run(tc.name, func(t *testing.T) {
			var input bytes.Buffer
			c := acpClient{agent: "antigravity", encode: json.NewEncoder(&input), packets: make(chan acpPacket, 1)}
			c.caps.LoadSession = true
			c.packets <- acpPacket{ID: json.RawMessage("1"), Result: json.RawMessage(`{"sessionId":"session-A"}`)}
			ctx := context.WithValue(t.Context(), workerSessionKey{}, &workerSession{id: tc.id})
			if tc.scoped {
				ctx = o.withCLI(ctx, "scoped-turn")
			}
			if err := c.open(ctx, root, "只读"); err != nil {
				t.Fatal(err)
			}
			var req struct {
				Method string
				Params struct {
					SessionID  string
					MCPServers []struct {
						Name, Command string
						Args          []string
						Env           []struct{ Name, Value string }
					}
				}
			}
			if json.Unmarshal(input.Bytes(), &req) != nil || req.Params.SessionID != tc.id || tc.id != "" && req.Method != "session/load" || tc.id == "" && req.Method != "session/new" {
				t.Fatal(req.Method)
			}
			if !tc.scoped {
				if len(req.Params.MCPServers) != 0 {
					t.Error("ordinary ACP session has orchestration tools")
				}
				return
			}
			if len(req.Params.MCPServers) != 1 {
				t.Fatal("expected one server")
			}
			server := req.Params.MCPServers[0]
			if server.Name != "work_local" || server.Command != cli || !slices.Equal(server.Args, []string{"orchestration", "--stdio"}) || len(server.Env) != 2 {
				t.Fatal("unexpected MCP registration")
			}
			cmd := exec.CommandContext(t.Context(), server.Command, server.Args...)
			cmd.Env = []string{}
			for _, e := range server.Env {
				cmd.Env = append(cmd.Env, e.Name+"="+e.Value)
			}
			cmd.Stdin = strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"orchestration","arguments":{"args":["run-current"]}}}
`)
			output, err := cmd.CombinedOutput()
			if err != nil || !bytes.Contains(output, []byte("run_acp")) || bytes.Contains(output, []byte("scoped-turn")) {
				t.Fatal(err, string(output))
			}
		})
	}
}
func TestOrchestrationProviderCLIIsolation(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("WORK_ORCHESTRATION_CAPABILITY", "inherited")
	t.Setenv("WORK_ORCHESTRATION_TERMINAL", "inherited")
	t.Setenv("WORK_CLI_COMMAND", "inherited")
	p := providerCLI{binary: filepath.Join(dir, "Work Tools", "work"), root: dir, capability: "scoped-turn"}
	for _, agent := range []string{"pi", "claude", "codex", "antigravity"} {
		cmd := agentCommand(t.Context(), agent, dir, "--tools", "read,grep,find,ls")
		for _, v := range cmd.Env {
			if strings.HasPrefix(v, "WORK_ORCHESTRATION_") || strings.HasPrefix(v, "WORK_CLI_COMMAND=") {
				t.Fatal("an ordinary child inherited a dispatch")
			}
		}
		switch agent {
		case "pi":
			clean, err := p.pi(cmd)
			if err != nil {
				t.Fatal(err)
			}
			defer clean()
			path := cmd.Args[len(cmd.Args)-1]
			if data, err := os.ReadFile(path); err != nil || !bytes.Equal(data, piOrchestrationTool) || !slices.Contains(cmd.Args, "read,grep,find,ls,work_orchestration") {
				t.Fatal(err)
			}
			clean()
			if _, err := os.Stat(path); !os.IsNotExist(err) {
				t.Fatal("Pi extension was not removed")
			}
		case "claude":
			p.claude(cmd)
			if !slices.Contains(cmd.Args, "mcp__work_local__orchestration") {
				t.Fatal(cmd.Args)
			}
		case "codex":
			p.codex(cmd)
			if !strings.Contains(strings.Join(cmd.Args, " "), `tools = { orchestration = { approval_mode = "approve" } }`) {
				t.Fatal(cmd.Args)
			}
		case "antigravity":
			continue
		}
		if strings.Contains(strings.Join(cmd.Args, " "), p.capability) || !slices.Contains(cmd.Env, "WORK_ORCHESTRATION_CAPABILITY="+p.capability) || !slices.Contains(cmd.Env, "WORK_CLI_COMMAND="+p.binary) {
			t.Fatal("scope not bound to child environment")
		}
	}
}
