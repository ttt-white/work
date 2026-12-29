package backend

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// Reuse the single-window xterm handshake. No shell is started and only the
// backend-owned job text may cross the paste and submit steps.
func (s *AppService) claimWorkerTerminal(ctx context.Context) AutomationTerminalJob {
	o := &s.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	for _, t := range o.terminals {
		if !t.claimed && !t.finished && t.result != nil {
			t.claimed = true
			t.window = workspaceWindowID(ctx)
			return t.claimDelivery()
		}
	}
	return AutomationTerminalJob{}
}
func (o *orchestrationStore) claimedTerminal(ctx context.Context, id string) *automationTerminal {
	for _, t := range o.terminals {
		if t.job.RunID == id && t.claimed && !t.finished && t.window == workspaceWindowID(ctx) {
			return t
		}
	}
	return nil
}
func addOrchestrationEnv(cmd *exec.Cmd, root, key, credential string) {
	addCLIEnv(cmd, orchestrationCLIPath(), root, key, credential)
}
func addCLIEnv(cmd *exec.Cmd, binary, root, key, credential string) {
	cmd.Env = append(cmd.Env, key+"="+credential, "WORK_ORCHESTRATION_PROFILE="+root)
	if binary == "" {
		return
	}
	cmd.Env = append(cmd.Env, "WORK_CLI_COMMAND="+binary)
	for i, pair := range cmd.Env {
		key, path, _ := strings.Cut(pair, "=")
		if strings.EqualFold(key, "PATH") {
			cmd.Env[i] = key + "=" + filepath.Dir(binary) + string(os.PathListSeparator) + path
			return
		}
	}
}

func orchestrationCLIPath() string {
	bin, err := os.Executable()
	if err != nil {
		return ""
	}
	name := appSlug
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	dir := filepath.Dir(bin)
	for _, location := range []string{filepath.Join(dir, "..", "Resources", "bin"), filepath.Join(dir, "bin"), dir} {
		if file, err := os.Stat(filepath.Join(location, name)); err != nil || !file.Mode().IsRegular() {
			continue
		}
		return filepath.Join(location, name)
	}
	return ""
}

// Done also closes when the UI detaches. Only the process waiter can prove exit.
func exitedPTY(t *automationTerminal) bool {
	select {
	case <-t.session.processExited:
		return true
	default:
		return false
	}
}
func (o *orchestrationStore) releasable(w *OrchestrationWorker) (*automationTerminal, error) {
	if w.TakenOver || w.ResourceState == "transferred" || w.StopReason == "abandoned" {
		return nil, errors.New("会话已移交或解除派发，不能关闭")
	}
	if w.TerminalID == "" || w.ClosedAt != 0 || w.Attached {
		return nil, nil
	}
	t := o.terminals[w.TerminalID]
	if t == nil || !w.Owned || t.job.RunID != w.DispatchID {
		return nil, errors.New("release_unknown: 无法确认终端归属，未关闭")
	}
	if !t.finished && !exitedPTY(t) {
		return nil, errors.New("release_unknown: 未确认终端空闲，请接管后检查")
	}
	return t, nil
}
func (o *orchestrationStore) releaseWorker(w *OrchestrationWorker, now int64) error {
	t, err := o.releasable(w)
	if err != nil {
		w.ResourceState = "release_unknown"
		w.ReleaseAt = 0
		return err
	}
	if t != nil {
		if !exitedPTY(t) {
			t.session.closePTY()
			select {
			case <-t.session.processExited:
			case <-time.After(500 * time.Millisecond):
				w.ResourceState = "release_pending"
				w.ReleaseAt = now + 10000
				return errors.New("release_pending: 正在确认进程退出")
			}
		}
		delete(o.terminals, w.TerminalID)
	}
	w.ClosedAt = now
	w.KeepOpen = false
	w.ReleaseAt = 0
	w.Owned = false
	w.ResourceState = "released"
	return nil
}
func workerTerminalArgs(agent string, edits, ask bool, args []string) []string {
	if ask {
		switch agent {
		case "claude":
			return append(args, "--permission-mode", "default", "--strict-mcp-config")
		case "codex":
			return append(args, "--sandbox", "read-only", "--ask-for-approval", "on-request")
		}
	}
	switch agent {
	case "pi":
		tools := "read,grep,find,ls"
		if edits {
			tools += ",edit,write"
		}
		return append(args, "--no-extensions", "--no-mcp", "--no-approve", "--tools", tools)
	case "claude":
		tools := "Read,Grep,Glob"
		if edits {
			tools += ",Edit,Write"
		}
		return append(args, "--tools", tools, "--permission-mode", "dontAsk", "--strict-mcp-config")
	case "codex":
		if edits {
			return append(args, "--sandbox", "workspace-write", "--ask-for-approval", "never")
		}
		return append(args, "--sandbox", "read-only", "--ask-for-approval", "never")
	}
	return args
}
func (s *AppService) runWorkerTerminal(ctx context.Context, r *OrchestrationRun, i int, a *workerAttempt, req TurnRequest, env workerEnvironment) (WorkerMessage, error) {
	var none WorkerMessage
	o := &s.orchestration
	start := TerminalStartRequest{Agent: req.Agent, Model: req.Model, WorkspacePath: req.Path, Handoff: &TerminalHandoffOptions{Effort: req.Effort, Fast: req.Fast}}
	args, err := s.terminalModelArgs(start)
	if err != nil {
		return none, err
	}
	o.mu.Lock()
	ask := r.Config.Tasks[i].NativeApproval
	o.mu.Unlock()
	args = workerTerminalArgs(req.Agent, req.AllowEdits, ask, args)
	permissions := fmt.Sprint(req.AllowEdits, "/", ask)
	s.Projects.Mu.Lock()
	valid := env.target.valid(s.Projects, req.Path) && s.Projects.remotePath == ""
	s.Projects.Mu.Unlock()
	if !valid {
		return none, errAutomationTarget
	}
	o.mu.Lock()
	previous := r.Workers[i].TerminalID
	idle := o.terminals[previous]
	mode := "new"
	t := &automationTerminal{ctx: ctx, job: AutomationTerminalJob{Interactive: true, RunID: a.id, Prompt: automationTerminalText(req.Prompt), Agent: req.Agent}, target: env.target, model: req.Model, effort: req.Effort, fast: req.Fast, capability: a.capability, result: make(chan terminalCompletion, 1)}
	if idle != nil && idle.finished && idle.target == env.target && idle.model == req.Model && idle.job.Agent == req.Agent && idle.effort == req.Effort && idle.fast == req.Fast && idle.extraArgs == permissions {
		select {
		case <-idle.session.Done:
			delete(o.terminals, previous)
		default:
			t.session = idle.session
			t.job.Reused = true
			a.capability = idle.capability
			t.capability = a.capability
			mode = "reused"
		}
	}
	if previous != "" && t.session == nil && idle != nil {
		if idle.finished {
			idle.session.closePTY()
			delete(o.terminals, previous)
		} else {
			o.mu.Unlock()
			return none, errors.New("原终端尚未空闲")
		}
	}
	t.extraArgs = permissions
	o.mu.Unlock()
	if t.session == nil {
		cmd := agentCommand(context.Background(), agentBinary(req.Agent), req.Path, args...)
		if cmd.Err != nil || cmd.Path == "" {
			return none, fmt.Errorf("%w：未找到 %s", errLaunch, req.Agent)
		}
		addOrchestrationEnv(cmd, o.path, "WORK_ORCHESTRATION_CAPABILITY", a.capability)
		t.session, err = startPTY(cmd, start, req.Path, 120, 34, -1, "worker-"+a.id, nil)
		if err != nil {
			return none, fmt.Errorf("%w：%v", errLaunch, err)
		}
	}
	o.mu.Lock()
	w := &r.Workers[i]
	w.TerminalID = t.session.ID
	w.Owned = true
	w.SessionMode = mode
	o.terminals[t.session.ID] = t
	err = o.save(r)
	o.mu.Unlock()
	defer func() {
		o.mu.Lock()
		defer o.mu.Unlock()
		t.claimed = true
		if !a.reported || t.finished {
			t.result = nil
		}
		w := &r.Workers[i]
		if a.abandoned {
			t.detached = true
		}
		if o.terminals[t.session.ID] != t || a.abandoned || w.TakenOver {
			return
		}
		if ctx.Err() != nil || exitedPTY(t) {
			// An explicit cancellation, unlike a timeout or disconnect, requests stop.
			t.finished = true
			_ = o.releaseWorker(w, time.Now().UnixMilli())
		} else if !t.finished {
			w.ResourceState = "release_unknown"
			w.Warning = "无法确认终端空闲，请接管后核对，未自动关闭。"
			w.ReleaseAt = 0
		}
	}()
	if err != nil {
		return none, err
	}
	timer := time.NewTimer(15 * time.Minute)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return none, ctx.Err()
		case <-timer.C:
			return none, errors.New("终端等待超时，结果未确认，请核对进程")
		case <-t.session.Done:
			select {
			case message := <-a.finish:
				return message, nil
			default:
			}
			return none, errWorkerExited
		case message := <-a.finish:
			// worker_done settles the task, not the PTY. Wait for the existing
			// xterm watcher to separately confirm that the agent is idle.
			return message, nil
		case <-a.wake:
			// Never inject mail while a TUI is busy. A subsequent ready screen
			// triggers another single-window handoff. CLI workers can check at once.
		case result := <-t.result:
			idle := result.status == "completed" || result.status == "idle"
			o.mu.Lock()
			w := &r.Workers[i]
			w.Output = result.output
			incoming := ""
			if idle {
				incoming = r.readWorkerMail(a.id)
			}
			snapshot := *w
			o.mu.Unlock()
			if result.status == "occupied" {
				return none, errTerminalOccupied
			}
			if !idle {
				return none, errors.New("终端需要交互或已断开，请接管后检查结果")
			}
			if incoming != "" {
				o.mu.Lock()
				t.interaction = terminalInteraction{}
				t.job.Reused = true
				t.job.Prompt = workerContinuation(snapshot, "收到新的协调消息", incoming)
				t.claimed = false
				t.pasted = false
				t.submitted = false
				t.finished = false
				_ = o.save(r)
				o.mu.Unlock()
				continue
			}
			if result.status == "idle" {
				return none, errUnconfirmed
			}
			if kind, question := terminalQuestion(result.output); question != "" {
				if kind == "edit" {
					return none, errors.New("终端启动后不能修改权限，请确认新的任务授权")
				}
				if _, err := s.workerExchange(ctx, r, i, env, kind, question, false); err != nil {
					return none, err
				}
				o.mu.Lock()
				t.interaction = terminalInteraction{}
				t.job.Reused = true
				t.job.Prompt = workerContinuation(snapshot, "答复已送达", r.readWorkerMail(a.id))
				t.claimed, t.pasted, t.submitted, t.finished = false, false, false, false
				_ = o.save(r)
				o.mu.Unlock()
				continue
			}
			return terminalCompletionMessage(result.output, snapshot)
		}
	}
}

var errWorkerExited = errors.New("终端进程已退出，未确认完成")

func workerContinuation(w OrchestrationWorker, title, messages string) string {
	return automationTerminalText(fmt.Sprintf("%s。请继续当前任务，完成后按原格式报告结果。\n派发标识：%s %s。\n%s", title, w.TaskID, w.DispatchID, messages))
}

// Only consider a standalone response in the new turn. The prompt's examples,
// earlier scrollback and JSON quoted inline in explanatory prose are not reports.
func terminalResponse(text string) string {
	lines := strings.Split(text, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(strings.TrimLeft(lines[i], " \t│┃•●⏺✦✧"))
		if !strings.HasPrefix(line, "{") || !strings.HasSuffix(line, "}") {
			continue
		}
		if json.Valid([]byte(line)) {
			return line
		}
	}
	return ""
}
func terminalQuestion(text string) (string, string) {
	return parseWorkerQuestion(terminalResponse(text))
}
func terminalCompletionMessage(text string, w OrchestrationWorker) (WorkerMessage, error) {
	return workerCompletion(terminalResponse(text), w)
}
func (s *AppService) AdoptOrchestrationTerminal(ctx context.Context, runID, workerID string) (TerminalStartResult, error) {
	o := &s.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	var empty TerminalStartResult
	r := o.runs[runID]
	if r == nil || r.Execution != nil {
		return empty, errRunGone
	}
	i := r.workerIndex(workerID)
	if i < 0 {
		return empty, errWorkerGone
	}
	w := &r.Workers[i]
	t := o.terminals[w.TerminalID]
	if !w.Owned || t == nil || t.job.RunID != w.DispatchID {
		return empty, errors.New("终端已释放或移交")
	}
	s.Projects.Mu.Lock()
	valid := t.target.valid(s.Projects, s.Projects.activePath(ctx))
	s.Projects.Mu.Unlock()
	if !valid {
		return empty, errAutomationTarget
	}
	sess := t.session
	select {
	case <-sess.Done:
		return empty, errors.New("终端已经结束")
	default:
	}
	prev := *w
	w.TakenOver = true
	w.Owned = false
	w.ReleaseAt = 0
	w.KeepOpen = true
	w.ResourceState = "retained"
	if err := o.save(r); err != nil {
		*w = prev
		return empty, err
	}
	delete(o.terminals, sess.ID)
	if live := o.live[runID]; live != nil {
		if a := live.workers[i]; a != nil {
			a.abandoned = true
			a.cancel()
		}
	}
	mgr := s.ensureTerminals()
	mgr.Mu.Lock()
	sess.WindowID = workspaceWindowID(ctx)
	mgr.Sessions[sess.ID] = sess
	mgr.Mu.Unlock()
	go func() { <-sess.Done; mgr.Mu.Lock(); delete(mgr.Sessions, sess.ID); mgr.Mu.Unlock() }()
	return TerminalStartResult{ID: sess.ID, Title: terminalTitleFor(sess.Agent, sess.Workspace), Command: agentBinary(sess.Agent)}, nil
}

// Keep the rendered output available after releasing the PTY. Never archive
// the scrollback of an existing user-owned terminal or an older assignment.
func (o *orchestrationStore) recordTerminalOutput(t *automationTerminal, text string) {
	if t.detached || text == "" {
		return
	}
	for _, r := range o.runs {
		d := r.dispatch(t.job.RunID)
		if d == nil {
			continue
		}
		i := r.taskIndex(d.TaskID)
		if i < 0 {
			return
		}
		w := r.Workers[i]
		if w.Attached || w.TakenOver || !w.Owned || w.DispatchID != d.ID || w.TerminalID != t.session.ID {
			return
		}
		if len(text) > 64<<10 {
			text = strings.ToValidUTF8(text[len(text)-(64<<10):], "�")
		}
		d.TerminalOutput = text
		if d.CompletedAt != 0 {
			_ = o.save(r)
		}
		return
	}
}

// A CLI report may arrive before the TUI returns to its prompt.
func (o *orchestrationStore) confirmIdle(t *automationTerminal) {
	for _, r := range o.runs {
		for i := range r.Workers {
			w := &r.Workers[i]
			if w.TerminalID != t.session.ID || w.DispatchID != t.job.RunID || !w.Owned || w.TakenOver || t.detached || w.ClosedAt > 0 || w.ResourceState != "release_unknown" {
				continue
			}
			w.Warning = ""
			w.ResourceState = "reclaimable"
			if w.KeepOpen {
				w.ResourceState = "retained"
			} else if o.autoRelease && w.CompletedAt > 0 {
				w.ReleaseAt = time.Now().Add(workerReleaseDelay).UnixMilli()
			}
			_ = o.save(r)
			return
		}
	}
}
