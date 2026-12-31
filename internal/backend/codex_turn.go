package backend

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const CodexWarningPrefix = "\x1eCODEX_WARNING:"

type CodexResume struct {
	ThreadID string `json:"threadId"`
	FilePath string `json:"filePath"`
}

// A Vault row is a hint. Match the selected log's own session header to the
// active directory before asking the CLI to open an existing writer.
func (r CodexResume) validate(cwd string) (string, error) {
	if !uuidLikePattern.MatchString(r.ThreadID) {
		return "", errSessionFileUnavailable
	}
	f, path, err := openLocalSessionFile(r.FilePath, "codex")
	if err != nil {
		return "", err
	}
	defer f.Close()
	var header struct {
		Type    string
		Payload struct{ ID, Cwd string }
	}
	if json.NewDecoder(io.LimitReader(f, 4<<20)).Decode(&header) != nil || header.Type != "session_meta" ||
		header.Payload.ID != r.ThreadID || header.Payload.Cwd != cwd {
		return "", errors.New("Codex 会话或工作区已变更，请刷新历史后重试")
	}
	return path, nil
}

var writerConflict = regexp.MustCompile(`(?i)\bthread\s+(\S+)\s+already has (an active|a live local) writer\b`)
var tierWarning = regexp.MustCompile("Configured service tier `(priority|fast|flex|default)` is not advertised as supported for model `([a-zA-Z0-9._-]{1,96})` and will be omitted from requests\\.")

const WriterMessage = "另一个 Codex 窗口、终端或聊天正在使用此会话。请先在那里关闭该会话，然后重试。"

func (f CodexFailure) WriterRejection(threadID string) *TurnRejection {
	match := writerConflict.FindStringSubmatch(f.Message)
	if match == nil || (threadID != "" && match[1] != threadID) {
		return nil
	}
	kind := strings.ToLower(match[2])
	if (kind == "an active" && f.Code != -32600) || (kind == "a live local" && f.Code != -32603) {
		return nil
	}
	// Only the UUID and fixed diagnostic may cross the bridge.
	label := "thread"
	if uuidLikePattern.MatchString(match[1]) {
		label += " " + match[1]
	}
	return &TurnRejection{Code: "codex_active_writer", Message: WriterMessage, Detail: label + " already has " + kind + " writer"}
}

func CodexTierWarning(raw, model string) string {
	if match := tierWarning.FindStringSubmatch(raw); match != nil && match[2] == model {
		return match[0]
	}
	warning := strings.ToLower(raw)
	if strings.Contains(warning, "service tier") && strings.Contains(warning, "omitted") {
		return "当前模型不支持配置的服务层级，Codex 已忽略该设置并继续请求。"
	}
	return ""
}

// Never expose raw RPC frames, stderr, prompts or environment values to the WebView.
type CodexFailure struct {
	Code           int
	Message        string
	CodexErrorInfo json.RawMessage
}

func (f CodexFailure) describe(stage string) error {
	info := strings.ToLower(string(f.CodexErrorInfo) + " " + f.Message)
	has := func(s string) bool { return strings.Contains(info, s) }
	switch {
	case writerConflict.MatchString(f.Message):
		return errors.New(WriterMessage)
	case has("unauthorized"), has("not logged in"), has("401 unauthorized"), has("authentication required"):
		return errors.New("Codex 登录已失效，请重新登录后重试")
	case has("usagelimit"), has("usage limit"), has("spendlimit"), has("budgetexceeded"):
		return errors.New("Codex 可用额度已用完，请检查用量或稍后重试")
	case has("ratelimit"), has("rate limit"), has("serveroverloaded"):
		return errors.New("Codex 当前请求过多，请稍后重试")
	case has("contextwindow"), has("context window"):
		return errors.New("对话超出 Codex 上下文长度，请缩短消息或新建对话")
	case has("reasoning_effort"), has("reasoning effort"):
		return errors.New("Codex 拒绝了当前推理强度，请刷新模型列表后重新选择")
	case has("modelnotfound"), has("model is not supported"), has("model not found"), has("does not support this model"):
		return errors.New("当前 Codex 账号无法使用所选模型，请刷新模型列表后重新选择")
	case has("sandboxerror"):
		return errors.New("Codex 无法在当前沙箱中完成请求")
	case has("connectionfailed"), has("connection failed"), has("stream disconnected"), has("streamdisconnected"), has("timed out"):
		return errors.New("Codex 与服务端的连接中断，请检查网络后重试")
	case f.Code != 0:
		return fmt.Errorf("Codex %s失败（错误码 %d）", stage, f.Code)
	default:
		return fmt.Errorf("Codex %s失败，请重试", stage)
	}
}

type codexItem struct {
	ID, Type, Text, Command, Status, Phase string
	Query, Tool                            string
	Arguments                              json.RawMessage
	Summary                                []string
	AggregatedOutput                       *string
	ExitCode                               *int
	Changes                                []codexFileChange
}

type codexEvent struct {
	ThreadID, TurnID, ItemID, Delta, Message, Summary string
	Changes                                           []codexFileChange
	Error                                             *CodexFailure
	WillRetry                                         bool
	Turn                                              struct {
		ID, Status string
		Error      *CodexFailure
	}
	Item       codexItem
	TokenUsage struct {
		ModelContextWindow int
		Total              struct{ TotalTokens int }
		Last               struct {
			TotalTokens                                  int
			InputTokens, OutputTokens, CachedInputTokens *int
		}
	}
}

// The CLI allocates a path at thread/start but doesn't create the file until
// the first turn. Validate the journal itself before publishing a resume handle.
func NewCodexThread(id, path, cwd, workspace string, ephemeral bool) (*CodexResume, error) {
	home, err := os.UserHomeDir()
	if err == nil && !ephemeral && uuidLikePattern.MatchString(id) && cwd == workspace && filepath.Ext(path) == ".jsonl" {
		profile := codexHome(home)
		root := filepath.Join(profile, "sessions")
		rel, err := filepath.Rel(root, path)
		if err != nil || !filepath.IsLocal(rel) {
			// The CLI can resolve a profile alias (e.g. /tmp on macOS) before
			// returning the path. Its sessions directory may not yet exist.
			// Keep the configured root for openLocalSessionFile's later checks.
			if real, e := filepath.EvalSymlinks(profile); e == nil {
				rel, err = filepath.Rel(filepath.Join(real, "sessions"), path)
			}
		}
		if err == nil && filepath.IsLocal(rel) {
			return &CodexResume{ThreadID: id, FilePath: filepath.Join(root, rel)}, nil
		}
	}
	return nil, errors.New("Codex 未返回当前工作区的持久会话，请检查 Codex CLI 和会话目录。消息未发送")
}

// A fork, provider switch or previously unsaved tab can have local context.
// Import it once as role-separated history, never as developer instructions or
// a concatenated first prompt. Resuming a real thread must never replay it.
func CodexHistory(req TurnRequest) ([]Frame, error) {
	if len(req.History) > 24 || (req.Resume != nil && len(req.History) != 0) {
		return nil, errors.New("Codex 会话上下文无效，请重新打开对话")
	}
	var items []Frame
	size := 0
	for _, row := range req.History {
		size += len(row.Text)
		kind := "input_text"
		if row.Role == "assistant" {
			kind = "output_text"
		} else if row.Role != "user" {
			return nil, errors.New("Codex 历史消息类型无效")
		}
		if size > 192000 {
			return nil, errors.New("Codex 历史消息过长")
		}
		if strings.TrimSpace(row.Text) != "" {
			items = append(items, Frame{"type": "message", "role": row.Role, "content": []Frame{{"type": kind, "text": row.Text}}})
		}
	}
	return items, nil
}

const maxTurnImageBytes = 8 << 20

func CodexTurnInput(req TurnRequest, model Model) ([]Frame, error) {
	if len(req.Skills) > 16 {
		return nil, errors.New("每条消息最多引用 16 个技能")
	}
	if len(req.Images) > 0 && model.TextOnly {
		return nil, errors.New("所选 Codex 模型仅支持文本，请选择支持图片的模型")
	}
	input := []Frame{{"type": "text", "text": req.Prompt}}
	for _, img := range req.Images {
		if !isTranscriptRasterMIME(img.Mime) || len(img.Data) > base64.StdEncoding.EncodedLen(maxTurnImageBytes) || strings.ContainsAny(img.Data, "\r\n") {
			return nil, errors.New("请使用不超过 8 MB 的 PNG、JPEG、GIF 或 WebP 图片")
		}
		data, err := base64.StdEncoding.Strict().DecodeString(img.Data)
		if err != nil || len(data) > maxTurnImageBytes || !validTranscriptImage(data, img.Mime) {
			return nil, errors.New("图片内容无效或尺寸过大，请重新选择图片")
		}
		input = append(input, Frame{"type": "image", "url": "data:" + img.Mime + ";base64," + img.Data})
	}
	return input, nil
}

// A tab owns one saved thread. Opening a preview never acquires a writer.
func codexServerTurn(ctx context.Context, req TurnRequest, model Model, send func(string) error, usage *TurnUsage, onThread func(CodexResume) error) error {
	input, err := CodexTurnInput(req, model)
	if err != nil {
		return err
	}
	history, err := CodexHistory(req)
	if err != nil {
		return err
	}
	var resumePath string
	if req.Resume != nil {
		path, err := req.Resume.validate(req.Path)
		if err != nil {
			return err
		}
		resumePath = path
	}
	cmd := agentCommand(ctx, "codex", req.Path, "app-server")
	turnCLI(ctx).codex(cmd)
	turnPluginMCP(ctx).codex(cmd)
	var threadID, turnID string
	stage := "启动"
	var failure *CodexFailure
	var legacy, warned, started bool
	var pending *CodexResume
	publish := func() error {
		if pending == nil || !started {
			return nil
		}
		if _, err := pending.validate(req.Path); err != nil {
			return nil // Retry on the next lifecycle event, or after stdio flush.
		}
		thread := *pending
		rememberChatSource(ctx, "codex", thread.ThreadID)
		pending = nil
		if onThread != nil {
			return onThread(thread)
		}
		return nil
	}
	calls := map[string]StreamedToolEvent{}
	edits := map[string]string{}
	messages := map[string]int{}
	waiting := "1"
	err = readFrames(ctx, cmd, func(enc *json.Encoder) error {
		return enc.Encode(Frame{"id": 1, "method": "initialize", "params": Frame{"clientInfo": Frame{"name": appSlug, "version": appVersion()}}})
	}, func(line []byte, enc *json.Encoder) (bool, error) {
		var rpc struct {
			ID     json.RawMessage
			Method string
			Result struct {
				codexSkillReport
				codexPermissionReport
				Thread struct {
					ID, Path, Cwd string
					Ephemeral     bool
				}
				Turn struct{ ID string }
			}
			Error  *CodexFailure
			Params json.RawMessage
		}
		if json.Unmarshal(line, &rpc) != nil {
			return false, nil
		}
		if len(rpc.ID) > 0 && rpc.Method != "" {
			return false, enc.Encode(codexPermissionReply(ctx, rpc.ID, rpc.Method, rpc.Params, req.PermissionMode, threadID, turnID, edits))
		}
		if rpc.Method == "" {
			if waiting == "" || string(rpc.ID) != waiting {
				return false, nil
			}
			if rpc.Error != nil && waiting != "5" {
				if !started && (waiting == "2" || waiting == "3") {
					expected := threadID
					if req.Resume != nil {
						expected = req.Resume.ThreadID
					}
					if rejected := rpc.Error.WriterRejection(expected); rejected != nil && expected != "" {
						return false, rejected
					}
				}
				if req.Resume == nil && waiting == "2" && rpc.Error.Code == -32601 {
					legacy = true
					return true, nil
				}
				return false, rpc.Error.describe(stage)
			}
			switch waiting {
			case "1":
				if err := enc.Encode(Frame{"method": "initialized"}); err != nil {
					return false, err
				}
				if len(req.Skills) > 0 {
					waiting = "5"
					return false, requestCodexSkills(enc, req.Path)
				}
				fallthrough
			case "5":
				// Revalidate references in this same server, before opening a thread. Older
				// servers still receive the typed text, never arbitrary WebView paths.
				if waiting == "5" && rpc.Error == nil {
					home, _ := os.UserHomeDir()
					loaded, _ := rpc.Result.codexSkillReport.rows(req.Path, home)
					input = append(input, selectedCodexSkills(req, loaded)...)
				}
				stage, waiting = "创建会话", "2"
				params := codexThreadPermissions(req)
				if req.Resume != nil {
					stage = "恢复会话"
					params["threadId"], params["excludeTurns"] = req.Resume.ThreadID, true
					return false, enc.Encode(Frame{"id": 2, "method": "thread/resume", "params": params})
				}
				params["model"], params["ephemeral"], params["threadSource"] = req.Model, isExecutionTurn(ctx), "user"
				params["developerInstructions"] = "请默认使用简体中文回复。"
				return false, enc.Encode(Frame{"id": 2, "method": "thread/start", "params": params})
			case "2":
				if !rpc.Result.codexPermissionReport.matches(req) {
					return false, errPermissionUnavailable
				}
				threadID = rpc.Result.Thread.ID
				if threadID == "" {
					return false, errors.New("Codex 未返回会话标识，请更新本机 Codex CLI")
				}
				if req.Resume != nil {
					path, err := filepath.EvalSymlinks(rpc.Result.Thread.Path)
					if err != nil || path != resumePath || threadID != req.Resume.ThreadID || rpc.Result.Thread.Cwd != req.Path || rpc.Result.Thread.Ephemeral {
						return false, errors.New("Codex 返回的会话与所选记录不符，消息未发送")
					}
					rememberChatSource(ctx, "codex", threadID)
				} else if isExecutionTurn(ctx) {
					if !rpc.Result.Thread.Ephemeral || rpc.Result.Thread.Cwd != req.Path {
						return false, errors.New("Codex 未提供当前工作区的临时会话，请检查本机 CLI")
					}
				} else {
					t := rpc.Result.Thread
					native, err := NewCodexThread(t.ID, t.Path, t.Cwd, req.Path, t.Ephemeral)
					if err != nil {
						return false, err
					}
					pending = native
					if len(history) > 0 {
						stage, waiting = "载入历史", "4"
						return false, enc.Encode(Frame{"id": 4, "method": "thread/inject_items", "params": Frame{"threadId": threadID, "items": history}})
					}
				}
				fallthrough
			case "4":
				stage, waiting = "发送消息", "3"
				params := Frame{"threadId": threadID, "model": req.Model, "input": input, "serviceTier": nil}
				if req.Effort != "" && req.Effort != "default" {
					params["effort"] = req.Effort
				}
				if req.Fast && model.FastTier != "" {
					params["serviceTier"] = model.FastTier
				}
				return false, enc.Encode(Frame{"id": 3, "method": "turn/start", "params": params})
			case "3":
				waiting, stage = "", "生成回复"
				started = true
				if rpc.Result.Turn.ID != "" {
					turnID = rpc.Result.Turn.ID
				}
				return false, publish()
			}
			return false, nil
		}
		var event codexEvent
		if json.Unmarshal(rpc.Params, &event) != nil {
			return false, nil
		}
		if event.ThreadID != "" && ((threadID != "" && event.ThreadID != threadID) || (req.Resume != nil && event.ThreadID != req.Resume.ThreadID)) {
			return false, nil
		}
		if rpc.Method == "warning" || rpc.Method == "configWarning" {
			if warning := CodexTierWarning(event.Summary+" "+event.Message, req.Model); !warned && warning != "" {
				warned = true
				return false, send(CodexWarningPrefix + warning)
			}
			return false, nil
		}
		if waiting == "4" || threadID == "" || event.ThreadID != threadID || (turnID != "" && ((event.TurnID != "" && event.TurnID != turnID) || (event.Turn.ID != "" && event.Turn.ID != turnID))) {
			return false, nil
		}
		if rpc.Method == "turn/started" || strings.HasPrefix(rpc.Method, "item/") || rpc.Method == "turn/completed" {
			started = true
			if pending != nil && (rpc.Method != "item/agentMessage/delta" || len(messages) == 0) {
				if err := publish(); err != nil {
					return false, err
				}
			}
		}
		switch rpc.Method {
		case "turn/started":
			turnID = event.Turn.ID
		case "error":
			if !event.WillRetry {
				failure = event.Error
			}
		case "thread/tokenUsage/updated":
			if event.TurnID == "" {
				event.TurnID = turnID
			}
			usage.Tokens = event.TokenUsage.Last.TotalTokens
			captureCodexUsage(ctx, req.Model, event)
			if event.TokenUsage.ModelContextWindow > 0 {
				usage.Window = event.TokenUsage.ModelContextWindow
			}
		case "item/agentMessage/delta":
			messages[event.ItemID] += len(event.Delta)
			return false, send(event.Delta)
		case "item/fileChange/patchUpdated":
			if req.PermissionMode != "" && event.ItemID != "" {
				edits[event.ItemID] = codexEditDetail(event.Changes)
			}
		case "item/started", "item/completed":
			item := event.Item
			done := rpc.Method == "item/completed"
			switch item.Type {
			case "agentMessage":
				if done && (item.Phase == "final_answer" || item.Phase == "") {
					captureFinal(ctx, item.Text)
				}
				// In some CLI versions the final item is the only text. Never replay streamed tokens.
				if done && len(item.Text) > messages[item.ID] {
					rest := item.Text[messages[item.ID]:]
					messages[item.ID] = len(item.Text)
					return false, send(rest)
				}
			case "reasoning":
				if done && len(item.Summary) > 0 {
					return false, send(ReasoningChunkPrefix + strings.Join(item.Summary, "\n"))
				}
			case "webSearch", "mcpToolCall":
				tool := StreamedToolEvent{CallID: item.ID, Kind: "search", Label: "联网搜索", Detail: workerText(item.Query, 256), State: "running"}
				if item.Type == "mcpToolCall" {
					tool.Kind, tool.Label = classifyToolKind(item.Tool), toolDisplayLabel(item.Tool)
					var args map[string]any
					if json.Unmarshal(item.Arguments, &args) == nil {
						tool.Detail = extractToolDetail(args, req.Path)
					}
				}
				if done {
					tool.State = toolCallState(item.Status != "completed" && (item.Type != "webSearch" || item.Status != ""))
				}
				return false, updateToolCall(ctx, calls, send, tool, nil)
			case "commandExecution":
				tool := StreamedToolEvent{CallID: item.ID, Detail: item.Command, State: "running"}
				if item.Command != "" {
					tool.Kind, tool.Label = "run", "执行命令"
				}
				if done {
					tool.State = toolCallState(item.Status == "failed" || item.Status == "declined" || (item.ExitCode != nil && *item.ExitCode != 0))
				}
				if item.AggregatedOutput != nil {
					text := boundedToolText(*item.AggregatedOutput)
					item.AggregatedOutput = &text
				}
				return false, updateToolCall(ctx, calls, send, tool, item.AggregatedOutput)
			case "fileChange":
				// One provider call can edit multiple files. The disclosure tracks the
				// call, while the journal receives one completed patch per file.
				_, desktop := ctx.Value(remoteChangeKey{}).(*chatChangeCapture)
				tool := StreamedToolEvent{CallID: item.ID, Kind: "edit", Label: "编辑文件", State: "running"}
				if len(item.Changes) == 1 {
					tool.Detail = item.Changes[0].Path
				} else if len(item.Changes) > 1 {
					paths := make([]string, 0, len(item.Changes))
					for _, change := range item.Changes {
						paths = append(paths, change.Path)
					}
					tool.Detail = workerText(strings.Join(paths, "、"), 512)
				}
				if !done {
					if req.PermissionMode != "" && item.ID != "" {
						edits[item.ID] = codexEditDetail(item.Changes)
					}
					if desktop && item.ID != "" {
						return false, updateToolCall(ctx, calls, send, tool, nil)
					}
					return false, nil
				}
				delete(edits, item.ID)
				if desktop && calls[item.ID].State == "failed" {
					return false, nil
				}
				if !successfulFileChange(item.Status) {
					if desktop {
						tool.State = "failed"
						return false, updateToolCall(ctx, calls, send, tool, nil)
					}
					return false, nil
				}
				for _, change := range item.Changes {
					if change.Path == "" {
						continue
					}
					kind := "modified"
					if change.Kind.Type == "add" {
						kind = "added"
					} else if change.Kind.Type == "delete" {
						kind = "deleted"
					}
					recordCodexChange(ctx, item.ID, change.Path, kind, change.Diff)
					if desktop {
						continue
					}
					if err := emitToolEvent(send, StreamedToolEvent{Kind: "edit", Label: "编辑文件", Detail: change.Path, Diff: &streamedToolDiff{Path: change.Path, ChangeKind: kind}}); err != nil {
						return false, err
					}
				}
				if desktop {
					tool.State = "completed"
					return false, updateToolCall(ctx, calls, send, tool, nil)
				}
			}
		case "turn/completed":
			switch event.Turn.Status {
			case "completed":
				return true, nil
			case "interrupted":
				return false, errors.New("Codex 回复已中断")
			default:
				if event.Turn.Error != nil {
					failure = event.Turn.Error
				}
				if failure != nil {
					return false, failure.describe("生成回复")
				}
				return false, errors.New("Codex 未完成本次回复，请重试")
			}
		}
		return false, nil
	}, true)
	// Only fall back when the server explicitly lacks thread/start, before sending any prompt.
	if legacy && ctx.Err() == nil {
		if req.PermissionMode != "" {
			return errPermissionUnavailable
		}
		if len(req.Images) > 0 {
			return errors.New("当前 Codex CLI 无法接收图片，请更新后重试。消息未发送")
		}
		if len(history) > 0 {
			return errors.New("当前 Codex CLI 无法载入历史，请更新后重试。消息未发送")
		}
		if err := send(CodexWarningPrefix + "当前 Codex CLI 仅支持单次执行，无法在「最近」中续聊。请更新 Codex CLI。"); err != nil {
			return err
		}
		return CodexTurn(ctx, req, model, send)
	}
	if pending != nil && started && ctx.Err() == nil {
		if publishErr := publish(); publishErr != nil {
			return publishErr
		}
		if pending != nil && err == nil {
			return send(CodexWarningPrefix + "Codex 已回复，但未能核对本地会话日志。请刷新历史后再续聊。")
		}
	}
	if errors.Is(err, io.ErrUnexpectedEOF) {
		if failure != nil {
			return failure.describe(stage)
		}
		return fmt.Errorf("Codex 在%s时意外退出，请检查本机 Codex CLI 配置", stage)
	}
	return err
}

// Older providers omit status on item/completed. Explicit failures, declined
// requests and partial changes must never become completed file cards.
func successfulFileChange(status string) bool {
	return status == "" || status == "completed" || status == "success"
}
