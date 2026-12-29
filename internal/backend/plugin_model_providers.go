package backend

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
)

// Use Pi's exact RPC selection and disable context files, skills and templates
// in addition to the restrictions on Work's catalog probe.
func pluginPiTurn(ctx context.Context, req TurnRequest, send func(string) error) error {
	args := append(piArgs(false), "--no-tools", "--no-skills", "--no-context-files", "--no-prompt-templates")
	cmd := agentCommand(ctx, "pi", req.Path, args...)
	provider, model, _ := strings.Cut(req.Model, "/")
	var submitted, streamed bool
	return frames(ctx, cmd, func(enc *json.Encoder) error {
		return enc.Encode(Frame{"type": "set_model", "provider": provider, "modelId": model})
	}, func(line []byte, enc *json.Encoder) (bool, error) {
		var e struct {
			Type, Command         string
			Success               bool
			AssistantMessageEvent struct{ Type, Delta string }
			Message               struct {
				Role, StopReason string
				Content          []struct{ Type, Text string }
			}
		}
		if json.Unmarshal(line, &e) != nil {
			return false, nil
		}
		if e.Type == "response" {
			if !e.Success {
				return false, errors.New("Pi 请求失败")
			}
			if !submitted && e.Command == "set_model" && req.Effort != "" && req.Effort != "default" {
				return false, enc.Encode(Frame{"type": "set_thinking_level", "level": req.Effort})
			}
			if !submitted && (e.Command == "set_model" || e.Command == "set_thinking_level") {
				submitted = true
				return false, enc.Encode(Frame{"type": "prompt", "message": req.Prompt})
			}
		}
		if !submitted {
			return false, nil
		}
		switch e.Type {
		case "message_update":
			if e.AssistantMessageEvent.Type == "text_delta" && e.AssistantMessageEvent.Delta != "" {
				streamed = true
				return false, send(e.AssistantMessageEvent.Delta)
			}
		case "message_end":
			if e.Message.Role != "assistant" {
				return false, nil
			}
			if e.Message.StopReason == "error" || e.Message.StopReason == "aborted" {
				return false, errors.New("Pi 回复失败")
			}
			if !streamed {
				for _, part := range e.Message.Content {
					if part.Type == "text" {
						if err := send(part.Text); err != nil {
							return false, err
						}
					}
				}
			}
		case "agent_end":
			return true, nil
		}
		return false, nil
	})
}

// Use a fresh, ephemeral app-server thread. Do not fall back to a regular
// workspace turn when a provider cannot confirm read-only isolation.
func pluginCodexTurn(ctx context.Context, req TurnRequest, send func(string) error) error {
	args := []string{"app-server", "-c", `web_search="disabled"`, "-c", "mcp_servers={}"}
	for _, feature := range []string{"plugins", "apps", "shell_tool", "view_image", "image_generation", "goals", "multi_agent", "multi_agent_v2", "memories"} {
		args = append(args, "-c", "features."+feature+"=false")
	}
	cmd := agentCommand(ctx, "codex", req.Path, args...)
	waiting := "1"
	var thread, turn string
	streamed := map[string]string{}
	ignored := map[string]bool{}
	return frames(ctx, cmd, func(enc *json.Encoder) error {
		return enc.Encode(Frame{"id": 1, "method": "initialize", "params": Frame{"clientInfo": Frame{"name": appSlug, "version": appVersion()}}})
	}, func(line []byte, enc *json.Encoder) (bool, error) {
		var msg struct {
			ID     json.RawMessage
			Method string
			Error  *CodexFailure
			Result struct {
				codexPermissionReport
				Model  string
				Thread struct {
					ID, Cwd   string
					Ephemeral bool
				}
				Turn struct{ ID string }
			}
			Params codexEvent
		}
		if json.Unmarshal(line, &msg) != nil {
			return false, nil
		}
		if len(msg.ID) > 0 && msg.Method != "" {
			return false, errPermissionUnavailable
		}
		if msg.Method == "" {
			if waiting == "" || string(msg.ID) != waiting {
				return false, nil
			}
			if msg.Error != nil {
				return false, errPermissionUnavailable
			}
			switch waiting {
			case "1":
				if err := enc.Encode(Frame{"method": "initialized"}); err != nil {
					return false, err
				}
				params := codexThreadPermissions(req)
				params["model"], params["ephemeral"] = req.Model, true
				waiting = "2"
				return false, enc.Encode(Frame{"id": 2, "method": "thread/start", "params": params})
			case "2":
				t := msg.Result.Thread
				if t.ID == "" || !t.Ephemeral || t.Cwd != req.Path || msg.Result.Model != req.Model ||
					len(msg.Result.Sandbox) == 0 || len(msg.Result.ApprovalPolicy) == 0 || !msg.Result.codexPermissionReport.matches(req) {
					return false, errPermissionUnavailable
				}
				thread, waiting = t.ID, "3"
				params := Frame{"threadId": thread, "model": req.Model, "input": []Frame{{"type": "text", "text": req.Prompt}}}
				if req.Effort != "" && req.Effort != "default" {
					params["effort"] = req.Effort
				}
				return false, enc.Encode(Frame{"id": 3, "method": "turn/start", "params": params})
			case "3":
				turn, waiting = msg.Result.Turn.ID, ""
				if turn == "" {
					return false, errPluginChanged
				}
			}
			return false, nil
		}
		e := msg.Params
		if thread == "" || e.ThreadID != "" && e.ThreadID != thread || turn != "" && e.TurnID != "" && e.TurnID != turn {
			return false, nil
		}
		switch msg.Method {
		case "item/started":
			switch e.Item.Type {
			case "agentMessage":
				ignored[e.Item.ID] = e.Item.Phase == "commentary"
			case "commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "collabAgentToolCall", "webSearch", "imageView", "imageGeneration":
				return false, errPermissionUnavailable
			}
		case "item/agentMessage/delta":
			if ignored[e.ItemID] || e.Delta == "" {
				return false, nil
			}
			if err := send(e.Delta); err != nil {
				return false, err
			}
			streamed[e.ItemID] += e.Delta
		case "item/completed":
			if e.Item.Type == "agentMessage" && !ignored[e.Item.ID] && e.Item.Phase != "commentary" {
				prefix := streamed[e.Item.ID]
				if !strings.HasPrefix(e.Item.Text, prefix) {
					return false, errPluginChanged
				}
				streamed[e.Item.ID] = e.Item.Text
				if len(prefix) < len(e.Item.Text) {
					return false, send(e.Item.Text[len(prefix):])
				}
			}
		case "turn/completed":
			if e.Turn.Status != "completed" || turn != "" && e.Turn.ID != turn {
				return false, errPluginChanged
			}
			return true, nil
		}
		return false, nil
	})
}
