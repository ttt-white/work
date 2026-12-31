package backend

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

type TurnImage struct {
	Mime string `json:"mime"`
	Data string `json:"data"`
}

type TurnSkill struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

type TurnRequest struct {
	// Local review metadata. Never include it in prompts or provider arguments.
	ConversationID string `json:"conversationId,omitempty"`
	ChangeTurn     int    `json:"changeTurn,omitempty"`
	MessageID      string `json:"messageId,omitempty"`
	// The previous assistant message connects successive local turns, even
	// when two unrelated conversations contain identical prompts.
	PreviousMessageID string `json:"previousMessageId,omitempty"`
	// Optional label for reconnecting clients. Never used as model input.
	DisplayPrompt string `json:"displayPrompt,omitempty"`
	// Text-only prior messages for a phone joining the conversation. Never sent to the provider.
	DisplayHistory []SessionMessagePreview `json:"displayHistory,omitempty"`
	Skills         []TurnSkill             `json:"skills,omitempty"`
	TabID          string                  `json:"tabId,omitempty"`
	AgentSession   *AgentSessionRef        `json:"agentSession,omitempty"`
	Resume         *CodexResume            `json:"resume,omitempty"`
	History        []SessionMessagePreview `json:"history,omitempty"`
	Path           string                  `json:"path"`
	Branch         string                  `json:"branch"`
	Agent          string                  `json:"agent"`
	Model          string                  `json:"model"`
	Effort         string                  `json:"effort"`
	Fast           bool                    `json:"fast"`
	PermissionMode string                  `json:"permissionMode,omitempty"`
	AllowEdits     bool                    `json:"allowEdits,omitempty"`
	Plan           bool                    `json:"plan"`
	Prompt         string                  `json:"prompt"`
	Images         []TurnImage             `json:"images"`
}

type TurnUsage struct {
	Tokens int `json:"tokens"`
	Window int `json:"window"`
}

// A rejected write is the only outcome that confirms the prompt was not accepted.
// Keep it separate from stream failures, which may follow an accepted turn.
type TurnRejection struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Detail  string `json:"detail"`
}

func (r *TurnRejection) Error() string { return r.Message }

var errResourceInterrupt = errors.New("已从资源管理器停止本轮对话")
var errPiCommand = errors.New("Pi 扩展命令执行失败，请检查命令参数和扩展配置")

type TurnResult struct {
	RemoteFailure string                 `json:"remoteFailure,omitempty"`
	Proposal      *OrchestrationProposal `json:"proposal,omitempty"`
	Interrupted   bool                   `json:"interrupted,omitempty"`
	Usage         TurnUsage              `json:"usage"`
	Rejection     *TurnRejection         `json:"rejection,omitempty"`
}

// Thread identity travels separately from untrusted model output, including
// when the user interrupts the stream before the RPC can return a result.
type TurnUpdate struct {
	ChangeTurn       int                 `json:"changeTurn,omitempty"`
	Session          *AgentSessionRef    `json:"session,omitempty"`
	Models           *AgentSessionModels `json:"models,omitempty"`
	Approval         *TurnApproval       `json:"approval,omitempty"`
	ApprovalResolved string              `json:"approvalResolved,omitempty"`
	Delta            string              `json:"delta,omitempty"`
	Resume           *CodexResume        `json:"resume,omitempty"`
	Commands         *SlashCatalog       `json:"commands,omitempty"`
}

func (s *AppService) Chat(ctx context.Context, req TurnRequest, output *mygo.Channel[TurnUpdate]) (TurnResult, error) {
	return s.desktopChat(ctx, req, output.Send)
}

func StreamTurn(s *AppService, ctx context.Context, req TurnRequest, send func(TurnUpdate) error) (TurnResult, error) {
	ctx = context.WithValue(ctx, approvalSinkKey{}, approvalSink{s, send})
	usage, err := runTurn(s, ctx, req, func(text string) error {
		return send(TurnUpdate{Delta: text})
	}, func(thread CodexResume) error {
		return send(TurnUpdate{Resume: &thread})
	}, func(catalog SlashCatalog) error {
		return send(TurnUpdate{Commands: &catalog})
	})
	if errors.Is(err, errResourceInterrupt) {
		return TurnResult{Interrupted: true}, nil
	}
	var rejected *TurnRejection
	if errors.As(err, &rejected) {
		return TurnResult{Rejection: rejected}, nil
	}
	return TurnResult{Usage: usage}, err
}

func RunTurn(s *AppService, ctx context.Context, req TurnRequest, send func(string) error, onThread func(CodexResume) error) (TurnUsage, error) {
	return runTurn(s, ctx, req, send, onThread, nil)
}

func runTurn(s *AppService, ctx context.Context, req TurnRequest, send func(string) error, onThread func(CodexResume) error, onCommands func(SlashCatalog) error) (TurnUsage, error) {
	return runTargetTurn(s, ctx, req, send, onThread, onCommands, nil)
}

type reservedThreadKey struct{}

func runTargetTurn(s *AppService, ctx context.Context, req TurnRequest, send func(string) error, onThread func(CodexResume) error, onCommands func(SlashCatalog) error, target *automationTarget) (usage TurnUsage, err error) {
	if err := req.resolvePermissions(target != nil); err != nil {
		return usage, err
	}
	if worker, ok := ctx.Value(workerApprovalKey{}).(workerApprovalSink); ok && target != nil && !req.Plan {
		req.PermissionMode = worker.mode
	}
	model, err := s.Models.Lookup(req.Agent, req.Model, req.Effort)
	if err != nil {
		return usage, err
	}
	if req.Fast && !model.Fast && !sessionModelAgent(req.Agent) {
		return usage, errors.New("所选模型不支持快速模式")
	}
	if model.TextOnly && len(req.Images) > 0 {
		return usage, errors.New("当前模型不支持图片，请移除图片或切换模型")
	}
	if len(req.Prompt) > 2<<20 || len(req.Images) > 6 {
		return usage, errors.New("消息过长或图片过多，请分开发送")
	}
	if req.Effort == "default" {
		req.Effort = ""
		if req.Agent == "codex" {
			req.Effort = model.DefaultEffort
		}
	}
	if req.Plan {
		// Pi and Claude read the leading token before invoking a model. Pass
		// their fixed instructions separately so command arguments stay intact.
		if req.Agent == "codex" {
			req.Prompt = planInstruction + "\n" + req.Prompt
		}
	}
	p := s.Projects
	// Global messages are independent of both the active checkout and the
	// user's project list. The backend, never the renderer, creates this
	// one-turn registration. Keep all normal target and identity checks.
	if turn, ok := ctx.Value(executionTurnKey{}).(executionTurn); ok && req.Plan && turn.chatRoot != "" {
		p = &ProjectStore{Paths: []string{turn.chatRoot}}
	}
	releaseWorkspace, err := p.beginTurn(ctx, req, target)
	if err != nil {
		return usage, err
	}
	defer func() { releaseWorkspace(err == nil) }()
	branch, detached := CurrentBranch(ctx, req.Path)
	if branch != req.Branch {
		return usage, errors.New("分支已在外部切换，请刷新项目后再发送")
	}
	// Scratch storage is optional. A missing or read-only profile must not
	// prevent a conversation or pass the launching terminal's folder through.
	if target == nil && req.TabID != "" {
		if scratch, err := chatScratchRoot(p.File, req.Path, req.TabID, true); err == nil {
			ctx = context.WithValue(ctx, chatScratchKey{}, scratch.Name())
			scratch.Close()
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	if req.Agent == "codex" && req.Resume != nil && ctx.Value(reservedThreadKey{}) != req.Resume.ThreadID {
		release, err := s.orchestration.acquireThread(ctx, req.Resume.ThreadID)
		if err != nil {
			return usage, err
		}
		defer release()
	}
	if req.AgentSession != nil && acpAgent(req.Agent) {
		if err := req.AgentSession.validate(req.Agent, req.Path); err != nil {
			return usage, err
		}
		release, err := s.orchestration.acquireThread(ctx, "acp:"+req.Agent+":"+req.AgentSession.Profile+":"+req.AgentSession.ID)
		if err != nil {
			return usage, err
		}
		defer release()
	}
	ctx, finish := TrackTurn(s, ctx, req, cancel)
	defer finish()
	ctx, commitUsage := s.meter(ctx, req, target)
	defer commitUsage()
	ctx, closeMCP, mcpErr := s.withPluginMCP(ctx)
	if mcpErr != nil {
		return usage, mcpErr
	}
	defer closeMCP()
	if target == nil && ctx.Value(desktopChatKey{}) != nil && ctx.Value(remoteChangeKey{}) == nil {
		checkpoint := p.startChatCheckpoint(ctx, req, detached)
		if checkpoint != nil {
			defer checkpoint.finish()
		}
		if validChangeID(req.ConversationID) && req.ChangeTurn > 0 && validChangeID(req.MessageID) {
			capture := &chatChangeCapture{app: s, scope: ChatChangeScope{req.Path, req.ConversationID}, turn: req.ChangeTurn, message: req.MessageID, checkpoint: checkpoint}
			ctx = context.WithValue(ctx, remoteChangeKey{}, capture)
			if capture.reserveTurn(ctx) {
				defer func() {
					var rejection *TurnRejection
					if errors.As(err, &rejection) {
						capture.releaseRejectedTurn()
					}
				}()
			}
		} else if checkpoint != nil {
			ctx = context.WithValue(ctx, remoteChangeKey{}, checkpoint)
		}
	}
	usage.Window = model.ContextWindow
	wrote := false
	emit := func(delta string) error {
		if delta == "" {
			return nil
		}
		if !strings.HasPrefix(delta, ReasoningChunkPrefix) && !strings.HasPrefix(delta, ToolChunkPrefix) && !strings.HasPrefix(delta, CodexWarningPrefix) {
			wrote = true
		}
		return send(delta)
	}
	switch req.Agent {
	case "pi":
		err = PiTurn(ctx, req, emit, &usage)
	case "claude":
		err = ClaudeTurn(ctx, req, emit, &usage)
	case "opencode", "cursor", "antigravity":
		err = acpTurn(ctx, req, emit, &usage, onCommands, planInstruction)
	case "codex":
		err = codexServerTurn(ctx, req, model, emit, &usage, onThread)
	default:
		if acpAgent(req.Agent) {
			err = acpTurn(ctx, req, emit, &usage, onCommands, planInstruction)
		} else {
			return usage, errors.New("不支持的智能体")
		}
	}
	if ctx.Err() != nil {
		if t, ok := ctx.Value(TurnProcessKey{}).(*ActiveTurn); ok && t.Interrupted.Load() {
			return usage, errResourceInterrupt
		}
		return usage, errors.New("请求已取消或超时")
	}
	if req.Agent == "codex" {
		if err != nil {
			return usage, err
		}
		if !wrote {
			return usage, errors.New("Codex 已结束本轮，但未返回回复正文，请重试")
		}
	}
	if errors.Is(err, errPiCommand) || errors.Is(err, errPermissionUnavailable) || err != nil && acpAgent(req.Agent) {
		return usage, err
	}
	if err != nil || !wrote {
		return usage, errors.New("模型未能完成回复，请检查该命令行工具的登录状态、模型权限和网络后重试")
	}
	return usage, nil
}

const (
	planInstruction      = "只做分析并给出计划，不要修改文件。"
	ReasoningChunkPrefix = "\x1eREASONING:"
	ToolChunkPrefix      = "\x1eTOOL:"
)

type StreamedToolEvent struct {
	FilePath string            `json:"filePath,omitempty"`
	CallID   string            `json:"callId,omitempty"`
	Kind     string            `json:"kind"`
	Label    string            `json:"label"`
	Detail   string            `json:"detail,omitempty"`
	Output   string            `json:"output,omitempty"`
	State    string            `json:"state,omitempty"`
	Diff     *streamedToolDiff `json:"diff,omitempty"`
}

// Providers emit snapshots, not independent calls. Keep the metadata from the
// start when a later event contains only an ID and output. A terminal snapshot
// must not be reopened by a repeated start or a late partial update.
func updateToolCall(ctx context.Context, calls map[string]StreamedToolEvent, send func(string) error, event StreamedToolEvent, output *string) error {
	if event.CallID == "" {
		if event.Kind != "" && event.Label != "" {
			if output != nil {
				event.Output = *output
			}
			return emitToolEvent(send, event)
		}
		return nil
	}
	prior, exists := calls[event.CallID]
	if prior.State == "completed" || prior.State == "failed" {
		return nil
	}
	if event.Label == "" {
		event.Kind, event.Label = prior.Kind, prior.Label
	}
	if event.Label == "" {
		return nil
	}
	if event.FilePath == "" {
		event.FilePath = prior.FilePath
	}
	if event.Detail == "" {
		event.Detail = prior.Detail
	}
	event.Output = prior.Output
	if output != nil {
		event.Output = *output
	}
	if exists && event == prior {
		return nil
	}
	calls[event.CallID] = event
	if event.Kind == "edit" && event.State == "completed" && event.FilePath != "" {
		recordRemoteChange(ctx, event.CallID, event.FilePath, "modified", "")
	}
	return emitToolEvent(send, event)
}

func toolCallState(failed bool) string {
	if failed {
		return "failed"
	}
	return "completed"
}

type streamedToolDiff struct {
	Path       string   `json:"path"`
	ChangeKind string   `json:"changeKind"`
	Added      int      `json:"added"`
	Removed    int      `json:"removed"`
	Lines      []string `json:"lines,omitempty"`
}

func emitToolEvent(send func(string) error, ev StreamedToolEvent) error {
	raw, err := json.Marshal(ev)
	if err != nil {
		return nil
	}
	return send(ToolChunkPrefix + string(raw))
}

func classifyToolKind(name string) string {
	lower := strings.ToLower(name)
	switch {
	case strings.Contains(lower, "edit") || strings.Contains(lower, "write") || strings.Contains(lower, "patch"):
		return "edit"
	case strings.Contains(lower, "grep") || strings.Contains(lower, "find") || strings.Contains(lower, "glob") || strings.Contains(lower, "search"):
		return "search"
	case strings.Contains(lower, "bash") || strings.Contains(lower, "exec") || strings.Contains(lower, "run") || strings.Contains(lower, "cmd"):
		return "run"
	default:
		return "read"
	}
}

func toolDisplayLabel(name string) string {
	lower := strings.ToLower(strings.TrimSpace(name))
	switch lower {
	case "work_orchestration", "mcp__work_local__orchestration":
		return "编排命令"
	case "read", "view_file", "read_file":
		return "读取"
	case "grep", "ripgrep", "search":
		return "搜索"
	case "glob", "find", "find_files":
		return "查找"
	case "ls", "list_dir", "list_files":
		return "列出"
	case "edit", "multi_edit", "str_replace", "patch":
		return "编辑"
	case "write", "write_file", "create_file":
		return "写入"
	case "bash", "shell", "run", "exec", "command":
		return "运行"
	case "websearch", "web_search":
		return "联网搜索"
	case "webfetch", "web_fetch":
		return "抓取网页"
	default:
		if name != "" {
			return name
		}
		return "工具"
	}
}

func toolEditPath(args map[string]any, root string) string {
	for _, key := range []string{"file_path", "path", "target_file"} {
		if path, ok := args[key].(string); ok && path != "" {
			return strings.TrimPrefix(path, root+"/")
		}
	}
	return ""
}

func extractToolDetail(args map[string]any, workspacePath string) string {
	if len(args) == 0 {
		return ""
	}
	keys := []string{"file_path", "path", "pattern", "command", "query", "glob", "url", "target_file", "directory"}
	for _, k := range keys {
		if v, ok := args[k].(string); ok {
			trimmed := strings.TrimSpace(v)
			if trimmed == "" {
				continue
			}
			if workspacePath != "" && strings.HasPrefix(trimmed, workspacePath+"/") {
				trimmed = strings.TrimPrefix(trimmed, workspacePath+"/")
			}
			if len(trimmed) > 120 {
				trimmed = trimmed[:117] + "..."
			}
			return trimmed
		}
	}
	return ""
}

// Never put user content (including history or attachments) in process arguments.
func withChatInstructions(args []string, req TurnRequest) []string {
	text := "请默认使用简体中文回复。"
	if req.Plan {
		text += "\n" + planInstruction
	}
	return append(args, "--append-system-prompt", text)
}

func PiTurn(ctx context.Context, req TurnRequest, send func(string) error, usage *TurnUsage) error {
	tools := "read,grep,find,ls"
	if !req.Plan && req.PermissionMode == permissionFull {
		tools += ",edit,write,bash"
	} else if !req.Plan && req.AllowEdits {
		tools += ",edit,write"
	}
	args := withChatInstructions(workerArgs(ctx, "pi", piArgs(true)), req)
	args = append(args, "--tools", tools)
	if dir, ok := ctx.Value(isolatedReview{}).(string); ok {
		req.Path = dir
		args = append(withChatInstructions(piArgs(false), req), "--no-tools")
	}
	cmd := agentCommand(ctx, "pi", req.Path, args...)
	if p := turnCLI(ctx); p.binary != "" {
		clean, err := p.pi(cmd)
		if err != nil {
			return err
		}
		defer clean()
	}
	if clean, err := turnPluginMCP(ctx).pi(cmd); err != nil {
		return err
	} else {
		defer clean()
	}
	provider, id, _ := strings.Cut(req.Model, "/")
	prompt := Frame{"type": "prompt", "message": req.Prompt}
	if len(req.Images) > 0 {
		var images []Frame
		for _, img := range req.Images {
			images = append(images, Frame{"type": "image", "mimeType": img.Mime, "data": img.Data})
		}
		prompt["images"] = images
	}
	var streamed, streamedReasoning, submitted, running, commandFailed bool
	var feedback []string
	submit := func(enc *json.Encoder) error {
		if submitted {
			return nil
		}
		submitted = true
		return enc.Encode(prompt)
	}
	calls := make(map[string]StreamedToolEvent)
	return frames(ctx, cmd, func(enc *json.Encoder) error {
		// Set the exact provider and model, not a fuzzy CLI name match.
		return enc.Encode(Frame{"type": "set_model", "provider": provider, "modelId": id})
	}, func(line []byte, enc *json.Encoder) (bool, error) {
		var e struct {
			Type, Command, ToolName, ToolCallID string
			ID                                  any
			Success, IsError                    bool
			Args                                map[string]any
			Result, PartialResult               *struct {
				Content any
				Details json.RawMessage
			}
			AssistantMessageEvent     struct{ Type, Delta string }
			Message                   json.RawMessage
			Method, NotifyType, Event string
			Data                      struct{ Disposition string }
		}
		if json.Unmarshal(line, &e) != nil {
			return false, nil
		}
		switch e.Type {
		case "extension_error":
			if submitted && e.Event == "command" {
				return true, errPiCommand
			}
		case "extension_ui_request":
			switch e.Method {
			case "notify":
				if submitted && e.NotifyType == "error" {
					commandFailed = true
				}
				var text string
				if submitted && json.Unmarshal(e.Message, &text) == nil && text != "" && len(feedback) < 32 {
					feedback = append(feedback, boundedToolText(text))
				}
			case "confirm", "input", "select", "editor":
				return false, cancelPiDialog(enc, e.ID)
			}
		case "agent_start":
			running = true
		case "response":
			if !e.Success {
				return false, errors.New("Pi 请求失败")
			}
			switch e.Command {
			case "set_model":
				if req.Effort != "" {
					return false, enc.Encode(Frame{"type": "set_thinking_level", "level": req.Effort})
				}
				return false, submit(enc)
			case "set_thinking_level":
				return false, submit(enc)
			case "prompt":
				// An extension can handle the prompt without starting an agent.
				// Only that explicit disposition completes a command-only turn.
				if submitted && !running && e.Data.Disposition == "handled" {
					if commandFailed {
						return true, errPiCommand
					}
					if len(feedback) == 0 {
						return true, send("Pi 已处理此命令。")
					}
					return true, send(strings.Join(feedback, "\n\n"))
				}
			}
		case "tool_execution_start", "tool_execution_update", "tool_execution_end":
			event := StreamedToolEvent{CallID: e.ToolCallID, State: "running"}
			if e.ToolName != "" {
				event.Kind = classifyToolKind(e.ToolName)
				event.Label = toolDisplayLabel(e.ToolName)
			}
			event.Detail = extractToolDetail(e.Args, req.Path)
			if event.Kind == "edit" {
				event.FilePath = toolEditPath(e.Args, req.Path)
			}
			if e.ToolCallID == "" && e.Type != "tool_execution_start" {
				return false, nil
			}
			result := e.PartialResult
			if e.Type == "tool_execution_end" {
				event.State = toolCallState(e.IsError)
				result = e.Result
			}
			var output *string
			if result != nil {
				text := boundedToolText(extractFullTextContent(result.Content))
				output = &text
			}
			err := updateToolCall(ctx, calls, send, event, output)
			if call := calls[e.ToolCallID]; err == nil && result != nil && event.State == "completed" && call.Kind == "edit" && call.State == "completed" {
				var details struct{ Diff string }
				if json.Unmarshal(result.Details, &details) == nil && details.Diff != "" {
					recordRemoteChange(ctx, e.ToolCallID, call.FilePath, "modified", details.Diff)
				}
			}
			return false, err
		case "message_update":
			if e.AssistantMessageEvent.Type == "thinking_delta" && e.AssistantMessageEvent.Delta != "" {
				streamedReasoning = true
				return false, send(ReasoningChunkPrefix + e.AssistantMessageEvent.Delta)
			}
			if e.AssistantMessageEvent.Type == "text_delta" {
				streamed = true
				return false, send(e.AssistantMessageEvent.Delta)
			}
		case "message_end":
			var message struct {
				Role, StopReason  string
				Model, ResponseID string
				Display           bool
				Usage             struct {
					TotalTokens                          int
					Input, Output, CacheRead, CacheWrite *int
				}
				Content json.RawMessage
			}
			if json.Unmarshal(e.Message, &message) != nil {
				return false, nil
			}
			if submitted && message.Role == "custom" && message.Display && len(feedback) < 32 {
				var content any
				if json.Unmarshal(message.Content, &content) == nil {
					if text := extractFullTextContent(content); text != "" {
						feedback = append(feedback, boundedToolText(text))
					}
				}
			}
			if message.Role != "assistant" {
				return false, nil
			}
			if message.StopReason == "error" || message.StopReason == "aborted" {
				return false, errors.New("Pi 回复失败")
			}
			usage.Tokens = message.Usage.TotalTokens
			u := message.Usage
			var cached *int
			if u.CacheRead != nil && u.CacheWrite != nil {
				v := *u.CacheRead + *u.CacheWrite
				cached = &v
			}
			captureUsage(ctx, req.Model, u.TotalTokens, u.Input, u.Output, cached, true)
			r := newUsageReceipt(req.Agent, usageParseState{Model: message.Model}, time.Now().UnixMilli())
			r.Total = int64(u.TotalTokens)
			if r.Total <= 0 {
				r.Total = -1
			}
			r.Input = usagePointer(u.Input)
			r.Output = usagePointer(u.Output)
			r.CacheRead = usagePointer(u.CacheRead)
			r.CacheWrite = usagePointer(u.CacheWrite)
			request := ""
			if message.ResponseID != "" {
				request = "response:" + message.ResponseID
			}
			captureUsageReceipt(ctx, r, request, true)
			var parts []struct{ Type, Text, Thinking string }
			_ = json.Unmarshal(message.Content, &parts)
			if message.StopReason == "stop" {
				var final []string
				for _, part := range parts {
					if part.Type == "text" {
						final = append(final, part.Text)
					}
				}
				captureFinal(ctx, strings.Join(final, "\n"))
			}
			if !streamedReasoning {
				for _, part := range parts {
					if part.Type == "thinking" && part.Thinking != "" {
						if err := send(ReasoningChunkPrefix + part.Thinking); err != nil {
							return false, err
						}
					}
				}
			}
			if !streamed {
				for _, part := range parts {
					if part.Type == "text" {
						if err := send(part.Text); err != nil {
							return false, err
						}
					}
				}
			}
			streamed = false
			streamedReasoning = false
		case "agent_end":
			return true, nil
		}
		return false, nil
	})
}

func ClaudeTurn(ctx context.Context, req TurnRequest, send func(string) error, usage *TurnUsage) error {
	if req.Plan {
		req.PermissionMode, req.AllowEdits = "", false
	}
	settings, _ := json.Marshal(Frame{"disableAllHooks": true, "fastMode": req.Fast})
	args := append(withChatInstructions(workerArgs(ctx, "claude", claudeArgs(true)), req), "--include-partial-messages", "--settings", string(settings))
	dir, isolated := ctx.Value(isolatedReview{}).(string)
	if isolated {
		req.Path = dir
		args = append(withChatInstructions(claudeArgs(false), req), "--include-partial-messages", "--settings", string(settings))
	}
	mode := claudePermissionMode(req.PermissionMode)
	switch {
	case req.PermissionMode == "":
		tools, restricted := "Read,Grep,Glob", "dontAsk"
		if turn, ok := ctx.Value(executionTurnKey{}).(executionTurn); ok && turn.web && !req.Plan {
			tools += ",WebSearch,WebFetch"
		}
		if isolated {
			tools = ""
		}
		if req.AllowEdits {
			tools += ",Edit,Write"
			restricted = "acceptEdits"
		}
		args = append(args, "--tools", tools, "--permission-mode", restricted)
	case mode == "":
		return errPermissionUnavailable
	case req.PermissionMode == permissionFull:
		args = append(args, "--dangerously-skip-permissions")
	default:
		args = append(args, "--permission-mode", mode, "--permission-prompt-tool", "stdio")
	}
	if req.Model != "default" {
		args = append(args, "--model", req.Model)
	}
	if req.Effort != "" {
		args = append(args, "--effort", req.Effort)
	}
	cmd := agentCommand(ctx, "claude", req.Path, args...)
	turnCLI(ctx).claude(cmd)
	turnPluginMCP(ctx).claude(cmd)
	parts := make([]Frame, 0, len(req.Images)+1)
	for _, img := range req.Images {
		parts = append(parts, Frame{"type": "image", "source": Frame{"type": "base64", "media_type": img.Mime, "data": img.Data}})
	}
	// Claude expands slash commands only from the final text block.
	parts = append(parts, Frame{"type": "text", "text": req.Prompt})
	start := func(enc *json.Encoder) error {
		return enc.Encode(Frame{"type": "user", "message": Frame{"role": "user", "content": parts}})
	}
	// Interactive Claude must keep stdin open for control_response frames.
	if req.PermissionMode == "" {
		var input bytes.Buffer
		if err := start(json.NewEncoder(&input)); err != nil {
			return err
		}
		cmd.Stdin = &input
		start = nil
	}
	streamed := false
	type claudeBlockKey struct {
		parent string
		index  int
	}
	type pendingClaudeTool struct {
		id, name  string
		input     map[string]any
		inputJSON strings.Builder
	}
	pendingTools := map[claudeBlockKey]*pendingClaudeTool{}
	calls := make(map[string]StreamedToolEvent)
	startTool := func(id, name string, args map[string]any) error {
		var file string
		if classifyToolKind(name) == "edit" {
			file = toolEditPath(args, req.Path)
		}
		return updateToolCall(ctx, calls, send, StreamedToolEvent{
			CallID:   id,
			FilePath: file,
			Kind:     classifyToolKind(name),
			Label:    toolDisplayLabel(name),
			Detail:   extractToolDetail(args, req.Path),
			State:    "running",
		}, nil)
	}
	finishBlock := func(key claudeBlockKey, pt *pendingClaudeTool) error {
		delete(pendingTools, key)
		args := pt.input
		if pt.inputJSON.Len() > 0 {
			var decoded map[string]any
			if json.Unmarshal([]byte(pt.inputJSON.String()), &decoded) == nil {
				args = decoded
			}
		}
		return startTool(pt.id, pt.name, args)
	}
	return frames(ctx, cmd, start, func(line []byte, enc *json.Encoder) (bool, error) {
		var e struct {
			Type, Result, Subtype, PermissionMode string
			SessionID                             string          `json:"session_id"`
			IsError                               bool            `json:"is_error"`
			ToolUseResult                         json.RawMessage `json:"tool_use_result"`
			ParentToolUseID                       string          `json:"parent_tool_use_id"`
			Message                               struct {
				Content json.RawMessage
			}
			Event struct {
				Type         string
				Index        int
				ContentBlock struct {
					ID, Type, Name string
					Input          map[string]any
				} `json:"content_block"`
				Delta struct {
					Type        string
					Text        string
					Thinking    string
					PartialJSON string `json:"partial_json"`
				}
			}
			ModelUsage map[string]struct {
				ContextWindow                                                             int
				InputTokens, OutputTokens, CacheReadInputTokens, CacheCreationInputTokens *int
			}
		}
		if json.Unmarshal(line, &e) != nil {
			return false, nil
		}
		if e.Type == "system" && e.Subtype == "init" && e.ParentToolUseID == "" {
			rememberChatSource(ctx, "claude", e.SessionID)
		}
		if mode != "" && e.Type == "system" && (e.Subtype == "init" || e.Subtype == "status") && e.ParentToolUseID == "" && e.PermissionMode != "" && e.PermissionMode != mode && !(mode == "default" && e.PermissionMode == "manual") {
			return false, errPermissionUnavailable
		}
		if e.Type == "control_request" && enc != nil {
			return false, answerClaudePermission(ctx, enc, req.PermissionMode, line)
		}
		if e.Type == "stream_event" {
			key := claudeBlockKey{e.ParentToolUseID, e.Event.Index}
			switch e.Event.Type {
			case "content_block_start":
				block := e.Event.ContentBlock
				if block.Type == "tool_use" && block.Name != "" {
					pendingTools[key] = &pendingClaudeTool{id: block.ID, name: block.Name, input: block.Input}
					if len(block.Input) > 0 && block.ID != "" {
						return false, startTool(block.ID, block.Name, block.Input)
					}
				}
			case "content_block_stop":
				if pt := pendingTools[key]; pt != nil {
					return false, finishBlock(key, pt)
				}
			}
			if e.Event.Delta.Type == "input_json_delta" && e.Event.Delta.PartialJSON != "" {
				if pt := pendingTools[key]; pt != nil && pt.inputJSON.Len()+len(e.Event.Delta.PartialJSON) <= 64<<10 {
					pt.inputJSON.WriteString(e.Event.Delta.PartialJSON)
				}
			}
			if e.Event.Delta.Type == "thinking_delta" && e.Event.Delta.Thinking != "" {
				return false, send(ReasoningChunkPrefix + e.Event.Delta.Thinking)
			}
			if e.Event.Delta.Type == "text_delta" {
				streamed = true
				return false, send(e.Event.Delta.Text)
			}
		}
		if e.Type == "assistant" {
			var row map[string]any
			if json.Unmarshal(line, &row) == nil {
				captureUsageFrame(ctx, row)
			}
		}
		if e.Type == "assistant" || e.Type == "user" {
			var parts []struct {
				Type, ID, Name string
				Input          map[string]any
				ToolUseID      string `json:"tool_use_id"`
				IsError        bool   `json:"is_error"`
				Content        any
			}
			if json.Unmarshal(e.Message.Content, &parts) != nil {
				return false, nil
			}
			for _, part := range parts {
				switch {
				case e.Type == "assistant" && part.Type == "tool_use" && part.ID != "" && part.Name != "":
					// The full assistant frame can supply calls absent from partial frames.
					if err := startTool(part.ID, part.Name, part.Input); err != nil {
						return false, err
					}
				case e.Type == "user" && part.Type == "tool_result" && part.ToolUseID != "":
					text := boundedToolText(extractFullTextContent(part.Content))
					if err := updateToolCall(ctx, calls, send, StreamedToolEvent{
						CallID: part.ToolUseID,
						State:  toolCallState(part.IsError),
					}, &text); err != nil {
						return false, err
					}
					if !part.IsError && len(parts) == 1 {
						recordClaudePatch(ctx, calls[part.ToolUseID], e.ToolUseResult)
					}
				}
			}
			return false, nil
		}
		if e.Type != "result" {
			return false, nil
		}
		// Flush blocks missing a stop without mistaking the turn result for a tool result.
		for key, pt := range pendingTools {
			if err := finishBlock(key, pt); err != nil {
				return false, err
			}
		}
		for name, stats := range e.ModelUsage {
			var cached *int
			if stats.CacheReadInputTokens != nil && stats.CacheCreationInputTokens != nil {
				v := *stats.CacheReadInputTokens + *stats.CacheCreationInputTokens
				cached = &v
			}
			captureUsage(ctx, name, 0, stats.InputTokens, stats.OutputTokens, cached, false)
			if name == req.Model || len(e.ModelUsage) == 1 {
				usage.Window = stats.ContextWindow
				usage.Tokens = 0
				for _, n := range []*int{stats.InputTokens, stats.OutputTokens, stats.CacheReadInputTokens, stats.CacheCreationInputTokens} {
					if n != nil {
						usage.Tokens += *n
					}
				}
			}
		}
		if e.IsError || e.Subtype != "success" {
			return false, errors.New("Claude 回复失败")
		}
		captureFinal(ctx, e.Result)
		if !streamed {
			return true, send(e.Result)
		}
		return true, nil
	})
}

func CodexTurn(ctx context.Context, req TurnRequest, model Model, send func(string) error) error {
	args := []string{"exec", "--json", "--skip-git-repo-check", "--sandbox", "read-only", "--model", req.Model}
	if isExecutionTurn(ctx) {
		args = append(args, "--ephemeral")
	}
	if req.Fast && model.FastTier != "" {
		args = append(args, "-c", `service_tier="`+strings.ReplaceAll(model.FastTier, `"`, ``)+`"`)
	}
	if req.Effort != "" {
		args = append(args, "-c", `model_reasoning_effort="`+req.Effort+`"`)
	}
	cmd := agentCommand(ctx, "codex", req.Path, append(args, "-")...)
	cmd.Stdin = strings.NewReader(req.Prompt)
	calls := make(map[string]StreamedToolEvent)
	return frames(ctx, cmd, nil, func(line []byte, _ *json.Encoder) (bool, error) {
		var e struct {
			Type string
			Item struct {
				ID, Type, Text, Command, Status, Query string
				Output                                 *string `json:"aggregated_output"`
				ExitCode                               *int    `json:"exit_code"`
				Changes                                []struct {
					Path string `json:"path"`
					Diff string
					Kind string `json:"kind"`
				} `json:"changes"`
			}
		}
		if json.Unmarshal(line, &e) != nil {
			return false, nil
		}
		if e.Item.Type == "web_search" && (e.Type == "item.started" || e.Type == "item.completed") {
			event := StreamedToolEvent{CallID: e.Item.ID, Kind: "search", Label: "联网搜索", Detail: workerText(e.Item.Query, 256), State: "running"}
			if e.Type == "item.completed" {
				event.State = toolCallState(e.Item.Status != "" && e.Item.Status != "completed")
			}
			return false, updateToolCall(ctx, calls, send, event, nil)
		}
		if e.Item.Type == "command_execution" {
			switch e.Type {
			case "item.started", "item.updated", "item.completed":
				event := StreamedToolEvent{CallID: e.Item.ID, Detail: e.Item.Command, State: "running"}
				if e.Item.Command != "" {
					event.Kind, event.Label = "run", "执行命令"
				}
				if e.Type == "item.completed" {
					failed := e.Item.Status == "failed" || (e.Item.ExitCode != nil && *e.Item.ExitCode != 0)
					event.State = toolCallState(failed)
				} else if e.Item.ID == "" {
					return false, nil
				}
				if e.Item.Output != nil {
					text := boundedToolText(*e.Item.Output)
					e.Item.Output = &text
				}
				return false, updateToolCall(ctx, calls, send, event, e.Item.Output)
			}
		}
		switch e.Type {
		case "item.completed":
			if e.Item.Type == "reasoning" && e.Item.Text != "" {
				return false, send(ReasoningChunkPrefix + e.Item.Text)
			}
			if e.Item.Type == "file_change" && successfulFileChange(e.Item.Status) {
				for _, ch := range e.Item.Changes {
					if ch.Path == "" {
						continue
					}
					kind := "modified"
					if ch.Kind == "add" || ch.Kind == "added" {
						kind = "added"
					} else if ch.Kind == "delete" || ch.Kind == "deleted" {
						kind = "deleted"
					}
					recordCodexChange(ctx, e.Item.ID, ch.Path, kind, ch.Diff)
					if err := emitToolEvent(send, StreamedToolEvent{
						Kind:   "edit",
						Label:  "编辑文件",
						Detail: ch.Path,
						Diff: &streamedToolDiff{
							Path:       ch.Path,
							ChangeKind: kind,
						},
					}); err != nil {
						return false, err
					}
				}
			}
			if e.Item.Type == "agent_message" {
				return false, send(e.Item.Text)
			}
		case "turn.failed":
			return false, errors.New("Codex 回复失败")
		case "turn.completed":
			return true, nil
		}
		return false, nil
	})
}
