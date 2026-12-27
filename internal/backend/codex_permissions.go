package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

// A request opens a new app-server process, even when resuming a thread.
// Override persisted permissions on both paths before sending any input.
func codexThreadPermissions(req TurnRequest) Frame {
	params := Frame{"cwd": req.Path, "sandbox": "read-only", "approvalPolicy": "never"}
	switch req.PermissionMode {
	case permissionWorkerWrite:
		params["sandbox"], params["approvalPolicy"], params["approvalsReviewer"] = "workspace-write", "on-request", "user"
	case permissionAsk:
		params["approvalPolicy"], params["approvalsReviewer"] = "on-request", "user"
	case permissionAuto:
		params["sandbox"], params["approvalPolicy"], params["approvalsReviewer"] = "workspace-write", "on-request", "auto_review"
	case permissionFull:
		params["sandbox"] = "danger-full-access"
	}
	return params
}

type codexPermissionReport struct {
	ApprovalPolicy    json.RawMessage
	ApprovalsReviewer string
	Sandbox           json.RawMessage
}

func (r codexPermissionReport) matches(req TurnRequest) bool {
	// Older read-only clients may not receive a policy report. For an
	// explicit selection, require the actual sandbox and approval policy.
	if req.PermissionMode != "" && (len(r.ApprovalPolicy) == 0 || len(r.Sandbox) == 0) {
		return false
	}
	expected := codexThreadPermissions(req)
	var policy string
	if len(r.ApprovalPolicy) > 0 && (json.Unmarshal(r.ApprovalPolicy, &policy) != nil || policy != expected["approvalPolicy"]) {
		return false
	}
	if len(r.Sandbox) > 0 {
		var s struct{ Type string }
		if json.Unmarshal(r.Sandbox, &s) != nil && json.Unmarshal(r.Sandbox, &s.Type) != nil {
			return false
		}
		switch s.Type {
		case "readOnly":
			s.Type = "read-only"
		case "workspaceWrite":
			s.Type = "workspace-write"
		case "dangerFullAccess":
			s.Type = "danger-full-access"
		}
		if s.Type != expected["sandbox"] {
			return false
		}
	}
	// An older server may ignore a reviewer it doesn't know. Never grant
	// workspace writes for Auto unless Codex confirmed its native reviewer.
	switch req.PermissionMode {
	case permissionAuto:
		return r.ApprovalsReviewer == "auto_review" || r.ApprovalsReviewer == "guardian_subagent"
	case permissionAsk, permissionWorkerWrite:
		return r.ApprovalsReviewer == "user"
	default:
		return true
	}
}

type codexFileChange struct {
	Path, Diff string
	Kind       struct {
		Type     string
		MovePath string `json:"move_path"`
	}
}

func codexEditDetail(changes []codexFileChange) string {
	var detail strings.Builder
	for _, change := range changes {
		if change.Path == "" {
			continue
		}
		fmt.Fprintf(&detail, "%s %s", change.Kind.Type, change.Path)
		if change.Kind.MovePath != "" {
			fmt.Fprintf(&detail, " → %s", change.Kind.MovePath)
		}
		fmt.Fprintf(&detail, "\n%s\n", change.Diff)
	}
	return detail.String()
}

func codexPermissionReply(ctx context.Context, id json.RawMessage, method string, raw json.RawMessage, mode, threadID, turnID string, edits map[string]string) Frame {
	var p struct {
		ThreadID, TurnID, ItemID, Command, Cwd, Reason, GrantRoot, Kind string
		NetworkApprovalContext                                          *struct{ Host, Protocol string }
		Permissions                                                     json.RawMessage
		AvailableDecisions                                              []json.RawMessage
	}
	valid := mode != "" && ctx.Err() == nil && threadID != "" && turnID != "" && json.Unmarshal(raw, &p) == nil &&
		p.ThreadID == threadID && p.TurnID == turnID && p.ItemID != ""
	automatic := mode == permissionFull
	approve := func(title, detail string) bool {
		return valid && strings.TrimSpace(detail) != "" && (automatic || requestTurnApproval(ctx, title, strings.TrimSpace(detail+"\n"+p.Reason)))
	}
	allowed := false
	switch method {
	case "item/commandExecution/requestApproval":
		title := "运行命令"
		switch p.Kind {
		case "", "command": // Older servers omit kind.
		case "writeStdin":
			title = "向运行中的终端发送输入"
		case "humanCommand":
			// A managed checkpoint requires a fresh human decision in every mode.
			title, automatic = "需要本人批准运行命令", false
		default:
			return Frame{"id": id, "result": Frame{"decision": "decline"}}
		}
		// A session grant or a rule amendment cannot stand in for one command.
		if p.AvailableDecisions != nil && !slices.ContainsFunc(p.AvailableDecisions, func(d json.RawMessage) bool { return string(d) == `"accept"` }) {
			return Frame{"id": id, "result": Frame{"decision": "decline"}}
		}
		detail := p.Command
		if n := p.NetworkApprovalContext; n != nil && n.Host != "" {
			detail += "\n网络访问 · " + n.Protocol + " " + n.Host
		}
		if detail != "" && p.Cwd != "" {
			detail = p.Cwd + "\n" + detail
		}
		allowed = approve(title, detail)
	case "item/fileChange/requestApproval":
		detail := edits[p.ItemID]
		if p.GrantRoot != "" {
			detail += "\n请求本次会话的目录写入权限 · " + p.GrantRoot
		}
		if detail == "" {
			detail, p.Reason = p.Reason, ""
		}
		allowed = approve("修改文件", detail)
	case "item/permissions/requestApproval":
		result := Frame{"permissions": Frame{}, "scope": "turn"}
		if len(p.Permissions) > 0 && p.Permissions[0] == '{' && approve("为本轮对话授予额外权限", string(p.Permissions)) {
			result["permissions"] = p.Permissions
		}
		return Frame{"id": id, "result": result}
	default:
		return Frame{"id": id, "error": Frame{"code": -32601, "message": "Unsupported interactive request"}}
	}
	decision := "decline"
	if allowed {
		decision = "accept"
	}
	return Frame{"id": id, "result": Frame{"decision": decision}}
}
