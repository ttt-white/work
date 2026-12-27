package backend

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"testing"
	"time"
)

func TestTurnPermissionModes(t *testing.T) {
	for agent, modes := range map[string][]string{
		"claude":      {"ask", "accept-edits", "auto", "full-access"},
		"codex":       {"ask", "auto", "full-access"},
		"cursor":      {"ask", "full-access"},
		"opencode":    {"ask", "full-access"},
		"antigravity": {"ask", "accept-edits", "auto", "full-access"},
		"pi":          {"full-access"},
	} {
		for _, mode := range []string{"ask", "accept-edits", "auto", "full-access", "invalid"} {
			req := TurnRequest{Agent: agent, PermissionMode: mode, AllowEdits: true}
			if err := req.resolvePermissions(false); (err == nil) != slices.Contains(modes, mode) || req.AllowEdits {
				t.Errorf("%s %s: %+v %v", agent, mode, req, err)
			}
			req.Plan, req.AllowEdits = true, true
			if err := req.resolvePermissions(false); err != nil || req.PermissionMode != "" || req.AllowEdits {
				t.Fatal(req, err)
			}
		}
	}
	for _, background := range []bool{true, false} {
		req := TurnRequest{Agent: "claude", AllowEdits: true}
		if background {
			req.PermissionMode = permissionFull
		}
		if err := req.resolvePermissions(background); err != nil || req.PermissionMode != "" || !req.AllowEdits {
			t.Fatal(req, err)
		}
	}
	for _, allowEdits := range []bool{true, false} {
		req := TurnRequest{Agent: "pi", PermissionMode: permissionFull, AllowEdits: allowEdits}
		if err := req.resolvePermissions(true); err != nil || req.PermissionMode != "" || req.AllowEdits != allowEdits {
			t.Fatal(req, err)
		}
	}
}

func TestTurnApprovalOwnershipAndCancellation(t *testing.T) {
	for _, scenario := range []string{"yes", "no", "cancel", "send-failed"} {
		t.Run(scenario, func(t *testing.T) {
			svc := &AppService{}
			owner := context.WithValue(t.Context(), remoteWindowKey{}, -2)
			other := context.WithValue(t.Context(), remoteWindowKey{}, -3)
			ctx, cancel := context.WithTimeout(owner, 3*time.Second)
			defer cancel()
			ctx, finish := TrackTurn(svc, ctx, TurnRequest{Agent: "claude", TabID: "test"}, cancel)
			defer finish()
			var id, resolved string
			send := func(u TurnUpdate) error {
				if u.Approval == nil {
					resolved = u.ApprovalResolved
					return nil
				}
				id = u.Approval.ID
				if id == "" || svc.ResolveTurnApproval(other, id, true) == nil || svc.ResolveTurnApproval(owner, "wrong", true) == nil {
					t.Fatal("incorrect owner or ID accepted")
				}
				switch scenario {
				case "cancel":
					cancel()
					if svc.ResolveTurnApproval(owner, id, true) == nil {
						t.Fatal("cancelled request accepted before cleanup")
					}
				case "send-failed":
					return errors.New("closed")
				default:
					if err := svc.ResolveTurnApproval(owner, id, scenario == "yes"); err != nil {
						t.Fatal(err)
					}
					if svc.ResolveTurnApproval(owner, id, true) == nil {
						t.Fatal("second answer accepted")
					}
				}
				return nil
			}
			ctx = context.WithValue(ctx, approvalSinkKey{}, approvalSink{svc, send})
			if got := requestTurnApproval(ctx, "command", "echo hello"); got != (scenario == "yes") || id == "" || resolved != id || svc.ResolveTurnApproval(owner, id, true) == nil {
				t.Fatal(got, id, resolved)
			}
		})
	}
}

func TestACPPermissionMustMatchSessionAndOneTimeOption(t *testing.T) {
	c := acpClient{session: acpSession{SessionID: "here"}, permissionMode: permissionFull}
	for _, tc := range []struct{ session, kind, want string }{
		{"there", "allow_once", "cancelled"}, {"here", "allow_always", "cancelled"}, {"here", "allow_once", "selected"},
	} {
		raw, _ := json.Marshal(Frame{"sessionId": tc.session, "toolCall": Frame{"toolCallId": "tool", "title": "example"}, "options": []Frame{{"optionId": "picked", "kind": tc.kind}}})
		got := c.permissionOutcome(t.Context(), raw)
		if got["outcome"] != tc.want || tc.want == "selected" && got["optionId"] != "picked" {
			t.Fatal(got)
		}
	}
}

func TestACPPermissionPlanNeedsReadOnlyMode(t *testing.T) {
	for _, current := range []string{"plan", "read-only", "build", "default", "agent", "auto"} {
		t.Run(current, func(t *testing.T) {
			c := acpClient{agent: "opencode"}
			c.session.Models.CurrentModelID = "demo"
			c.session.ConfigOptions = []acpOption{{
				ID: "mode", Category: "mode", Type: "select", CurrentValue: current,
				Options: []acpChoice{{Value: current}},
			}}
			err := c.configure(t.Context(), TurnRequest{Model: "demo", Plan: true, Prompt: "分析项目"})
			if (err == nil) != (current == "plan" || current == "read-only") {
				t.Fatalf("plan with mode %q: %v", current, err)
			}
		})
	}
}

func TestACPPermissionUsesReportedMode(t *testing.T) {
	for _, tc := range []struct {
		category, current, request string
		wantOK                     bool
	}{
		{"", "auto", permissionAsk, false},
		{"", "accept-edits", permissionEdits, true},
		{"mode", "plan", permissionFull, false},
		{"mode", "read-only", permissionAsk, false},
		{"mode", "default", permissionAsk, true},
		{"mode", "default", permissionAuto, false},
	} {
		t.Run(tc.request+"/"+tc.current, func(t *testing.T) {
			client := acpClient{agent: "antigravity"}
			client.session.Models.CurrentModelID = "demo"
			client.session.ConfigOptions = []acpOption{{
				ID: "mode", Category: tc.category, Type: "select", CurrentValue: tc.current,
				Options: []acpChoice{{Value: tc.current}},
			}}
			err := client.configure(t.Context(), TurnRequest{Model: "demo", PermissionMode: tc.request})
			if (err == nil) != tc.wantOK || err != nil && !errors.Is(err, errPermissionUnavailable) {
				t.Fatalf("requested %q but provider only offers %q: %v", tc.request, tc.current, err)
			}
		})
	}
}

func TestResolvedApprovalsAreNotReplayed(t *testing.T) {
	turn := &remoteTurn{changed: make(chan struct{})}
	w := &remoteWorkspace{turns: map[string]*remoteTurn{"turn": turn}}
	for _, u := range []TurnUpdate{{Approval: &TurnApproval{ID: "answered"}}, {ApprovalResolved: "answered"}, {Approval: &TurnApproval{ID: "pending"}}} {
		if err := turn.append(u); err != nil {
			t.Fatal(err)
		}
	}
	batch, err := w.readTurn(t.Context(), "turn", 0)
	if err != nil || batch.Next != 3 || batch.Updates[0].Approval != nil || batch.Updates[2].Approval.ID != "pending" {
		t.Fatal(batch, err)
	}
}

func TestACPPermissionDoesNotChooseQuestionAnswers(t *testing.T) {
	c := acpClient{agent: "cursor", session: acpSession{SessionID: "here"}, permissionMode: permissionFull}
	for _, options := range [][]Frame{
		{{"optionId": "yes", "kind": "allow_once"}, {"optionId": "no", "kind": "allow_once"}},
		{{"optionId": "__ask_question_skip__", "kind": "allow_once"}},
		{{"optionId": "yes", "kind": "allow_once"}, {"optionId": "yes", "kind": "allow_always"}},
	} {
		raw, _ := json.Marshal(Frame{"sessionId": "here", "toolCall": Frame{"toolCallId": "q", "title": "question"}, "options": options})
		if got := c.permissionOutcome(t.Context(), raw); got["outcome"] != "cancelled" {
			t.Fatal(got)
		}
	}
	// Older Antigravity clients can encode a yes/no question as a normal
	// looking permission with exactly one allow_once and one reject_once.
	c.agent = "antigravity"
	raw := json.RawMessage(`{"sessionId":"here","toolCall":{"toolCallId":"interaction_7","title":"Continue?"},"options":[{"optionId":"yes","kind":"allow_once"},{"optionId":"no","kind":"reject_once"}]}`)
	if got := c.permissionOutcome(t.Context(), raw); got["outcome"] != "cancelled" {
		t.Fatal(got)
	}
}

func TestChatCodexCommandNeedsOneTimeChoice(t *testing.T) {
	for _, tc := range []struct {
		options  []any
		decision string
	}{
		{[]any{"accept", Frame{"acceptWithExecpolicyAmendment": Frame{}}, "cancel"}, "accept"},
		{[]any{"acceptForSession", "decline"}, "decline"},
		{[]any{Frame{"acceptWithExecpolicyAmendment": Frame{}}, "cancel"}, "decline"},
	} {
		params, _ := json.Marshal(Frame{"threadId": "here", "turnId": "now", "itemId": "cmd", "command": "echo ok", "availableDecisions": tc.options})
		got := codexPermissionReply(t.Context(), json.RawMessage("1"), "item/commandExecution/requestApproval", params, permissionFull, "here", "now", nil)
		if got["result"].(Frame)["decision"] != tc.decision {
			t.Fatal(got)
		}
	}
}

func TestChatCodexCommandApprovalKinds(t *testing.T) {
	for _, tc := range []struct{ kind, mode, title, decision string }{
		{"command", permissionFull, "", "accept"},
		{"humanCommand", permissionFull, "需要本人批准运行命令", "decline"},
		{"humanCommand", permissionAuto, "需要本人批准运行命令", "decline"},
		{"writeStdin", permissionAsk, "向运行中的终端发送输入", "decline"},
		{"unknown", permissionFull, "", "decline"},
	} {
		t.Run(tc.kind+"/"+tc.mode, func(t *testing.T) {
			svc := &AppService{}
			ctx, cancel := context.WithTimeout(t.Context(), time.Second)
			defer cancel()
			ctx, finish := TrackTurn(svc, ctx, TurnRequest{Agent: "codex"}, cancel)
			defer finish()
			var title string
			send := func(u TurnUpdate) error {
				if u.Approval != nil {
					title = u.Approval.Title
					return svc.ResolveTurnApproval(ctx, u.Approval.ID, false)
				}
				return nil
			}
			ctx = context.WithValue(ctx, approvalSinkKey{}, approvalSink{svc, send})
			params, _ := json.Marshal(Frame{"threadId": "here", "turnId": "now", "itemId": "cmd", "command": "echo ok", "kind": tc.kind})
			got := codexPermissionReply(ctx, json.RawMessage("1"), "item/commandExecution/requestApproval", params, tc.mode, "here", "now", nil)
			if got["result"].(Frame)["decision"] != tc.decision || title != tc.title {
				t.Fatal(got, title)
			}
		})
	}
}

func TestTurnApprovalDetailRetainsToolArguments(t *testing.T) {
	input, _ := json.Marshal(Frame{"command": "echo first\necho second", "cwd": "/demo", "timeout": 2000})
	if got := approvalToolDetail(input); got != "echo first\necho second\n{\"cwd\":\"/demo\",\"timeout\":2000}" {
		t.Fatal(got)
	}
}
