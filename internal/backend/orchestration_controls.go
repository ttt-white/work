package backend

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"ttjl/work/internal/orchestration"
)

type workerControl struct {
	TaskID    string
	Action    string
	Body      string
	Interrupt bool
}

// Apply to a snapshot. Interrupts and wakeups run only after the same commit
// that made the instructions, grants, and edits durable.
func (s *AppService) prepareControl(ctx context.Context, r *OrchestrationRun, c workerControl) (func(), error) {
	o := &s.orchestration
	i := r.taskIndex(c.TaskID)
	live := o.live[r.ID]
	if i < 0 || live == nil || live.cancelled || r.CompletedAt != 0 {
		return nil, errWorkerGone
	}
	w, t := &r.Workers[i], &r.Tasks[i]
	body := strings.TrimSpace(c.Body)
	if len(body) > 32<<10 || strings.ContainsRune(body, 0) {
		return nil, errors.New("追加指令过长或包含无效字符")
	}
	if c.Action == "continue" {
		if body == "" {
			return nil, errors.New("请填写后续要求")
		}
		return nil, s.continueWorker(ctx, r, i, body)
	}
	if w.CompletedAt != 0 {
		return nil, errors.New("该任务已经结束，请用继续工作安排后续任务")
	}
	a := live.workers[i]
	if a != nil && (a.cancelled || a.abandoned || a.reported || w.DispatchID != a.id) {
		return nil, errWorkerGone
	}
	switch c.Action {
	case "pause", "resume":
		hold := c.Action == "pause"
		if t.Held == hold {
			return nil, nil
		}
		if a != nil && (r.Config.Tasks[i].Surface == "terminal" || w.Attached || w.Status == "waiting" || w.Status == "starting") {
			return nil, errors.New("终端、启动中或等待答复的任务无法在此暂停")
		}
		if w.Status != "queued" && a == nil {
			return nil, errWorkerGone
		}
		t.Held = hold
		if a != nil && hold {
			if a.interrupt == nil {
				return nil, errors.New("工作者正在结束本轮，请刷新后重试")
			}
			w.Status = "pausing"
			return a.interrupt, nil
		}
		if a != nil && !hold {
			// Resume can arrive before the interrupted turn has returned.
			if !a.parked {
				w.Status = "running"
			}
			r.mail("run:"+r.ID, "dispatch:"+a.id, "status", "恢复任务", "继续上次中断的任务，核对已有修改，避免重复。"+body)
		}
		return nil, nil
	case "send":
		if r.Execution != nil && r.Execution.Scheduled {
			return nil, errors.New("定时任务只能执行已确认的只读计划")
		}
		if body == "" || a == nil || w.Status == "running" && t.DispatchID != "" && r.Config.Tasks[i].Surface == "chat" && a.interrupt == nil {
			return nil, errors.New("请选择已派发的工作者并填写指令")
		}
		r.mail("run:"+r.ID, "dispatch:"+a.id, "status", "协调者追加指令", body)
		var interrupt context.CancelFunc
		if c.Interrupt && w.Status == "running" {
			interrupt = a.interrupt
		}
		return func() {
			if interrupt != nil {
				interrupt()
			}
			select {
			case a.wake <- struct{}{}:
			default:
			}
		}, nil
	default:
		return nil, errors.New("不支持的协调操作")
	}
}

// Continue the same checked-out workspace and provider session as a new task.
// Its predecessor's receipt remains immutable. Never reuse a taken-over or
// uncertain process, and never inherit a one-time tool or edit approval.
func (s *AppService) continueWorker(ctx context.Context, r *OrchestrationRun, i int, body string) error {
	w := r.Workers[i]
	if w.Status != "completed" || w.CompletedAt == 0 || w.TakenOver || w.Attached || w.StopReason != "worker_done" || w.ResourceState == "release_pending" || w.ResourceState == "release_unknown" || w.ResourceState == "transferred" {
		return errors.New("无法安全续接此工作者，请核对派发记录")
	}
	t := r.Config.Tasks[i]
	if !r.approved(t, r.Tasks[i]) {
		return errors.New("原任务不在已确认范围内")
	}
	project, _ := taskPaths(r.Config, t)
	target, err := s.orchestrationTarget(ctx, OrchestrationRequest{ProjectPath: project, WorkspacePath: w.WorkspacePath})
	if err != nil {
		return err
	}
	branch, _ := CurrentBranch(ctx, w.WorkspacePath)
	if target.identity != w.Identity || branch != w.Branch || target.treeID != w.WorktreeID {
		return errAutomationTarget
	}
	if w.TerminalID != "" && w.ClosedAt == 0 {
		term := s.orchestration.terminals[w.TerminalID]
		if term == nil || term.job.RunID != w.DispatchID || !w.Owned || !term.finished || term.detached || exitedPTY(term) {
			return errors.New("原终端尚未确认空闲，未重复启动")
		}
	}
	t.Prompt, t.Title, t.DependsOn = body, "", []int{i}
	if err := s.changeTask(ctx, r, "", t, false); err != nil {
		return err
	}
	j := len(r.Workers) - 1
	if r.blocked(r.Tasks[j].ID) {
		return errAutomationTarget
	}
	next := &r.Workers[j]
	next.WorkspacePath, next.Identity, next.Branch = w.WorkspacePath, w.Identity, w.Branch
	next.WorktreeID, next.WorktreeParent, next.Setup = w.WorktreeID, w.WorktreeParent, w.Setup
	next.SessionID, next.Thread, next.SessionMode = w.SessionID, w.Thread, "context"
	next.KeepOpen = w.KeepOpen
	if w.TerminalID != "" && w.ClosedAt == 0 {
		next.TerminalID, next.Owned = w.TerminalID, true
		r.reserveDispatch(j)
	}
	old := &r.Workers[i]
	old.ResourceState, old.Owned, old.KeepOpen, old.ReleaseAt = "transferred", false, false, 0
	if old.ClosedAt == 0 {
		old.ClosedAt = time.Now().UnixMilli()
	}
	return nil
}

func (s *AppService) HoldOrchestrationTask(runID, taskID string, hold bool) error {
	o := &s.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	if _, err := s.orchestrationLocked(); err != nil {
		return err
	}
	r := o.runs[runID]
	if r == nil || r.Execution != nil {
		return errRunGone
	}
	return s.holdLocked(r, taskID, hold)
}
func (s *AppService) holdLocked(r *OrchestrationRun, taskID string, hold bool) error {
	o := &s.orchestration
	if r == nil || r.Manual || r.Legacy || r.CompletedAt != 0 {
		return errRunGone
	}
	next := r.snapshot()
	action := "resume"
	if hold {
		action = "pause"
	}
	post, err := s.prepareControl(o.lifetime, &next, workerControl{TaskID: taskID, Action: action})
	if err != nil {
		return err
	}
	if err = o.commit(orchestration.Change{}, action, &next); err != nil {
		return err
	}
	*r = next
	if post != nil {
		post()
	}
	s.scheduleLocked(r)
	return nil
}

func (live *orchestrationExecution) busyCount() int {
	count := 0
	for _, a := range live.workers {
		if !a.parked {
			count++
		}
	}
	return count
}

func (s *AppService) resumeReady(r *OrchestrationRun, live *orchestrationExecution) {
	o := &s.orchestration
	for i := range r.Tasks {
		a := live.workers[i]
		if r.Execution != nil && o.executionBusy() >= executionLimit {
			return
		}
		if a == nil || !a.parked || r.Tasks[i].Held || a.cancelled || a.abandoned || o.workspaceBusy(r, i) || live.busyCount() >= r.Config.Concurrency {
			continue
		}
		r.Workers[i].Status = "running"
		if err := o.save(r); err != nil {
			r.Workers[i].Status = "paused"
			r.Warning = fmt.Sprint(err)
			return
		}
		a.parked = false
		select {
		case a.wake <- struct{}{}:
		default:
		}
	}
}

// The interrupted provider must have actually returned before we lend the
// checkout or concurrency slot to another worker. Never park an active PTY.
func (s *AppService) waitWhileHeld(ctx context.Context, r *OrchestrationRun, i int, a *workerAttempt) error {
	o := &s.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	if !r.Tasks[i].Held {
		return ctx.Err()
	}
	a.parked = true
	a.activity = WorkerActivity{}
	r.Workers[i].Status = "paused"
	if err := o.save(r); err != nil {
		return err
	}
	s.scheduleLocked(r)
	s.scheduleWorkspaceWaiters(r)
	for a.parked && ctx.Err() == nil {
		o.mu.Unlock()
		select {
		case <-ctx.Done():
		case <-a.wake:
		}
		o.mu.Lock()
	}
	return ctx.Err()
}
