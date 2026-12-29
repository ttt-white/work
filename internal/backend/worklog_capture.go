package backend

import (
	"cmp"
	"context"
	"crypto/rand"
	"errors"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

func clipWorkText(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n-1]) + "…"
}

var (
	workInline    = regexp.MustCompile("`[^`]*`|!\\[[^]]*\\]\\([^)]*\\)|<[^>]+>|https?://[^\\s]+")
	workLink      = regexp.MustCompile(`\[([^]\n]+)\]\([^)]*\)`)
	workBlock     = regexp.MustCompile(`(?i)^(?:[$%❯]\s|(?:终端|命令|控制台|shell|terminal|console|command|tool|stdout|stderr)\s*(?:输出|记录|日志|output|log|result|[:：])|(?:思考|执行|分析|推理|操作)过程[:：]?|(?:工具调用|调用工具|过程记录)[:：]?|<\s*(?:pre|code|think|thinking|analysis|tool|script)\b)`)
	workCode      = regexp.MustCompile(`(?i)(?:\b(?:const|let|var|func|class|def|import|export|package|return|async|function|public|private|protected)\s+[a-z_$]|[a-z_][a-z0-9_.]*\s*(?:==|!=|\+=|-=|=[^=])|^(?:if|else|for|while|switch|case|except|try|catch)\b.*[:{]|^(?:[+\-]{1,3} |@@|\$\(|//|/\*|\*/)|\b(?:pnpm|npm|git|node|python3?|docker|npx)\s+(?:run|test|build|install|exec|diff|status|push|pull|commit|checkout|add|start|--?\w+))`)
	workTechnical = regexp.MustCompile(`(?i)^(?:[$%>#❯] |\+\+\+ |--- |@@|diff |[{}\[\]<>]|(?:func|const|def|let|var|class|package|import|from|return|export|SELECT|INSERT|UPDATE|DELETE|curl|npm|pnpm|yarn|git|bash|sh|go test|go run|python3?|node|echo|cd|ls|cat|sudo|rm|mkdir|pip|docker)\s|(?:PASS|FAIL|ok|WARN|DEBUG|INFO|ERROR|Traceback)\b|\d\d:\d\d:\d\d|[/~]|\w+@\S+[: ])|[{};]|[\w.]+\([^)]*\)|(?:=>|:=|\s=\s)|(?:api[_ -]?key|token|secret|password|authorization|bearer|密钥|密码)\s*[:=： ]|(?:sk-|ghp_|xox[baprs]-)[a-zA-Z0-9_-]+`)
	workProcess   = regexp.MustCompile(`^(?:我会|我将|我先|接下来我|正在执行|执行命令|运行命令|终端输出|命令输出|工具调用|思考过程|过程记录|I will |I'll |Let me )`)
)

// Apply this at capture, including to titles. Untrusted code and terminal
// blocks are dropped, never transformed into model instructions. Prefer an
// empty excerpt to using a transcript as a fallback.
func workExcerpt(raw string, n int) string {
	var lines []string
	marker := ""
	for line := range strings.SplitSeq(workerText(raw, 32<<10), "\n") {
		text := strings.TrimSpace(line)
		if marker != "" {
			if strings.HasPrefix(text, marker) {
				marker = ""
			}
			continue
		}
		if strings.HasPrefix(text, "```") || strings.HasPrefix(text, "~~~") {
			marker = text[:3]
			continue
		}
		if text == "" || strings.HasPrefix(line, "    ") || strings.HasPrefix(line, "\t") || strings.ContainsAny(line, "\x00\x1b\x1e") {
			continue
		}
		text = strings.TrimLeft(text, "#*-• ")
		if workBlock.MatchString(text) {
			break
		}
		text = strings.TrimSpace(workLink.ReplaceAllString(workInline.ReplaceAllString(text, ""), "$1"))
		if text == "" || strings.Contains(text, "`") || workTechnical.MatchString(text) || workCode.MatchString(text) || workProcess.MatchString(text) {
			continue
		}
		lines = append(lines, strings.Join(strings.Fields(text), " "))
		if len(lines) == 3 {
			break
		}
	}
	return clipWorkText(strings.Join(lines, " "), n)
}

// The final answer is captured separately from UI streaming. Never consume
// delta or history buffers that can contain intermediate steps or tools.
type finalAnswerKey struct{}
type finalAnswer struct{ text string }

func captureFinal(ctx context.Context, text string) {
	if a, _ := ctx.Value(finalAnswerKey{}).(*finalAnswer); a != nil {
		a.text = workExcerpt(text, 460)
	}
}
func (s *AppService) workbenchTurn(ctx context.Context, req TurnRequest, send func(TurnUpdate) error) (TurnResult, error) {
	if s.plugins == nil || !s.plugins.journal.enabled() || req.TabID == "" {
		return StreamTurn(s, ctx, req, send)
	}
	j := &s.plugins.journal
	start := time.Now().UnixMilli()
	request := workExcerpt(req.DisplayPrompt, 240)
	e := workEntry{ID: "chat-" + rand.Text(), Kind: "workbench", Project: filepath.Base(req.Path), Title: cmp.Or(clipWorkText(request, 55), "工作台会话"), Status: "running", At: start, Request: request}
	route := workRoute{Kind: e.Kind, Path: req.Path, Tab: req.TabID, Message: req.MessageID}
	if req.Resume != nil {
		route.Session = "codex:" + req.Resume.ThreadID
	}
	answer := &finalAnswer{}
	ctx = context.WithValue(ctx, finalAnswerKey{}, answer)
	accepted := false
	result, err := StreamTurn(s, ctx, req, func(v TurnUpdate) error {
		if v.Resume != nil {
			route.Session = "codex:" + v.Resume.ThreadID
		}
		if !accepted && (v.Resume != nil || v.Delta != "" && !strings.HasPrefix(v.Delta, CodexWarningPrefix)) {
			accepted = true
			j.record(start, e, route)
		}
		return send(v)
	})
	if result.Rejection != nil || (!accepted && err != nil) {
		return result, err
	}
	e.At = time.Now().UnixMilli()
	switch {
	case result.Interrupted || errors.Is(ctx.Err(), context.Canceled):
		e.Status = "cancelled"
	case err != nil:
		e.Status = "failed"
	default:
		e.Status = "completed"
		e.Result = answer.text
	}
	j.record(start, e, route)
	return result, err
}
func (j *workJournal) recordOrchestration(r *OrchestrationRun) {
	if r.Execution != nil {
		return
	}
	if !j.enabled() || r.Legacy || r.Config.ParentRunID != "" {
		return
	}
	goal := workExcerpt(r.Config.Goal, 240)
	e := workEntry{ID: "orchestration-" + r.ID, Kind: "orchestration", Project: filepath.Base(r.Config.ProjectPath), Title: cmp.Or(clipWorkText(goal, 56), "编排任务"), Request: goal, At: cmp.Or(r.CompletedAt, r.CreatedAt), Status: r.Status}
	if r.CompletedAt > 0 && r.Status == "completed" {
		e.Result = r.journalSummary
	}
	route := workRoute{Kind: e.Kind, Run: r.ID, Path: r.Config.ProjectPath}
	j.record(r.CreatedAt, e, route)
	// A manual board can stay open for weeks. Record new tasks independently
	// of the board creation date. Never read terminal output or worker prompts.
	for i, w := range r.Workers {
		if w.StartedAt == 0 || i >= len(r.Config.Tasks) {
			continue
		}
		task := r.Config.Tasks[i]
		title := workExcerpt(task.Title, 70)
		we := workEntry{ID: "worker-" + r.ID + "-" + w.ID, Kind: e.Kind, Project: filepath.Base(cmp.Or(task.ProjectPath, r.Config.ProjectPath)), Title: cmp.Or(title, "编排子任务"), Status: w.Status, At: cmp.Or(w.CompletedAt, w.StartedAt)}
		// Output is also used as a live transcript. Only a committed worker
		// report is reliable, including when the worker used a terminal.
		if w.CompletedAt != 0 && w.Outcome != "" && w.StopReason == "worker_done" {
			if msg, ok := r.reportFor(w.DispatchID); ok {
				we.Result = workExcerpt(msg.Body, 350)
			}
		}
		route.Task = w.TaskID
		j.record(w.StartedAt, we, route)
	}
}
func automationEntry(d AutomationRunDetail, answer string) workEntry {
	r := d.Run
	e := workEntry{ID: "automation-" + r.ID, Kind: "automation", Project: filepath.Base(r.ProjectPath), Title: cmp.Or(workExcerpt(r.Name, 65), "自动化任务"), Status: r.Status, At: cmp.Or(r.CompletedAt, r.StartedAt), Request: workExcerpt(d.Config.Prompt, 240)}
	if r.Status == "completed" && r.Surface == "chat" {
		e.Result = workExcerpt(answer, 460)
	}
	return e
}
func (s *AppService) recordAutomation(d AutomationRunDetail, answer string) {
	if d.Run.ExecutionTopic != "" {
		return
	}
	if s.plugins == nil || !s.plugins.journal.enabled() {
		return
	}
	e := automationEntry(d, answer)
	s.plugins.journal.record(d.Run.StartedAt, e, workRoute{Kind: e.Kind, Run: d.Run.ID, Task: d.Run.AutomationID})
}
