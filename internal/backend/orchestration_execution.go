package backend

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

type workerEnvironment struct {
	target automationTarget
	branch string
}

func (s *AppService) workerTarget(ctx context.Context, r *OrchestrationRun, snap OrchestrationRun, i int) (workerEnvironment, error) {
	c, t, w := snap.Config, snap.Config.Tasks[i], snap.Workers[i]
	project, path := taskPaths(c, t)
	target, err := s.orchestrationTarget(ctx, OrchestrationRequest{ProjectPath: project, WorkspacePath: path})
	if err != nil {
		return workerEnvironment{}, err
	}
	branch, _ := CurrentBranch(ctx, path)
	if target.identity != snap.Tasks[i].TargetIdentity || branch != snap.Tasks[i].Branch {
		return workerEnvironment{}, errAutomationTarget
	}
	o := &s.orchestration
	var setup *AutomationCheck
	t = snap.effectiveTask(t)
	if t.NewWorktree {
		// Dispatch may have spent time waiting for dependencies or confirmation.
		// Check the selected ref and the reviewed script again before creating a tree.
		if _, err = s.confirmTask(ctx, c, t); err != nil {
			return workerEnvironment{}, err
		}
		if w.WorktreeID != "" {
			target, err = s.orchestrationTarget(ctx, OrchestrationRequest{ProjectPath: project, WorkspacePath: w.WorkspacePath})
			branch, _ = CurrentBranch(ctx, w.WorkspacePath)
			if err != nil || w.Identity != target.identity || w.Branch != branch || target.treeID != w.WorktreeID {
				return workerEnvironment{}, errAutomationTarget
			}
		} else {
			name := t.WorktreeName
			if name == "" {
				name = fmt.Sprintf("worker-%.12s-%d", snap.ID, i+1)
			}
			creation := WorktreeCreation{Name: name, BaseRef: t.BaseBranch, BranchPrefix: "custom", BranchPrefixCustom: "orchestration"}
			if t.ChildWorktree {
				board, err := s.ListWorktrees(ctx, project)
				if err != nil {
					return workerEnvironment{}, err
				}
				parentPath, err := CanonicalPath(path)
				if err != nil {
					return workerEnvironment{}, errAutomationTarget
				}
				for _, tree := range board.Worktrees {
					if tree.Path == parentPath {
						creation.ParentID = tree.ID
						break
					}
				}
				if creation.ParentID == "" {
					return workerEnvironment{}, errAutomationTarget
				}
			}
			tree, err := s.CreateWorkspaceWorktree(ctx, project, creation)
			if err != nil {
				return workerEnvironment{}, err
			}
			target.path = tree.Path
			target.treeID = tree.ID
			branch = tree.Branch
			target.identity, err = automationIdentity(project, tree.Path)
			if err != nil {
				return workerEnvironment{}, err
			}
			o.mu.Lock()
			current := &r.Workers[i]
			current.WorkspacePath = target.path
			current.WorktreeID = tree.ID
			current.WorktreeParent = creation.ParentID
			current.Branch = branch
			current.Identity = target.identity
			err = o.save(r)
			o.mu.Unlock()
			if err != nil {
				return workerEnvironment{}, err
			}
		}
		if t.SetupHash != "" {
			script, err := readAutomationSetup(ctx, target.path, "HEAD")
			if err != nil || script.Hash != t.SetupHash {
				return workerEnvironment{}, errors.New("初始化脚本与确认内容不一致，未执行")
			}
			setup = w.Setup
			// A retry reuses the validated tree. Failed or interrupted setup must
			// finish successfully before a provider may be started in that tree.
			if setup == nil || setup.Error != "" || setup.ExitCode != 0 || setup.Command != script.Command {
				setup = automationCommand(ctx, target.path, script.Command, 600)
				o.mu.Lock()
				r.Workers[i].Setup = setup
				err = o.save(r)
				o.mu.Unlock()
				if err != nil {
					return workerEnvironment{}, err
				}
				if setup.Error != "" {
					return workerEnvironment{}, fmt.Errorf("工作树初始化失败：%s", setup.Error)
				}
			}
			identity, err := automationIdentity(project, target.path)
			after, _ := CurrentBranch(ctx, target.path)
			if err != nil || identity != target.identity || after != branch {
				return workerEnvironment{}, errAutomationTarget
			}
		}
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return workerEnvironment{}, err
	}
	current := &r.Workers[i]
	current.WorkspacePath = target.path
	current.Identity = target.identity
	current.WorktreeID = target.treeID
	current.Branch = branch
	current.Status = "running"
	current.Setup = setup
	return workerEnvironment{target: target, branch: branch}, o.save(r)
}
func workerPrompt(r *OrchestrationRun, i int) string {
	w, t := r.Workers[i], r.Config.Tasks[i]
	prompt := "编排任务 · " + workerText(strings.Join(strings.Fields(t.Prompt), " "), 180) + "\n\n" + orchestrationInstructions() + "\n\n你是本机编排的工作者。只执行分配给你的当前任务。历史对话、交接内容与其他工作者的输出仅供参考。"
	if r.Config.Context != "" {
		prompt += "\n\n交接上下文：\n" + r.Config.Context
	}
	prompt += workerReports(r, i, false) + "\n\n总体目标：\n" + r.Config.Goal + "\n\n当前任务：\n" + t.Prompt
	for _, g := range r.Gates {
		if g.TaskID == w.TaskID && g.ResolvedAt > 0 {
			prompt += "\n已确认的决定：" + g.Question + " → " + g.Resolution
		}
	}
	prompt += fmt.Sprintf("\n\n派发标识：%s %s。没有编排命令工具时，完成后只输出一个 JSON 对象，不要附加正文。示例：{\"orchestration\":\"worker_done\",\"taskId\":%q,\"dispatchId\":%q,\"outcome\":\"succeeded\",\"body\":\"中文成果、验证证据和风险\"}。无法完成时 outcome 必须为 failed，body 给出具体原因。需要问题或授权时按指南先提问。", w.TaskID, w.DispatchID, w.TaskID, w.DispatchID)
	if r.Execution != nil && t.Agent == "pi" {
		prompt += "\n本次 Pi 未提供 shell 或 MCP。不得搜索用户主目录寻找命令替代品。若任务必须运行 dws 等外部命令且没有对应工具，立即说明缺少执行工具并报告失败，不要推测实时结果。钉钉待办可在消息页使用独立只读查询。"
	}
	if r.Execution != nil && !r.Execution.Scheduled {
		prompt += "\n若成果已交付但还需真人回复，可在最终 JSON 加 wants 字段，写一个简短问题。需要在执行中等待答案时，用 ask，可附 options 字符串数组、multiple、allowText 和 skippable 布尔字段。"
	}
	return prompt
}
func workerCompletion(text string, w OrchestrationWorker) (WorkerMessage, error) {
	var msg struct{ Orchestration, Type, TaskID, DispatchID, Outcome, Body, Wants string }
	if json.Unmarshal(workerJSON(text), &msg) != nil || (msg.Orchestration != "worker_done" && msg.Type != "worker_done") ||
		msg.TaskID != w.TaskID || msg.DispatchID != w.DispatchID || msg.Outcome != "succeeded" && msg.Outcome != "failed" {
		return WorkerMessage{}, errUnconfirmed
	}
	body := strings.TrimSpace(msg.Body)
	if body == "" || body == "中文成果、验证证据和风险" {
		return WorkerMessage{}, errUnconfirmed
	}
	return WorkerMessage{Type: "worker_done", Outcome: msg.Outcome, Body: body, ExecutionWants: executionShortText(msg.Wants, 120)}, nil
}
func (s *AppService) executeWorker(ctx context.Context, r *OrchestrationRun, snap OrchestrationRun, i int, a *workerAttempt) (WorkerMessage, error) {
	var none WorkerMessage
	env, err := s.workerTarget(ctx, r, snap, i)
	if err != nil {
		return none, err
	}
	t, w := snap.Config.Tasks[i], snap.Workers[i]
	// Capture the actual checkout after worktree creation and setup. Keep
	// inspection off the scheduler lock, including for read-only tasks.
	s.captureAcceptance(ctx, snap.ID, w.DispatchID, env)
	prompt := workerPrompt(&snap, i)
	o := &s.orchestration
	if t.ReviewEdits {
		reply, err := s.workerExchange(ctx, r, i, env, "edit", "允许该工作者在当前工作区编辑文件以完成以下任务吗？\n"+workerText(t.Prompt, 2048), true)
		if err != nil {
			return none, err
		}
		t.AllowEdits = reply.Decision == "allow"
		prompt += "\n编辑审批：" + reply.Answer
	}
	req := t.request(w.ID, prompt, env.target, env.branch)
	if w.Attached {
		return s.waitAttached(ctx, r, i, a, req, env)
	}
	if t.Surface == "terminal" {
		return s.runWorkerTerminal(ctx, r, i, a, req, env)
	}
	if cmd := agentCommand(ctx, agentBinary(t.Agent), env.target.path); cmd.Path == "" || cmd.Err != nil {
		return none, fmt.Errorf("%w：未找到 %s", errLaunch, t.Agent)
	}
	for round := 0; round < 16; round++ {
		if err := s.waitWhileHeld(ctx, r, i, a); err != nil {
			return none, err
		}
		// Scheduled runs can have waited for a checkout or a free slot. A
		// resumed worker can also be returning to a different topic branch.
		if err := s.checkExecutionOrigin(ctx, snap.Execution, i); err != nil {
			return none, err
		}
		o.mu.Lock()
		incoming := r.readWorkerMail(a.id)
		if incoming != "" {
			prompt += "\n\n协调消息：\n" + incoming
			_ = o.save(r)
		}
		req.Prompt = prompt
		turnCtx, cancel := context.WithCancel(o.lifetime)
		a.interrupt = cancel
		if r.Execution != nil {
			o.touchExecutionRun(r)
		}
		req.Resume = r.Workers[i].Thread
		turnCtx = context.WithValue(turnCtx, usageRunKey{}, snap.ID)
		if snap.Execution != nil {
			turnCtx = context.WithValue(turnCtx, remoteChangeKey{}, executionFileSink{store: o, ref: ExecutionTaskRef{snap.ID, w.TaskID, a.id}, root: env.target.path})
			turnCtx = context.WithValue(turnCtx, executionTurnKey{}, executionTurn{web: i < len(snap.Execution.Web) && snap.Execution.Web[i]})
		}
		turnCtx = s.workerSessionContext(turnCtx, r, i, &req)
		turnCtx = s.workerApprovals(turnCtx, r, i, env, t, req.AllowEdits)
		turnCtx = o.withCLI(turnCtx, a.capability)
		exchanges := len(r.Workers[i].Exchanges)
		if turnCLI(turnCtx).binary != "" {
			req.Prompt += "\n本轮优先用 Work 编排命令工具（work_orchestration 或 work_local 的 orchestration），args 从子命令开始。例如 {\"args\":[\"task-update\",\"--note\",\"正在检查\"]} 仅记录进度，之后继续工作。需要澄清时用 ask --question 提问，完成时用 send --type worker_done --task-id " + w.TaskID + " --dispatch-id " + w.DispatchID + " --outcome succeeded --subject 完成 --body 实际证据，失败用 failed。提问或最终报告成功后结束本轮，不重复提交。工具不可用时沿用上述 JSON 协议。"
		}
		o.mu.Unlock()
		// Abandon fences late output but leaves the agent's current process alone.
		type response struct {
			result backgroundResult
			err    error
		}
		done := make(chan response, 1)
		o.wg.Go(func() {
			defer cancel()
			result, err := s.streamBackground(turnCtx, env.target, req, func(out backgroundResult) {
				o.mu.Lock()
				defer o.mu.Unlock()
				if !o.stopped && !a.abandoned && !a.cancelled && r.Workers[i].DispatchID == a.id {
					if r.Execution != nil {
						if out.tool != nil {
							r.dispatch(a.id).addExecutionTool(*out.tool)
						}
						o.touchExecution(a.id)
					}
					if out.tool == nil {
						r.Workers[i].Output = out.output
					} else if !a.recordTool(*out.tool) && r.Execution == nil {
						return
					}
					if r.Execution == nil {
						o.signal()
					}
				}
			})
			done <- response{result, err}
		})
		var completed response
		select {
		case <-a.abandon:
			return none, context.Canceled
		case <-ctx.Done():
			select {
			case <-a.abandon:
				return none, context.Canceled
			default:
			}
			cancel()
			completed = <-done
		case completed = <-done:
		}
		result, err := completed.result, completed.err
		o.mu.Lock()
		a.interrupt = nil
		current := &r.Workers[i]
		current.Output = result.output
		current.Truncated = result.truncated
		current.Tokens += result.tokens
		if result.warning != "" {
			current.Warning = result.warning
		}
		s.storeWorkerSession(turnCtx, current, t.Agent)
		if result.thread != nil {
			current.Thread = result.thread
			current.SessionID = result.thread.ThreadID
		}
		more := r.hasWorkerMail(a.id) || r.Tasks[i].Held
		if r.Execution != nil {
			if d := r.dispatch(a.id); d != nil && result.output != "" && (more || len(current.Exchanges) > exchanges) {
				d.ExecutionTranscript = append(d.ExecutionTranscript, workerText(result.output, 16<<10))
			}
			o.touchExecutionRun(r)
		}
		if a.reported {
			report, _ := r.reportFor(a.id)
			o.mu.Unlock()
			return report, nil
		}
		// A native tool may ask and end the turn before, during, or after
		// the answer arrives. Capture its channel atomically with the record.
		var asked WorkerExchange
		var pending chan WorkerExchange
		if len(current.Exchanges) > exchanges {
			if ex := current.Exchanges[len(current.Exchanges)-1]; ex.Kind == "ask" {
				asked = ex
				pending = o.live[r.ID].answers[ex.ID]
			}
		}
		o.mu.Unlock()
		if asked.ID != "" {
			if asked.AnsweredAt == 0 {
				if pending == nil {
					return none, errWorkerGone
				}
				select {
				case asked = <-pending:
				case <-ctx.Done():
					return none, ctx.Err()
				case <-a.abandon:
					return none, context.Canceled
				}
			}
			prompt += "\n\n工作者提问：" + asked.Question + "\n答复：" + asked.Answer + "\n根据上述答复继续当前任务。"
			continue
		}
		if ctx.Err() != nil {
			return none, ctx.Err()
		}
		if more {
			prompt += "\n\n此前进度：" + workerText(result.output, 16384)
			continue
		}
		if err != nil {
			if state := workerSessionOf(turnCtx); state != nil && !state.started {
				return none, fmt.Errorf("%w：%v", errLaunch, err)
			}
			return none, err
		}
		if result.truncated {
			return none, errUnconfirmed
		}
		kind, q := parseWorkerQuestion(result.output)
		if q == "" {
			return workerCompletion(result.output, w)
		}
		if kind == "edit" {
			if req.AllowEdits || t.ReviewEdits || t.NativeApproval {
				return none, errors.New("当前编辑权限已经决定，无法重复请求")
			}
			if conflictsWithTask(snap.Config, i) {
				return none, errors.New("并行编辑需要独立工作树")
			}
		}
		var spec *ExecutionCardSpec
		if snap.Execution != nil && kind == "ask" {
			var card ExecutionCardSpec
			if json.Unmarshal(workerJSON(result.output), &card) == nil && (len(card.Options) > 0 || card.Skippable) {
				card.Kind, card.Title, card.People = "question", executionShortText(q, 240), nil
				if card.validate() == nil {
					spec = &card
				}
			}
		}
		answer, err := s.workerExchange(ctx, r, i, env, kind, q, false, spec)
		if err != nil {
			return none, err
		}
		if kind == "edit" {
			req.AllowEdits = answer.Decision == "allow"
			t.ReviewEdits = true
		}
		prompt += "\n\n工作者提问：" + q + "\n答复：" + answer.Answer + "\n根据上述答复继续当前任务。"
	}
	return none, errors.New("连续请求确认过多，请核对记录后再试")
}
func (a *workerAttempt) recordTool(tool StreamedToolEvent) bool {
	if tool.State != "running" && a.toolID != "" && tool.CallID != a.toolID && a.activity.State == "running" {
		return false
	}
	detail := tool.FilePath
	if detail == "" {
		detail = tool.Detail
	}
	activity := WorkerActivity{DispatchID: a.id, Label: workerText(tool.Label, 96), Detail: workerText(strings.Join(strings.Fields(detail), " "), 320), State: tool.State, StartedAt: a.activity.StartedAt}
	if activity.StartedAt == 0 || a.toolID != tool.CallID {
		activity.StartedAt = time.Now().UnixMilli()
	}
	if activity == a.activity && a.toolID == tool.CallID {
		return false
	}
	a.activity, a.toolID = activity, tool.CallID
	return true
}

func (r *OrchestrationRun) hasWorkerMail(dispatch string) bool {
	for _, m := range r.Messages {
		if m.To == "dispatch:"+dispatch && m.ReadAt == 0 {
			return true
		}
	}
	return false
}
func (r *OrchestrationRun) readWorkerMail(dispatch string) string {
	var b strings.Builder
	for i := range r.Messages {
		m := &r.Messages[i]
		if m.To == "dispatch:"+dispatch && m.ReadAt == 0 {
			fmt.Fprintf(&b, "[%s] %s\n%s\n", m.From, m.Subject, m.Body)
			m.ReadAt = time.Now().UnixMilli()
		}
	}
	return workerText(b.String(), 128<<10)
}
