package backend

import (
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"ttjl/work/internal/orchestration"
)

// StartOrchestrationIPC is deliberately not a MyGo method. Only the local
// desktop process, never a remote workspace router, owns a listener.
func StartOrchestrationIPC(ctx context.Context, s *AppService) (func(), error) {
	o := &s.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	if _, err := s.orchestrationLocked(); err != nil {
		return nil, err
	}
	stop, err := orchestration.Serve(ctx, o.path, s.handleCommand)
	if err == nil {
		o.cliBinary = orchestrationCLIPath()
	}
	return stop, err
}

type mailWaiter struct {
	key, delivery string
	types         []string
}

type cliSession struct {
	coordinator  *coordinatorCLI
	waiter       *mailWaiter
	mailbox      string
	service      *AppService
	cmd          orchestration.Command
	owner, actor string
	terminalID   string
	workerRun    *OrchestrationRun
	workerIndex  int
	store        *orchestrationStore
	run          *OrchestrationRun
	change       orchestration.Change
	after        func()
	schedule     bool
}

func (s *AppService) handleCommand(ctx context.Context, c orchestration.Command) (json.RawMessage, error) {
	if err := c.Validate(); err != nil {
		return nil, err
	}
	o := &s.orchestration
	wait := c.Has("wait") || c.Has("resume")
	var waiter *mailWaiter
	if c.Name == "check" && wait {
		waiter = &mailWaiter{}
		defer func() { o.mu.Lock(); delete(o.readers, waiter); o.mu.Unlock() }()
	}
	if wait {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, time.Duration(c.Int("timeout-ms", 600000))*time.Millisecond)
		defer cancel()
	}
	for {
		o.mu.Lock()
		cli := &cliSession{service: s, cmd: c, store: o, workerIndex: -1, waiter: waiter}
		// A direct terminal mailbox uses directMail below. Other inbox views
		// only need the lock for authorization and an immutable selection.
		if c.Name == "inbox" && c.Args["terminal"] == "" {
			selection, err := cli.inboxSelection(ctx)
			o.mu.Unlock()
			if err != nil {
				return nil, err
			}
			return json.Marshal(cli.mailPage(selection))
		}
		data, err := cli.perform(ctx)
		changed := o.changed
		o.mu.Unlock()
		if err != nil {
			return nil, err
		}
		if c.Name == "worker-stop" || c.Name == "worker-abandon" || c.Name == "worker-release" {
			return s.finishWorkerCommand(ctx, c, data, cli.owner)
		}
		if !wait {
			return data, nil
		}
		var check struct {
			Pending  bool
			ID       string
			Messages []json.RawMessage
		}
		if json.Unmarshal(data, &check) != nil {
			return data, nil
		}
		if c.Name == "ask" && check.Pending && !c.Has("resume") {
			c.Args = map[string]string{"resume": check.ID}
			if cli.workerRun == nil && cli.run != nil {
				c.Args["run"] = cli.run.ID
			}
			c.ID = "req_" + rand.Text()
			continue
		} else if c.Name == "ask" && !check.Pending || c.Name == "check" && len(check.Messages) > 0 {
			return data, nil
		}
		select {
		case <-ctx.Done():
			return nil, fmt.Errorf("timeout: 等待超时或已取消，已保存的请求仍有效 %s", check.ID)
		case <-changed:
		}
	}
}
func (q *cliSession) identify() error {
	q.owner = "local"
	c := q.cmd
	o := q.store
	if c.Terminal != "" {
		if c.Capability != "" || c.Has("from") {
			return errors.New("终端不能替换调用身份")
		}
		mgr := q.service.ensureTerminals()
		mgr.Mu.Lock()
		for _, sess := range mgr.Sessions {
			if sess.workerCapability == c.Terminal && !sess.custom && orchestration.Agent(sess.Agent) {
				q.terminalID = sess.ID
				break
			}
		}
		mgr.Mu.Unlock()
		if q.terminalID == "" {
			return errors.New("终端身份已失效")
		}
		c.Capability = c.Terminal
	}
	if c.Capability != "" && c.Has("from") {
		return errors.New("工作者不能替换调用身份")
	}
	if c.Capability == "" {
		if from := c.Args["from"]; c.Has("from") {
			if strings.TrimSpace(from) == "" || len(from) > 256 {
				return errors.New("调用身份无效")
			}
			if strings.HasPrefix(from, "dispatch:") || strings.HasPrefix(from, "run:") {
				return errors.New("不能使用 --from 代替派发身份")
			}
			q.owner = "local:" + from
		}
		return nil
	}
	for id, l := range o.live {
		if cli := l.cli; cli != nil && cli.capability == c.Capability {
			if !l.coordinating || l.cancelled || l.ctx.Err() != nil || c.Terminal != "" {
				return errors.New("协调者身份已失效")
			}
			q.coordinator = cli
			q.owner = "coordinator:" + id
			q.actor = "run:" + id
			return nil
		}
		for i, a := range l.workers {
			if a.capability == c.Capability {
				if a.cancelled || a.abandoned || l.cancelled || a.reported {
					return errors.New("dispatch_inactive: 派发正在结束")
				}
				q.workerRun = o.runs[id]
				q.workerIndex = i
				q.actor = "dispatch:" + a.id
				q.owner = q.actor
				return nil
			}
		}
	}
	if q.terminalID != "" {
		q.owner = terminalOwner(c.Terminal)
		return nil
	}
	return errors.New("dispatch_inactive: 派发凭据已失效")
}
func (q *cliSession) begin(ctx context.Context) error {
	if q.store.stopped || !q.store.ready {
		return errors.New("本机编排服务已停止")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return q.identify()
}

func (q *cliSession) inboxSelection(ctx context.Context) (*mailSelection, error) {
	if err := q.begin(ctx); err != nil {
		return nil, err
	}
	if err := q.selectRun(ctx); err != nil {
		return nil, err
	}
	return q.selectMail()
}

func (q *cliSession) perform(ctx context.Context) (json.RawMessage, error) {
	c, o := q.cmd, q.store
	if err := q.begin(ctx); err != nil {
		return nil, err
	}
	if c.Name == "request-show" {
		receipt, err := o.db.Lookup(q.owner, c.Args["request"])
		if err != nil {
			return nil, err
		}
		if receipt == nil {
			return nil, errors.New("未找到该请求回执")
		}
		var progress struct{ Status, DispatchID string }
		if json.Unmarshal(receipt.Result, &progress) == nil && progress.DispatchID != "" && (progress.Status == "stopping" || progress.Status == "releasing") {
			receipt.Status = "pending"
		}
		return json.Marshal(receipt)
	}
	signature, _ := json.Marshal([]any{c.Name, c.Args})
	fingerprint := fmt.Sprintf("%x", sha256.Sum256(signature))
	if !c.ReadOnly() {
		receipt, err := o.db.Lookup(q.owner, c.ID)
		if err != nil {
			return nil, err
		}
		if receipt != nil {
			if receipt.Fingerprint != fingerprint {
				return nil, errors.New("request_conflict: 请求标识已被其他内容使用")
			}
			return receipt.Result, nil
		}
	}
	result, direct, err := q.directMail()
	if !direct {
		if err := q.selectRun(ctx); err != nil {
			return nil, err
		}
		result, err = q.command(ctx)
	}
	if err != nil {
		return nil, err
	}
	data, err := json.Marshal(result)
	if err != nil {
		return nil, err
	}
	if c.ReadOnly() || c.Name == "check" && c.Has("wait") && result.(Frame)["empty"] == true {
		return data, nil
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	runID := ""
	var runs []*OrchestrationRun
	if q.run != nil {
		runID = q.run.ID
		q.recordCommand(result)
		runs = append(runs, q.run)
	}
	q.change.Receipt = &orchestration.Receipt{ID: c.ID, Owner: q.owner, RunID: runID, Fingerprint: fingerprint, Result: data}
	if err := o.commit(q.change, c.Name, runs...); err != nil {
		return nil, err
	}
	if q.run != nil {
		if old := o.runs[runID]; old != nil {
			*old = *q.run
			q.run = old
		} else {
			o.runs[runID] = q.run
		}
	}
	if q.coordinator != nil {
		q.coordinator.changed = true
		q.coordinator.tasks = cloneWorkerTasks(q.run.Config.Tasks)
	}
	if q.after != nil {
		q.after()
	}
	if q.schedule {
		q.service.scheduleLocked(q.run)
	}
	return data, nil
}
func (q *cliSession) selectRun(ctx context.Context) error {
	if q.coordinator != nil {
		return q.selectCoordinator(ctx)
	}
	c, o := q.cmd, q.store
	a := c.Args
	if q.workerRun != nil {
		if q.workerRun.Execution != nil && (c.Name == "worker-start" || c.Name == "ask" && q.workerRun.Execution.Scheduled) {
			return errors.New("Execution 任务不能追加未确认的派发或在定时运行中请求交互")
		}
		if a["run"] != "" && a["run"] != q.workerRun.ID {
			return errors.New("工作者无法跨运行操作")
		}
		switch c.Name {
		case "check", "ask", "send", "worker-start", "task-list", "task-update", "brief", "dispatch-show", "run-current", "inbox", "worker-show", "worker-read":
		default:
			return errors.New("此操作仅限协调者或用户")
		}
		if c.Has("dispatch") && "dispatch:"+a["dispatch"] != q.actor {
			return errors.New("不能读取其他派发")
		}
		if c.Has("terminal") && a["terminal"] != q.actor {
			return errors.New("不能操作其他终端")
		}
	}
	if c.Name == "reset" && q.owner != "local" {
		return errors.New("仅本机用户能重置所有编排数据")
	}
	if c.Name == "reset" && c.Has("run") {
		return errors.New("reset 只作用于全局，不能指定 --run")
	}
	if c.Name == "run-list" || c.Name == "run-current" || c.Name == "run-use" || c.Name == "run-show" || c.Name == "run-create" {
		if c.Has("run") {
			return errors.New("当前命令不接受 --run")
		}
	}
	if c.Name == "run-list" || c.Name == "reset" || c.Name == "worker-list" && !c.Has("run") || c.Name == "inbox" && !c.Has("run") && q.workerRun == nil {
		return nil
	}
	id := a["run"]
	if c.Name == "run-show" || c.Name == "run-use" {
		id = a["id"]
		if id == "" {
			return errRunGone
		}
	}
	if q.workerRun != nil {
		id = q.workerRun.ID
	}
	if id == "" && (c.Name == "send" || c.Name == "check") {
		address := cmp.Or(a["to"], a["terminal"])
		if strings.HasPrefix(address, "run:") {
			id = strings.TrimPrefix(address, "run:")
		}
		for _, r := range o.runs {
			for _, w := range r.Workers {
				if address != "" && w.DispatchID != "" && (w.ID == address || w.TerminalID == address && w.CompletedAt == 0 || w.SessionID != "" && (address == "chat_session_id:"+w.SessionID || address == "orca_session_id:"+w.SessionID) && w.ResourceState != "transferred" || address == "dispatch:"+w.DispatchID) {
					if id != "" && id != r.ID {
						return errors.New("收件地址不唯一，请明确指定 --run")
					}
					id = r.ID
				}
			}
		}
	}
	if id == "" && c.Name != "run-create" {
		// Explicit resource IDs take precedence over the terminal's current Run.
		for _, r := range o.runs {
			if c.Has("dispatch") && r.dispatch(a["dispatch"]) != nil || c.Has("task") && r.taskIndex(a["task"]) >= 0 || c.Has("id") && r.containsID(a["id"]) || c.Has("resume") && r.containsID(a["resume"]) || a["to"] == "run:"+r.ID || strings.HasPrefix(a["to"], "dispatch:") && r.dispatch(strings.TrimPrefix(a["to"], "dispatch:")) != nil {
				id = r.ID
				break
			}
		}
		if id == "" {
			var err error
			if q.waitForBoundRuns() {
				id, err = q.nextMailbox()
			} else {
				id, err = o.db.Current(q.owner)
			}
			if err != nil {
				return err
			}
		}
	}
	if c.Name == "run-create" || id == "" && c.Name == "worker-start" && c.Has("spec") {
		goal := strings.TrimSpace(cmp.Or(a["objective"], a["task-title"], a["spec"]))
		if goal == "" || len(goal) > 64<<10 {
			return errors.New("请填写有效的 --objective")
		}
		cfg := OrchestrationRequest{Goal: goal, RequestID: "cli_" + rand.Text(), Mode: "graph", Concurrency: orchestration.DefaultConcurrency, Tasks: []WorkerTask{}}
		cfg.ProjectPath, cfg.WorkspacePath = q.project(a["repo"])
		r := &OrchestrationRun{ID: "run_" + rand.Text(), Config: cfg, CreatedAt: time.Now().UnixMilli(), Depth: 1, Status: "active", Manual: true, Workers: []OrchestrationWorker{}}
		if cfg.ProjectPath != "" {
			target, err := q.service.orchestrationTarget(ctx, cfg)
			if err != nil {
				return err
			}
			r.TargetIdentity = target.identity
			r.Branch, _ = CurrentBranch(ctx, target.path)
		}
		q.change.Bind = q.owner
		q.change.Current = r.ID
		q.change.KeepBindings = true
		q.run = r
	} else if id == "" && c.Name == "run-current" {
		return nil
	} else {
		r := o.runs[id]
		if r == nil || r.Execution != nil && q.workerRun == nil {
			return errRunGone
		}
		if !c.ReadOnly() && r.Legacy && c.Name != "run-use" {
			return errors.New("旧版编排记录只读")
		}
		if q.workerRun == nil && q.owner != "local" && !c.ReadOnly() && c.Name != "run-use" {
			owner, err := o.db.Coordinator(id)
			if err != nil {
				return err
			}
			if owner != q.owner {
				// One-way, individually addressed messages don't grant membership.
				if c.Name != "send" || a["to"] == "" || strings.HasPrefix(a["to"], "@") {
					return errors.New("只有当前协调者能操作该运行，请先 run-use")
				}
				q.actor = cmp.Or(q.terminalID, q.owner)
			}
		}
		if c.Name == "inbox" {
			// selectMail copies only matched messages while the store is locked.
			q.run = r
		} else {
			next := r.snapshot()
			q.run = &next
		}
	}
	if q.actor == "" {
		q.actor = "run:" + q.run.ID
	}
	return nil
}
func (q *cliSession) project(repo string) (string, string) {
	p := q.service.Projects
	p.Mu.Lock()
	paths, current := slices.Clone(p.Paths), p.Current
	p.Mu.Unlock()
	if repo != "" {
		for _, path := range paths {
			if path == repo || filepath.Base(path) == repo {
				return path, path
			}
		}
		// The shell and desktop may have reached a project through different
		// aliases. Always keep the registered path and its identity checks.
		if filepath.IsAbs(repo) {
			if target, err := os.Stat(repo); err == nil && target.IsDir() {
				for _, path := range paths {
					if dir, err := os.Stat(path); err == nil && os.SameFile(dir, target) {
						return path, path
					}
				}
			}
		}
		return repo, repo
	}
	best := ""
	cwd := q.cmd.Cwd
	resolved, _ := CanonicalPath(cwd)
	for _, path := range paths {
		prefix := path + string(filepath.Separator)
		if len(path) > len(best) && (cwd == path || strings.HasPrefix(cwd, prefix) || resolved == path || strings.HasPrefix(resolved, prefix)) {
			best = path
		}
	}
	if best == "" {
		best = current
	}
	return best, best
}
func (r *OrchestrationRun) containsID(id string) bool {
	return r.taskIndex(id) >= 0 || slices.ContainsFunc(r.Gates, func(g WorkerGate) bool { return g.ID == id }) || slices.ContainsFunc(r.Messages, func(m WorkerMessage) bool { return m.ID == id })
}
func (q *cliSession) allRuns() []*OrchestrationRun {
	if q.run != nil {
		return []*OrchestrationRun{q.run}
	}
	list := make([]*OrchestrationRun, 0, len(q.store.runs))
	for _, r := range q.store.runs {
		if r.Execution != nil {
			continue
		}
		list = append(list, r)
	}
	slices.SortFunc(list, func(a, b *OrchestrationRun) int {
		return cmp.Or(cmp.Compare(b.CreatedAt, a.CreatedAt), cmp.Compare(a.ID, b.ID))
	})
	return list
}
func page[T any](cmd orchestration.Command, key string, items []T) Frame {
	start := min(len(items), cmd.Int("cursor", 0))
	end := min(len(items), start+cmd.Int("limit", 50))
	out := Frame{key: items[start:end]}
	if end < len(items) {
		out["nextCursor"] = fmt.Sprint(end)
	}
	return out
}
func (q *cliSession) command(ctx context.Context) (any, error) {
	c, r := q.cmd, q.run
	a := c.Args
	switch c.Name {
	case "run-list":
		rows := []OrchestrationSummary{}
		for _, run := range q.allRuns() {
			rows = append(rows, run.summary())
		}
		return page(c, "runs", rows), nil
	case "run-create", "run-current", "run-show", "run-use":
		if r == nil {
			return Frame{"run": nil, "runId": nil}, nil
		}
		out := Frame{"id": r.ID, "runId": r.ID, "objective": r.Config.Goal, "status": r.Status, "run": r.summary()}
		if c.Name == "run-use" {
			if !r.Manual && q.owner != "local" {
				return nil, errors.New("桌面编排由用户和已确认的协调者管理")
			}
			if c.Has("takeover-legacy") && q.terminalID == "" {
				return nil, errors.New("--takeover-legacy 需要在本机智能体终端中运行")
			}
			previous, err := q.store.db.Coordinator(r.ID)
			if err != nil {
				return nil, err
			}
			if previous != "" && previous != q.owner {
				out["previousCoordinator"] = Frame{"handle": previous, "liveness": "unverifiable"}
			}
			q.change.Bind = q.owner
			q.change.Current = r.ID
		}
		if c.Name == "run-show" {
			out["removedWork"] = r.removedWork(c)
			out["tasks"] = r.Tasks
			out["dispatches"] = r.dispatchSummaries()
		}
		if c.Has("full") && q.workerRun == nil {
			out["run"] = r
		}
		return out, nil
	case "task-create", "task-update", "task-list":
		return q.taskCommand(ctx)
	case "gate-create":
		var options []string
		if c.Has("options") && json.Unmarshal([]byte(a["options"]), &options) != nil {
			return nil, errors.New("--options 应为 JSON 字符串数组")
		}
		gate, err := r.addGate(a["task"], a["question"], options, "decision", nil)
		return gate, err
	case "gate-resolve":
		g, err := q.service.resolveGate(ctx, r, a["id"], a["resolution"], q.owner == "local")
		q.schedule = true
		return g, err
	case "gate-list":
		gates := []WorkerGate{}
		for _, g := range r.Gates {
			if c.Has("task") && g.TaskID != a["task"] || a["status"] == "resolved" && g.ResolvedAt == 0 || slices.Contains([]string{"open", "pending"}, a["status"]) && g.ResolvedAt != 0 {
				continue
			}
			gates = append(gates, g)
		}
		return page(c, "gates", gates), nil
	case "check", "inbox", "send", "ask", "reply", "approve", "deny":
		return q.mailCommand(ctx)
	case "reset":
		return q.reset()
	default:
		return q.workerCommand(ctx)
	}
}
func (q *cliSession) reset() (any, error) {
	c := q.cmd
	count := 0
	for _, k := range []string{"all", "tasks", "messages"} {
		if c.Has(k) {
			count++
		}
	}
	if count != 1 {
		return nil, errors.New("请选择 --all、--tasks 或 --messages")
	}
	q.change.ClearMail = c.Has("messages") || c.Has("all")
	var changed []*OrchestrationRun
	removed := Frame{"tasks": 0, "dispatches": 0, "workers": 0, "terminals": 0, "runs": 0, "activeWorkersAtRemoval": 0}
	for _, r := range q.allRuns() {
		if r.Legacy && !c.Has("all") {
			continue
		}
		if q.store.live[r.ID] != nil || slices.ContainsFunc(r.Workers, func(w OrchestrationWorker) bool { return w.Owned && w.ClosedAt == 0 }) {
			return nil, errors.New("存在运行中的工作者或保留终端，请先停止并释放")
		}
		if c.Has("all") {
			q.change.Delete = append(q.change.Delete, r.ID)
			continue
		}
		next := r.snapshot()
		if c.Has("tasks") {
			if len(r.Tasks) > 0 {
				removed["runs"] = removed["runs"].(int) + 1
			}
			next.rememberRemoved(removed)
			next.CommandLog = nil
			next.Tasks = nil
			next.Config.Tasks = []WorkerTask{}
			next.Dispatches = nil
			next.Workers = []OrchestrationWorker{}
			next.Gates = nil
			next.Grants = nil
			next.Manual = true
			next.Config.Autonomous = false
			next.Summary, next.Warning, next.Error = "", "", ""
			next.CompletedAt = 0
			next.Status = "active"
		} else {
			next.Messages = nil
		}
		next.Revision++
		data, err := json.Marshal(next)
		if err != nil {
			return nil, err
		}
		q.change.Records = append(q.change.Records, orchestration.Record{ID: r.ID, Request: r.Config.RequestID, Kind: "reset", Snapshot: data})
		changed = append(changed, &next)
	}
	q.after = func() {
		for _, id := range q.change.Delete {
			delete(q.store.runs, id)
		}
		for _, r := range changed {
			q.store.runs[r.ID] = r
		}
	}
	out := Frame{"reset": true}
	if c.Has("tasks") {
		out["removed"] = removed
	}
	return out, nil
}

func (r *OrchestrationRun) dispatchSummaries() []Frame {
	list := make([]Frame, 0, len(r.Dispatches))
	for _, d := range r.Dispatches {
		list = append(list, Frame{"id": d.ID, "taskId": d.TaskID, "status": d.Status, "attempt": d.Attempt, "agent": d.Agent, "terminalId": d.TerminalID})
	}
	return list
}
func (r *OrchestrationRun) rememberRemoved(totals Frame) {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	add := func(kind, id, task, status string) {
		key := kind + "s"
		totals[key] = totals[key].(int) + 1
		r.Removed = append(r.Removed, RemovedWorkerRecord{Sequence: len(r.Removed) + 1, Kind: kind, ID: id, TaskID: task, Status: status, RemovedAt: now})
	}
	for _, task := range r.Tasks {
		add("task", task.ID, "", task.Status)
	}
	seen := map[string]bool{}
	for _, d := range r.Dispatches {
		add("dispatch", d.ID, d.TaskID, d.Status)
		if d.WorkerID != "" && !seen[d.WorkerID] {
			add("worker", d.WorkerID, d.TaskID, d.Status)
			seen[d.WorkerID] = true
		}
		if d.TerminalID != "" && !seen[d.TerminalID] {
			add("terminal", d.TerminalID, d.TaskID, d.Status)
			seen[d.TerminalID] = true
		}
	}
}
func (r *OrchestrationRun) removedWork(c orchestration.Command) Frame {
	out := Frame{"tasks": 0, "workers": 0, "dispatches": 0, "terminals": 0, "coverage": "complete", "recordedSince": time.UnixMilli(r.CreatedAt).UTC().Format(time.RFC3339Nano), "activeWorkersAtRemoval": 0, "lastRemovedAt": nil}
	for _, entry := range r.Removed {
		key := entry.Kind + "s"
		if v, ok := out[key].(int); ok {
			out[key] = v + 1
		}
		out["lastRemovedAt"] = entry.RemovedAt
	}
	if c.Has("removed") {
		start := min(c.Int("cursor", 0), len(r.Removed))
		end := min(start+50, len(r.Removed))
		out["entries"] = append([]RemovedWorkerRecord{}, r.Removed[start:end]...)
		page := Frame{"hasMore": end < len(r.Removed), "nextCursor": nil}
		if end < len(r.Removed) {
			page["nextCursor"] = fmt.Sprint(end)
		}
		out["page"] = page
	}
	return out
}
