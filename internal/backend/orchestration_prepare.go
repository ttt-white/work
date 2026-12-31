package backend

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"ttjl/work/internal/orchestration"
)

func (s *AppService) resolveWorkerTask(t *WorkerTask) error {
	if err := validateVerification(t.Verification); err != nil {
		return err
	}
	if t.Verification != nil && len(t.Verification.Commands) > 0 && !t.AllowEdits {
		return errors.New("命令验收需要在计划中明确授予编辑权限")
	}
	if !orchestration.Agent(t.Agent) {
		return errors.New("编排仅支持 Pi、Claude、Codex 和 Antigravity")
	}
	if t.Surface == "" {
		t.Surface = "chat"
	}
	if t.Surface != "chat" && t.Surface != "terminal" {
		return errors.New("请选择聊天或终端")
	}
	if t.Model == "" {
		s.Models.mu.RLock()
		for _, model := range s.Models.Models {
			if model.Agent == t.Agent && (t.Model == "" || model.Default) {
				t.Model = model.Value
				if model.Default {
					break
				}
			}
		}
		s.Models.mu.RUnlock()
	}
	model, err := s.Models.Lookup(t.Agent, t.Model, t.Effort)
	if err != nil {
		return err
	}
	if t.Fast && !model.Fast {
		return errors.New("所选模型不支持快速模式")
	}
	if t.NativeApproval && t.Agent == "pi" {
		return errors.New("Pi 不支持逐项工具审批，请选择只读或编辑权限")
	}
	if t.Surface == "terminal" && t.Agent == "antigravity" && (t.AllowEdits || t.ReviewEdits) {
		return errors.New("Antigravity 终端遵循本身的权限设置，请切换到聊天后授权")
	}
	if t.AllowEdits && t.ReviewEdits || t.NativeApproval && (t.AllowEdits || t.ReviewEdits) {
		return errors.New("请选择一种编辑授权方式")
	}
	return nil
}
func (s *AppService) orchestrationTarget(ctx context.Context, c OrchestrationRequest) (automationTarget, error) {
	s.Projects.Mu.Lock()
	remote := s.Projects.remotePath != ""
	s.Projects.Mu.Unlock()
	if remote {
		return automationTarget{}, errors.New("首期编排仅支持本机项目，不能在远程执行")
	}
	return s.automationTarget(ctx, AutomationConfig{ProjectPath: c.ProjectPath, WorkspacePath: c.WorkspacePath, WorkspaceMode: "existing"})
}
func cleanWorkerGoal(c *OrchestrationRequest) error {
	c.Goal = strings.TrimSpace(c.Goal)
	c.Context = strings.TrimSpace(c.Context)
	if c.Goal == "" || len(c.Goal) > 64<<10 || strings.ContainsRune(c.Goal, 0) {
		return errors.New("请输入编排目标，最多 64 KiB")
	}
	if len(c.Context) > 128<<10 || strings.ContainsRune(c.Context, 0) {
		return errors.New("交接上下文过长或包含无效字符")
	}
	if c.Concurrency == 0 {
		c.Concurrency = orchestration.DefaultConcurrency
	}
	if c.Concurrency < 1 || c.Concurrency > workerLimit {
		return errors.New("并发数应在 1 到 16 之间")
	}
	if len(c.SourceTab) > 256 || strings.ContainsRune(c.SourceTab, 0) {
		return errors.New("来源会话标识无效")
	}
	c.Coordinator = WorkerTask{Agent: c.Coordinator.Agent, Model: c.Coordinator.Model, Effort: c.Coordinator.Effort, Fast: c.Coordinator.Fast}
	c.Coordinator.AllowEdits = false
	c.Coordinator.ReviewEdits = false
	c.Coordinator.NativeApproval = false
	c.Coordinator.Prompt = ""
	c.Coordinator.DependsOn = []int{}
	return nil
}
func (t WorkerTask) request(id, prompt string, target automationTarget, branch string) TurnRequest {
	return TurnRequest{TabID: "worker-" + id, Agent: t.Agent, Model: t.Model, Effort: t.Effort, Fast: t.Fast, AllowEdits: t.AllowEdits, Path: target.path, Branch: branch, Prompt: prompt}
}
func workerJSON(text string) []byte {
	text = strings.TrimSpace(text)
	if strings.HasPrefix(text, "```") && strings.HasSuffix(text, "```") {
		_, body, ok := strings.Cut(text, "\n")
		if ok {
			text = strings.TrimSpace(strings.TrimSuffix(body, "```"))
		}
	}
	return []byte(text)
}

// Generate an editable preview. A model response never launches work, selects
// paths, or changes a permission. Users can also define the tasks manually.
func (s *AppService) PlanOrchestration(ctx context.Context, c OrchestrationRequest) (OrchestrationPlan, error) {
	var plan OrchestrationPlan
	if err := cleanWorkerGoal(&c); err != nil {
		return plan, err
	}
	if err := s.resolveWorkerTask(&c.Coordinator); err != nil {
		return plan, err
	}
	target, err := s.orchestrationTarget(ctx, c)
	if err != nil {
		return plan, err
	}
	branch, _ := CurrentBranch(ctx, target.path)
	prompt := orchestrationInstructions() + `

你当前是协调者。只做规划，不执行任务。按用户的目标拆分 1 至 16 项可验收的工作。仅输出一个 JSON 对象，优先使用 graph 依赖图。mode 也可以是 handoff（单项移交）、sequence（分阶段）、parallel（并行只读）或 worktrees（独立工作树）。
dependencies 的每一项只列出前置任务的编号，从 0 开始。无依赖写 []，禁止依赖自己。不要输出工作目录、命令行参数或授权。交接上下文仅供参考。
只有用户明确指定分工时才加 assignments 数组。它和 prompts 一一对应，元素为包含 agent（pi、claude、codex、antigravity）的对象，未指定的任务填 {}。不要把多人合为一个任务。只有用户点名具体模型或推理强度时才填写 model 或 effort，保留原值。
未指定分工时省略 assignments。例如先实现再验证，格式为 {"mode":"graph","prompts":["实现功能","验证功能"],"dependencies":[[],[0]]}。

参考上下文：
` + c.Context + "\n\n用户目标：\n" + c.Goal
	req := c.Coordinator.request(rand.Text(), prompt, target, branch)
	req.Plan = true
	result, err := s.streamBackground(ctx, target, req, nil)
	if err != nil {
		return plan, err
	}
	if result.truncated || json.Unmarshal(workerJSON(result.output), &plan) != nil {
		return OrchestrationPlan{}, errors.New("协调者没有返回可用的计划，请重试或手动添加任务")
	}
	return validateOrchestrationPlan(plan)
}

func validateOrchestrationPlan(plan OrchestrationPlan) (OrchestrationPlan, error) {
	if !slices.Contains([]string{"handoff", "sequence", "parallel", "worktrees", "graph"}, plan.Mode) || len(plan.Prompts) < 1 || len(plan.Prompts) > workerLimit || plan.Mode == "handoff" && len(plan.Prompts) != 1 {
		return OrchestrationPlan{}, errors.New("协调者没有返回可用的计划，请重试或手动添加任务")
	}
	if len(plan.Assignments) != 0 && len(plan.Assignments) != len(plan.Prompts) {
		return OrchestrationPlan{}, errors.New("计划中的智能体分工与任务数量不一致，请重新生成")
	}
	for i := range plan.Assignments {
		a := &plan.Assignments[i]
		a.Agent = strings.ToLower(strings.TrimSpace(a.Agent))
		a.Model, a.Effort = strings.TrimSpace(a.Model), strings.TrimSpace(a.Effort)
		if a.Agent != "" && !orchestration.Agent(a.Agent) || len(a.Model) > 512 || len(a.Effort) > 64 || strings.ContainsAny(a.Model+a.Effort, "\r\n\x00") {
			return OrchestrationPlan{}, fmt.Errorf("第 %d 项分工无效，请使用 Pi、Claude、Codex 或 Antigravity", i+1)
		}
	}
	for i, p := range plan.Prompts {
		p = strings.TrimSpace(p)
		if p == "" || len(p) > 32<<10 || strings.ContainsRune(p, 0) {
			return OrchestrationPlan{}, errors.New("协调者返回了空白或过长的任务，请调整目标")
		}
		plan.Prompts[i] = p
	}
	if plan.Mode == "graph" || len(plan.Dependencies) > 0 {
		if len(plan.Dependencies) != len(plan.Prompts) {
			return OrchestrationPlan{}, errors.New("计划缺少任务依赖信息")
		}
		if err := orchestration.Validate(plan.Dependencies); err != nil {
			return OrchestrationPlan{}, err
		}
	}
	return plan, nil
}
func (s *AppService) prepareWorkerTasks(ctx context.Context, c *OrchestrationRequest) error {
	if err := cleanWorkerGoal(c); err != nil {
		return err
	}
	if !validAutomationID(c.RequestID) {
		return errors.New("编排请求标识无效")
	}
	if len(c.Tasks) < 1 || len(c.Tasks) > workerLimit {
		return fmt.Errorf("请安排 1 至 %d 个工作者", workerLimit)
	}
	if c.Mode != "worktrees" {
		c.BaseBranch = ""
	}
	switch c.Mode {
	case "handoff", "worktree-handoff":
		if len(c.Tasks) != 1 {
			return errors.New("每次移交只能选择一个工作者")
		}
	case "sequence", "parallel", "graph":
	case "worktrees":
		if c.BaseBranch == "" {
			return errors.New("请选择独立工作树的基础分支")
		}
		if !strings.HasPrefix(c.BaseBranch, "refs/") {
			c.BaseBranch = "refs/heads/" + c.BaseBranch
		}
		if _, err := ScopeBase(ctx, c.ProjectPath, c.BaseBranch); err != nil {
			return err
		}
	default:
		return errors.New("请选择编排方式")
	}
	c.Tasks = slices.Clone(c.Tasks)
	for i := range c.Tasks {
		t := &c.Tasks[i]
		if t.When == "failure" && len(t.DependsOn) == 0 {
			return errors.New("失败处理步骤需要前置任务")
		}
		if t.When != "" && t.When != "always" && t.When != "failure" && t.When != "any_success" {
			return errors.New("未知的工作流执行条件")
		}
		if t.When != "" && c.Mode != "graph" {
			return errors.New("条件步骤需要使用自定义依赖")
		}
		t.Prompt = strings.TrimSpace(t.Prompt)
		if t.Prompt == "" && len(c.Tasks) == 1 {
			t.Prompt = c.Goal
		}
		if t.Prompt == "" || len(t.Prompt) > 64<<10 || strings.ContainsRune(t.Prompt, 0) {
			return fmt.Errorf("请填写第 %d 项任务，最多 64 KiB", i+1)
		}
		if err := s.resolveWorkerTask(t); err != nil {
			return fmt.Errorf("工作者 %d：%w", i+1, err)
		}
		if c.Mode == "graph" || c.Mode == "worktrees" {
			t.DependsOn = append([]int{}, t.DependsOn...)
			slices.Sort(t.DependsOn)
			t.DependsOn = slices.Compact(t.DependsOn)
		} else {
			t.DependsOn = []int{}
			if c.Mode == "sequence" && i > 0 {
				t.DependsOn = []int{i - 1}
			}
		}
		if t.ParentID != "" {
			return errors.New("初始计划不能引用其他运行的父任务")
		}
	}
	if c.Coordinator.Agent == "" {
		c.Coordinator = c.Tasks[0]
		c.Coordinator.Prompt = ""
		c.Coordinator.DependsOn = []int{}
		c.Coordinator.AllowEdits = false
		c.Coordinator.ReviewEdits = false
		c.Coordinator.NativeApproval = false
		c.Coordinator.Verification = nil
		c.Coordinator.RecoveryOf = nil
		c.Coordinator.When = ""
	}
	if err := validateGraph(c.Tasks); err != nil {
		return err
	}
	if err := validateRecoveryTasks(*c); err != nil {
		return err
	}
	for i, task := range c.Tasks {
		if task.needsExclusiveAccess() && conflictsWithTask(*c, i) {
			return errors.New("并行编辑请使用独立工作树或添加前置依赖，避免同时写入同一目录")
		}
	}
	return s.resolveWorkerTask(&c.Coordinator)
}

// A nested dispatch is anchored to an actual worker on this profile. The
// caller can never choose its depth, or substitute an unrelated checkout.
func (o *orchestrationStore) parent(c OrchestrationRequest, target automationTarget) (int, string, *OrchestrationWorker, error) {
	if c.ParentRunID == "" && c.ParentWorkerID == "" && !c.FollowUp {
		return 1, "", nil, nil
	}
	parent := o.runs[c.ParentRunID]
	if parent == nil {
		return 0, "", nil, errRunGone
	}
	i := parent.workerIndex(c.ParentWorkerID)
	if i < 0 {
		return 0, "", nil, errWorkerGone
	}
	project, _ := taskPaths(parent.Config, parent.Config.Tasks[i])
	if parent.Legacy || parent.Execution != nil || project != c.ProjectPath {
		return 0, "", nil, errAutomationTarget
	}
	w := &parent.Workers[i]
	if w.Status != "completed" && w.Status != "waiting" {
		return 0, "", nil, errors.New("请先等待工作者完成任务或提出问题")
	}
	depth := parent.Depth + 1
	if c.FollowUp {
		project, path := taskPaths(c, c.Tasks[0])
		if w.CompletedAt == 0 || c.Mode != "handoff" || project != target.project || path != target.path || c.Tasks[0].NewWorktree || target.path != w.WorkspacePath || target.identity != w.Identity || c.Tasks[0].Agent != parent.Config.Tasks[i].Agent {
			return 0, "", nil, errors.New("继续工作必须使用原来的智能体和工作区")
		}
		depth = parent.Depth
	}
	text := "上一个工作者的目标：" + parent.Config.Goal + "\n任务：" + parent.Config.Tasks[i].Prompt + "\n结果：" + workerText(w.Output, 64<<10)
	return depth, text, w, nil
}
func (s *AppService) StartOrchestration(ctx context.Context, c OrchestrationRequest) (OrchestrationRun, error) {
	return s.startOrchestration(ctx, c, nil)
}

func (s *AppService) startOrchestration(ctx context.Context, c OrchestrationRequest, executionSource *ExecutionRunSource) (OrchestrationRun, error) {
	var empty OrchestrationRun
	target, err := s.orchestrationTarget(ctx, c)
	if err != nil {
		return empty, err
	}
	if executionSource != nil {
		if err = executionSource.bindTargets(&c); err != nil {
			return empty, err
		}
	}
	if err = s.prepareWorkerTasks(ctx, &c); err != nil {
		return empty, err
	}
	if c.SourceThread != nil {
		if c.SourceTab == "" || c.Coordinator.Agent != "codex" || !c.Autonomous || c.ParentRunID != "" {
			return empty, errors.New("当前协调者无法使用来源聊天的线程")
		}
		if _, err := c.SourceThread.validate(c.WorkspacePath); err != nil {
			return empty, errors.New("无法核实来源聊天的 Codex 会话，请重新打开编排")
		}
	}
	branch, _ := CurrentBranch(ctx, target.path)
	tasks, err := s.confirmTasks(ctx, c)
	if err != nil {
		return empty, err
	}
	if executionSource != nil {
		if err := executionSource.check(c, target, branch, tasks); err != nil {
			return empty, err
		}
	}
	raw, _ := json.Marshal(c)
	signature := fmt.Sprintf("%x", sha256.Sum256(raw))
	m := &s.orchestration
	m.mu.Lock()
	defer m.mu.Unlock()
	o, err := s.orchestrationLocked()
	if err != nil {
		return empty, err
	}
	for _, r := range o.runs {
		if r.Config.RequestID == c.RequestID {
			if r.OriginalRequest != signature || !sameExecutionSource(r.Execution, executionSource) {
				return empty, errors.New("此编排请求已派发，内容与上次不同。请查看运行记录或新建编排")
			}
			return o.copy(r), nil
		}
	}
	preview := o.previews[c.SourceTab]
	if c.PreviewID != "" && (!preview.matches(c, target, branch) || c.SourceMessage == "" || len(c.SourceMessage) > 256) {
		return empty, errOldPreview
	}
	prefs, err := o.workerPreferences()
	if err != nil {
		return empty, err
	}
	depth, prior, source, err := o.parent(c, target)
	if err != nil {
		return empty, err
	}
	if depth > prefs.NestedWorkerMaxDepth {
		return empty, fmt.Errorf("已达到工作者嵌套层数上限 %d", prefs.NestedWorkerMaxDepth)
	}
	if !prefs.CoordinatorApprovalsEnabled && slices.ContainsFunc(c.Tasks, func(t WorkerTask) bool { return t.ReviewEdits }) {
		return empty, errors.New("已关闭协调者审批，请重新选择编辑权限")
	}
	if err := ctx.Err(); err != nil {
		return empty, err
	}
	if prior != "" {
		c.Context = workerText(c.Context+"\n\n"+prior, 128<<10)
	}
	r := &OrchestrationRun{ID: "run_" + rand.Text(), Config: c, OriginalRequest: signature, TargetIdentity: target.identity, Branch: branch, CreatedAt: time.Now().UnixMilli(), Depth: depth, Status: "running", Tasks: tasks}
	r.CoordinatorThread = c.SourceThread
	r.Execution = executionSource
	if c.PreviewID != "" && c.Autonomous && c.ParentRunID == "" {
		r.CoordinatorSession = preview.sessionFor(c)
	}
	for i, t := range c.Tasks {
		if err := o.checkHelperWorkspace(r, t, tasks[i]); err != nil {
			return empty, err
		}
		r.Workers = append(r.Workers, newWorker(tasks[i].ID))
		r.grant(t, tasks[i])
	}
	records := []*OrchestrationRun{r}
	var prev OrchestrationWorker
	if c.FollowUp {
		if source.TakenOver || source.Attached || source.ResourceState == "transferred" || source.ResourceState == "release_unknown" || source.ResourceState == "release_pending" || source.StopReason == "lost" || source.Branch != branch {
			return empty, errors.New("原会话已移交、已换分支或状态未知，无法自动继续")
		}
		if source.TerminalID != "" && source.ClosedAt == 0 && c.Tasks[0].Surface != "terminal" {
			return empty, errors.New("原会话已接管或状态未知，无法自动继续")
		}
		prev = *source
		w := &r.Workers[0]
		w.KeepOpen = source.KeepOpen
		w.Thread = source.Thread
		w.SessionID = source.SessionID
		w.SessionMode = "context"
		if source.ClosedAt == 0 {
			w.TerminalID = source.TerminalID
		}
		w.Owned = source.Owned
		if w.Owned && w.TerminalID != "" {
			r.reserveDispatch(0)
		}
		source.ClosedAt = r.CreatedAt
		source.KeepOpen = false
		source.ReleaseAt = 0
		source.Owned = false
		source.ResourceState = "transferred"
		records = append(records, o.runs[c.ParentRunID])
	}
	if err := o.commit(orchestration.Change{}, "confirmed", records...); err != nil {
		if c.FollowUp {
			*source = prev
		}
		return empty, err
	}
	o.runs[r.ID] = r
	if executionSource != nil && !executionSource.Scheduled {
		window := workspaceWindowID(ctx)
		o.execution(r.ID).executionWindow = &window
	}
	if c.PreviewID != "" {
		delete(o.previews, c.SourceTab)
	}
	s.scheduleLocked(r)
	return o.copy(r), nil
}
func newWorker(task string) OrchestrationWorker {
	return OrchestrationWorker{ID: "worker_" + rand.Text(), TaskID: task, Status: "queued", Exchanges: []WorkerExchange{}}
}
func validateGraph(tasks []WorkerTask) error {
	edges := make([][]int, len(tasks))
	for i, t := range tasks {
		edges[i] = t.DependsOn
	}
	return orchestration.Validate(edges)
}
func taskPaths(c OrchestrationRequest, t WorkerTask) (string, string) {
	project, path := t.ProjectPath, t.WorkspacePath
	if project == "" {
		project = c.ProjectPath
	}
	if path == "" {
		path = project
		if project == c.ProjectPath {
			path = c.WorkspacePath
		}
	}
	return project, path
}

// Call only after graph validation. Tasks ordered transitively cannot overlap.
func (c OrchestrationRequest) dependsOn(i, target int) bool {
	var seen [workerLimit]bool
	var visit func(int) bool
	visit = func(i int) bool {
		if seen[i] {
			return false
		}
		seen[i] = true
		for _, dep := range c.Tasks[i].DependsOn {
			if dep == target || visit(dep) {
				return true
			}
		}
		return false
	}
	return visit(i)
}
func conflictsWithTask(c OrchestrationRequest, index int) bool {
	if c.Mode == "worktrees" || c.Tasks[index].NewWorktree {
		return false
	}
	_, path := taskPaths(c, c.Tasks[index])
	for i, t := range c.Tasks {
		if i == index || t.NewWorktree {
			continue
		}
		if _, other := taskPaths(c, t); other == path && !c.dependsOn(index, i) && !c.dependsOn(i, index) {
			return true
		}
	}
	return false
}
func (s *AppService) confirmTask(ctx context.Context, c OrchestrationRequest, t WorkerTask) (OrchestrationTask, error) {
	project, path := taskPaths(c, t)
	target, err := s.orchestrationTarget(ctx, OrchestrationRequest{ProjectPath: project, WorkspacePath: path})
	if err != nil {
		return OrchestrationTask{}, err
	}
	branch, _ := CurrentBranch(ctx, path)
	if t.NewWorktree || c.Mode == "worktrees" {
		base, hash := t.BaseBranch, t.SetupHash
		if base == "" {
			base = c.BaseBranch
		}
		if hash == "" && project == c.ProjectPath {
			hash = c.SetupHash
		}
		if base == "" {
			return OrchestrationTask{}, errors.New("缺少工作树的基础分支")
		}
		if _, err := ScopeBase(ctx, project, base); err != nil {
			return OrchestrationTask{}, err
		}
		if hash != "" {
			setup, err := readAutomationSetup(ctx, project, base)
			if err != nil || setup.Hash != hash {
				return OrchestrationTask{}, errors.New("初始化脚本已变更，请重新确认")
			}
		}
	}
	return OrchestrationTask{ID: "task_" + rand.Text(), Status: "pending", TargetIdentity: target.identity, Branch: branch}, nil
}
func (s *AppService) confirmTasks(ctx context.Context, c OrchestrationRequest) ([]OrchestrationTask, error) {
	tasks := make([]OrchestrationTask, len(c.Tasks))
	for i, t := range c.Tasks {
		task, err := s.confirmTask(ctx, c, t)
		if err != nil {
			return nil, fmt.Errorf("任务 %d：%w", i+1, err)
		}
		tasks[i] = task
	}
	return tasks, nil
}
func (r *OrchestrationRun) effectiveTask(t WorkerTask) WorkerTask {
	t.ProjectPath, t.WorkspacePath = taskPaths(r.Config, t)
	if r.Config.Mode == "worktrees" {
		t.NewWorktree = true
	}
	if t.NewWorktree && t.BaseBranch == "" {
		t.BaseBranch = r.Config.BaseBranch
	}
	if t.NewWorktree && t.SetupHash == "" && t.ProjectPath == r.Config.ProjectPath {
		t.SetupHash = r.Config.SetupHash
	}
	if !t.NewWorktree {
		t.BaseBranch, t.SetupHash, t.WorktreeName = "", "", ""
		t.ChildWorktree = false
	}
	return t
}
func (r *OrchestrationRun) grant(t WorkerTask, task OrchestrationTask) {
	t = r.effectiveTask(t)
	t.Prompt, t.Title, t.ParentID, t.WorktreeName = "", "", "", ""
	t.DependsOn = nil
	if !r.approved(t, task) {
		r.Grants = append(r.Grants, WorkerGrant{Spec: t, TargetIdentity: task.TargetIdentity, Branch: task.Branch})
	}
}
func (r *OrchestrationRun) taskIndex(id string) int {
	return slices.IndexFunc(r.Tasks, func(t OrchestrationTask) bool { return t.ID == id })
}
func (r *OrchestrationRun) dispatch(id string) *WorkerDispatch {
	for i := range r.Dispatches {
		if r.Dispatches[i].ID == id {
			return &r.Dispatches[i]
		}
	}
	return nil
}
