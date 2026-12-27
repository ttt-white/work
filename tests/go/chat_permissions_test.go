package backend_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

// Drive the same stream as the WebView. Each fixture waits for the response on
// stdin, so a selection that only changes the menu cannot pass these tests.
func permissionTurn(t *testing.T, svc *backend.AppService, req backend.TurnRequest, approve bool) ([]backend.TurnApproval, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	var asked []backend.TurnApproval
	var resolved []string
	_, err := backend.StreamTurn(svc, ctx, req, func(u backend.TurnUpdate) error {
		if u.Approval != nil {
			asked = append(asked, *u.Approval)
			if e := svc.ResolveTurnApproval(ctx, u.Approval.ID, approve); e != nil {
				t.Fatal(e)
			}
		}
		if u.ApprovalResolved != "" {
			resolved = append(resolved, u.ApprovalResolved)
		}
		return nil
	})
	if ctx.Err() != nil || len(asked) != len(resolved) {
		t.Fatal(ctx.Err(), asked, resolved)
	}
	for i, a := range asked {
		if a.ID == "" || a.ID != resolved[i] || a.Title == "" {
			t.Fatal(asked, resolved)
		}
	}
	return asked, err
}

func TestChatPiPermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX fixture")
	}
	svc, dir := repository(t)
	bin := t.TempDir()
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	log := filepath.Join(bin, "tools")
	t.Setenv("WORK_PERMISSION_RECORD", log)
	writePickerFixture(t, filepath.Join(bin, "pi"), `#!/bin/sh
set -eu
while [ "$1" != --tools ]; do shift; done
printf '%s' "$2" > "$WORK_PERMISSION_RECORD"
IFS= read -r line
echo '{"type":"response","command":"set_model","success":true}'
IFS= read -r line
echo '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"ok"}}'
echo '{"type":"agent_end"}'
`)
	svc.Models.Models = []backend.Model{{Agent: "pi", Value: "demo/model"}}
	for _, tc := range []struct {
		name, mode, tools string
		plan, edits       bool
	}{
		{"full", "full-access", "read,grep,find,ls,edit,write,bash", false, false},
		{"plan", "full-access", "read,grep,find,ls", true, true},
		{"legacy", "", "read,grep,find,ls", false, false},
		{"edit-only", "", "read,grep,find,ls,edit,write", false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := backend.TurnRequest{Path: dir, Branch: "main", Agent: "pi", Model: "demo/model", Prompt: "demo", PermissionMode: tc.mode, Plan: tc.plan, AllowEdits: tc.edits}
			asked, err := permissionTurn(t, svc, req, false)
			if err != nil || len(asked) != 0 {
				t.Fatal(asked, err)
			}
			if got, err := os.ReadFile(log); err != nil || string(got) != tc.tools {
				t.Fatalf("tools = %q, want %q, err = %v", got, tc.tools, err)
			}
		})
	}
}

func TestChatClaudePermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX fixture")
	}
	for _, tc := range []struct {
		mode, flag, decision string
		approve              bool
	}{
		{"ask", "--permission-mode default", "deny", false},
		{"accept-edits", "--permission-mode acceptEdits", "allow", true},
		{"auto", "--permission-mode auto", "deny", false},
		{"full-access", "--dangerously-skip-permissions", "allow", false},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			svc, dir := repository(t)
			bin := t.TempDir()
			t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
			log := filepath.Join(bin, "record")
			t.Setenv("WORK_PERMISSION_RECORD", log)
			writePickerFixture(t, filepath.Join(bin, "claude"), `#!/bin/sh
set -eu
printf '%s\n' "$*" > "$WORK_PERMISSION_RECORD"
IFS= read -r line
echo '{"type":"control_request","request_id":"r","request":{"subtype":"can_use_tool","tool_name":"Bash","tool_use_id":"tool-1","input":{"command":"echo fixture"}}}'
IFS= read -r line
printf '%s\n' "$line" >> "$WORK_PERMISSION_RECORD"
echo '{"type":"result","subtype":"success","result":"ok"}'
`)
			svc.Models.Models = []backend.Model{{Agent: "claude", Value: "fixture"}}
			req := backend.TurnRequest{Path: dir, Branch: "main", Agent: "claude", Model: "fixture", Prompt: "demo", PermissionMode: tc.mode}
			asked, err := permissionTurn(t, svc, req, tc.approve)
			if err != nil || tc.mode == "full-access" && len(asked) != 0 || tc.mode != "full-access" && (len(asked) != 1 || !strings.Contains(asked[0].Detail, "echo fixture")) {
				t.Fatal(asked, err)
			}
			data, err := os.ReadFile(log)
			args, reply, _ := strings.Cut(string(data), "\n")
			if err != nil || !strings.Contains(args, tc.flag) || strings.Contains(args, "--tools") || strings.Contains(args, "--dangerously-skip-permissions") != (tc.mode == "full-access") || !strings.Contains(reply, `"behavior":"`+tc.decision+`"`) || !strings.Contains(reply, `"request_id":"r"`) || strings.Contains(reply, `"updatedInput":{"command":"echo fixture"}`) != (tc.decision == "allow") {
				t.Fatal(string(data), err)
			}
		})
	}
}

func TestChatCodexPermissions(t *testing.T) {
	const reply = `echo '{"id":3,"result":{"turn":{"id":"t"}}}'
echo '{"id":98,"method":"item/commandExecution/requestApproval","params":{"threadId":"other","turnId":"t","itemId":"foreign","command":"other"}}'
read_request
echo '{"id":99,"method":"item/commandExecution/requestApproval","params":{"threadId":"local","turnId":"t","itemId":"cmd","command":"echo example"}}'
read_request
echo '{"method":"item/started","params":{"threadId":"local","turnId":"t","item":{"type":"fileChange","id":"edit","changes":[{"kind":{"type":"add"},"path":"new.md","diff":"+ example"}]}}}'
echo '{"method":"item/fileChange/patchUpdated","params":{"threadId":"local","turnId":"t","itemId":"edit","changes":[{"kind":{"type":"update","move_path":"renamed.md"},"path":"new.md","diff":"+ updated"}]}}'
echo '{"method":"item/fileChange/patchUpdated","params":{"threadId":"local","turnId":"other","itemId":"edit","changes":[]}}'
echo '{"id":100,"method":"item/fileChange/requestApproval","params":{"threadId":"local","turnId":"t","itemId":"edit"}}'
read_request
echo '{"id":101,"method":"item/permissions/requestApproval","params":{"threadId":"local","turnId":"t","itemId":"permission","permissions":{"network":{"enabled":true}}}}'
read_request
echo '{"id":102,"method":"item/permissions/requestApproval","params":{"threadId":"local","turnId":"other","itemId":"permission","permissions":{"network":{"enabled":true}}}}'
read_request
echo '{"method":"item/agentMessage/delta","params":{"threadId":"local","turnId":"t","itemId":"a","delta":"ok"}}'
echo '{"method":"turn/completed","params":{"threadId":"local","turn":{"id":"t","status":"completed"}}}'
`
	for _, tc := range []struct {
		mode, sandbox, policy, reviewer, decision string
		plan, approve                             bool
	}{
		{"ask", "read-only", "on-request", "user", "accept", false, true},
		{"auto", "workspace-write", "on-request", "auto_review", "decline", false, false},
		{"full-access", "danger-full-access", "never", "", "accept", false, false},
		{"full-access", "read-only", "never", "", "decline", true, true},
	} {
		t.Run(tc.mode+"-"+tc.sandbox, func(t *testing.T) {
			svc, req, log := codexFixture(t, reply)
			req.PermissionMode, req.Plan = tc.mode, tc.plan
			var opened map[string]any
			if e := json.Unmarshal([]byte(os.Getenv("WORK_TEST_OPEN")), &opened); e != nil {
				t.Fatal(e)
			}
			response := opened["result"].(map[string]any)
			response["approvalsReviewer"], response["approvalPolicy"], response["sandbox"] = tc.reviewer, tc.policy, tc.sandbox
			wire, _ := json.Marshal(opened)
			t.Setenv("WORK_TEST_OPEN", string(wire))
			for i := 0; i < 2; i++ {
				if i == 1 {
					req.Resume = &backend.CodexResume{ThreadID: testCodexThread, FilePath: os.Getenv("WORK_TEST_JOURNAL")}
					if err := os.Truncate(log, 0); err != nil {
						t.Fatal(err)
					}
				}
				asked, err := permissionTurn(t, svc, req, tc.approve)
				if err != nil {
					t.Fatal(err)
				}
				if tc.mode == "full-access" {
					if len(asked) != 0 {
						t.Fatal(asked)
					}
				} else if len(asked) != 3 || asked[0].Detail != "echo example" || asked[1].Detail != "update new.md → renamed.md\n+ updated" || !strings.Contains(asked[2].Detail, "network") {
					t.Fatal(asked)
				}
				data, e := os.ReadFile(log)
				text := string(data)
				if e != nil || strings.Contains(text, "thread/resume") != (i == 1) || strings.Contains(text, `"approvalsReviewer"`) != (tc.reviewer != "") {
					t.Fatal(text, e)
				}
				grant := "{}"
				if tc.decision == "accept" {
					grant = `{"network":{"enabled":true}}`
				}
				expected := []string{
					`"sandbox":"` + tc.sandbox + `"`,
					`"approvalPolicy":"` + tc.policy + `"`,
					`"id":98,"result":{"decision":"decline"}`,
					`"id":99,"result":{"decision":"` + tc.decision + `"}`,
					`"id":100,"result":{"decision":"` + tc.decision + `"}`,
					`"id":101,"result":{"permissions":` + grant + `,"scope":"turn"}`,
					`"id":102,"result":{"permissions":{},"scope":"turn"}`,
				}
				if tc.reviewer != "" {
					expected = append(expected, `"approvalsReviewer":"`+tc.reviewer+`"`)
				}
				for _, want := range expected {
					if !strings.Contains(text, want) {
						t.Fatalf("missing %s in %s", want, text)
					}
				}
			}
		})
	}
}

func TestChatCodexRejectsUnconfirmedPermissions(t *testing.T) {
	for _, tc := range []struct{ mode, sandbox, policy, reviewer string }{
		{"auto", "workspaceWrite", "on-request", "user"},
		{"auto", "workspaceWrite", "on-request", ""},
		{"ask", "readOnly", "on-request", "auto_review"},
		{"ask", "workspaceWrite", "on-request", "user"},
		{"ask", "readOnly", "never", "user"},
		{"full-access", "readOnly", "never", "user"},
		{"full-access", "", "", ""},
	} {
		t.Run(tc.mode+"/"+tc.sandbox+"/"+tc.policy+"/"+tc.reviewer, func(t *testing.T) {
			svc, req, log := codexFixture(t, "")
			req.PermissionMode = tc.mode
			var opened map[string]any
			if err := json.Unmarshal([]byte(os.Getenv("WORK_TEST_OPEN")), &opened); err != nil {
				t.Fatal(err)
			}
			if tc.sandbox != "" {
				response := opened["result"].(map[string]any)
				response["sandbox"] = backend.Frame{"type": tc.sandbox}
				response["approvalPolicy"], response["approvalsReviewer"] = tc.policy, tc.reviewer
				wire, _ := json.Marshal(opened)
				t.Setenv("WORK_TEST_OPEN", string(wire))
			}
			_, err := permissionTurn(t, svc, req, true)
			raw, e := os.ReadFile(log)
			if err == nil || !strings.Contains(err.Error(), "权限") || e != nil || strings.Contains(string(raw), "turn/start") {
				t.Fatal(err, e, string(raw))
			}
		})
	}
}

func TestChatACPPermissions(t *testing.T) {
	for _, tc := range []struct {
		agent, mode, native, decision string
		approve, plan                 bool
	}{
		{"opencode", "ask", "build", "once", true, false},
		{"opencode", "ask", "build", "no", false, false},
		{"opencode", "full-access", "build", "once", false, false},
		{"cursor", "ask", "agent", "once", true, false},
		{"cursor", "ask", "agent", "no", false, false},
		{"cursor", "full-access", "agent", "once", false, false},
		{"antigravity", "ask", "default", "no", false, false},
		{"antigravity", "accept-edits", "accept-edits", "once", true, false},
		{"antigravity", "auto", "auto", "no", false, false},
		{"antigravity", "full-access", "default", "once", false, false},
		{"antigravity", "full-access", "plan", "", true, true},
	} {
		t.Run(tc.agent+"/"+tc.mode+"/"+tc.decision, func(t *testing.T) {
			svc, dir, log := acpFixture(t)
			t.Setenv("WORK_FIXTURE_ACP_MODE", "permissions")
			req := acpRequest(dir, tc.agent)
			req.Plan, req.PermissionMode = tc.plan, tc.mode
			svc.Models.Models = []backend.Model{{Agent: tc.agent, Value: req.Model, Fast: true, Efforts: []string{req.Effort}}}
			asked, err := permissionTurn(t, svc, req, tc.approve)
			if err != nil {
				t.Fatal(err)
			}
			if tc.plan || tc.mode == "full-access" {
				if len(asked) != 0 {
					t.Fatal(asked)
				}
			} else if len(asked) != 1 || asked[0].Title != "Run" || !strings.Contains(asked[0].Detail, "echo fixture") {
				t.Fatal(asked)
			}
			record := readACPLog(t, log, tc.agent)
			if strings.Contains(record, "--dangerously-skip-permissions") != (tc.agent == "antigravity" && tc.mode == "full-access" && !tc.plan) {
				t.Fatal(record)
			}
			if !tc.plan && !strings.Contains(record, `"configId":"mode","sessionId":"A","value":"`+tc.native+`"`) {
				t.Fatal(record)
			}
			// Two unsolicited requests (setup and another session), plus the
			// original fixture's malformed request, must always be cancelled.
			if tc.plan {
				if strings.Count(record, `"outcome":"cancelled"`) != 4 || strings.Contains(record, "optionId") {
					t.Fatal(record)
				}
			} else if strings.Count(record, `"outcome":"cancelled"`) != 3 || strings.Count(record, "optionId") != 1 || !strings.Contains(record, `"optionId":"`+tc.decision+`"`) {
				t.Fatal(record)
			}
		})
	}
}

func TestChatACPRejectsUnavailableMode(t *testing.T) {
	for _, mode := range []string{"auto", "accept-edits"} {
		t.Run(mode, func(t *testing.T) {
			svc, dir, log := acpFixture(t)
			t.Setenv("WORK_FIXTURE_ACP_MODE", "default")
			req := acpRequest(dir, "antigravity")
			req.Plan, req.PermissionMode = false, mode
			svc.Models.Models = []backend.Model{{Agent: req.Agent, Value: req.Model, Fast: true, Efforts: []string{req.Effort}}}
			asked, err := permissionTurn(t, svc, req, true)
			if err == nil || !strings.Contains(err.Error(), "权限") || len(asked) != 0 || strings.Contains(readACPLog(t, log, req.Agent), "session/prompt") {
				t.Fatal(err, asked)
			}
		})
	}
}
