package backend

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
	"runtime"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

// A live background terminal is never an ordinary shell. Only the saved
// agent's argv is launched. The prompt is not an argument or environment value.
type automationTerminal struct {
	ctx                         context.Context
	inputVersion                uint64
	interaction                 terminalInteraction
	detached                    bool
	session                     *PTYSession
	capability                  string
	job                         AutomationTerminalJob
	taskID                      string
	target                      automationTarget
	model, effort               string
	extraArgs                   string
	fast                        bool
	claimed                     bool
	window                      int
	pasted, submitted, finished bool
	result                      chan terminalCompletion
}
type AutomationTerminalJob struct {
	DeliveryID  string `json:"deliveryId"`
	Reused      bool   `json:"reused,omitempty"`
	Interactive bool   `json:"interactive,omitempty"`
	RunID       string `json:"runId"`
	Agent       string `json:"agent"`
	Prompt      string `json:"prompt"`
}
type terminalCompletion struct{ status, output string }

// Keep the project, session and model owned by the saved task. Additional
// arguments go directly to the interactive CLI as argv, never to a shell.
func automationArguments(raw string) ([]string, error) {
	if strings.ContainsAny(raw, "\r\n\x1b") {
		return nil, errors.New("请使用单行终端参数")
	}
	args, err := SplitCommitArguments(raw, runtime.GOOS != "windows")
	if err != nil {
		return nil, err
	}
	for i, arg := range args {
		if i == 0 && !strings.HasPrefix(arg, "-") {
			return nil, errors.New("请填写启动选项，任务内容请写在提示词中")
		}
		flag, _, _ := strings.Cut(arg, "=")
		switch flag {
		case "--model", "-m", "--thinking", "--effort", "--provider", "--models":
			return nil, errors.New("请在智能体选择器中设置模型和推理强度")
		case "--", "-C", "--cwd", "--cd", "--dir", "--project", "--session", "--session-id", "--resume", "--continue", "--print", "--prompt", "--mode", "--output-format":
			return nil, errors.New("该启动选项与自动化的工作区、会话或交互方式冲突")
		}
	}
	return args, nil
}

func (m *automationManager) releaseTerminal(id string) {
	if t := m.terminals[id]; t != nil {
		delete(m.terminals, id)
		t.session.closePTY()
	}
}
func automationTerminalText(text string) string {
	text = strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n"), "\t", "  ")
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if r != '\n' && (r < 32 || r >= 127 && r <= 159) {
			return -1
		}
		return r
	}, text))
}

func (s *AppService) runAutomationTerminal(ctx context.Context, d *AutomationRunDetail, target automationTarget) error {
	m := &s.automations
	r, c := &d.Run, d.Config
	text := automationTerminalText(automationPrompt(d))
	if text == "" {
		return errors.New("终端提示词为空")
	}
	req := TerminalStartRequest{Agent: c.Agent, Model: r.Model, WorkspacePath: target.path, Handoff: &TerminalHandoffOptions{Effort: c.Effort, Fast: c.Fast}}
	args, err := s.terminalModelArgs(req)
	if err != nil {
		return err
	}
	extra, err := automationArguments(c.ExtraAgentArgs)
	if err != nil {
		return err
	}
	args = append(args, extra...)
	s.Projects.Mu.Lock()
	valid := target.valid(s.Projects, target.path)
	s.Projects.Mu.Unlock()
	if !valid {
		return errAutomationTarget
	}
	t := &automationTerminal{ctx: ctx, job: AutomationTerminalJob{RunID: r.ID, Prompt: text, Agent: c.Agent}, target: target, taskID: r.AutomationID, model: r.Model, effort: c.Effort, fast: c.Fast, extraArgs: c.ExtraAgentArgs, result: make(chan terminalCompletion, 1)}
	m.mu.Lock()
	for id, old := range m.terminals {
		if old.taskID != r.AutomationID {
			continue
		}
		// A terminal adopted by a user has already left this map. Only the
		// dedicated, idle PTY for the exact same identity may receive another job.
		if c.ReuseSession && old.target == target && old.job.Agent == c.Agent && old.model == r.Model && old.effort == c.Effort && old.fast == c.Fast && old.extraArgs == c.ExtraAgentArgs && old.finished {
			select {
			case <-old.session.Done:
			default:
				t.session = old.session
				t.job.Reused = true
				r.ReusedFrom = id
				delete(m.terminals, id)
			}
		}
		m.releaseTerminal(id)
	}
	m.mu.Unlock()
	if t.session == nil {
		cmd := agentCommand(context.Background(), agentBinary(c.Agent), target.path, args...)
		if cmd.Path == "" {
			return errors.New("找不到所选智能体的终端命令")
		}
		t.session, err = startPTY(cmd, req, target.path, 120, 34, -1, "auto-"+r.ID, nil)
		if err != nil {
			return err
		}
	}
	d.TerminalID = t.session.ID
	m.mu.Lock()
	m.terminals[r.ID] = t
	m.mu.Unlock()
	if err := m.checkpoint(*d); err != nil {
		m.mu.Lock()
		m.releaseTerminal(r.ID)
		m.mu.Unlock()
		return err
	}
	timer := time.NewTimer(15 * time.Minute)
	defer timer.Stop()
	defer func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if ctx.Err() != nil || d.TerminalID == "" {
			m.releaseTerminal(r.ID)
			d.TerminalID = ""
		}
		t.claimed = true
	}()
	select {
	case result := <-t.result:
		d.Output = result.output
		switch result.status {
		case "completed":
			return nil
		case "occupied":
			return errTerminalOccupied
		case "manual":
			r.Status = "skipped_needs_interactive_auth"
			return errors.New("终端正在等待输入或登录，未自动提交。请打开终端检查。")
		case "waiting":
			return errors.New("终端需要交互，打开终端查看当前进度。")
		default:
			return errors.New("终端已断开，无法确认智能体是否已完成。请打开终端检查。")
		}
	case <-timer.C:
		return errors.New("未在 15 分钟内确认本次终端运行完成，请打开终端查看进度")
	case <-ctx.Done():
		return ctx.Err()
	}
}

// The first connected WebView supplies xterm's decoded live screen. A second
// window, a reload, or a retry can never inject a second copy of the prompt.
func (s *AppService) ClaimAutomationTerminal(ctx context.Context) AutomationTerminalJob {
	if job := s.claimWorkerTerminal(ctx); job.RunID != "" {
		return job
	}
	m := &s.automations
	m.mu.Lock()
	defer m.mu.Unlock()
	for id, t := range m.terminals {
		if !t.claimed && m.live[id] != nil {
			t.claimed = true
			t.window = workspaceWindowID(ctx)
			return t.claimDelivery()
		}
	}
	return AutomationTerminalJob{}
}
func (m *automationManager) claimedTerminal(ctx context.Context, id string) *automationTerminal {
	t := m.terminals[id]
	if t == nil || !t.claimed || t.window != workspaceWindowID(ctx) || m.live[id] == nil {
		return nil
	}
	return t
}

var errTerminalOccupied = errors.New("终端有未发送的输入或画面已变化，已暂停自动派发。请检查输入框后重试。")

func (t *automationTerminal) claimDelivery() AutomationTerminalJob {
	t.job.DeliveryID = rand.Text()
	t.session.inputMu.Lock()
	t.inputVersion = t.session.userInput
	t.session.inputMu.Unlock()
	return t.job
}

func (s *AppService) WatchAutomationTerminal(ctx context.Context, id, deliveryID string, output *mygo.Channel[string]) error {
	return StreamAutomationTerminal(s, ctx, id, deliveryID, output.Send)
}

// A continuation may share the same dispatch ID and PTY. It must have its own
// byte origin, independent of any late writes or callbacks from the last turn.
func StreamAutomationTerminal(s *AppService, ctx context.Context, id, deliveryID string, send func(string) error) error {
	m := &s.automations
	mu, lookup := &m.mu, m.claimedTerminal
	if strings.HasPrefix(id, "dispatch_") {
		mu, lookup = &s.orchestration.mu, s.orchestration.claimedTerminal
	}
	mu.Lock()
	t := lookup(ctx, id)
	if t == nil || deliveryID == "" || deliveryID != t.job.DeliveryID || t.interaction.observed {
		mu.Unlock()
		return errAutomationRunGone
	}
	// Reserve the subscription and its byte origin together. A second watcher
	// must never see the same handoff or read from a replacement session.
	p := t.session
	subID, initial, ch, closed, origin := p.subscribeWithOrigin(true)
	t.interaction = terminalInteraction{origin: origin, observed: true}
	mu.Unlock()
	return streamSubscription(ctx, p, send, subID, initial, ch, closed)
}

// WriteAutomationTerminal accepts only the saved prompt or Enter, once each.
// A stale frame, switched process, user keystroke or cancelled dispatch must
// stop the handoff even if xterm has not rendered the newer output yet.
func (s *AppService) WriteAutomationTerminal(ctx context.Context, id, deliveryID, action string, rendered int64) error {
	m := &s.automations
	mu, lookup := &m.mu, m.claimedTerminal
	worker := strings.HasPrefix(id, "dispatch_")
	if worker {
		mu, lookup = &s.orchestration.mu, s.orchestration.claimedTerminal
	}
	mu.Lock()
	t := lookup(ctx, id)
	if t == nil {
		mu.Unlock()
		return errAutomationRunGone
	}
	p := t.session
	p.inputMu.Lock()
	defer p.inputMu.Unlock()
	input, err := s.deliveryInput(ctx, t, worker, deliveryID, action, rendered)
	mu.Unlock()
	if err != nil {
		return err
	}
	_, err = io.WriteString(p.ptmx, input)
	return err
}

func (s *AppService) deliveryInput(ctx context.Context, t *automationTerminal, worker bool, deliveryID, action string, rendered int64) (string, error) {
	if t.result == nil || t.finished || t.detached || t.ctx == nil || t.ctx.Err() != nil || ctx.Err() != nil || t.job.DeliveryID == "" || t.job.DeliveryID != deliveryID || !t.interaction.observed || t.interaction.id != "" {
		return "", errAutomationRunGone
	}
	if worker {
		if !s.orchestration.canDeliver(t) {
			return "", errWorkerGone
		}
	} else if s.automations.stopped {
		return "", errAutomationRunGone
	}
	p := t.session
	p.Mu.Lock()
	offset, closed := p.outputOffset, p.Closed
	p.Mu.Unlock()
	h := &t.interaction
	if closed || exitedPTY(t) || t.ctx.Err() != nil || ctx.Err() != nil || p.userInput != t.inputVersion || rendered < 0 || offset < h.origin || uint64(rendered) != offset-h.origin {
		return "", errStaleTerminalPrompt
	}
	var input string
	switch {
	case action == "paste" && !t.pasted && rendered > 0:
		t.pasted = true
		h.offset = offset
		input = "\x1b[200~" + t.job.Prompt + "\x1b[201~"
	case action == "submit" && t.pasted && !t.submitted && offset > h.offset:
		t.submitted = true
		input = "\r"
	default:
		return "", errors.New("终端交接步骤无效或已处理")
	}
	return input, nil
}

func (s *AppService) AdvanceAutomationTerminal(ctx context.Context, id, deliveryID, action, text string) error {
	m := &s.automations
	mu, lookup := &m.mu, m.claimedTerminal
	worker := strings.HasPrefix(id, "dispatch_")
	if worker {
		mu, lookup = &s.orchestration.mu, s.orchestration.claimedTerminal
	}
	mu.Lock()
	t := lookup(ctx, id)
	if t == nil || t.result == nil || deliveryID == "" || deliveryID != t.job.DeliveryID {
		mu.Unlock()
		return errAutomationRunGone
	}
	if worker && t.interaction.id != "" && action != "disconnected" && action != "manual" && action != "occupied" {
		mu.Unlock()
		return errors.New("终端仍在等待本人操作")
	}
	idle := action == "completed" || worker && action == "idle"
	if idle && t.submitted || action == "manual" || action == "waiting" || action == "disconnected" || action == "occupied" {
		if action == "occupied" || t.job.Reused && !t.submitted {
			// The screen may include an unsubmitted user draft.
			text = ""
		}
		if len(text) > 256<<10 {
			text = strings.ToValidUTF8(text[len(text)-(256<<10):], "�")
		}
		t.finished = idle
		t.job.DeliveryID = ""
		if worker {
			s.orchestration.recordTerminalOutput(t, text)
			if t.finished {
				s.orchestration.confirmIdle(t)
			}
		}
		select {
		case t.result <- terminalCompletion{action, text}:
		default:
		}
		mu.Unlock()
		return nil
	}
	mu.Unlock()
	return errors.New("终端交接步骤无效或已处理")
}

// Explicitly opening the terminal transfers it permanently to this window.
// No future scheduled job can type into a PTY the user now controls.
func (s *AppService) AdoptAutomationTerminal(ctx context.Context, id string) (TerminalStartResult, error) {
	m := &s.automations
	m.mu.Lock()
	defer m.mu.Unlock()
	t := m.terminals[id]
	if t == nil || m.live[id] != nil {
		return TerminalStartResult{}, errors.New("终端仍在运行或已结束，请刷新运行记录")
	}
	p := s.Projects
	p.Mu.Lock()
	valid := t.target.valid(p, p.activePath(ctx))
	p.Mu.Unlock()
	if !valid {
		return TerminalStartResult{}, errAutomationTarget
	}
	sess := t.session
	select {
	case <-sess.Done:
		delete(m.terminals, id)
		return TerminalStartResult{}, errors.New("终端已结束")
	default:
	}
	mgr := s.ensureTerminals()
	mgr.Mu.Lock()
	sess.WindowID = workspaceWindowID(ctx)
	mgr.Sessions[sess.ID] = sess
	mgr.Mu.Unlock()
	delete(m.terminals, id)
	go func() { <-sess.Done; mgr.Mu.Lock(); delete(mgr.Sessions, sess.ID); mgr.Mu.Unlock() }()
	return TerminalStartResult{ID: sess.ID, Title: terminalTitleFor(sess.Agent, sess.Workspace), Command: agentBinary(sess.Agent)}, nil
}
