package backend

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"ttjl/work/internal/orchestration"
	"unicode/utf8"
)

func (r *OrchestrationRun) dependencyIDs(t WorkerTask) []string {
	ids := []string{}
	for _, d := range t.DependsOn {
		ids = append(ids, r.Tasks[d].ID)
	}
	return ids
}
func (r *OrchestrationRun) setDeps(t *WorkerTask, raw string) error {
	var ids []string
	if json.Unmarshal([]byte(raw), &ids) != nil || ids == nil {
		return errors.New("--deps 应为任务 ID 组成的 JSON 数组")
	}
	t.DependsOn = []int{}
	for _, id := range ids {
		i := r.taskIndex(id)
		if i < 0 {
			return errors.New("依赖的任务不在本次运行中")
		}
		if !slices.Contains(t.DependsOn, i) {
			t.DependsOn = append(t.DependsOn, i)
		}
	}
	return nil
}
func (q *cliSession) taskRow(i int) Frame {
	r, c := q.run, q.cmd
	t, w, spec := r.Tasks[i], r.Workers[i], r.Config.Tasks[i]
	out := Frame{"id": t.ID, "taskId": t.ID, "runId": r.ID, "title": cmp.Or(spec.Title, truncateRunes(spec.Prompt, 80)), "status": t.Status, "deps": r.dependencyIDs(spec), "dispatchId": t.DispatchID, "note": w.Note}
	if spec.Agent != "" {
		out["agent"], out["model"], out["surface"] = spec.Agent, spec.Model, spec.Surface
	}
	if c.Has("full") || c.Has("brief") {
		out["spec"] = spec.Prompt
		out["result"] = t.Result
		out["parent"] = spec.ParentID
		if c.Has("brief") {
			out["spec"] = truncateRunes(strings.Join(strings.Fields(spec.Prompt), " "), 160)
		}
	}
	return out
}
func (q *cliSession) createTask(ctx context.Context) (int, error) {
	c, r := q.cmd, q.run
	a := c.Args
	if len(r.Tasks) >= workerLimit || r.CompletedAt > 0 || r.Status == "summarizing" {
		return -1, errors.New("运行已结束、正在汇总或已达任务上限")
	}
	spec := WorkerTask{Title: cmp.Or(a["task-title"], a["display-name"]), Prompt: strings.TrimSpace(a["spec"]), ParentID: a["parent"], DependsOn: []int{}}
	if spec.Prompt == "" || len(spec.Prompt) > 64<<10 || len(spec.Title) > 1024 {
		return -1, errors.New("请填写有效的 --spec 和任务标题")
	}
	if q.coordinator != nil && slices.ContainsFunc(r.Config.Tasks, func(existing WorkerTask) bool { return strings.TrimSpace(existing.Prompt) == spec.Prompt }) {
		return -1, errors.New("此任务已在计划中，请使用已有任务标识")
	}
	if spec.ParentID != "" {
		prefs, err := q.store.workerPreferences()
		if err != nil {
			return -1, err
		}
		if err := r.validateParent(spec.ParentID, -1, prefs.NestedWorkerMaxDepth); err != nil {
			return -1, err
		}
	}
	if c.Has("deps") {
		if err := r.setDeps(&spec, a["deps"]); err != nil {
			return -1, err
		}
	}
	i := len(r.Tasks)
	if q.coordinator != nil && c.Name == "task-create" {
		// A conversation cannot leave a task without an executor when the
		// review ends. Stage a read-only assignment with the same gate checks
		// as a new task from the coordinator's structured decision.
		source := r.coordinatorWorker("", "")
		spec.Agent, spec.Model, spec.Effort, spec.Fast, spec.Surface = source.Agent, source.Model, source.Effort, source.Fast, source.Surface
		if err := q.service.changeTask(ctx, r, "", spec, false); err != nil {
			return -1, err
		}
		r.readyTasks()
		return i, nil
	}
	id := "task_" + rand.Text()
	r.Tasks = append(r.Tasks, OrchestrationTask{ID: id, Status: "pending", Manual: true})
	r.Config.Tasks = append(r.Config.Tasks, spec)
	r.Workers = append(r.Workers, newWorker(id))
	r.readyTasks()
	return i, nil
}
func (q *cliSession) taskCommand(ctx context.Context) (any, error) {
	c, r := q.cmd, q.run
	a := c.Args
	switch c.Name {
	case "task-list":
		rows := []Frame{}
		for i, t := range r.Tasks {
			if c.Has("ready") && (t.Status != "ready" || t.DispatchID != "") || c.Has("status") && a["status"] != t.Status {
				continue
			}
			rows = append(rows, q.taskRow(i))
		}
		return page(c, "tasks", rows), nil
	case "task-create":
		i, err := q.createTask(ctx)
		if err != nil {
			return nil, err
		}
		return q.taskRow(i), nil
	}
	if c.Has("note") {
		if q.workerRun == nil || c.Has("status") || c.Has("id") && a["id"] != r.Tasks[q.workerIndex].ID || c.Has("spec") || c.Has("deps") || utf8.RuneCountInString(a["note"]) > 500 {
			return nil, errors.New("进度仅允许当前工作者更新，最多 500 字")
		}
		r.Workers[q.workerIndex].Note = a["note"]
		return q.taskRow(q.workerIndex), nil
	}
	if q.workerRun != nil {
		return nil, errors.New("工作者只能用 --note 报告进度")
	}
	i := r.taskIndex(a["id"])
	if i < 0 {
		return nil, errors.New("任务不存在")
	}
	w, t := &r.Workers[i], &r.Tasks[i]
	if w.Status != "queued" || t.DispatchID != "" || r.blocked(t.ID) || r.CompletedAt != 0 {
		return nil, errors.New("无法更改已派发、已结束或有未决关卡的任务")
	}
	if c.Has("deps") {
		if err := r.setDeps(&r.Config.Tasks[i], a["deps"]); err != nil {
			return nil, err
		}
		if err := validateGraph(r.Config.Tasks); err != nil {
			return nil, err
		}
	}
	if c.Has("spec") {
		if len(a["spec"]) > 64<<10 || strings.TrimSpace(a["spec"]) == "" {
			return nil, errors.New("任务内容无效")
		}
		r.Config.Tasks[i].Prompt = a["spec"]
	}
	switch status := a["status"]; status {
	case "":
		if !c.Has("deps") && !c.Has("spec") {
			return nil, errors.New("请提供 --status、--spec 或 --deps")
		}
	case "pending", "ready", "blocked":
		if status == "ready" {
			if ready, _ := r.dependencies(i); !ready {
				return nil, errors.New("前置任务未完成")
			}
		}
		t.Status = status
		t.Held = status == "blocked"
		t.Result = a["result"]
	case "failed", "completed":
		if !t.Manual || status == "completed" && strings.TrimSpace(a["result"]) == "" {
			return nil, errors.New("只能为尚未派发的手动任务登记结果")
		}
		if ready, _ := r.dependencies(i); !ready && status == "completed" {
			return nil, errors.New("前置任务未完成")
		}
		t.Result = a["result"]
		t.Status = status
		w.CompletedAt = time.Now().UnixMilli()
		w.ClosedAt = w.CompletedAt
		w.Status = status
		w.Output = t.Result
	default:
		return nil, errors.New("只有派发能将任务设为 dispatched")
	}
	r.readyTasks()
	q.schedule = true
	return q.taskRow(i), nil
}
func (q *cliSession) assignment(ctx context.Context, i int) (WorkerTask, error) {
	c, r := q.cmd, q.run
	a := c.Args
	t := r.Config.Tasks[i]
	previous := t
	if q.coordinator != nil && c.Has("task") && t.Agent != "" && !c.Has("terminal") && !c.Has("worktree") && !c.Has("model") && !c.Has("effort") && !c.Has("surface") && !c.Has("allow-edits") && !c.Has("review-edits") && !c.Has("ask-permission") && (!c.Has("agent") || a["agent"] == t.Agent) {
		err := q.service.resolveWorkerTask(&t)
		return t, err
	}
	t.Agent = a["agent"]
	t.Model, t.Effort, t.Fast = a["model"], a["effort"], false
	t.Surface = cmp.Or(a["surface"], "terminal")
	if q.coordinator != nil {
		source := previous
		if source.Agent == "" || t.Agent != "" && t.Agent != source.Agent || c.Has("surface") && a["surface"] != source.Surface {
			source = r.coordinatorWorker(cmp.Or(t.Agent, previous.Agent), a["surface"])
		}
		t.Agent = cmp.Or(t.Agent, source.Agent)
		t.Surface = cmp.Or(a["surface"], source.Surface, "chat")
		if !c.Has("model") && t.Agent == source.Agent {
			t.Model, t.Effort, t.Fast = source.Model, source.Effort, source.Fast
		}
	}
	t.AllowEdits = c.Has("allow-edits")
	t.ReviewEdits = c.Has("review-edits")
	t.NativeApproval = c.Has("ask-permission")
	if c.Has("retry-of") && !c.Has("terminal") {
		t.Agent = cmp.Or(t.Agent, previous.Agent)
		t.Surface = cmp.Or(a["surface"], previous.Surface, "terminal")
		if previous.Agent == t.Agent && !c.Has("model") {
			t.Model, t.Effort, t.Fast = previous.Model, previous.Effort, previous.Fast
		}
		if previous.Agent == t.Agent && previous.Surface == t.Surface && !c.Has("worktree") && !c.Has("repo") && !t.needsExclusiveAccess() {
			t.NativeApproval = previous.NativeApproval
			t.AllowEdits, t.ReviewEdits = previous.AllowEdits, previous.ReviewEdits
		}
	}
	if c.Has("terminal") || c.Name == "dispatch" {
		id := cmp.Or(a["terminal"], a["to"])
		if id == "" || t.Model != "" || t.Effort != "" || c.Has("repo") || c.Has("worktree") || t.NativeApproval || t.AllowEdits || t.ReviewEdits {
			return t, errors.New("使用已有终端时由终端决定模型、工作区和权限")
		}
		return q.attachSpec(i, id, t)
	}
	if !orchestration.Agent(t.Agent) {
		return t, errors.New("请选择 --agent pi、claude、codex 或 antigravity")
	}
	if t.Effort != "" && t.Model == "" {
		return t, errors.New("指定 --effort 时还需提供 --model")
	}
	if t.ReviewEdits {
		prefs, err := q.store.workerPreferences()
		if err != nil || !prefs.CoordinatorApprovalsEnabled {
			return t, errors.New("请先启用协调者审批")
		}
	}
	if err := q.service.resolveWorkerTask(&t); err != nil {
		return t, err
	}
	if c.Has("repo") {
		if c.Has("retry-of") && !c.Has("worktree") {
			return t, errors.New("更换项目重试请明确选择 --worktree")
		}
		t.ProjectPath, t.WorkspacePath = q.project(a["repo"])
	}
	project, path := taskPaths(r.Config, t)
	if !c.Has("worktree") && c.Has("retry-of") {
		return t, nil
	}
	if c.Has("retry-of") {
		w := &r.Workers[i]
		w.WorkspacePath, w.WorktreeID, w.Identity, w.Branch = "", "", "", ""
		w.Setup = nil
		w.WorktreeParent = ""
	}
	t.NewWorktree = false
	t.ChildWorktree = false
	t.WorktreeName = ""
	t.SetupHash = ""
	t.BaseBranch = ""
	t.ProjectPath = project
	t.WorkspacePath = path
	switch selector := a["worktree"]; selector {
	case "", "current":
	case "new-child", "new-top-level":
		t.NewWorktree = true
		t.ChildWorktree = selector == "new-child"
		t.WorktreeName = cmp.Or(a["name"], a["display-name"])
		t.Comment = a["comment"]
		t.BaseBranch = a["base-branch"]
		if t.BaseBranch == "" {
			t.BaseBranch, _ = ScopeBase(ctx, project, "")
		}
		if !strings.HasPrefix(t.BaseBranch, "refs/") {
			t.BaseBranch = "refs/heads/" + t.BaseBranch
		}
		switch a["setup"] {
		case "run":
			setup, err := q.service.PreviewAutomationSetup(ctx, project, t.BaseBranch)
			if err != nil {
				return t, err
			}
			if a["setup-hash"] != "" && a["setup-hash"] != setup.Hash {
				return t, errors.New("初始化脚本已变化")
			}
			t.SetupHash = setup.Hash
		case "", "skip", "inherit":
		default:
			return t, errors.New("--setup 应为 run、skip 或 inherit")
		}
	default:
		board, err := q.service.ListWorktrees(ctx, project)
		if err != nil {
			return t, err
		}
		t.WorkspacePath = ""
		for _, tree := range board.Worktrees {
			if selector == tree.Path || selector == tree.ID || selector == tree.Branch {
				t.WorkspacePath = tree.Path
				break
			}
		}
		if t.WorkspacePath == "" {
			return t, errAutomationTarget
		}
	}
	if !t.NewWorktree && (a["setup"] == "run" || a["base-branch"] != "") {
		return t, errors.New("只有新工作树可执行初始化或指定基础分支")
	}
	return t, nil
}
func (q *cliSession) nested(ctx context.Context) error {
	r := q.workerRun
	w := r.Workers[q.workerIndex]
	if q.cmd.Has("task") || !q.cmd.Has("spec") {
		return errors.New("请求助手必须使用 --spec")
	}
	prefs, err := q.store.workerPreferences()
	if err != nil {
		return err
	}
	if w.Status != "running" && w.Status != "waiting" {
		return errors.New("当前工作者不能请求助手")
	}
	if r.Depth >= prefs.NestedWorkerMaxDepth {
		return fmt.Errorf("已达到嵌套层数上限 %d", prefs.NestedWorkerMaxDepth)
	}
	project, _ := taskPaths(r.Config, r.Config.Tasks[q.workerIndex])
	goal := q.cmd.Args["spec"]
	config := OrchestrationRequest{Goal: goal, ProjectPath: project, WorkspacePath: w.WorkspacePath, RequestID: "cli_" + rand.Text(), ParentRunID: r.ID, ParentWorkerID: w.ID, SourceTab: r.Config.SourceTab, Mode: "handoff", Concurrency: orchestration.DefaultConcurrency, Coordinator: r.Config.Coordinator}
	q.run = &OrchestrationRun{Config: config, Status: "running", Depth: r.Depth + 1, ID: "run_" + rand.Text(), CreatedAt: time.Now().UnixMilli(), TargetIdentity: w.Identity, Branch: w.Branch}
	return nil
}
func (q *cliSession) startWorker(ctx context.Context) (any, error) {
	if q.workerRun != nil {
		if err := q.nested(ctx); err != nil {
			return nil, err
		}
	}
	r, c := q.run, q.cmd
	a := c.Args
	i := r.taskIndex(a["task"])
	if c.Has("spec") {
		var err error
		i, err = q.createTask(ctx)
		if err != nil {
			return nil, err
		}
	}
	if i < 0 {
		return nil, errors.New("请提供 --task 或 --spec")
	}
	if c.Has("retry-of") {
		if q.owner != "local" && c.Has("reset-breaker") {
			return nil, errors.New("只有本机用户可确认重试已取消或暂停的派发")
		}
		if err := q.service.retryTask(ctx, r, r.Tasks[i].ID, a["retry-of"], c.Has("reset-breaker")); err != nil {
			return nil, err
		}
		r.readyTasks()
	}
	task, w := &r.Tasks[i], &r.Workers[i]
	if r.CompletedAt > 0 || r.Status == "summarizing" || w.Status != "queued" || task.Status != "ready" || task.DispatchID != "" || r.blocked(task.ID) {
		return nil, errors.New("任务还未就绪，已派发或正等待决定")
	}
	t, err := q.assignment(ctx, i)
	if err != nil {
		return nil, err
	}
	check, err := q.service.confirmTask(ctx, r.Config, t)
	if err != nil {
		return nil, err
	}
	if err := q.store.checkHelperWorkspace(r, t, check); err != nil {
		return nil, err
	}
	if r.TargetIdentity != "" && r.Config.ProjectPath == t.ProjectPath && r.Config.WorkspacePath == t.WorkspacePath && (r.TargetIdentity != check.TargetIdentity || r.Branch != check.Branch) {
		return nil, errAutomationTarget
	}
	if q.coordinator != nil && task.TargetIdentity != "" && t.ProjectPath == r.Config.Tasks[i].ProjectPath && t.WorkspacePath == r.Config.Tasks[i].WorkspacePath && (task.TargetIdentity != check.TargetIdentity || task.Branch != check.Branch) {
		return nil, errAutomationTarget
	}
	approved := q.owner == "local" || r.approved(t, check)
	if q.owner != "local" && (w.Attached || w.Owned) {
		return nil, errors.New("请由用户确认接入已有终端")
	}
	if q.workerRun != nil {
		parent := q.workerRun
		pt := parent.Config.Tasks[q.workerIndex]
		pw := parent.Workers[q.workerIndex]
		within := t.Agent == pt.Agent && t.Model == pt.Model && t.Effort == pt.Effort && t.Surface == pt.Surface && check.TargetIdentity == pw.Identity && check.Branch == pw.Branch && !t.NewWorktree && !t.ReviewEdits && (!t.NativeApproval || pt.NativeApproval) && (!t.AllowEdits || pt.AllowEdits)
		approved = within || parent.approved(r.effectiveTask(t), check)
	}
	check.ID = task.ID
	check.Status = "ready"
	*task = check
	r.Config.Tasks[i] = t
	if approved {
		r.grant(t, check)
	} else if err := q.service.requestWorkerScope(ctx, r, i, nil, nil); err != nil {
		return nil, err
	}
	w.KeepOpen = w.KeepOpen || c.Has("keep-open")
	r.reserveDispatch(i)
	if r.Config.Coordinator.Agent == "" {
		r.Config.Coordinator = WorkerTask{Agent: t.Agent, Model: t.Model, Effort: t.Effort, Surface: "chat"}
	}
	q.schedule = true
	out := Frame{"id": task.DispatchID, "dispatchId": task.DispatchID, "taskId": task.ID, "workerId": w.ID, "runId": r.ID, "status": "queued", "surface": t.Surface, "agent": t.Agent, "model": t.Model, "effort": t.Effort, "terminalId": w.TerminalID}
	if !approved {
		out["status"] = "blocked"
		out["gateId"] = r.Gates[len(r.Gates)-1].ID
	}
	if t.NewWorktree {
		out["baseRef"] = t.BaseBranch
		out["name"] = t.WorktreeName
		out["setup"] = t.SetupHash != ""
	}
	if c.Has("full") {
		out["launch"] = Frame{"requested": Frame{"agent": a["agent"], "model": a["model"], "effort": a["effort"]}, "effective": Frame{"agent": t.Agent, "model": t.Model, "effort": t.Effort, "surface": t.Surface}}
	}
	if c.Has("return-preamble") || c.Has("dry-run") {
		out["preamble"] = workerPrompt(r, i)
	}
	q.linkQuestion(r.dispatch(task.DispatchID), out)
	return out, nil
}
func (q *cliSession) workerCommand(ctx context.Context) (any, error) {
	c, r := q.cmd, q.run
	a := c.Args
	switch c.Name {
	case "worker-start", "dispatch":
		return q.startWorker(ctx)
	case "worker-list":
		rows := []Frame{}
		for _, run := range q.allRuns() {
			for i, w := range run.Workers {
				if w.DispatchID == "" || c.Has("terminal-state") && a["terminal-state"] != w.ResourceState {
					continue
				}
				rows = append(rows, Frame{"id": w.ID, "taskId": w.TaskID, "dispatchId": w.DispatchID, "runId": run.ID, "status": w.Status, "agent": run.Config.Tasks[i].Agent, "note": w.Note, "terminalState": w.ResourceState, "terminalId": w.TerminalID})
			}
		}
		return page(c, "workers", rows), nil
	case "dispatch-show":
		i := r.taskIndex(a["task"])
		if i < 0 {
			return nil, errWorkerGone
		}
		a["dispatch"] = r.Tasks[i].DispatchID
	}
	d := r.dispatch(a["dispatch"])
	if d == nil {
		return nil, errors.New("找不到派发记录")
	}
	i := r.taskIndex(d.TaskID)
	if i < 0 {
		return nil, errWorkerGone
	}
	w := &r.Workers[i]
	current := w.DispatchID == d.ID
	if q.workerRun != nil && q.workerIndex != i {
		return nil, errors.New("只能查询当前工作者")
	}
	switch c.Name {
	case "worker-show", "dispatch-show", "brief":
		out := Frame{"dispatch": *d, "dispatchId": d.ID, "taskId": d.TaskID, "runId": r.ID, "status": d.Status}
		if current {
			out["worker"] = w
			out["terminalState"] = w.ResourceState
			out["terminalId"] = w.TerminalID
			if c.Has("preamble") || c.Name == "brief" {
				out["preamble"] = workerPrompt(r, i)
			}
		}
		return out, nil
	case "worker-read":
		text, source := d.Result, "transcript"
		if current {
			text = w.Output
		}
		if c.Has("source") && !slices.Contains([]string{"auto", "transcript", "terminal"}, a["source"]) {
			return nil, errors.New("输出来源无效")
		}
		if d.TerminalOutput != "" && a["source"] != "transcript" {
			text, source = d.TerminalOutput, "terminal"
		} else if t := q.store.terminals[w.TerminalID]; current && t != nil && t.job.RunID == d.ID && !t.detached && a["source"] != "transcript" {
			t.session.Mu.Lock()
			text = strings.ToValidUTF8(string(t.session.ScrollbackLocked()), "�")
			t.session.Mu.Unlock()
			source = "terminal"
		} else if a["source"] == "terminal" {
			return nil, errors.New("此终端已不可用")
		}
		if selected, _, ok := strings.Cut(a["cursor"], ":"); ok && selected != source {
			return nil, errors.New("source_changed: 输出来源已变化，请重新读取")
		}
		chars := []rune(text)
		start := min(len(chars), c.Int("cursor", 0))
		end := min(len(chars), start+c.Int("limit", 8192))
		return Frame{"text": string(chars[start:end]), "source": source, "nextCursor": fmt.Sprintf("%s:%d", source, end), "hasMore": end < len(chars), "dispatchId": d.ID}, nil
	}
	if !current {
		return nil, errors.New("dispatch_inactive: 不能更改历史派发")
	}
	switch c.Name {
	case "worker-stop", "worker-abandon":
		l := q.store.live[r.ID]
		if d.Status == "queued" && w.StartedAt == 0 && w.CompletedAt == 0 && l != nil && l.workers[i] == nil {
			r.markStopped(i, "cancelled", "排队的工作者已取消")
			q.schedule = true
			return Frame{"runId": r.ID, "dispatchId": d.ID, "status": d.Status, "stopReason": d.StopReason, "processAction": "none", "terminalState": w.ResourceState}, nil
		}
		if l == nil || l.workers[i] == nil || w.CompletedAt != 0 || l.workers[i].reported {
			return nil, errors.New("工作者已停止")
		}
		attempt := l.workers[i]
		if attempt.cancelled || attempt.abandoned {
			return nil, errors.New("工作者正在停止")
		}
		if c.Name == "worker-abandon" && (w.TerminalID == "" && attempt.interrupt == nil && w.Status != "waiting") {
			return nil, errors.New("工作者正在准备中，请稍后再解除派发")
		}
		w.StopReason = "stopping"
		q.after = func() {
			if c.Name == "worker-abandon" {
				attempt.abandoned = true
				if t := q.store.terminals[w.TerminalID]; t != nil {
					t.detached = true
				}
				close(attempt.abandon)
			}
			_ = q.service.cancelRunLocked(q.run, w.ID)
		}
		return Frame{"runId": r.ID, "dispatchId": d.ID, "status": "stopping"}, nil
	case "worker-release":
		if w.CompletedAt == 0 {
			return nil, errors.New("工作者尚未结束")
		}
		if _, err := q.store.releasable(w); err != nil {
			return nil, err
		}
		if w.ClosedAt == 0 {
			w.ResourceState = "release_pending"
			w.KeepOpen = false
			w.ReleaseAt = time.Now().UnixMilli()
			return Frame{"runId": r.ID, "dispatchId": d.ID, "status": "releasing"}, nil
		}
	case "worker-keep-open", "worker-retain":
		if w.ClosedAt > 0 || w.ResourceState == "release_unknown" || w.ResourceState == "release_pending" || w.StopReason == "abandoned" {
			return nil, errors.New("工作者已释放、解除派发或状态未知")
		}
		w.KeepOpen = true
		w.ReleaseAt = 0
		w.ResourceState = "retained"
	default:
		return nil, errors.New("不支持的工作者操作")
	}
	return Frame{"dispatchId": d.ID, "terminalState": w.ResourceState, "keepOpen": w.KeepOpen}, nil
}
