package backend_test

import (
	"bufio"
	"crypto/rand"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"ttjl/work/internal/backend"
)

// Launched as a subprocess, this speaks each adapter's own wire protocol and
// saves only synthetic journals in the temporary HOME. No provider is contacted.
func TestOrchestrationAdapterProcess(t *testing.T) {
	agent := os.Getenv("WORK_TEST_ORCH_AGENT")
	if agent == "" {
		return
	}
	type F = backend.Frame
	enc := json.NewEncoder(os.Stdout)
	send := func(f F) {
		if err := enc.Encode(f); err != nil {
			t.Fatal(err)
		}
	}
	args := os.Args[slices.Index(os.Args, "--")+1:]
	arg := func(key string) string {
		if i := slices.Index(args, key); i >= 0 && i+1 < len(args) {
			return args[i+1]
		}
		return ""
	}
	log, err := os.OpenFile(filepath.Join(os.Getenv("TEST_AUTOMATION"), agent+"-requests"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	defer log.Close()
	log.WriteString(strings.Join(args, " ") + "\n")
	cwd := os.Getenv("WORK_TEST_ORCH_PROJECT")
	journal := func(name string, meta F) string {
		file := testSessionLogPath(t, agent, name)
		data, _ := json.Marshal(meta)
		if err := os.WriteFile(file, append(data, '\n'), 0600); err != nil {
			t.Fatal(err)
		}
		return file
	}
	response := func(text string) string {
		ids := regexp.MustCompile(`派发标识：(task_[a-zA-Z0-9]+) (dispatch_[a-zA-Z0-9]+)`).FindStringSubmatch(text)
		if len(ids) != 3 {
			t.Fatal("dispatch missing")
		}
		data, _ := json.Marshal(F{"orchestration": "worker_done", "taskId": ids[1], "dispatchId": ids[2], "outcome": "succeeded", "body": agent + " 已完成"})
		return string(data)
	}
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(nil, 2<<20)
	approval := os.Getenv("WORK_TEST_ORCH_APPROVAL")
	private := os.Getenv("WORK_TEST_BOT_PRIVATE") == "1"
	ask := func(request F) {
		send(request)
		if !scanner.Scan() {
			t.Fatal("missing approval answer")
		}
		log.WriteString(scanner.Text() + "\n")
	}
	for scanner.Scan() {
		text := scanner.Text()
		log.WriteString(text + "\n")
		var frame struct {
			ID           any
			Method, Type string
		}
		if json.Unmarshal(scanner.Bytes(), &frame) != nil {
			t.Fatal("invalid frame")
		}
		rpc := func(result F) { send(F{"jsonrpc": "2.0", "id": frame.ID, "result": result}) }
		switch agent {
		case "pi":
			if frame.Type == "set_model" || frame.Type == "set_thinking_level" {
				send(F{"type": "response", "command": frame.Type, "success": true})
				continue
			}
			id := arg("--session-id")
			if id == "" || slices.Contains(args, "--no-session") {
				t.Fatal("no session")
			}
			journal("sample/example_"+id+".jsonl", F{"type": "session", "id": id, "cwd": cwd})
			send(F{"type": "agent_start"})
			send(F{"type": "response", "command": "prompt", "success": true})
			send(F{"type": "message_update", "assistantMessageEvent": F{"type": "text_delta", "delta": response(text)}})
			send(F{"type": "agent_end"})
			return
		case "claude":
			id := arg("--session-id")
			if id == "" {
				id = arg("--resume")
			}
			if private {
				if id != "" || !slices.Contains(args, "--no-session-persistence") {
					t.Fatal("Bot session should be ephemeral")
				}
			} else {
				if id == "" || slices.Contains(args, "--no-session-persistence") {
					t.Fatal("no session")
				}
				journal("sample/"+id+".jsonl", F{"type": "user", "sessionId": id, "cwd": cwd, "message": F{"role": "user", "content": "测试"}})
			}
			if approval != "" {
				ask(F{"type": "control_request", "request_id": "one", "request": F{"subtype": "can_use_tool", "tool_name": "Bash", "tool_use_id": "one", "input": F{"command": "echo fixture"}}})
			}
			send(F{"type": "result", "subtype": "success", "result": response(text)})
			return
		case "codex":
			switch frame.Method {
			case "initialize":
				rpc(F{})
			case "thread/start", "thread/resume":
				thread := F{"id": testCodexThread, "cwd": cwd}
				if private {
					if frame.Method != "thread/start" || !strings.Contains(text, `"ephemeral":true`) {
						t.Fatal("missing ephemeral thread")
					}
					thread["ephemeral"] = true
				} else {
					thread["path"] = journal("rollout-"+testCodexThread+".jsonl", F{"type": "session_meta", "payload": F{"id": testCodexThread, "cwd": cwd}})
				}
				opened := F{"thread": thread}
				if approval != "" {
					opened["sandbox"], opened["approvalPolicy"], opened["approvalsReviewer"] = approval, "on-request", "user"
				}
				rpc(opened)
			case "turn/start":
				rpc(F{"turn": F{"id": "t"}})
				if approval != "" {
					ask(F{"id": 99, "method": "item/commandExecution/requestApproval", "params": F{"threadId": testCodexThread, "turnId": "t", "itemId": "cmd", "command": "echo fixture"}})
				}
				send(F{"method": "item/agentMessage/delta", "params": F{"threadId": testCodexThread, "turnId": "t", "itemId": "a", "delta": response(text)}})
				send(F{"method": "turn/completed", "params": F{"threadId": testCodexThread, "turn": F{"id": "t", "status": "completed"}}})
				return
			}
		case "antigravity":
			switch frame.Method {
			case "initialize":
				rpc(F{"protocolVersion": 1, "agentCapabilities": F{"loadSession": true}})
			case "session/new", "session/load":
				rpc(F{"sessionId": "local-acp", "models": F{"currentModelId": "demo/model", "availableModels": []F{{"modelId": "demo/model", "name": "Demo"}}}})
			case "session/set_model":
				rpc(F{})
			case "session/prompt":
				if approval != "" {
					ask(F{"jsonrpc": "2.0", "id": "one", "method": "session/request_permission", "params": F{"sessionId": "local-acp", "toolCall": F{"toolCallId": "call", "kind": "execute", "title": "Run", "rawInput": F{"command": "echo fixture"}}, "options": []F{{"optionId": "always", "kind": "allow_always"}, {"optionId": "once", "kind": "allow_once"}, {"optionId": "no", "kind": "reject_once"}}}})
				}
				send(F{"jsonrpc": "2.0", "method": "session/update", "params": F{"sessionId": "local-acp", "update": F{"sessionUpdate": "agent_message_chunk", "content": F{"type": "text", "text": response(text)}}}})
				rpc(F{"stopReason": "end_turn"})
				return
			}
		}
	}
}

func TestOrchestrationFourAgentsAndResume(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "parallel", "Pi 分析", "Claude 复核", "Codex 审查", "Antigravity 验证")
	t.Setenv("HOME", t.TempDir())
	t.Setenv("CODEX_HOME", "")
	t.Setenv("GORACE", "atexit_sleep_ms=0")
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("WORK_FIXTURE_EXE", exe)
	t.Setenv("WORK_TEST_ORCH_PROJECT", c.WorkspacePath)
	agents := []string{"pi", "claude", "codex", "antigravity"}
	s.Models.Models = nil
	for i, agent := range agents {
		name := agent
		if agent == "antigravity" {
			name = "agy"
		}
		writePickerFixture(t, filepath.Join(bin, name), "#!/bin/sh\nexport WORK_TEST_ORCH_AGENT="+agent+"\n"+`exec "$WORK_FIXTURE_EXE" -test.run '^TestOrchestrationAdapterProcess$' -- "$@"`+"\n")
		s.Models.Models = append(s.Models.Models, backend.Model{Agent: agent, Value: "demo/model", Default: true})
		c.Tasks[i].Agent = agent
	}
	for _, invalid := range []string{"cursor", "opencode"} {
		s.Models.Models = append(s.Models.Models, backend.Model{Agent: invalid, Value: "demo/model", Default: true})
		c.Tasks[0].Agent = invalid
		if _, err := s.StartOrchestration(t.Context(), c); err == nil {
			t.Fatal("accepted invalid worker", invalid)
		}
	}
	c.Tasks[0].Agent = "pi"
	r := finishedWorkers(t, s, startWorkers(t, s, c).ID)
	for i, w := range r.Workers {
		if w.Status != "completed" || w.Output != agents[i]+" 已完成" || w.SessionID == "" || w.SessionMode != "new" {
			t.Fatalf("%s first: %+v", agents[i], w)
		}
		req := c
		req.Mode = "handoff"
		req.FollowUp = true
		req.RequestID = rand.Text()
		req.ParentRunID = r.ID
		req.ParentWorkerID = w.ID
		req.Tasks = []backend.WorkerTask{c.Tasks[i]}
		next := finishedWorkers(t, s, startWorkers(t, s, req).ID).Workers[0]
		if next.Status != "completed" || next.SessionMode != "resumed" || next.SessionID != w.SessionID {
			t.Fatalf("%s resume: %+v -> %+v", agents[i], w, next)
		}
		calls, err := os.ReadFile(filepath.Join(bin, agents[i]+"-requests"))
		if err != nil {
			t.Fatal(err)
		}
		needle := []string{"--session-id " + w.SessionID, "--resume " + w.SessionID, "thread/resume", "session/load"}[i]
		if !strings.Contains(string(calls), needle) {
			t.Fatal("missing", needle)
		}
	}
}

func TestOrchestrationToolApprovals(t *testing.T) {
	for _, tc := range []struct{ agent, binary, sandbox, decision, needle string }{
		{"claude", "claude", "read-only", "allow", `"behavior":"allow"`},
		{"claude", "claude", "read-only", "deny", `"behavior":"deny"`},
		{"codex", "codex", "read-only", "allow", `"decision":"accept"`},
		{"codex", "codex", "workspace-write", "deny", `"decision":"decline"`},
		{"antigravity", "agy", "read-only", "allow", `"optionId":"once"`},
		{"antigravity", "agy", "read-only", "deny", `"optionId":"no"`},
		{"codex", "codex", "read-only", "cancel", ""},
	} {
		t.Run(tc.agent+"/"+tc.decision, func(t *testing.T) {
			s, c, bin := orchestrationFixture(t, "handoff", "检查权限")
			t.Setenv("HOME", t.TempDir())
			t.Setenv("CODEX_HOME", "")
			t.Setenv("GORACE", "atexit_sleep_ms=0")
			exe, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			t.Setenv("WORK_FIXTURE_EXE", exe)
			t.Setenv("WORK_TEST_ORCH_PROJECT", c.WorkspacePath)
			t.Setenv("WORK_TEST_ORCH_APPROVAL", tc.sandbox)
			writePickerFixture(t, filepath.Join(bin, tc.binary), "#!/bin/sh\nexport WORK_TEST_ORCH_AGENT="+tc.agent+"\n"+`exec "$WORK_FIXTURE_EXE" -test.run '^TestOrchestrationAdapterProcess$' -- "$@"`+"\n")
			s.Models.Models = append(s.Models.Models, backend.Model{Agent: tc.agent, Value: "demo/model", Default: true})
			c.Tasks[0].Agent = tc.agent
			c.Tasks[0].NativeApproval = tc.sandbox == "read-only"
			c.Tasks[0].AllowEdits = !c.Tasks[0].NativeApproval
			r := checkWorkers(t, s, startWorkers(t, s, c).ID, func(r backend.OrchestrationRun) bool { return r.Workers[0].Status == "waiting" || r.CompletedAt > 0 })
			w := r.Workers[0]
			if r.CompletedAt > 0 || len(w.Exchanges) != 1 || w.Exchanges[0].Kind != "tool" || !strings.Contains(w.Exchanges[0].Question, "echo fixture") {
				t.Fatal(w)
			}
			answer := func(d string) error { return s.AnswerWorker(r.ID, w.ID, w.Exchanges[0].ID, d, "") }
			if answer("reply") == nil {
				t.Fatal("普通消息不能批准工具")
			}
			if tc.decision == "cancel" {
				if err := s.CancelOrchestration(r.ID, ""); err != nil {
					t.Fatal(err)
				}
				if answer("allow") == nil || finishedWorkers(t, s, r.ID).Status != "cancelled" {
					t.Fatal("撤销后批准了工具")
				}
				return
			}
			if err := answer(tc.decision); err != nil {
				t.Fatal(err)
			}
			if answer("allow") == nil {
				t.Fatal("允许重复回答")
			}
			r = finishedWorkers(t, s, r.ID)
			ex := r.Workers[0].Exchanges[0]
			if r.Status != "completed" || ex.By != "user" || ex.Decision != tc.decision || r.Workers[0].EditGranted {
				t.Fatal(r)
			}
			calls, err := os.ReadFile(filepath.Join(bin, tc.agent+"-requests"))
			log := string(calls)
			if err != nil || !strings.Contains(log, tc.needle) || strings.Contains(log, `"optionId":"always"`) || strings.Contains(log, "danger-full-access") {
				t.Fatal(log, err)
			}
			if tc.agent == "codex" && (!strings.Contains(log, `"sandbox":"`+tc.sandbox+`"`) || !strings.Contains(log, `"approvalPolicy":"on-request"`) || !strings.Contains(log, `"approvalsReviewer":"user"`)) {
				t.Fatal(log)
			}
		})
	}
}

func TestOrchestrationNativeApprovalScope(t *testing.T) {
	s, c, _ := orchestrationFixture(t, "parallel", "查看", "检查")
	s.Models.Models = append(s.Models.Models, backend.Model{Agent: "codex", Value: "demo/model", Default: true})
	for _, bad := range []backend.WorkerTask{{Agent: "pi", NativeApproval: true}, {Agent: "codex", NativeApproval: true, AllowEdits: true}, {Agent: "codex", NativeApproval: true, ReviewEdits: true}, {Agent: "codex", NativeApproval: true}} {
		bad.Prompt = "检查"
		c.Tasks[0] = bad
		if _, err := s.StartOrchestration(t.Context(), c); err == nil {
			t.Fatal("未拦截无效或可能并行写入的原生审批", bad)
		}
	}
}
