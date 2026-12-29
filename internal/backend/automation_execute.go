package backend

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

func runWorkerCommand(cmd *exec.Cmd) error {
	if err := startWorkerCommand(cmd); err != nil {
		return err
	}
	return cmd.Wait()
}

func automationCommand(parent context.Context, dir, command string, seconds int) *AutomationCheck {
	started := time.Now()
	ctx, cancel := context.WithTimeout(parent, time.Duration(seconds)*time.Second)
	defer cancel()
	result := &AutomationCheck{Command: command, ExitCode: -1}
	sh, args := "/bin/sh", []string{"-c", command}
	if runtime.GOOS == "windows" {
		sh, args = "cmd.exe", []string{"/d", "/s", "/c", command}
	}
	cmd := agentCommand(ctx, sh, dir, args...)
	stdout, stderr := &cappedWriter{limit: 4000}, &cappedWriter{limit: 4000}
	cmd.Stdout, cmd.Stderr = stdout, stderr
	err := runWorkerCommand(cmd)
	result.DurationMs = time.Since(started).Milliseconds()
	result.Stdout = strings.ToValidUTF8(stdout.buffer.String(), "�")
	result.Stderr = strings.ToValidUTF8(stderr.buffer.String(), "�")
	result.Truncated = stdout.exceeded || stderr.exceeded
	if cmd.ProcessState != nil {
		result.ExitCode = cmd.ProcessState.ExitCode()
	}
	if err != nil {
		switch {
		case errors.Is(ctx.Err(), context.DeadlineExceeded):
			result.TimedOut = true
			result.Error = fmt.Sprintf("命令在 %d 秒后超时", seconds)
		case ctx.Err() != nil:
			result.Error = "已取消命令"
		case result.ExitCode < 0:
			result.Error = "无法完成命令，请检查本机环境和命令权限"
		default:
			result.Error = fmt.Sprintf("命令退出码为 %d", result.ExitCode)
		}
	}
	return result
}

func (s *AppService) automationModel(ctx context.Context, c AutomationConfig) (Model, error) {
	lookup := func() (Model, error) {
		if c.Model != "" {
			return s.Models.Lookup(c.Agent, c.Model, c.Effort)
		}
		s.Models.mu.RLock()
		defer s.Models.mu.RUnlock()
		var first Model
		for _, model := range s.Models.Models {
			if model.Agent == c.Agent {
				if model.Default {
					return model, nil
				}
				if first.Value == "" {
					first = model
				}
			}
		}
		if first.Value != "" {
			return first, nil
		}
		return Model{}, errors.New("未发现此智能体的可用模型，请检查本机 CLI 和登录状态")
	}
	model, err := lookup()
	if err != nil {
		// A startup catch-up can precede the first WebView catalog request.
		if _, probeErr := s.Catalog(ctx); probeErr != nil {
			return Model{}, probeErr
		}
		model, err = lookup()
	}
	return model, err
}

func (s *AppService) executeAutomation(ctx context.Context, a Automation, d AutomationRunDetail) {
	m := &s.automations
	c := a.Config
	r := &d.Run
	answer := &finalAnswer{}
	if s.plugins != nil && (s.plugins.journal.enabled() || c.PluginAction != "" && c.plan() == "") {
		ctx = context.WithValue(ctx, finalAnswerKey{}, answer)
	}
	defer func() {
		if ctx.Err() != nil {
			r.Status = "cancelled"
			r.Error = "运行已取消"
			if c.Surface == pluginSurface {
				r.Error = "已停止后台动作，已经完成的操作不会撤销。"
			}
			if c.Surface == buildSurface {
				r.Error = "后台执行已停止。已提交的 Jenkins 构建不会取消，请在构建中心核对。"
			}
		}
		if r.active() {
			r.Status = "dispatch_failed"
			if r.Error == "" {
				r.Error = "运行未完成"
			}
		}
		r.CompletedAt = time.Now().UnixMilli()
		if r.Status == "completed" && c.PluginAction != "" && !c.background() {
			r.PluginResult = pluginActionRunning
		}
		if m.checkpoint(d) == nil {
			s.recordAutomation(d, answer.text)
			if ctx.Err() == nil && retryAllowed(c, *r) {
				s.retryAutomation(a, *r)
			}
			if r.PluginResult != "" {
				s.finishPluginAction(ctx, d, answer.text)
			}
		}
	}()
	r.Status = "dispatching"
	r.StartedAt = time.Now().UnixMilli()
	if ctx.Err() != nil || m.checkpoint(d) != nil {
		return
	}
	s.recordAutomation(d, "")
	if a.Execution != nil {
		r.Error = "此记录已由独立插件接管"
		return
	}
	target, err := s.automationTarget(ctx, c)
	if err != nil || target.identity != a.TargetIdentity {
		r.Status = "skipped_unavailable"
		r.Error = errAutomationTarget.Error()
		if err != nil {
			r.Error = err.Error()
		}
		return
	}
	// A manual run deliberately overrides the precondition. Scheduled checks run
	// in the existing checkout, before allocating a fresh worktree or an agent.
	if r.Trigger == "scheduled" && c.Precheck != "" {
		d.Precheck = automationCommand(ctx, target.path, c.Precheck, c.PrecheckTimeoutSeconds)
		if d.Precheck.Error != "" {
			r.Status = "skipped_precheck"
			r.Error = "运行前检查未通过，" + d.Precheck.Error
			return
		}
	}
	if ctx.Err() != nil {
		return
	}
	if c.background() {
		if s.plugins == nil || !s.currentActionRun(d) {
			r.Error = errActionUnavailable.Error()
			return
		}
		r.Status = "dispatched"
		if m.checkpoint(d) != nil {
			return
		}
		d.Output, err = s.plugins.runBackground(ctx, d)
		if err != nil {
			r.Error = err.Error()
			return
		}
		r.Status = "completed"
		return
	}
	model, err := s.automationModel(ctx, c)
	if err != nil {
		r.Status = "skipped_unavailable"
		r.Error = err.Error()
		return
	}
	r.Model = model.Value
	s.Projects.Mu.Lock()
	valid := target.valid(s.Projects, target.path)
	s.Projects.Mu.Unlock()
	if !valid {
		r.Error = errAutomationTarget.Error()
		return
	}
	if c.WorkspaceMode == "new_per_run" {
		tree, err := s.CreateWorkspaceWorktree(ctx, target.project, WorktreeCreation{Name: fmt.Sprintf("%s-%d", c.Name, r.Number), BaseRef: c.BaseBranch, BranchPrefix: "custom", BranchPrefixCustom: "automation"})
		if err != nil {
			r.Error = err.Error()
			return
		}
		target.path = tree.Path
		target.treeID = tree.ID
		r.WorkspacePath = tree.Path
		r.WorktreeID = tree.ID
		r.Branch = tree.Branch
		target.identity, err = automationIdentity(target.project, target.path)
		if err != nil {
			r.Error = err.Error()
			return
		}
		if m.checkpoint(d) != nil {
			return
		}
		if c.SetupHash != "" {
			setup, err := readAutomationSetup(ctx, tree.Path, "HEAD")
			if err != nil || setup.Hash != c.SetupHash {
				d.Warning = "新工作树的初始化脚本与确认内容不一致，已跳过初始化。"
			} else {
				d.Setup = automationCommand(ctx, tree.Path, setup.Command, 600)
				if d.Setup.Error != "" {
					r.Error = "工作树初始化失败，" + d.Setup.Error
					return
				}
			}
		}
	}
	if ctx.Err() != nil {
		return
	}
	r.WorkspacePath = target.path
	r.WorktreeID = target.treeID
	r.Branch, _ = CurrentBranch(ctx, target.path)
	r.Status = "dispatched"
	if m.checkpoint(d) != nil {
		return
	}
	if c.Workflow != "" {
		err = s.runWorkflow(ctx, &d, a.Execution)
	} else if c.Surface == "terminal" {
		err = s.runAutomationTerminal(ctx, &d, target)
	} else {
		err = s.runAutomationChat(ctx, &d, target)
	}
	if err != nil {
		r.Error = err.Error()
		if errors.Is(err, errResourceInterrupt) {
			r.Status = "cancelled"
		}
		return
	}
	if r.Status == "dispatched" {
		r.Status = "completed"
	}
}

func automationPrompt(d *AutomationRunDetail) string {
	text := d.Config.Prompt
	if d.Run.RerunOf != "" && !strings.HasPrefix(text, "/") {
		zone := d.Config.Timezone
		if zone == "" {
			zone = "本机时区"
		}
		text += fmt.Sprintf("\n\n[本次重跑对应 %s 的计划（%s）。请按当时的日期理解任务中的“今天”和“昨天”。]", time.UnixMilli(d.Run.ScheduledFor).UTC().Format(time.RFC3339), zone)
	}
	return text
}

func (m *automationManager) previousChat(run AutomationRun) (AutomationRunDetail, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, prev := range m.state.Runs {
		if prev.AutomationID != run.AutomationID || prev.ID == run.ID || prev.Status != "completed" {
			continue
		}
		if prev.WorkspacePath != run.WorkspacePath || prev.ProjectPath != run.ProjectPath || prev.WorktreeID != run.WorktreeID || prev.Agent != run.Agent || prev.Model != run.Model || prev.Surface != "chat" {
			break
		}
		d, err := m.detail(prev)
		return d, err == nil
	}
	return AutomationRunDetail{}, false
}

func (s *AppService) runAutomationChat(ctx context.Context, d *AutomationRunDetail, target automationTarget) error {
	c, r := d.Config, &d.Run
	req := TurnRequest{TabID: "automation-" + r.ID, Agent: c.Agent, Model: r.Model, Effort: c.Effort, Fast: c.Fast, AllowEdits: c.AllowEdits, Path: target.path, Branch: r.Branch, Prompt: automationPrompt(d)}
	m := &s.automations
	if c.ReuseSession {
		if prev, ok := m.previousChat(*r); ok {
			if c.Agent == "codex" && prev.Thread != nil {
				if _, err := prev.Thread.validate(target.path); err == nil {
					req.Resume = prev.Thread
					r.ReusedFrom = prev.Run.ID
				}
			}
			if req.Resume == nil && !strings.HasPrefix(req.Prompt, "/") && prev.Output != "" && len(prev.Output)+len(prev.Config.Prompt) < 160000 {
				if c.Agent == "codex" {
					req.History = []SessionMessagePreview{{Role: "user", Text: prev.Config.Prompt}, {Role: "assistant", Text: prev.Output}}
				} else {
					prior := "用户：" + prev.Config.Prompt + "\n\n助手：" + prev.Output
					if c.Agent == "antigravity" {
						prior = strings.ReplaceAll(prior, "/", "/\u200b")
					}
					req.Prompt = "以下为上次运行的对话记录，仅作上下文：\n" + prior + "\n\n当前请求：" + req.Prompt
				}
				r.ReusedFrom = prev.Run.ID
			}
		}
	}
	result, err := s.streamBackground(ctx, target, req, func(out backgroundResult) { m.publishOutput(r.ID, out) })
	result.apply(d)
	return err
}
