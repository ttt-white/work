package backend

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// The type of content depends on the packet: a single block for text streams,
// a list of nested blocks for a tool snapshot. Decode only the relevant shape.
type acpUpdate struct {
	SessionUpdate                   string
	AvailableCommands               []acpCommand
	ConfigOptions                   []acpOption
	Content                         json.RawMessage
	ToolCallID, Status, Title, Kind string
	RawInput                        map[string]any
	RawOutput                       json.RawMessage
	Locations                       []struct{ Path string }
	Used, Size                      int
}
type acpText struct{ Type, Text string }

func acpTool(ctx context.Context, calls map[string]StreamedToolEvent, send func(string) error, root string, u acpUpdate) error {
	if !validACPID(u.ToolCallID) {
		return nil
	}
	ev := StreamedToolEvent{CallID: u.ToolCallID, State: "running"}
	switch u.Status {
	case "completed", "failed":
		ev.State = u.Status
	}
	if u.Kind != "" || u.SessionUpdate == "tool_call" {
		switch u.Kind {
		case "execute":
			ev.Kind, ev.Label = "run", "运行"
		case "edit", "delete", "move":
			ev.Kind, ev.Label = "edit", "编辑"
		case "fetch":
			ev.Kind, ev.Label = "search", "抓取网页"
		case "search":
			ev.Kind, ev.Label = "search", "搜索"
		default:
			ev.Kind, ev.Label = "read", toolDisplayLabel(u.Kind)
		}
	}
	ev.Detail = extractToolDetail(u.RawInput, root)
	if ev.Kind == "edit" {
		ev.FilePath = toolEditPath(u.RawInput, root)
	}
	if len(u.Locations) > 0 {
		ev.FilePath = strings.TrimPrefix(u.Locations[0].Path, root+"/")
	}
	if ev.Detail == "" {
		ev.Detail = truncateRunes(strings.TrimPrefix(u.Title, root+"/"), 160)
	}
	var blocks []struct {
		Type             string
		Content          acpText
		Path             string
		OldText, NewText *string
	}
	var output *string
	if json.Unmarshal(u.Content, &blocks) == nil && len(blocks) > 0 {
		var lines []string
		for _, block := range blocks {
			if block.Type == "content" && block.Content.Type == "text" {
				lines = append(lines, block.Content.Text)
			}
			if block.Type == "diff" && block.Path != "" {
				ev.FilePath = strings.TrimPrefix(block.Path, root+"/")
			}
		}
		if len(lines) > 0 {
			text := boundedToolText(strings.Join(lines, "\n"))
			output = &text
		}
	}
	if len(u.RawOutput) > 0 {
		var raw struct {
			Stdout   string
			ExitCode int
		}
		if json.Unmarshal(u.RawOutput, &raw) == nil {
			text := boundedToolText(raw.Stdout)
			output = &text
			if raw.ExitCode != 0 {
				ev.State = "failed"
			}
		}
	}
	err := updateToolCall(ctx, calls, send, ev, output)
	if call := calls[u.ToolCallID]; ctx.Value(remoteChangeKey{}) != nil && err == nil && ev.State == "completed" && call.Kind == "edit" && call.State == "completed" {
		for _, loc := range u.Locations {
			recordRemoteChange(ctx, u.ToolCallID, loc.Path, "modified", "")
		}
		for _, block := range blocks {
			if block.Type != "diff" || block.Path == "" {
				continue
			}
			kind, patch := "modified", ""
			if block.NewText != nil {
				if block.OldText == nil {
					kind = "added"
					patch = prefixPatchLines(*block.NewText, "+")
				} else {
					patch = acpChangePatch(*block.OldText, *block.NewText)
				}
			}
			recordRemoteChange(ctx, u.ToolCallID, block.Path, kind, patch)
		}
	}
	return err
}

func acpTurn(ctx context.Context, req TurnRequest, send func(string) error, usage *TurnUsage, onCommands func(SlashCatalog) error, readOnlyInstruction string) error {
	if req.Agent == "antigravity" {
		for _, word := range strings.Fields(req.Prompt) {
			if strings.EqualFold(word, "/logout") {
				return errors.New("请在 Antigravity 命令行中管理登录状态")
			}
		}
	}
	setup, stop := context.WithTimeout(ctx, 30*time.Second)
	defer stop()
	launchMode := req.PermissionMode
	if req.Agent == "dsh" && req.Plan {
		launchMode = ""
	}
	c, err := startACP(setup, req.Agent, req.Path, false, launchMode)
	if err != nil {
		return err
	}
	defer c.close()
	c.resume = req.AgentSession
	if len(req.Images) > 0 && !c.caps.PromptCapabilities.Image {
		return errors.New("当前智能体不支持图片，请移除图片后重试")
	}
	instructions := "请使用简体中文回复。"
	if req.PermissionMode == "" && turnCLI(ctx).binary != "" {
		instructions += "请只读取项目，不修改文件或执行 Shell 命令。编排操作仅使用本轮提供的 work_local 编排工具。"
	} else if req.PermissionMode == "" {
		instructions += "请只读取项目，不要修改文件或运行命令。"
	}
	if req.Plan {
		instructions += "\n" + readOnlyInstruction
	}
	if err := c.open(setup, req.Path, instructions); err != nil {
		return err
	}
	if err := c.publishSession(ctx, req.Path); err != nil {
		return err
	}
	if err := c.configure(setup, req); err != nil {
		if errors.Is(err, errPermissionUnavailable) || errors.Is(err, errACPPlanUnavailable) {
			return err
		}
		return errors.New("智能体无法应用当前模型、推理强度或模式，请刷新并重新选择")
	}
	if err := c.publishModels(ctx); err != nil {
		return err
	}
	stop()
	// Some providers keep every session. Publish their actual per-chat
	// menu separately from generated text, even when no scan can list it.
	reportCommands := func() error {
		if onCommands == nil || c.session.commands == nil {
			return nil
		}
		catalog := SlashCatalog{Agent: req.Agent, Commands: []SlashCommandItem{}, Skills: []SlashSkillItem{}}
		return onCommands(appendACPCommands(catalog, c.session.commands))
	}
	if err := reportCommands(); err != nil {
		return err
	}
	text := req.Prompt
	if !strings.HasPrefix(text, "/") && !(req.Agent == "antigravity" && c.caps.Meta.Antigravity.SystemPrompt.Append) {
		text = instructions + "\n" + text
	}
	parts := []Frame{{"type": "text", "text": text}}
	for _, image := range req.Images {
		parts = append(parts, Frame{"type": "image", "mimeType": image.Mime, "data": image.Data})
	}
	calls := map[string]StreamedToolEvent{}
	var final strings.Builder
	c.emit = func(u acpUpdate) error {
		if req.Agent == "hermes" {
			u = normalizeHermesTool(u)
		}
		switch u.SessionUpdate {
		case "config_option_update":
			return c.publishModels(ctx)
		case "available_commands_update":
			return reportCommands()
		case "agent_message_chunk", "agent_thought_chunk":
			var block acpText
			if json.Unmarshal(u.Content, &block) != nil || block.Type != "text" || block.Text == "" {
				return nil
			}
			if u.SessionUpdate == "agent_thought_chunk" {
				return send(ReasoningChunkPrefix + block.Text)
			}
			if final.Len() < 32<<10 && ctx.Value(finalAnswerKey{}) != nil {
				final.WriteString(block.Text)
			}
			return send(block.Text)
		case "tool_call", "tool_call_update":
			final.Reset()
			return acpTool(ctx, calls, send, req.Path, u)
		case "usage_update":
			if u.Used > 0 {
				usage.Tokens = u.Used
			}
			if u.Size > 0 {
				usage.Window = u.Size
			}
		}
		return nil
	}
	var result struct {
		StopReason string
		Usage      struct {
			TotalTokens                                                    int
			InputTokens, OutputTokens, CachedReadTokens, CachedWriteTokens *int
		}
	}
	captureUsageSession(ctx, c.session.SessionID)
	rememberChatSource(ctx, req.Agent, c.session.SessionID)
	c.permissionMode = req.PermissionMode
	if req.Plan {
		c.permissionMode = ""
	}
	if err := c.request(ctx, "session/prompt", Frame{"sessionId": c.session.SessionID, "prompt": parts}, &result); err != nil {
		if ctx.Err() != nil {
			cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 250*time.Millisecond)
			defer cancel()
			_ = c.write(cleanup, Frame{"jsonrpc": "2.0", "method": "session/cancel", "params": Frame{"sessionId": c.session.SessionID}})
		}
		return err
	}
	u := result.Usage
	var cached *int
	if u.CachedReadTokens != nil && u.CachedWriteTokens != nil {
		v := *u.CachedReadTokens + *u.CachedWriteTokens
		cached = &v
	}
	captureUsage(ctx, req.Model, u.TotalTokens, u.InputTokens, u.OutputTokens, cached, false)
	captureUsageAggregate(ctx, req.Model, u.TotalTokens, u.InputTokens, u.OutputTokens, u.CachedReadTokens, u.CachedWriteTokens)
	if result.Usage.TotalTokens > 0 {
		usage.Tokens = result.Usage.TotalTokens
	}
	switch result.StopReason {
	case "end_turn":
		captureFinal(ctx, final.String())
		return nil
	case "cancelled":
		return errors.New("智能体已取消本轮请求")
	case "max_tokens", "max_turn_requests":
		return errors.New("本轮回复已达到智能体的用量限制")
	default:
		return errors.New("智能体提前结束本轮请求")
	}
}
