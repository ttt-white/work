package backend

import (
	"context"
	"encoding/json"
)

func claudePermissionMode(mode string) string {
	switch mode {
	case permissionAsk:
		return "default"
	case permissionEdits:
		return "acceptEdits"
	case permissionAuto:
		return "auto"
	case permissionFull:
		return "bypassPermissions"
	}
	return ""
}

func answerClaudePermission(ctx context.Context, enc *json.Encoder, mode string, line []byte) error {
	var packet struct {
		ID      string `json:"request_id"`
		Request struct {
			Subtype     string
			Tool        string `json:"tool_name"`
			ToolUseID   string `json:"tool_use_id"`
			Input       json.RawMessage
			Interactive bool `json:"requires_user_interaction"`
		}
	}
	if json.Unmarshal(line, &packet) != nil || packet.ID == "" {
		return errPermissionUnavailable
	}
	r := packet.Request
	response := Frame{"request_id": packet.ID, "subtype": "error", "error": "Unsupported control request"}
	if r.Subtype == "can_use_tool" {
		// Claude's own acceptEdits or auto policy has already run. A remaining
		// question still belongs to the user, never to a blanket allow rule.
		answer := Frame{"behavior": "deny", "message": "未批准此操作"}
		if r.ToolUseID != "" {
			answer["toolUseID"] = r.ToolUseID
		}
		if ctx.Err() == nil && mode != "" && r.Tool != "" && !r.Interactive && r.Tool != "AskUserQuestion" && len(r.Input) > 0 && r.Input[0] == '{' &&
			(mode == permissionFull || requestTurnApproval(ctx, r.Tool, approvalToolDetail(r.Input))) {
			answer = Frame{"behavior": "allow", "updatedInput": r.Input, "toolUseID": r.ToolUseID}
		}
		response = Frame{"request_id": packet.ID, "subtype": "success", "response": answer}
	}
	return enc.Encode(Frame{"type": "control_response", "response": response})
}
