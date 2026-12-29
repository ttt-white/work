package backend_test

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

// Run this test binary as the peer on both ends of a real stdio connection.
// Only the isolated child gets the marker, with no accounts or provider APIs.
func TestACPFixture(t *testing.T) {
	if os.Getenv("WORK_FIXTURE_ACP_CHILD") != "1" {
		return
	}
	agent := os.Getenv("WORK_FIXTURE_ACP_AGENT")
	scenario := os.Getenv("WORK_FIXTURE_ACP_MODE")
	path := filepath.Join(os.Getenv("WORK_FIXTURE_ACP_LOG"), agent)
	log, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	defer log.Close()
	args := os.Args[slices.Index(os.Args, "--")+1:]
	fmt.Fprintln(log, "ARGS "+strings.Join(args, " "))
	if agent == "opencode" && slices.Equal(args, []string{"--version"}) {
		if scenario == "v1" {
			fmt.Println("1.8.0")
		} else {
			fmt.Println("2.0.0")
		}
		return
	}
	if slices.Contains(args, "--version") {
		fmt.Println("99.0.0")
		return
	}
	if agent == "opencode" && slices.Equal(args, []string{"models", "--verbose"}) {
		fmt.Println(`demo/text
{
  "name": "Model A",
  "variants": {"high":{}},
  "modalities": {"input":["text"]},
  "limit": {"context":65536}
}
demo/plain
{"capabilities":{"input":{"image":false}}}`)
		return
	}
	if agent == "cursor" && !slices.Equal(args, []string{"--disable-auto-update", "acp"}) || agent == "opencode" && (!slices.Equal(args, []string{"acp"}) || os.Getenv("OPENCODE_CLIENT") != "acp" || os.Getenv("OPENCODE_ENABLE_QUESTION_TOOL") != "false") || agent == "antigravity" && (args[0] != "acp" || os.Getenv("AGY_CLI_DISABLE_AUTO_UPDATE") != "true") {
		t.Fatal("incorrect native arguments")
	}
	enc := json.NewEncoder(os.Stdout)
	type F = backend.Frame
	respond := func(id any, result F) { _ = enc.Encode(F{"jsonrpc": "2.0", "id": id, "result": result}) }
	update := func(session string, body F) {
		_ = enc.Encode(F{"jsonrpc": "2.0", "method": "session/update", "params": F{"sessionId": session, "update": body}})
	}
	commands := []F{{"name": "/demo", "description": "项目命令", "input": F{"hint": "参数"}}, {"name": "/demo"}, {"name": "bad/name"}}
	if agent == "cursor" {
		commands = append(commands, F{"name": "audit", "description": "短说明 (project skill)"})
	}
	if agent == "antigravity" {
		commands = append(commands, F{"name": "logout"})
	}
	if scenario == "empty" {
		commands = []F{}
	}
	announce := func() {
		update("A", F{"sessionUpdate": "available_commands_update", "availableCommands": commands})
		update("B", F{"sessionUpdate": "available_commands_update", "availableCommands": []F{{"name": "other"}}})
	}
	opt := func(id, category, current string, choices ...string) F {
		var options []F
		for _, v := range choices {
			options = append(options, F{"name": v, "value": v})
		}
		if id == "model" {
			options = []F{{"name": "Vendor", "group": "demo", "options": options}}
		}
		return F{"id": id, "name": id, "category": category, "type": "select", "currentValue": current, "options": options}
	}
	options := []F{opt("model", "model", "demo/a", "demo/a", "demo/b"), opt("thinking", "thought_level", "on", "on", "off"), opt("effort", "thought_level", "low", "low", "medium", "high"), opt("mode", "mode", "build", "build", "plan"), F{"id": "fast", "type": "boolean", "currentValue": false}}
	if scenario == "unsafe" {
		options[3] = opt("mode", "mode", "yolo", "yolo", "auto_edit")
	}
	if scenario == "default" {
		options[3] = opt("mode", "mode", "auto_edit", "auto_edit", "default", "yolo")
	}
	if scenario == "permissions" {
		switch agent {
		case "opencode":
			options[3] = opt("mode", "mode", "plan", "plan", "build")
		case "cursor":
			options[3] = opt("mode", "mode", "plan", "plan", "agent", "ask")
		case "antigravity":
			options[3] = opt("mode", "mode", "plan", "plan", "default", "accept-edits", "auto")
		}
	}
	if scenario == "agents" {
		options[3] = opt("mode", "mode", "default", "ask", "default", "agent", "build", "plan", "workspace_session", "session", "acceptEdits", "auto", "fullAccess", "yolo")
		if agent == "copilot" {
			options = append(options, opt("allow_all", "permissions", "off", "off", "auto", "on"))
		}
	}
	scanner := bufio.NewScanner(os.Stdin)
	permission := func(session string) {
		t.Helper()
		params := F{
			"sessionId": session,
			"toolCall":  F{"toolCallId": "run1", "kind": "execute", "title": "Run", "rawInput": F{"command": "echo fixture"}},
			"options": []F{
				{"optionId": "remember", "kind": "allow_always"}, {"optionId": "once", "kind": "allow_once"},
				{"optionId": "no", "kind": "reject_once"}, {"optionId": "block", "kind": "reject_always"},
			},
		}
		_ = enc.Encode(F{"jsonrpc": "2.0", "id": "approve-" + session, "method": "session/request_permission", "params": params})
		if !scanner.Scan() {
			t.Fatal("missing permission reply")
		}
		fmt.Fprintln(log, scanner.Text())
	}
	for scanner.Scan() {
		fmt.Fprintln(log, scanner.Text())
		var req struct {
			ID     any
			Method string
			Params struct {
				SessionID, ConfigID, Cwd string
				Value                    any
				Prompt                   []struct{ Type, Text, Data, MimeType string }
			}
			Result struct{ Outcome struct{ Outcome string } }
		}
		if json.Unmarshal(scanner.Bytes(), &req) != nil {
			t.Fatal("invalid JSON")
		}
		if req.Params.SessionID != "" && req.Params.SessionID != "A" {
			t.Fatal("incorrect session")
		}
		switch req.Method {
		case "initialize":
			caps := F{"promptCapabilities": F{"image": scenario != "no-image"}, "_meta": F{"antigravity": F{"systemPrompt": F{"append": true}}}}
			if agent != "antigravity" && scenario != "keeps" {
				caps["sessionCapabilities"] = F{"delete": F{}}
			}
			if scenario == "agents" {
				caps["loadSession"] = true
				if agent == "dsh" {
					caps["loadSession"] = false
					caps["sessionCapabilities"] = F{"resume": F{}}
				}
			}
			version := 1
			if scenario == "wrong-version" {
				version = 2
			}
			respond(999, F{"protocolVersion": 2})
			respond(req.ID, F{"protocolVersion": version, "agentCapabilities": caps})
		case "x.ai/models/list":
			respond(req.ID, F{"currentModelId": "demo/a", "availableModels": []F{{"modelId": "demo/a", "name": "A"}}})
		case "cursor/list_available_models":
			respond(req.ID, F{"models": []F{{"value": "demo/a", "name": "Cursor A", "configOptions": options}, {"value": "demo/b", "name": "Cursor B"}}})
		case "session/new", "session/load", "session/resume":
			if scenario == "permissions" {
				permission("A") // never grant while setting up a session
			}
			if scenario == "keeps" {
				t.Fatal("probe tried to keep a session")
			}
			if scenario != "delayed" && scenario != "hang" {
				announce()
			}
			if scenario == "legacy" {
				options = nil
				respond(req.ID, F{"sessionId": "A", "models": F{"currentModelId": "demo/a", "availableModels": []F{{"modelId": "demo/a", "name": "A"}, {"modelId": "demo/b", "name": "B"}}}})
			} else {
				respond(req.ID, F{"sessionId": "A", "configOptions": options})
			}
			if scenario == "delayed" {
				announce()
			}
		case "session/delete":
			respond(req.ID, F{})
		case "session/set_model":
			respond(req.ID, F{})
		case "session/set_config_option":
			if scenario == "missing" {
				respond(req.ID, F{})
				continue
			}
			if scenario != "refuse" {
				for _, o := range options {
					if o["id"] == req.Params.ConfigID {
						o["currentValue"] = req.Params.Value
					}
				}
			}
			if scenario == "" && req.Params.ConfigID == "model" {
				options[2] = opt("effort", "thought_level", "medium", "low", "medium", "high", "max")
			}
			if scenario == "notify" {
				update("A", F{"sessionUpdate": "config_option_update", "configOptions": options})
				respond(req.ID, F{})
			} else {
				respond(req.ID, F{"configOptions": options})
			}
		case "session/prompt":
			outerID := req.ID
			blocks := req.Params.Prompt
			if len(blocks) != 2 || blocks[0].Type != "text" || blocks[0].Text != "/demo 参数一\n参数二" || blocks[1].Type != "image" || blocks[1].MimeType != "image/png" || blocks[1].Data != "YQ==" {
				t.Fatal("command changed")
			}
			if scenario == "cancel" {
				if scanner.Scan() {
					fmt.Fprintln(log, scanner.Text())
				}
				return
			}
			if scenario == "updates" {
				update("B", F{"sessionUpdate": "available_commands_update", "availableCommands": []F{{"name": "foreign"}}})
				update("A", F{"sessionUpdate": "available_commands_update", "availableCommands": []F{}})
			}
			if scenario == "agents" {
				options[2] = opt("effort", "thought_level", "high", "high", "max")
				update("A", F{"sessionUpdate": "config_option_update", "configOptions": options})
				permission("A")
			}
			if scenario == "permissions" {
				permission("B")
				permission("A")
			}
			update("B", F{"sessionUpdate": "agent_message_chunk", "content": F{"type": "text", "text": "wrong session"}})
			update("A", F{"sessionUpdate": "agent_thought_chunk", "content": F{"type": "text", "text": "分析"}})
			update("A", F{"sessionUpdate": "tool_call", "toolCallId": "t1", "kind": "read", "title": "read", "locations": []F{{"path": "doc.md"}}})
			update("A", F{"sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "completed", "content": []F{{"type": "content", "content": F{"type": "text", "text": "result"}}}})
			_ = enc.Encode(F{"jsonrpc": "2.0", "id": "permission", "method": "session/request_permission", "params": F{"sessionId": "A"}})
			if !scanner.Scan() || json.Unmarshal(scanner.Bytes(), &req) != nil || req.ID != "permission" || req.Result.Outcome.Outcome != "cancelled" {
				t.Fatal("permission not cancelled")
			}
			fmt.Fprintln(log, scanner.Text())
			update("A", F{"sessionUpdate": "usage_update", "used": 40, "size": 51200})
			update("A", F{"sessionUpdate": "agent_message_chunk", "content": F{"type": "text", "text": "已执行"}})
			respond(outerID, F{"stopReason": "end_turn", "usage": F{"totalTokens": 42}})
		default:
			t.Fatalf("unexpected request %q", req.Method)
		}
	}
}

func acpFixture(t *testing.T) (*backend.AppService, string, string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("POSIX test launcher")
	}
	svc, dir := repository(t)
	home, bin, log := t.TempDir(), t.TempDir(), t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("WORK_FIXTURE_ACP_LOG", log)
	t.Setenv("WORK_FIXTURE_GO_TEST", exe)
	t.Setenv("WORK_FIXTURE_ACP_MODE", "")
	t.Setenv("GORACE", "atexit_sleep_ms=0")
	for _, name := range []string{"codex", "claude", "pi", "dsh"} {
		writePickerFixture(t, filepath.Join(bin, name), "#!/bin/sh\nexit 1\n")
	}
	for name, id := range map[string]string{"cursor-agent": "cursor", "opencode": "opencode", "agy": "antigravity"} {
		writePickerFixture(t, filepath.Join(bin, name), "#!/bin/sh\nexport WORK_FIXTURE_ACP_CHILD=1 WORK_FIXTURE_ACP_AGENT="+id+"\nexec \"$WORK_FIXTURE_GO_TEST\" -test.run=^TestACPFixture$ -- \"$@\"\n")
	}
	return svc, dir, log
}

func readACPLog(t *testing.T, dir, agent string) string {
	t.Helper()
	b, e := os.ReadFile(filepath.Join(dir, agent))
	if e != nil {
		t.Fatal(e)
	}
	return string(b)
}

func TestACPInventoryAndCommands(t *testing.T) {
	svc, dir, log := acpFixture(t)
	ctx := t.Context()
	catalog, err := svc.Catalog(ctx)
	if err != nil || len(catalog.Models) != 2 || catalog.Models[0].Agent != "antigravity" || catalog.Models[1].Agent != "antigravity" {
		t.Fatal(catalog, err)
	}
	for _, agent := range []string{"opencode", "cursor", "antigravity"} {
		if agent != "antigravity" {
			// Legacy adapters still handle existing jobs, but aren't probed at startup.
			if _, err := os.Stat(filepath.Join(log, agent)); !os.IsNotExist(err) {
				t.Fatal("unexpected catalog probe", agent)
			}
			svc.Models.Models = append(svc.Models.Models, backend.ListACPModels(ctx, agent, os.Getenv("HOME"))...)
		}
		model, e := svc.Models.Lookup(agent, "demo/a", "high")
		if e != nil || model.DefaultEffort != "low" || model.TextOnly || !model.Fast {
			t.Fatal(agent, model, e)
		}
		alternate, e := svc.Models.Lookup(agent, "demo/b", "max")
		if agent == "cursor" && e == nil {
			t.Fatal("cursor leaked effort to unobserved model")
		}
		if agent != "cursor" && (e != nil || alternate.DefaultEffort != "medium" || alternate.Default) {
			t.Fatal(agent, alternate, e)
		}
		recorded := readACPLog(t, log, agent)
		if agent == "cursor" && (strings.Contains(recorded, "session/new") || !strings.Contains(recorded, "cursor/list_available_models")) {
			t.Fatal(recorded)
		}
		if agent == "antigravity" {
			fields := strings.Fields(strings.Split(recorded, "\n")[0])
			if len(fields) != 6 || fields[2] != "--gemini-dir" || fields[4] != "--app-data-dir" {
				t.Fatal(recorded)
			}
			if _, e := os.Stat(filepath.Dir(fields[3])); !os.IsNotExist(e) {
				t.Fatal("probe left its folder")
			}
		}
		for _, mode := range []string{"early", "delayed", "empty"} {
			t.Setenv("WORK_FIXTURE_ACP_MODE", mode)
			cat, err := svc.SlashCommands(ctx, agent, dir)
			if err != nil {
				t.Fatal(err)
			}
			if mode == "empty" {
				if len(cat.Commands) > 0 || len(cat.Skills) > 0 {
					t.Fatal(cat)
				}
				continue
			}
			if len(cat.Commands) != 1 || cat.Commands[0].Name != "demo" || cat.Commands[0].ArgumentHint != "参数" {
				t.Fatalf("%s %s %#v", agent, mode, cat)
			}
			if agent == "cursor" && (len(cat.Skills) != 1 || cat.Skills[0].Scope != "repo" || cat.Skills[0].Description != "短说明") {
				t.Fatal(cat)
			}
		}
		recorded = readACPLog(t, log, agent)
		if strings.Contains(recorded, "session/prompt") || strings.Contains(recorded, "authenticate") || agent != "antigravity" && strings.Count(recorded, "session/new") != strings.Count(recorded, "session/delete") {
			t.Fatal(recorded)
		}
	}
}

func acpRequest(dir, agent string) backend.TurnRequest {
	return backend.TurnRequest{Agent: agent, Path: dir, Branch: "main", Prompt: "/demo 参数一\n参数二", Model: "demo/b", Plan: true, Effort: "high", Fast: true, Images: []backend.TurnImage{{Mime: "image/png", Data: "YQ=="}}}
}

func TestACPDispatch(t *testing.T) {
	svc, dir, log := acpFixture(t)
	for _, agent := range []string{"opencode", "cursor", "antigravity"} {
		svc.Models.Models = []backend.Model{{Agent: agent, Value: "demo/b", Fast: true, Efforts: []string{"high"}}}
		var chunks []string
		usage, err := backend.RunTurn(svc, t.Context(), acpRequest(dir, agent), func(s string) error { chunks = append(chunks, s); return nil }, nil)
		if err != nil || len(chunks) != 4 || chunks[0] != backend.ReasoningChunkPrefix+"分析" || chunks[3] != "已执行" || usage.Tokens != 42 || usage.Window != 51200 {
			t.Fatalf("%s %v %v %v", agent, chunks, usage, err)
		}
		var ev backend.StreamedToolEvent
		if err := json.Unmarshal([]byte(strings.TrimPrefix(chunks[2], backend.ToolChunkPrefix)), &ev); err != nil || ev.Output != "result" || ev.FilePath != "doc.md" || ev.State != "completed" {
			t.Fatal(ev, err)
		}
		records := readACPLog(t, log, agent)
		for _, token := range []string{`"value":"demo/b"`, `"value":"high"`, `"value":"plan"`, `"value":true`, `"outcome":"cancelled"`} {
			if !strings.Contains(records, token) {
				t.Fatalf("missing %s in %s", token, records)
			}
		}
		if strings.Contains(records, "session/delete") || strings.Count(records, "session/prompt") != 1 {
			t.Fatal(records)
		}
	}
}

func TestACPGuardedDiscoveryAndDispatch(t *testing.T) {
	svc, dir, log := acpFixture(t)
	t.Setenv("WORK_FIXTURE_ACP_MODE", "keeps")
	if _, err := svc.SlashCommands(t.Context(), "cursor", dir); err != nil {
		t.Fatal(err)
	}
	if source := readACPLog(t, log, "cursor"); strings.Contains(source, "session/new") {
		t.Fatal(source)
	}
	t.Setenv("WORK_FIXTURE_ACP_MODE", "v1")
	svc.Models.Models = backend.ListACPModels(t.Context(), "opencode", os.Getenv("HOME"))
	model, err := svc.Models.Lookup("opencode", "demo/text", "high")
	if err != nil || model.Label != "demo/Model A" || model.ContextWindow != 65536 || !model.TextOnly {
		t.Fatal(model, err)
	}
	if plain, e := svc.Models.Lookup("opencode", "demo/plain", ""); e != nil || !plain.TextOnly {
		t.Fatal(plain, e)
	}
	svc.Models.Models = []backend.Model{{Agent: "cursor", Value: "demo/b", Fast: true, Efforts: []string{"high"}}}
	req := acpRequest(dir, "cursor")
	for _, scenario := range []string{"refuse", "missing", "wrong-version", "no-image", "unsafe"} {
		t.Setenv("WORK_FIXTURE_ACP_MODE", scenario)
		if _, err := backend.RunTurn(svc, t.Context(), req, func(string) error { return nil }, nil); err == nil {
			t.Fatal(scenario)
		}
	}
	if source := readACPLog(t, log, "cursor"); strings.Contains(source, "session/prompt") {
		t.Fatal(source)
	}
	t.Setenv("WORK_FIXTURE_ACP_MODE", "legacy")
	legacy := req
	legacy.Plan = false
	legacy.Effort = ""
	legacy.Fast = false
	if _, err := backend.RunTurn(svc, t.Context(), legacy, func(string) error { return nil }, nil); err != nil {
		t.Fatal(err)
	}
	if source := readACPLog(t, log, "cursor"); !strings.Contains(source, "session/set_model") {
		t.Fatal(source)
	}
	t.Setenv("WORK_FIXTURE_ACP_MODE", "cancel")
	ctx, cancel := context.WithTimeout(t.Context(), 1*time.Second)
	defer cancel()
	if _, err := backend.RunTurn(svc, ctx, req, func(string) error { return nil }, nil); err == nil || ctx.Err() == nil || len(svc.Projects.Turns) != 0 {
		t.Fatal(err)
	}
	if !strings.Contains(readACPLog(t, log, "cursor"), "session/cancel") {
		t.Fatal("missing cancellation notification")
	}
}

func TestACPCommandsOnlyReachTheirOwnChat(t *testing.T) {
	svc, dir, log := acpFixture(t)
	svc.Models.Models = []backend.Model{{Agent: "cursor", Value: "demo/b", Fast: true, Efforts: []string{"high"}}}
	t.Setenv("WORK_FIXTURE_ACP_MODE", "updates")
	var reports []backend.SlashCatalog
	_, err := backend.StreamTurn(svc, t.Context(), acpRequest(dir, "cursor"), func(u backend.TurnUpdate) error {
		if u.Commands != nil {
			reports = append(reports, *u.Commands)
		}
		return nil
	})
	if err != nil || len(reports) != 2 || len(reports[0].Commands) != 1 || reports[0].Commands[0].Name != "demo" || len(reports[0].Skills) != 1 || reports[0].Skills[0].Name != "audit" || reports[1].Commands == nil || len(reports[1].Commands) != 0 || len(reports[1].Skills) != 0 {
		t.Fatal(err, reports)
	}
	if strings.Count(readACPLog(t, log, "cursor"), "session/new") != 1 {
		t.Fatal("extra session created")
	}
}

func TestACPModeAndUpdates(t *testing.T) {
	for _, tc := range []struct{ agent, scenario string }{{"opencode", "notify"}, {"antigravity", "default"}, {"cursor", "unsafe"}} {
		t.Run(tc.agent, func(t *testing.T) {
			svc, dir, log := acpFixture(t)
			svc.Models.Models = []backend.Model{{Agent: tc.agent, Value: "demo/b", Fast: true, Efforts: []string{"high"}}}
			t.Setenv("WORK_FIXTURE_ACP_MODE", tc.scenario)
			req := acpRequest(dir, tc.agent)
			req.Plan = false
			if tc.scenario != "unsafe" {
				req.PermissionMode = "ask"
			}
			_, err := backend.RunTurn(svc, t.Context(), req, func(string) error { return nil }, nil)
			data := readACPLog(t, log, tc.agent)
			if tc.scenario == "unsafe" {
				if err == nil || strings.Contains(data, "session/prompt") {
					t.Fatal(err, data)
				}
				return
			}
			if err != nil || strings.Contains(data, `"value":"plan"`) || !strings.Contains(data, "session/prompt") {
				t.Fatal(err, data)
			}
			if tc.scenario == "default" && !strings.Contains(data, `"value":"default"`) {
				t.Fatal(data)
			}
		})
	}
}

func TestACPCancelledProbeDeletesItsSession(t *testing.T) {
	svc, dir, log := acpFixture(t)
	t.Setenv("WORK_FIXTURE_ACP_MODE", "hang")
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	done := make(chan error, 1)
	go func() { _, err := svc.SlashCommands(ctx, "opencode", dir); done <- err }()
	deadline := time.Now().Add(5 * time.Second)
	for {
		b, _ := os.ReadFile(filepath.Join(log, "opencode"))
		if strings.Contains(string(b), "session/new") {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("probe did not open")
		}
		time.Sleep(10 * time.Millisecond)
	}
	time.Sleep(40 * time.Millisecond)
	stop()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("cancelled scan succeeded")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("scan did not stop")
	}
	if data := readACPLog(t, log, "opencode"); !strings.Contains(data, "session/delete") || strings.Contains(data, "session/prompt") {
		t.Fatal(data)
	}
}

// Exercise real stdio, native restore, permissions and typed live model updates for every new ACP peer.
func TestACPRegisteredAgents(t *testing.T) {
	for _, agent := range []string{"dsh", "hermes", "gemini", "kimi", "copilot", "omp", "grokbuild", "codebuddy", "qoder-cn"} {
		t.Run(agent, func(t *testing.T) {
			svc, dir, log := acpFixture(t)
			binary := agent
			if agent == "grokbuild" {
				binary = "grok"
			}
			if agent == "qoder-cn" {
				binary = "qoderclicn"
			}
			bin := strings.Split(os.Getenv("PATH"), string(os.PathListSeparator))[0]
			writePickerFixture(t, filepath.Join(bin, binary), "#!/bin/sh\nexport WORK_FIXTURE_ACP_CHILD=1 WORK_FIXTURE_ACP_AGENT="+agent+"\nexec \"$WORK_FIXTURE_GO_TEST\" -test.run=^TestACPFixture$ -- \"$@\"\n")
			t.Setenv("WORK_FIXTURE_ACP_MODE", "agents")
			req := acpRequest(dir, agent)
			req.Plan, req.PermissionMode, req.Model, req.Effort, req.Fast = false, "ask", "", "", false
			var ref *backend.AgentSessionRef
			for _, mode := range []string{"ask", "full-access"} {
				req.PermissionMode, req.AgentSession = mode, ref
				asked, updates := 0, 0
				_, err := backend.StreamTurn(svc, t.Context(), req, func(u backend.TurnUpdate) error {
					if u.Session != nil {
						ref = u.Session
					}
					if u.Models != nil && len(u.Models.Models) > 0 && slices.Contains(u.Models.Models[0].Efforts, "max") {
						updates++
					}
					if u.Approval != nil {
						asked++
						return svc.ResolveTurnApproval(t.Context(), u.Approval.ID, true)
					}
					return nil
				})
				if err != nil || ref == nil || ref.Agent != agent || ref.Workspace != dir || updates == 0 || mode == "ask" && asked != 1 || mode == "full-access" && asked != 0 {
					t.Fatal(mode, err, ref, updates, asked)
				}
			}
			record := readACPLog(t, log, agent)
			method := "session/load"
			if agent == "dsh" {
				method = "session/resume"
			}
			if strings.Count(record, "\"method\":\"session/new\"") != 1 || !strings.Contains(record, method) {
				t.Fatal(record)
			}
			req.AgentSession = &backend.AgentSessionRef{Agent: agent, ID: ref.ID, Workspace: dir + "/other", Profile: ref.Profile}
			if _, err := backend.RunTurn(svc, t.Context(), req, func(string) error { return nil }, nil); err == nil {
				t.Fatal("cross-workspace session accepted")
			}
		})
	}
}
