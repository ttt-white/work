package backend

import (
	"bufio"
	"container/heap"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

type SessionMessagePreview struct {
	Role string `json:"role"`
	Text string `json:"text"`
}

type SessionRecord struct {
	ID           string                  `json:"id"`
	Agent        string                  `json:"agent"`
	Title        string                  `json:"title"`
	FirstPrompt  string                  `json:"firstPrompt"`
	Preview      string                  `json:"preview"`
	PreviewRole  string                  `json:"previewRole"`
	Messages     []SessionMessagePreview `json:"messages"`
	MessageCount int                     `json:"messageCount"`
	Model        string                  `json:"model"`
	Effort       string                  `json:"effort,omitempty"`
	ProjectPath  string                  `json:"projectPath"`
	ProjectName  string                  `json:"projectName"`
	FilePath     string                  `json:"filePath"`
	CreatedAt    int64                   `json:"createdAt"`
	UpdatedAt    int64                   `json:"updatedAt"`
}

type SessionToolLine struct {
	Kind     string   `json:"kind"`
	Label    string   `json:"label"`
	Detail   string   `json:"detail,omitempty"`
	Command  string   `json:"command,omitempty"`
	Output   string   `json:"output,omitempty"`
	FilePath string   `json:"filePath,omitempty"`
	IsError  bool     `json:"isError,omitempty"`
	Images   []string `json:"images,omitempty"`
	callID   string
}

type SessionTranscriptBlock struct {
	Kind      string            `json:"kind"` // "reasoning" | "tool-run" | "text"
	Text      string            `json:"text,omitempty"`
	ToolLines []SessionToolLine `json:"toolLines,omitempty"`
}

type SessionDetailMessage struct {
	WorkedSeconds *int                     `json:"workedSeconds,omitempty"`
	ID            string                   `json:"id"`
	Role          string                   `json:"role"` // "user" | "assistant"
	Markdown      string                   `json:"markdown"`
	Reasoning     string                   `json:"reasoning,omitempty"`
	ToolLines     []SessionToolLine        `json:"toolLines,omitempty"`
	Blocks        []SessionTranscriptBlock `json:"blocks,omitempty"`
	Images        []string                 `json:"images,omitempty"`
	Timestamp     int64                    `json:"timestamp"`
	Model         string                   `json:"model,omitempty"`
}

type SessionDetailResult struct {
	ChangeConversationID string                 `json:"changeConversationId,omitempty"`
	ChangeTurn           int                    `json:"changeTurn,omitempty"`
	ChangeOffset         int                    `json:"changeOffset,omitempty"`
	Effort               string                 `json:"effort,omitempty"`
	Usage                *TurnUsage             `json:"usage,omitempty"`
	UpdatedAt            int64                  `json:"updatedAt"`
	ID                   string                 `json:"id"`
	Agent                string                 `json:"agent"`
	Title                string                 `json:"title"`
	Model                string                 `json:"model"`
	ProjectPath          string                 `json:"projectPath"`
	FilePath             string                 `json:"filePath"`
	Messages             []SessionDetailMessage `json:"messages"`
}

type SessionCandidate struct {
	Agent   string
	Path    string
	ModTime int64
}

const (
	maxSessionCandidates = 1500
	maxSessionResults    = 1000
	maxSessionReadBytes  = 512 << 10
)

var (
	skillTagHeaderPattern = regexp.MustCompile(`(?is)<skill\s+[^>]*name=["']([^"']+)["'][^>]*>`)
	xmlTagStripPattern    = regexp.MustCompile(`(?s)</?(?:skill|command-name|command-message|command-args|system-reminder)[^>]*>`)
)

func cleanSessionHeadline(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if m := skillTagHeaderPattern.FindStringSubmatch(trimmed); len(m) == 2 {
		skillName := strings.TrimSpace(m[1])
		// Check if there is user text after </skill>.
		if idx := strings.Index(strings.ToLower(trimmed), "</skill>"); idx >= 0 {
			after := collapseSpaces(trimmed[idx+len("</skill>"):])
			if after != "" {
				return after
			}
		}
		if skillName != "" {
			return "/skill:" + skillName
		}
	}
	stripped := xmlTagStripPattern.ReplaceAllString(trimmed, " ")
	return collapseSpaces(stripped)
}

func (s *AppService) SessionHistory(ctx context.Context) ([]SessionRecord, error) {
	return s.SessionHistoryDepth(ctx, 250)
}

// Keep the oldest candidate at the root once we hit the limit. The
// retained set stays bounded even when an agent has years of log files.
type recentCandidates []SessionCandidate

func moreRecent(a, b SessionCandidate) bool {
	if a.ModTime == b.ModTime {
		return a.Path < b.Path
	}
	return a.ModTime > b.ModTime
}
func (c recentCandidates) Len() int           { return len(c) }
func (c recentCandidates) Less(i, j int) bool { return moreRecent(c[j], c[i]) }
func (c recentCandidates) Swap(i, j int)      { c[i], c[j] = c[j], c[i] }
func (c *recentCandidates) Push(x any)        { *c = append(*c, x.(SessionCandidate)) }
func (c *recentCandidates) Pop() any {
	a := *c
	end := len(a) - 1
	x := a[end]
	a[end] = SessionCandidate{}
	*c = a[:end]
	return x
}
func (c *recentCandidates) keep(x SessionCandidate) {
	if len(*c) < maxSessionCandidates {
		*c = append(*c, x)
		if len(*c) == maxSessionCandidates {
			heap.Init(c)
		}
	} else if moreRecent(x, (*c)[0]) {
		(*c)[0] = x
		heap.Fix(c, 0)
	}
}

// SessionHistoryDepth indexes a bounded recent slice of local logs for AI Vault.
func (s *AppService) SessionHistoryDepth(ctx context.Context, depth int) ([]SessionRecord, error) {
	return s.scanSessionHistory(ctx, sessionDepth(depth), func(file *os.File, c SessionCandidate) (SessionRecord, bool) { return ParseSessionPreview(file, c) })
}

func (s *AppService) scanSessionHistory(ctx context.Context, depth int, parse func(*os.File, SessionCandidate) (SessionRecord, bool)) ([]SessionRecord, error) {
	return s.scanProjectSessions(ctx, "", depth, parse)
}

func (s *AppService) scanProjectSessions(ctx context.Context, project string, depth int, parse func(*os.File, SessionCandidate) (SessionRecord, bool)) ([]SessionRecord, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return []SessionRecord{}, nil
	}
	candidates := make(recentCandidates, 0, 64)
	for _, root := range LocalSessionRoots(home) {
		if ctx.Err() != nil {
			break
		}
		info, err := os.Stat(root.Dir)
		if err != nil || !info.IsDir() {
			continue
		}
		_ = filepath.WalkDir(root.Dir, func(path string, d fs.DirEntry, err error) error {
			if ctx.Err() != nil {
				return filepath.SkipAll
			}
			if err != nil {
				return nil
			}
			if d.IsDir() {
				if strings.HasPrefix(d.Name(), ".") && path != root.Dir {
					return filepath.SkipDir
				}
				return nil
			}
			if !strings.HasSuffix(d.Name(), ".jsonl") {
				return nil
			}
			fi, err := d.Info()
			if err != nil || !fi.Mode().IsRegular() || fi.Size() == 0 {
				return nil
			}
			candidates.keep(SessionCandidate{
				Agent:   root.Agent,
				Path:    path,
				ModTime: fi.ModTime().UnixMilli(),
			})
			return nil
		})
	}
	sort.Slice(candidates, func(i, j int) bool { return moreRecent(candidates[i], candidates[j]) })

	index := openSessionIndex(ctx, s.sessionIndexPath(home), false)
	if index != nil {
		defer index.db.Close()
	}
	var updates []indexedSession
	removed := map[string]bool{}
	records := make([]SessionRecord, 0, min(len(candidates), depth))
	seen := make(map[string]struct{}, depth)
	for _, c := range candidates {
		if ctx.Err() != nil || len(records) >= depth {
			break
		}
		rec, ok, update := readSessionSummary(c, index, parse)
		if update != nil {
			updates = append(updates, *update)
		} else if !ok && index != nil {
			if _, exists := index.entries[c.Path]; exists {
				removed[c.Path] = true
			}
		}
		// A newer log with the same agent ID in another project must not
		// hide the requested project's own session.
		if ok && (project == "" || rec.ProjectPath == project) {
			if _, duplicate := seen[rec.ID]; duplicate {
				continue
			}
			seen[rec.ID] = struct{}{}
			records = append(records, rec)
		}
	}
	index.update(ctx, candidates, updates, removed)
	return records, ctx.Err()
}

// SessionDetail loads the complete, untruncated conversation transcript for a session .jsonl file,
// preserving full user/skill markdown, interleaved assistant thinking blocks, tool runs, and timestamps.
func (s *AppService) SessionDetail(ctx context.Context, filePath string, agent string) (SessionDetailResult, error) {
	file, _, err := openLocalSessionFile(filePath, agent)
	if err != nil {
		return SessionDetailResult{}, err
	}
	defer file.Close()
	fi, err := file.Stat()
	if err != nil {
		return SessionDetailResult{}, err
	}
	var history sessionChangeHistory
	detail, err := parseSessionSnapshot(file, filePath, agent, fi, &history)
	if err == nil && workspaceWindowID(ctx) >= 0 {
		_ = s.restoreSessionChanges(ctx, &detail, &history)
	}
	return detail, err
}

// Codex may journal one message twice, as both an event and a response item,
// in either order. Consume only adjacent pairs from different sources. Identical
// prompts on later turns and answers quoting the prompt are still real messages.
type codexMessageMirror struct{ source, role, text string }

func (m *codexMessageMirror) paired(source, role, text string) bool {
	text = strings.TrimSpace(text)
	paired := role != "" && text != "" && source != m.source && role == m.role && text == m.text
	if role == "" || text == "" || paired {
		*m = codexMessageMirror{}
		return paired
	}
	*m = codexMessageMirror{source, role, text}
	return false
}

func ParseSessionPreview(f io.Reader, c SessionCandidate) (SessionRecord, bool) {
	var (
		sessionID   string
		cwd         string
		model       string
		effort      string
		title       string
		firstPrompt string
		lastText    string
		lastRole    string
		createdAt   int64
		msgCount    int
		partial     bool
		previewMsgs []SessionMessagePreview
		mirror      codexMessageMirror
	)

	if c.Agent == "codex" {
		f = CodexImageStream(io.LimitReader(f, maxCodexPreviewWire), 0)
	}
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 64<<10), 4<<20)
	bytesRead := 0
	for scanner.Scan() {
		line := scanner.Bytes()
		bytesRead += len(line)
		if bytesRead > maxSessionReadBytes {
			partial = true
			break
		}
		if len(line) == 0 || line[0] != '{' {
			continue
		}
		var row map[string]any
		if json.Unmarshal(line, &row) != nil {
			continue
		}
		if createdAt == 0 {
			if ts := extractTimestampFromRow(row); ts > 0 {
				createdAt = ts
			}
		}
		if cwd == "" {
			if v, _ := row["cwd"].(string); v != "" {
				cwd = v
			} else if payload, _ := row["payload"].(map[string]any); payload != nil {
				if v, _ := payload["cwd"].(string); v != "" {
					cwd = v
				}
			}
		}
		if sessionID == "" {
			sessionID = extractSessionIDFromRow(row)
		}
		updateSessionSelection(c.Agent, row, &model, &effort)
		role, text := extractMessageFromRow(c.Agent, row)
		if c.Agent == "codex" {
			source, _ := row["type"].(string)
			if mirror.paired(source, role, text) {
				continue
			}
		}
		if role == "" {
			continue
		}
		if strings.TrimSpace(text) == "" {
			if !sessionRowHasImage(row) {
				continue
			}
			text = "[图片]"
		}
		msgCount++
		clean := cleanSessionHeadline(text)
		if clean == "" {
			clean = collapseSpaces(text)
		}
		if role == "user" && title == "" {
			title = truncateRunes(clean, 140)
			firstPrompt = truncateRunes(strings.TrimSpace(text), 600)
		}
		lastRole = role
		lastText = truncateRunes(clean, 220)
		if len(previewMsgs) == 4 {
			copy(previewMsgs, previewMsgs[1:])
			previewMsgs = previewMsgs[:3]
		}
		previewMsgs = append(previewMsgs, SessionMessagePreview{Role: role, Text: truncateRunes(clean, 200)})
	}

	if msgCount == 0 && (sessionID == "" || partial || scanner.Err() != nil) {
		return SessionRecord{}, false
	}
	if sessionID == "" {
		base := filepath.Base(c.Path)
		sessionID = strings.TrimSuffix(base, ".jsonl")
	}
	if title == "" {
		title = truncateRunes(lastText, 120)
		if title == "" {
			title = "空会话"
		}
	}
	if createdAt == 0 {
		createdAt = c.ModTime
	}
	projectName := ""
	if cwd != "" {
		projectName = filepath.Base(cwd)
	}
	return SessionRecord{
		ID:           c.Agent + ":" + sessionID,
		Agent:        c.Agent,
		Title:        title,
		FirstPrompt:  firstPrompt,
		Preview:      lastText,
		PreviewRole:  lastRole,
		Messages:     previewMsgs,
		MessageCount: msgCount,
		Model:        model,
		Effort:       effort,
		ProjectPath:  cwd,
		ProjectName:  projectName,
		FilePath:     c.Path,
		CreatedAt:    createdAt,
		UpdatedAt:    c.ModTime,
	}, true
}

func parseFullSessionFile(f *os.File, path, agent string) (SessionDetailResult, error) {
	fi, err := f.Stat()
	if err != nil {
		return SessionDetailResult{}, err
	}
	return ParseSessionSnapshot(f, path, agent, fi)
}

// Read only the snapshot we inspected. In particular an append during a
// content scan must not bypass the byte budget or shift its message indices.
func ParseSessionSnapshot(f *os.File, path, agent string, fi os.FileInfo) (SessionDetailResult, error) {
	return parseSessionSnapshot(f, path, agent, fi, nil)
}
func parseSessionSnapshot(f *os.File, path, agent string, fi os.FileInfo, changes *sessionChangeHistory) (SessionDetailResult, error) {
	fallbackTS := fi.ModTime().UnixMilli()

	var (
		sessionID string
		cwd       string
		model     string
		effort    string
		usage     *TurnUsage
		turnStart int
		turnID    string
		mirror    codexMessageMirror
		title     string
		messages  []SessionDetailMessage
	)

	appendAssistantBlocks := func(ts int64, rowModel string, blocks []SessionTranscriptBlock) {
		if len(blocks) == 0 {
			return
		}
		if ts == 0 {
			ts = fallbackTS
		}
		// Merge consecutive assistant steps (thinking -> tool calls -> thinking -> final answer)
		// into the same assistant turn, matching Orca's native chat transcript grouping.
		var target *SessionDetailMessage
		if len(messages) > 0 && messages[len(messages)-1].Role == "assistant" {
			target = &messages[len(messages)-1]
			if ts > target.Timestamp {
				target.Timestamp = ts
			}
			if rowModel != "" {
				target.Model = rowModel
			}
		} else {
			messages = append(messages, SessionDetailMessage{
				ID:        fmt.Sprintf("msg-%d", len(messages)),
				Role:      "assistant",
				Timestamp: ts,
				Model:     rowModel,
			})
			target = &messages[len(messages)-1]
		}
		for _, blk := range blocks {
			switch blk.Kind {
			case "reasoning":
				text := strings.TrimSpace(blk.Text)
				if text == "" {
					continue
				}
				if len(target.Blocks) > 0 && target.Blocks[len(target.Blocks)-1].Kind == "reasoning" {
					target.Blocks[len(target.Blocks)-1].Text += "\n\n" + text
				} else {
					target.Blocks = append(target.Blocks, SessionTranscriptBlock{Kind: "reasoning", Text: text})
				}
				if target.Reasoning != "" {
					target.Reasoning += "\n\n" + text
				} else {
					target.Reasoning = text
				}
			case "tool-run":
				if len(blk.ToolLines) == 0 {
					continue
				}
				if len(target.Blocks) > 0 && target.Blocks[len(target.Blocks)-1].Kind == "tool-run" {
					target.Blocks[len(target.Blocks)-1].ToolLines = append(target.Blocks[len(target.Blocks)-1].ToolLines, blk.ToolLines...)
				} else {
					linesCopy := append([]SessionToolLine(nil), blk.ToolLines...)
					target.Blocks = append(target.Blocks, SessionTranscriptBlock{Kind: "tool-run", ToolLines: linesCopy})
				}
				target.ToolLines = append(target.ToolLines, blk.ToolLines...)
			case "text":
				text := strings.TrimSpace(blk.Text)
				if text == "" {
					continue
				}
				if len(target.Blocks) > 0 && target.Blocks[len(target.Blocks)-1].Kind == "text" {
					target.Blocks[len(target.Blocks)-1].Text += "\n\n" + text
				} else {
					target.Blocks = append(target.Blocks, SessionTranscriptBlock{Kind: "text", Text: text})
				}
				if target.Markdown != "" {
					target.Markdown += "\n\n" + text
				} else {
					target.Markdown = text
				}
			}
		}
	}

	appendUserMessage := func(ts int64, text string, images []string) {
		trimmed := strings.TrimSpace(text)
		if trimmed == "" && len(images) == 0 {
			return
		}
		if ts == 0 {
			ts = fallbackTS
		}
		if changes != nil {
			changes.nextTurn()
		}
		if title == "" && trimmed != "" {
			title = truncateRunes(cleanSessionHeadline(trimmed), 140)
		}
		messages = append(messages, SessionDetailMessage{
			ID:        fmt.Sprintf("msg-%d", len(messages)),
			Role:      "user",
			Markdown:  trimmed,
			Images:    images,
			Timestamp: ts,
		})
	}

	toolResults := make(map[string]SessionToolLine)
	imageBudget := maxSessionImageData
	source := io.LimitReader(f, fi.Size())
	frameLimit := 16 << 20
	if agent == "codex" {
		source = CodexImageStream(source, imageBudget)
		frameLimit += imageBudget
	}
	scanner := bufio.NewScanner(source)
	scanner.Buffer(make([]byte, 128<<10), frameLimit)
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 || line[0] != '{' {
			continue
		}
		var row map[string]any
		if json.Unmarshal(line, &row) != nil {
			continue
		}
		if cwd == "" {
			if v, _ := row["cwd"].(string); v != "" {
				cwd = v
			} else if payload, _ := row["payload"].(map[string]any); payload != nil {
				if v, _ := payload["cwd"].(string); v != "" {
					cwd = v
				}
			}
		}
		if sessionID == "" {
			sessionID = extractSessionIDFromRow(row)
		}
		updateSessionSelection(agent, row, &model, &effort)
		ts := extractTimestampFromRow(row)
		rowType, _ := row["type"].(string)
		if changes != nil {
			changes.capture(agent, rowType, row, cwd, ts)
		}
		switch agent {
		case "pi":
			if rowType != "message" {
				continue
			}
			msg, _ := row["message"].(map[string]any)
			if msg == nil {
				continue
			}
			role, _ := msg["role"].(string)
			if msgTS := extractTimestampFromRow(msg); msgTS > 0 {
				ts = msgTS
			}
			switch role {
			case "user":
				appendUserMessage(ts, extractFullTextContent(msg["content"]), extractContentImages(msg["content"], &imageBudget, 12))
			case "assistant":
				blocks := extractStructuredContentBlocks(msg["content"])
				appendAssistantBlocks(ts, model, blocks)
			case "toolResult":
				if id, _ := msg["toolCallId"].(string); id != "" {
					isErr, _ := msg["isError"].(bool)
					toolResults[id] = SessionToolLine{
						Output:  boundedToolText(extractFullTextContent(msg["content"])),
						IsError: isErr,
						Images:  extractContentImages(msg["content"], &imageBudget, 8),
					}
				}
			}

		case "claude":
			if rowType != "user" && rowType != "assistant" {
				continue
			}
			msg, _ := row["message"].(map[string]any)
			if msg == nil {
				continue
			}
			if rowType == "user" {
				// Collect paired tool_result entries and keep any user text/images.
				if parts, ok := msg["content"].([]any); ok {
					for _, raw := range parts {
						part, _ := raw.(map[string]any)
						if part == nil || part["type"] != "tool_result" {
							continue
						}
						if id, _ := part["tool_use_id"].(string); id != "" {
							isErr, _ := part["is_error"].(bool)
							toolResults[id] = SessionToolLine{
								Output:  boundedToolText(extractFullTextContent(part["content"])),
								IsError: isErr,
								Images:  extractContentImages(part["content"], &imageBudget, 8),
							}
						}
					}
				}
				text := extractFullTextContent(msg["content"])
				appendUserMessage(ts, text, extractContentImages(msg["content"], &imageBudget, 12))
			} else {
				blocks := extractStructuredContentBlocks(msg["content"])
				appendAssistantBlocks(ts, model, blocks)
			}

		case "codex":
			role, text := extractMessageFromRow(agent, row)
			if mirror.paired(rowType, role, text) {
				if rowType == "response_item" && role == "user" && len(messages) > 0 {
					payload, _ := row["payload"].(map[string]any)
					messages[len(messages)-1].Images = extractContentImages(payload["content"], &imageBudget, 12)
				}
				continue
			}
			switch rowType {
			case "response_item":
				payload, _ := row["payload"].(map[string]any)
				if payload == nil {
					continue
				}
				pt, _ := payload["type"].(string)
				switch pt {
				case "message":
					role, _ := payload["role"].(string)
					if role == "user" {
						appendUserMessage(ts, extractCodexUserText(payload["content"], true), extractContentImages(payload["content"], &imageBudget, 12))
					} else if role == "assistant" {
						blocks := extractStructuredContentBlocks(payload["content"])
						appendAssistantBlocks(ts, model, blocks)
					}
				case "reasoning":
					summary := extractCodexReasoning(payload)
					if summary != "" {
						appendAssistantBlocks(ts, model, []SessionTranscriptBlock{{Kind: "reasoning", Text: summary}})
					}
				case "function_call", "custom_tool_call":
					name, _ := payload["name"].(string)
					rawArgs, _ := payload["arguments"].(string)
					if rawArgs == "" {
						rawArgs, _ = payload["input"].(string)
					}
					var args map[string]any
					if rawArgs != "" {
						_ = json.Unmarshal([]byte(rawArgs), &args)
					}
					line := classifySessionToolCall(name, args, rawArgs)
					line.callID, _ = payload["call_id"].(string)
					appendAssistantBlocks(ts, model, []SessionTranscriptBlock{{Kind: "tool-run", ToolLines: []SessionToolLine{line}}})
				case "function_call_output", "custom_tool_call_output":
					if id, _ := payload["call_id"].(string); id != "" {
						outText := extractFullTextContent(payload["output"])
						toolResults[id] = SessionToolLine{
							Output: boundedToolText(outText),
							Images: extractContentImages(payload["output"], &imageBudget, 8),
						}
					}
				default:
					// Legacy codex response_item without payload.type
					role, _ := payload["role"].(string)
					if role == "user" {
						appendUserMessage(ts, extractCodexUserText(payload["content"], true), extractContentImages(payload["content"], &imageBudget, 12))
					} else if role == "assistant" {
						blocks := extractStructuredContentBlocks(payload["content"])
						appendAssistantBlocks(ts, model, blocks)
					}
				}
			case "event_msg":
				payload, _ := row["payload"].(map[string]any)
				if payload == nil {
					continue
				}
				pt, _ := payload["type"].(string)
				switch pt {
				case "task_started":
					turnStart = len(messages)
					turnID, _ = payload["turn_id"].(string)
				case "task_complete":
					id, _ := payload["turn_id"].(string)
					if turnID != "" && id != "" && id != turnID {
						continue
					}
					if ms, ok := payload["duration_ms"].(float64); ok && ms >= 0 && ms < 1e12 && len(messages) > turnStart {
						last := &messages[len(messages)-1]
						if last.Role == "assistant" {
							seconds := int(ms / 1000)
							last.WorkedSeconds = &seconds
						}
					}
					turnStart = len(messages)
				case "token_count":
					info, _ := payload["info"].(map[string]any)
					last, _ := info["last_token_usage"].(map[string]any)
					tokens, _ := last["total_tokens"].(float64)
					window, _ := info["model_context_window"].(float64)
					if tokens > 0 && tokens < 1e10 && window > 0 && window < 1e10 {
						usage = &TurnUsage{Tokens: int(tokens), Window: int(window)}
					}
				case "user_message":
					appendUserMessage(ts, text, nil)
				case "agent_message":
					if strings.TrimSpace(text) != "" {
						appendAssistantBlocks(ts, model, []SessionTranscriptBlock{{Kind: "text", Text: text}})
					}
				case "agent_reasoning":
					if text, _ := payload["text"].(string); strings.TrimSpace(text) != "" {
						appendAssistantBlocks(ts, model, []SessionTranscriptBlock{{Kind: "reasoning", Text: text}})
					}
				}
			}
		}
	}

	if err := scanner.Err(); err != nil {
		return SessionDetailResult{}, err
	}
	if current, err := f.Stat(); err != nil || current.Size() != fi.Size() || !current.ModTime().Equal(fi.ModTime()) {
		return SessionDetailResult{}, fmt.Errorf("会话已变更，请刷新历史后重试")
	}
	if len(toolResults) > 0 {
		applyResults := func(lines []SessionToolLine) {
			for i := range lines {
				if result, ok := toolResults[lines[i].callID]; ok {
					lines[i].Output = result.Output
					lines[i].IsError = result.IsError
					lines[i].Images = result.Images
				}
			}
		}
		for i := range messages {
			applyResults(messages[i].ToolLines)
			for blockIndex := range messages[i].Blocks {
				applyResults(messages[i].Blocks[blockIndex].ToolLines)
			}
		}
	}
	if sessionID == "" {
		sessionID = strings.TrimSuffix(filepath.Base(path), ".jsonl")
	}
	if title == "" {
		title = sessionID
	}
	return SessionDetailResult{
		UpdatedAt:   fallbackTS,
		ID:          agent + ":" + sessionID,
		Agent:       agent,
		Title:       title,
		Model:       model,
		Effort:      effort,
		Usage:       usage,
		ProjectPath: cwd,
		FilePath:    path,
		Messages:    messages,
	}, nil
}

func extractTimestampFromRow(row map[string]any) int64 {
	raw, ok := row["timestamp"]
	if !ok || raw == nil {
		return 0
	}
	switch v := raw.(type) {
	case float64:
		if v > 1e12 {
			return int64(v)
		}
		if v > 1e9 {
			return int64(v * 1000)
		}
	case string:
		s := strings.TrimSpace(v)
		if s == "" {
			return 0
		}
		for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05.000Z"} {
			if parsed, err := time.Parse(layout, s); err == nil {
				return parsed.UnixMilli()
			}
		}
	}
	return 0
}

func extractCodexReasoning(payload map[string]any) string {
	var parts []string
	if summary, ok := payload["summary"].([]any); ok {
		for _, item := range summary {
			if m, _ := item.(map[string]any); m != nil {
				if text, _ := m["text"].(string); strings.TrimSpace(text) != "" {
					parts = append(parts, strings.TrimSpace(text))
				}
			}
		}
	}
	if len(parts) == 0 {
		if text, _ := payload["text"].(string); strings.TrimSpace(text) != "" {
			parts = append(parts, strings.TrimSpace(text))
		}
	}
	return strings.Join(parts, "\n\n")
}

func extractStructuredContentBlocks(raw any) []SessionTranscriptBlock {
	switch v := raw.(type) {
	case string:
		if strings.TrimSpace(v) == "" {
			return nil
		}
		return []SessionTranscriptBlock{{Kind: "text", Text: v}}
	case []any:
		var blocks []SessionTranscriptBlock
		for _, item := range v {
			m, _ := item.(map[string]any)
			if m == nil {
				continue
			}
			t, _ := m["type"].(string)
			switch t {
			case "thinking":
				text, _ := m["thinking"].(string)
				if text == "" {
					text, _ = m["text"].(string)
				}
				if strings.TrimSpace(text) != "" {
					blocks = append(blocks, SessionTranscriptBlock{Kind: "reasoning", Text: text})
				}
			case "toolCall", "tool_use":
				name, _ := m["name"].(string)
				args, _ := m["arguments"].(map[string]any)
				if args == nil {
					args, _ = m["input"].(map[string]any)
				}
				line := classifySessionToolCall(name, args, "")
				line.callID, _ = m["id"].(string)
				blocks = append(blocks, SessionTranscriptBlock{Kind: "tool-run", ToolLines: []SessionToolLine{line}})
			case "text", "output_text", "input_text":
				if text, _ := m["text"].(string); strings.TrimSpace(text) != "" {
					blocks = append(blocks, SessionTranscriptBlock{Kind: "text", Text: text})
				}
			}
		}
		return blocks
	default:
		return nil
	}
}

func classifySessionToolCall(name string, args map[string]any, rawFallback string) SessionToolLine {
	lower := strings.ToLower(strings.TrimSpace(name))
	detail := ""
	if args != nil {
		for _, key := range []string{"command", "cmd", "path", "file_path", "pattern", "query", "url", "story_id", "workspace_id", "id"} {
			if val, ok := args[key]; ok {
				switch typed := val.(type) {
				case string:
					if strings.TrimSpace(typed) != "" {
						detail = truncateRunes(collapseSpaces(typed), 140)
					}
				case float64:
					detail = fmt.Sprintf("%.0f", typed)
				}
				if detail != "" {
					break
				}
			}
		}
	}
	if detail == "" && strings.TrimSpace(rawFallback) != "" {
		detail = truncateRunes(collapseSpaces(rawFallback), 120)
	}

	switch {
	case lower == "bash" || lower == "shell" || lower == "exec_command" || lower == "run_command" || strings.Contains(lower, "terminal"):
		command, _ := args["command"].(string)
		if command == "" {
			command, _ = args["cmd"].(string)
		}
		if command == "" && args == nil {
			command = rawFallback
		}
		return SessionToolLine{Kind: "run", Label: name, Detail: detail, Command: boundedToolText(command)}
	case lower == "read" || lower == "view" || lower == "read_file" || lower == "cat":
		filePath, _ := args["path"].(string)
		if filePath == "" {
			filePath, _ = args["file_path"].(string)
		}
		if len(filePath) > 2048 {
			filePath = ""
		}
		return SessionToolLine{Kind: "read", Label: name, Detail: detail, FilePath: strings.TrimSpace(filePath)}
	case lower == "edit" || lower == "write" || lower == "apply_patch" || lower == "multiedit" || lower == "notebookedit" || strings.Contains(lower, "write_file"):
		filePath, _ := args["path"].(string)
		if filePath == "" {
			filePath, _ = args["file_path"].(string)
		}
		if len(filePath) > 2048 {
			filePath = ""
		}
		return SessionToolLine{Kind: "edit", Label: name, Detail: detail, FilePath: strings.TrimSpace(filePath)}
	case lower == "grep" || lower == "rg" || lower == "find" || lower == "glob" || lower == "search" || strings.Contains(lower, "search") || strings.Contains(lower, "get_") || strings.Contains(lower, "list_"):
		return SessionToolLine{Kind: "search", Label: name, Detail: detail}
	default:
		if name == "" {
			name = "tool"
		}
		return SessionToolLine{Kind: "search", Label: name, Detail: detail}
	}
}

func extractContentImages(raw any, budget *int, maxCount int) []string {
	parts, _ := raw.([]any)
	if len(parts) == 0 || maxCount <= 0 {
		return nil
	}
	var images []string
	for _, item := range parts {
		if len(images) >= maxCount || *budget <= 0 {
			break
		}
		part, _ := item.(map[string]any)
		if part == nil {
			continue
		}
		t, _ := part["type"].(string)
		var mime, data string
		switch t {
		case "image":
			mime, _ = part["mimeType"].(string)
			data, _ = part["data"].(string)
			if data == "" {
				if src, _ := part["source"].(map[string]any); src != nil {
					if srcType, _ := src["type"].(string); srcType == "" || srcType == "base64" {
						mime, _ = src["media_type"].(string)
						data, _ = src["data"].(string)
					}
				}
			}
		case "input_image":
			if imgURL, _ := part["image_url"].(string); strings.HasPrefix(imgURL, "data:") {
				if meta, b64, ok := strings.Cut(strings.TrimPrefix(imgURL, "data:"), ";base64,"); ok {
					mime = meta
					data = b64
				}
			}
		default:
			continue
		}
		if len(data) == 0 || len(data) > min(*budget, base64.StdEncoding.EncodedLen(maxTurnImageBytes)) || !isTranscriptRasterMIME(mime) {
			continue
		}
		if verifiedToolImage(data, mime) {
			images = append(images, "data:"+mime+";base64,"+data)
			*budget -= len(data)
		}
	}
	return images
}

func boundedToolText(text string) string {
	const limit = 32 << 10
	if len(text) <= limit {
		return text
	}
	return strings.ToValidUTF8(text[:limit], "") + "\n…（输出已截断）"
}

// Codex can apply settings between turns, after the last message was recorded.
// Keep the index and full transcript on the same model/effort pair.
func updateSessionSelection(agent string, row map[string]any, model, effort *string) {
	next := extractModelFromRow(row)
	if agent == "codex" {
		p, _ := row["payload"].(map[string]any)
		switch {
		case row["type"] == "turn_context":
			*effort, _ = p["effort"].(string)
		case row["type"] == "event_msg" && p["type"] == "thread_settings_applied":
			settings, _ := p["thread_settings"].(map[string]any)
			next, _ = settings["model"].(string)
			if v, ok := settings["reasoning_effort"]; ok {
				*effort, _ = v.(string)
			} else if next != "" && next != *model {
				*effort = ""
			}
		}
	}
	if next != "" {
		*model = next
	}
}

func extractModelFromRow(row map[string]any) string {
	if m, _ := row["modelId"].(string); m != "" {
		if p, _ := row["provider"].(string); p != "" {
			return p + "/" + m
		}
		return m
	}
	if m, _ := row["model"].(string); m != "" {
		return m
	}
	if msg, _ := row["message"].(map[string]any); msg != nil {
		if m, _ := msg["model"].(string); m != "" {
			return m
		}
	}
	if payload, _ := row["payload"].(map[string]any); payload != nil {
		if m, _ := payload["model"].(string); m != "" {
			return m
		}
	}
	return ""
}

func sessionRowHasImage(row map[string]any) bool {
	for _, key := range []string{"message", "payload"} {
		object, _ := row[key].(map[string]any)
		parts, _ := object["content"].([]any)
		for _, raw := range parts {
			part, _ := raw.(map[string]any)
			kind, _ := part["type"].(string)
			if kind == "image" || kind == "input_image" || kind == "output_image" {
				return true
			}
		}
	}
	return false
}

func extractMessageFromRow(agent string, row map[string]any) (string, string) {
	return sessionTextMessage(agent, row, false)
}

func sessionTextMessage(agent string, row map[string]any, full bool) (string, string) {
	text := extractTextContent
	if full {
		text = extractFullTextContent
	}
	rowType, _ := row["type"].(string)
	switch agent {
	case "pi":
		if rowType != "message" {
			return "", ""
		}
		msg, _ := row["message"].(map[string]any)
		if msg == nil {
			return "", ""
		}
		role, _ := msg["role"].(string)
		if role != "user" && role != "assistant" {
			return "", ""
		}
		return role, text(msg["content"])
	case "claude":
		if rowType != "user" && rowType != "assistant" {
			return "", ""
		}
		msg, _ := row["message"].(map[string]any)
		if msg == nil {
			return "", ""
		}
		return rowType, text(msg["content"])
	case "codex":
		if rowType == "response_item" {
			payload, _ := row["payload"].(map[string]any)
			if payload == nil {
				return "", ""
			}
			role, _ := payload["role"].(string)
			if role == "user" {
				return role, extractCodexUserText(payload["content"], full)
			}
			if role == "assistant" {
				return role, text(payload["content"])
			}
			return "", ""
		}
		if rowType == "event_msg" {
			payload, _ := row["payload"].(map[string]any)
			if payload == nil {
				return "", ""
			}
			pt, _ := payload["type"].(string)
			if pt == "user_message" {
				if text, _ := payload["message"].(string); text != "" {
					return "user", stripCodexBootstrapUserText(text)
				}
			}
			if pt == "agent_message" {
				if text, _ := payload["message"].(string); text != "" {
					return "assistant", text
				}
			}
		}
		return "", ""
	default:
		return "", ""
	}
}

func extractSessionIDFromRow(row map[string]any) string {
	if v, _ := row["sessionId"].(string); strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	rowType, _ := row["type"].(string)
	if rowType == "session" {
		if v, _ := row["id"].(string); strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	if rowType == "session_meta" {
		if payload, _ := row["payload"].(map[string]any); payload != nil {
			if v, _ := payload["id"].(string); strings.TrimSpace(v) != "" {
				return strings.TrimSpace(v)
			}
			if v, _ := payload["session_id"].(string); strings.TrimSpace(v) != "" {
				return strings.TrimSpace(v)
			}
		}
	}
	return ""
}

func stripCodexBootstrapUserText(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	// Strip wrapped bootstrap XML blocks if they precede actual user content.
	for {
		trimmed := strings.TrimSpace(s)
		if trimmed == "" {
			return ""
		}
		matched := false
		for _, tag := range []string{
			"environment_context",
			"permissions instructions",
			"skills_instructions",
			"user_instructions",
			"collaboration_mode",
			"INSTRUCTIONS",
			"turn_aborted",
		} {
			openTag := "<" + tag + ">"
			closeTag := "</" + strings.SplitN(tag, " ", 2)[0] + ">"
			if strings.HasPrefix(trimmed, openTag) {
				matched = true
				if end := strings.Index(trimmed, closeTag); end >= 0 {
					s = strings.TrimSpace(trimmed[end+len(closeTag):])
				} else {
					return ""
				}
				break
			}
		}
		if !matched {
			s = trimmed
			break
		}
	}
	// Pure AGENTS.md instruction injection block emitted by Codex before user prompts.
	if strings.HasPrefix(s, "# AGENTS.md instructions") ||
		strings.HasPrefix(s, "<INSTRUCTIONS>") ||
		strings.HasPrefix(s, "<environment_context>") ||
		strings.HasPrefix(s, "<permissions instructions>") ||
		strings.HasPrefix(s, "<skills_instructions>") ||
		strings.HasPrefix(s, "<user_instructions>") ||
		strings.HasPrefix(s, "<collaboration_mode>") ||
		strings.HasPrefix(s, "<turn_aborted>") {
		return ""
	}
	return s
}

func extractCodexUserText(raw any, full bool) string {
	sep := " "
	if full {
		sep = "\n\n"
	}
	switch v := raw.(type) {
	case string:
		return stripCodexBootstrapUserText(v)
	case []any:
		var parts []string
		for _, item := range v {
			m, _ := item.(map[string]any)
			if m == nil {
				continue
			}
			t, _ := m["type"].(string)
			if t == "text" || t == "input_text" || t == "output_text" {
				if text, _ := m["text"].(string); strings.TrimSpace(text) != "" {
					if cleaned := stripCodexBootstrapUserText(text); cleaned != "" {
						parts = append(parts, cleaned)
					}
				}
			}
		}
		return strings.Join(parts, sep)
	default:
		return ""
	}
}

func extractFullTextContent(raw any) string {
	switch v := raw.(type) {
	case string:
		return v
	case []any:
		var parts []string
		for _, item := range v {
			m, _ := item.(map[string]any)
			if m == nil {
				continue
			}
			t, _ := m["type"].(string)
			if t == "text" || t == "input_text" || t == "output_text" {
				if text, _ := m["text"].(string); strings.TrimSpace(text) != "" {
					parts = append(parts, text)
				}
			}
		}
		return strings.Join(parts, "\n\n")
	default:
		return ""
	}
}

func extractTextContent(raw any) string {
	switch v := raw.(type) {
	case string:
		return v
	case []any:
		var parts []string
		for _, item := range v {
			m, _ := item.(map[string]any)
			if m == nil {
				continue
			}
			t, _ := m["type"].(string)
			if t == "text" || t == "input_text" || t == "output_text" {
				if text, _ := m["text"].(string); strings.TrimSpace(text) != "" {
					parts = append(parts, text)
				}
			}
		}
		return strings.Join(parts, " ")
	default:
		return ""
	}
}

func collapseSpaces(s string) string {
	return strings.Join(strings.Fields(strings.TrimSpace(s)), " ")
}

func truncateRunes(s string, maxLen int) string {
	runes := []rune(s)
	if len(runes) <= maxLen {
		return s
	}
	return string(runes[:maxLen-1]) + "…"
}
