package backend

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"ttjl/work/internal/orchestration"
)

// All scheduler decisions and acceptance of results are serialized by o.mu.
// A worker only holds an immutable input snapshot while a provider is running.
func (o *orchestrationStore) execution(id string) *orchestrationExecution {
	if live := o.live[id]; live != nil {
		return live
	}
	ctx, cancel := context.WithCancel(context.Background())
	live := &orchestrationExecution{ctx: ctx, cancel: cancel, answers: make(map[string]chan WorkerExchange), workers: map[int]*workerAttempt{}}
	o.live[id] = live
	return live
}
func (r *OrchestrationRun) markStopped(i int, status, reason string) {
	now := time.Now().UnixMilli()
	w := &r.Workers[i]
	w.Status = status
	w.CompletedAt = now
	w.Error = reason
	if w.StartedAt == 0 {
		w.StopReason = status
		if w.TerminalID == "" || !w.Owned {
			w.ClosedAt = now
			w.ResourceState = "released"
		} else {
			w.ResourceState = "retained"
			w.KeepOpen = true
		}
		if d := r.dispatch(w.DispatchID); d != nil && d.Status == "queued" {
			d.Status, d.Error, d.StopReason, d.CompletedAt = "failed", reason, status, now
		}
	}
	for j := range r.Gates {
		g := &r.Gates[j]
		if g.TaskID == w.TaskID && g.ResolvedAt == 0 {
			g.Resolution, g.ResolvedAt = "cancelled", now
		}
	}
	t := &r.Tasks[i]
	t.Status = "failed"
	if status == "skipped" {
		t.Status = "blocked"
	}
	t.Result = reason
}
func (r *OrchestrationRun) blocked(id string) bool {
	return slices.ContainsFunc(r.Gates, func(g WorkerGate) bool { return g.TaskID == id && g.ResolvedAt == 0 })
}
func (r *OrchestrationRun) dependencies(i int) (ready, failed bool) {
	ready = true
	task := r.Config.Tasks[i]
	if task.When == "any_success" {
		anyPassed := false
		for _, dep := range task.DependsOn {
			done, failed := r.verificationState(dep)
			if !done {
				return false, false
			}
			if !failed && r.Workers[dep].Status == "completed" {
				anyPassed = true
			}
		}
		return anyPassed, !anyPassed
	}
	if task.When == "always" || task.When == "failure" {
		anyFailed := false
		for _, dep := range task.DependsOn {
			if done, _ := r.verificationState(dep); !done {
				return false, false
			}
			if _, failed := r.verificationState(dep); failed && (r.Workers[dep].Status == "failed" || r.Workers[dep].Status == "completed" && r.Config.Tasks[dep].Verification != nil) {
				anyFailed = true
			}
		}
		return task.When == "always" || anyFailed, task.When == "failure" && !anyFailed
	}
	for _, dep := range task.DependsOn {
		w := r.Workers[dep]
		done, failed := r.verificationState(dep)
		if failed {
			return false, true
		}
		if !done || w.Status != "completed" {
			ready = false
		}
	}
	return ready, false
}
func (r *OrchestrationRun) readyTasks() (ready []int, changed bool) {
	// A failed dependency may itself be downstream of a later task. Propagate to
	// a fixed point, keeping unrelated branches runnable.
	for pass := 0; pass < len(r.Tasks); pass++ {
		again := false
		ready = ready[:0]
		for i := range r.Tasks {
			t := &r.Tasks[i]
			w := &r.Workers[i]
			if w.CompletedAt != 0 || w.Status != "queued" {
				continue
			}
			ok, failed := r.dependencies(i)
			status := "pending"
			switch {
			case failed:
				if !r.Manual {
					reason := "前置任务未成功，已跳过依赖它的任务"
					if r.Config.Tasks[i].When == "failure" {
						reason = "前置任务未失败，跳过异常处理"
					}
					stopStatus := "skipped"
					if r.Config.Tasks[i].When == "any_success" && !r.recoveryIdle(i) {
						stopStatus = "failed"
						reason = "所有候选尝试均未通过，恢复流程已耗尽"
					}
					r.markStopped(i, stopStatus, reason)
					changed = true
					again = true
					continue
				}
				status = "blocked"
			case r.blocked(t.ID) || t.Held:
				status = "blocked"
			case ok:
				status = "ready"
				if !t.Manual {
					ready = append(ready, i)
				}
			}
			if t.Status != status {
				t.Status = status
				changed = true
			}
		}
		if !again {
			break
		}
	}
	return
}
func (s *AppService) scheduleLocked(r *OrchestrationRun) {
	if r.Execution != nil && !r.Execution.current() {
		return
	}

	o := &s.orchestration
	if r.Legacy || r.CompletedAt != 0 {
		return
	}
	live := o.execution(r.ID)
	// Transfer the idle PTY as soon as the new assignment is durable, even
	// when it must queue behind another writer. Cancellation before launch must
	// leave the terminal accessible to its new owner, not the old dispatch.
	for _, w := range r.Workers {
		if w.Status == "queued" && w.Owned && w.TerminalID != "" && w.DispatchID != "" {
			if t := o.terminals[w.TerminalID]; t != nil && t.finished && !t.detached {
				t.job.RunID = w.DispatchID
			}
		}
	}
	if o.stopped && r.Execution != nil && !r.Execution.Scheduled {
		return
	}
	if live.cancelled || o.stopped {
		for i, w := range r.Workers {
			if w.CompletedAt == 0 && live.workers[i] == nil {
				r.markStopped(i, "cancelled", "工作者已取消")
			}
		}
		if len(live.workers) == 0 {
			o.endRun(r, "cancelled")
		} else {
			_ = o.save(r)
		}
		return
	}
	s.scheduleVerificationLocked(r)
	ready, changed := r.readyTasks()
	// Reserve all newly ready manual dispatches in the same durable commit.
	// Only ConfirmPaneReady may turn them into running workers.
	if r.Execution != nil && !r.Execution.Scheduled {
		for _, i := range ready {
			if r.Tasks[i].DispatchID == "" {
				r.reserveDispatch(i)
				changed = true
			}
		}
		ready = nil
	}
	if changed {
		if err := o.save(r); err != nil {
			r.Status = "paused"
			r.Error = err.Error()
			return
		}
	}
	// Give the coordinator a chance to adjust pending dependants after a
	// milestone. Unrelated ready branches and already running turns continue.
	finished, mail := 0, 0
	for _, d := range r.Dispatches {
		if d.CompletedAt != 0 {
			finished++
		}
	}
	for _, m := range r.Messages {
		if m.To == "run:"+r.ID && (m.Type == "question" || m.Type == "escalation" || m.Type == "followup") {
			mail++
		}
	}
	userTurns := r.userDirectiveCount()
	initialCLI := r.chatCoordinator() && o.cliBinary != "" && r.CoordinatorRounds == 0
	needsReview := !r.Manual && r.Config.Autonomous && (initialCLI || live.userTurns != userTurns || r.CoordinatorRounds < workerLimit*2+userTurns && (live.lastReview != finished || live.reviewedMail != mail))
	pending := slices.ContainsFunc(r.Workers, func(w OrchestrationWorker) bool { return w.CompletedAt == 0 })
	if needsReview && pending && !live.coordinating {
		live.lastReview, live.reviewedMail = finished, mail
		s.reviewLocked(r, live, "", true)
		if r.CompletedAt > 0 {
			return
		}
	}
	s.resumeReady(r, live)
	for _, i := range ready {
		// A CLI coordinator gets first choice on ready tasks. A reserved
		// dispatch is already an explicit decision made in that turn.
		if live.coordinating && r.Tasks[i].DispatchID == "" && (live.cli != nil || len(r.Config.Tasks[i].DependsOn) > 0) || o.workspaceBusy(r, i) {
			continue
		}
		if live.busyCount() >= r.Config.Concurrency || r.Execution != nil && o.executionBusy() >= executionLimit {
			break
		}
		if err := s.launchWorker(r, i, live); err != nil {
			r.Status = "paused"
			r.Error = err.Error()
			_ = o.save(r)
			return
		}
	}
	if len(live.workers) > 0 || live.coordinating || r.verificationWaiting() {
		return
	}
	if r.Manual {
		if slices.ContainsFunc(r.Dispatches, func(d WorkerDispatch) bool { return d.Status == "queued" }) {
			return
		}
		if r.Status == "running" {
			r.Status = "active"
			_ = o.save(r)
		}
		delete(o.live, r.ID)
		live.cancel()
		return
	}
	status := "completed"
	for i, w := range r.Workers {
		if r.recoveryHandled(i) || w.Status == "skipped" && (r.Config.Tasks[i].When == "failure" || r.Config.Tasks[i].When == "any_success") {
			continue
		}
		if w.CompletedAt == 0 {
			if r.Status != "waiting" {
				r.Status = "waiting"
				_ = o.save(r)
			}
			return
		}
		if _, failed := r.verificationState(i); failed && r.Config.Tasks[i].Verification != nil && w.Status == "completed" {
			status = "failed"
		} else if w.Status == "failed" || w.Status == "unconfirmed" || w.Status == "paused" {
			status = "failed"
		} else if w.Status != "completed" && status == "completed" {
			status = "cancelled"
		}
	}
	if status != "cancelled" && needsReview {
		live.lastReview, live.reviewedMail = finished, mail
		s.reviewLocked(r, live, status, true)
		return
	}
	if status == "completed" && (r.Config.Summarize || r.Config.Autonomous) && r.Summary == "" {
		s.reviewLocked(r, live, status, false)
		return
	}
	o.endRun(r, status)
}
func (o *orchestrationStore) endRun(r *OrchestrationRun, status string) {
	delete(o.executionRetryWindows, r.ID)
	if live := o.live[r.ID]; live != nil {
		if r.Execution != nil && !r.Execution.Scheduled && r.Execution.OriginSeq == 0 && live.executionWindow != nil && !live.cancelled && status == "failed" {
			if o.executionRetryWindows == nil {
				o.executionRetryWindows = map[string]int{}
			}
			o.executionRetryWindows[r.ID] = *live.executionWindow
		}
		live.cancel()
		delete(o.live, r.ID)
	}
	r.Status = status
	r.CompletedAt = time.Now().UnixMilli()
	// Deliver the final report to the actual parent dispatch, never to a later
	// retry of its task. Preserve the child even when the parent has ended.
	if r.Config.ParentRunID != "" && !r.Config.FollowUp {
		parent := o.runs[r.Config.ParentRunID]
		live := o.live[r.Config.ParentRunID]
		if parent != nil && live != nil && !live.cancelled {
			i := parent.workerIndex(r.Config.ParentWorkerID)
			if a := live.workers[i]; a != nil && !a.cancelled && !a.abandoned && !a.reported {
				body := r.Summary
				if body == "" {
					body = workerReports(r, len(r.Workers), true)
				}
				m := parent.mail("run:"+r.ID, "dispatch:"+a.id, "status", "助手已结束 · "+status, workerText(body, 64000))
				if err := o.commit(orchestration.Change{}, "helper_report", r, parent); err == nil {
					select {
					case a.wake <- struct{}{}:
					default:
					}
					return
				}
				parent.Messages = parent.Messages[:len(parent.Messages)-1]
				r.Warning = "未能投递助手结果 " + m.ID
			}
		}
	}
	_ = o.save(r)
}

// A helper cannot wait for its own parent to release the very checkout where
// the parent expects its answer. A paused writer can lend it for reading only.
func (o *orchestrationStore) checkHelperWorkspace(r *OrchestrationRun, t WorkerTask, task OrchestrationTask) error {
	if t.NewWorktree || r.Config.Mode == "worktrees" {
		return nil
	}
	for child := r; child.Config.ParentRunID != "" && !child.Config.FollowUp; {
		parent := o.runs[child.Config.ParentRunID]
		if parent == nil || parent.Depth >= child.Depth {
			break
		}
		j := parent.workerIndex(child.Config.ParentWorkerID)
		if j < 0 {
			break
		}
		w, pt := parent.Workers[j], parent.Config.Tasks[j]
		if w.CompletedAt == 0 && w.Identity != "" && w.Identity == task.TargetIdentity {
			if t.needsExclusiveAccess() || w.Status != "waiting" && (w.EditGranted || w.Attached || pt.needsExclusiveAccess()) {
				return errors.New("助手与上级任务共用工作区时不能同时编辑，请使用独立工作树或等待上级任务暂停后只读检查")
			}
		}
		child = parent
	}
	return nil
}

func (o *orchestrationStore) helperOf(r *OrchestrationRun, id, worker string) bool {
	for r.Config.ParentRunID != "" && !r.Config.FollowUp {
		if r.Config.ParentRunID == id && r.Config.ParentWorkerID == worker {
			return true
		}
		parent := o.runs[r.Config.ParentRunID]
		if parent == nil || parent.Depth >= r.Depth {
			break
		}
		r = parent
	}
	return false
}

func (o *orchestrationStore) workspaceBusy(r *OrchestrationRun, i int) bool {
	spec := r.Config.Tasks[i]
	_, path := taskPaths(r.Config, spec)
	identity := r.Tasks[i].TargetIdentity
	if spec.NewWorktree || r.Config.Mode == "worktrees" {
		path = r.Workers[i].WorkspacePath
		identity = r.Workers[i].Identity
		if path == "" {
			return false
		}
	}
	for _, other := range o.runs {
		if other.Execution != nil && !other.Execution.current() {
			continue
		}
		for j, w := range other.Workers {
			if other.ID == r.ID && i == j {
				continue
			}
			if w.Verification != nil && w.Verification.Status == "running" {
				_, p := taskPaths(other.Config, other.Config.Tasks[j])
				if path == p || identity != "" && identity == other.Tasks[j].TargetIdentity {
					return true
				}
			}
		}
	}
	for id, l := range o.live {
		other := o.runs[id]
		for j, attempt := range l.workers {
			if attempt.parked || r.ID == id && i == j {
				continue
			}
			t := other.Config.Tasks[j]
			w := other.Workers[j]
			_, p := taskPaths(other.Config, t)
			otherIdentity := other.Tasks[j].TargetIdentity
			if t.NewWorktree || other.Config.Mode == "worktrees" {
				p = w.WorkspacePath
				otherIdentity = w.Identity
			}
			if w.Status == "waiting" && !spec.needsExclusiveAccess() && !r.Workers[i].EditGranted && !r.Workers[i].Attached && o.helperOf(r, id, w.ID) {
				// An explicitly paused parent can obtain a read-only second opinion.
				continue
			}
			if (path == p || identity != "" && identity == otherIdentity) && (spec.needsExclusiveAccess() || r.Workers[i].EditGranted || t.needsExclusiveAccess() || w.EditGranted || w.Attached || r.Workers[i].Attached) {
				return true
			}
		}
	}
	return false
}

// Reserving a CLI dispatch is part of accepting the request. A writer queued
// behind a different run must already be inspectable and cancellable.
func (r *OrchestrationRun) reserveDispatch(i int) {
	w, task, spec := &r.Workers[i], &r.Tasks[i], r.Config.Tasks[i]
	id := "dispatch_" + rand.Text()
	w.DispatchID, task.DispatchID = id, id
	r.Dispatches = append(r.Dispatches, WorkerDispatch{ID: id, TaskID: task.ID, WorkerID: w.ID, Agent: spec.Agent, Surface: spec.Surface, Status: "queued", Attempt: w.Attempt + 1, TerminalID: w.TerminalID})
}
func (s *AppService) launchWorker(r *OrchestrationRun, i int, l *orchestrationExecution) error {
	o := &s.orchestration
	if r.Execution != nil && o.executionBusy() >= executionLimit {
		return errors.New("正在等待 Execution 执行额度")
	}
	w, t, spec := &r.Workers[i], &r.Tasks[i], r.Config.Tasks[i]
	if !r.approved(spec, *t) {
		return errors.New("任务尚未获得当前项目、智能体和权限授权")
	}
	if !orchestration.Agent(spec.Agent) || w.CompletedAt != 0 || w.Status != "queued" || t.Status != "ready" {
		return errors.New("任务尚未就绪或智能体不可用")
	}
	now := time.Now().UnixMilli()
	beforeWorker, beforeTask, beforeStatus := *w, *t, r.Status
	reserved := t.DispatchID != ""
	if !reserved {
		r.reserveDispatch(i)
	}
	d := r.dispatch(t.DispatchID)
	if d == nil || d.Status != "queued" || d.TaskID != t.ID || d.WorkerID != w.ID {
		return errors.New("派发标识不匹配")
	}
	id := d.ID
	w.Attempt++
	w.StartedAt = now
	w.Status = "starting"
	w.ResourceState = "active"
	t.Status = "dispatched"
	r.Status = "running"
	d.StartedAt, d.Status = now, "active"
	if err := o.save(r); err != nil {
		*w, *t, r.Status = beforeWorker, beforeTask, beforeStatus
		d.StartedAt, d.Status = 0, "queued"
		if !reserved {
			r.Dispatches = r.Dispatches[:len(r.Dispatches)-1]
		}
		return err
	}
	ctx, cancel := context.WithCancel(l.ctx)
	a := &workerAttempt{id: id, abandon: make(chan struct{}), capability: rand.Text(), cancel: cancel, wake: make(chan struct{}, 1), finish: make(chan WorkerMessage, 1)}
	if w.Attached {
		mgr := s.ensureTerminals()
		mgr.Mu.Lock()
		if sess := mgr.Sessions[w.TerminalID]; sess != nil {
			a.capability = sess.workerCapability
		}
		mgr.Mu.Unlock()
	}
	l.workers[i] = a
	snap := r.snapshot()
	o.wg.Go(func() {
		defer cancel()
		out, err := s.executeWorker(ctx, r, snap, i, a)
		s.finishAcceptance(snap.ID, a.id)
		o.mu.Lock()
		defer o.mu.Unlock()
		if o.live[r.ID] != l || l.workers[i] != a || r.Workers[i].DispatchID != a.id {
			return
		}
		delete(l.workers, i)
		// A process interrupted by application shutdown is not a user stop.
		// Persist the last activity, leaving the durable dispatch for recover:
		// accepted reports win, unknown outcomes need explicit verification,
		// and unstarted manual reservations stay available to another window.
		if o.stopped && r.Execution != nil && !a.cancelled {
			_ = o.save(r)
			return
		}
		s.settleLocked(r, i, a, out, err)
		s.scheduleLocked(r)
		s.scheduleWorkspaceWaiters(r)
	})
	return nil
}

// Reconsider both queued starts and resumes that were waiting for the same checkout.
func (s *AppService) scheduleWorkspaceWaiters(except *OrchestrationRun) {
	o := &s.orchestration
	var waiting []*OrchestrationRun
	for id, live := range o.live {
		other := o.runs[id]
		if other == nil || other == except || other.CompletedAt != 0 || live.cancelled {
			continue
		}
		for i, task := range other.Tasks {
			a := live.workers[i]
			v := other.Workers[i].Verification
			if v != nil && v.Status == "pending" || !task.Manual && task.Status == "ready" || a != nil && a.parked && !task.Held {
				waiting = append(waiting, other)
				break
			}
		}
	}
	slices.SortFunc(waiting, executionOrder)
	for _, other := range waiting {
		s.scheduleLocked(other)
	}
}

var errUnconfirmed = errors.New("没有收到本次派发的有效 worker_done，结果待核实")
var errLaunch = errors.New("智能体启动失败")

func (r *OrchestrationRun) reportFor(dispatch string) (WorkerMessage, bool) {
	if dispatch != "" {
		for _, m := range r.Messages {
			if m.Type == "worker_done" && m.From == "dispatch:"+dispatch && m.To == "run:"+r.ID && (m.Outcome == "succeeded" || m.Outcome == "failed") && strings.TrimSpace(m.Body) != "" {
				return m, true
			}
		}
	}
	return WorkerMessage{}, false
}
func (s *AppService) settleLocked(r *OrchestrationRun, i int, a *workerAttempt, out WorkerMessage, err error) {
	o := &s.orchestration
	w := &r.Workers[i]
	t := &r.Tasks[i]
	t.Held = false
	d := r.dispatch(a.id)
	now := time.Now()
	w.CompletedAt = now.UnixMilli()
	t.Status = "failed"
	d.Status = "failed"
	w.Status = "failed"
	if a.reported {
		if committed, ok := r.reportFor(a.id); ok {
			out, err = committed, nil
		}
	}
	out = r.executionReport(i, out)
	switch {
	case !a.reported && (a.abandoned || w.TakenOver):
		w.Status = "cancelled"
		w.Error = "已解除派发，未终止接管中的会话"
		w.StopReason = "abandoned"
	case !a.reported && (a.cancelled || o.live[r.ID].cancelled || errors.Is(err, context.Canceled) || errors.Is(err, errResourceInterrupt)):
		w.Status = "cancelled"
		w.Error = "工作者已取消"
		if r.Execution != nil {
			switch {
			case a.cancelled:
				w.Error = "已收到停止该任务的请求"
			case o.stopped:
				w.Error = "工作台退出，任务已中断"
			case o.live[r.ID].cancelled:
				w.Error = "整组任务已停止"
			case errors.Is(err, errResourceInterrupt):
				w.Error = "执行资源被中断"
			default:
				w.Error = "执行上下文已取消，未记录具体来源"
			}
		}
		w.StopReason = "cancelled"
	case r.Execution != nil && (errors.Is(err, errExecutionScope) || errors.Is(err, errAutomationTarget)):
		w.Error = errExecutionScope.Error()
		w.StopReason = "workspace_changed"
	case errors.Is(err, errLaunch):
		w.Error = err.Error()
		w.Failures++
		w.StopReason = "launch_failed"
		if w.Failures >= orchestration.MaxFailures {
			w.Status = "paused"
			w.Error += "，连续三次启动失败，已暂停。请检查环境后重新确认。"
		}
	case err != nil:
		w.Error = err.Error()
		w.Failures = 0
		w.StopReason = "unconfirmed"
		if errors.Is(err, errWorkerExited) {
			w.StopReason = "exited"
		}
		w.Status = "unconfirmed"
	case out.Outcome == "succeeded" || out.Outcome == "failed":
		w.Outcome = out.Outcome
		w.Output = out.Body
		if r.Execution != nil && out.Outcome == "succeeded" && !r.Execution.Scheduled {
			w.ExecutionWants = out.ExecutionWants
		}
		w.Failures = 0
		w.StopReason = "worker_done"
		if out.Outcome == "succeeded" {
			w.Status = "completed"
			t.Status = "completed"
			d.Status = "succeeded"
		} else {
			w.Error = out.Body
		}
		if out.ID == "" {
			out = r.mail("dispatch:"+a.id, "run:"+r.ID, "worker_done", "工作者报告", out.Body)
			r.Messages[len(r.Messages)-1].Outcome = w.Outcome
		}
	default:
		w.Status = "unconfirmed"
		w.Error = errUnconfirmed.Error()
		w.StopReason = "unconfirmed"
	}
	t.Result = w.Output
	if t.Result == "" {
		t.Result = w.Error
	}
	d.CompletedAt = w.CompletedAt
	d.Result = w.Output
	d.Error = w.Error
	d.StopReason = w.StopReason
	d.TerminalID = w.TerminalID
	d.SessionID = w.SessionID
	if w.Status != "completed" && w.Outcome == "" {
		r.mail("dispatch:"+a.id, "run:"+r.ID, "escalation", "派发未完成", w.Error)
	}
	switch {
	case w.TakenOver || a.abandoned:
		w.KeepOpen = true
		w.ReleaseAt = 0
		w.ResourceState = "retained"
	case w.ClosedAt != 0 || w.ResourceState == "release_pending" || w.ResourceState == "release_unknown":
		// Resource state is independent from the outcome of this task.
	case w.KeepOpen:
		w.ResourceState = "retained"
	default:
		w.ResourceState = "reclaimable"
		if o.autoRelease {
			w.ReleaseAt = now.Add(workerReleaseDelay).UnixMilli()
		}
	}
	if w.Status == "paused" {
		r.Error = w.Error
	}
	_ = o.save(r)
}
func (r *OrchestrationRun) mail(from, to, kind, subject, body string) WorkerMessage {
	now := time.Now()
	m := WorkerMessage{ID: "msg_" + rand.Text(), From: from, To: to, Type: kind, Subject: subject, Body: body, CreatedAt: now.UnixMilli(), CreatedMicros: now.UnixMicro()}
	if (kind == "worker_done" || kind == "escalation") && strings.HasPrefix(from, "dispatch:") {
		if d := r.dispatch(strings.TrimPrefix(from, "dispatch:")); d != nil {
			m.ReplyTo = d.ForQuestion
		}
	}
	r.Messages = append(r.Messages, m)
	return m
}
func (s *AppService) RetryOrchestrationTask(ctx context.Context, runID, taskID, dispatchID string, reset bool) (OrchestrationRun, error) {
	o := &s.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	var empty OrchestrationRun
	if _, err := s.orchestrationLocked(); err != nil {
		return empty, err
	}
	r := o.runs[runID]
	if r == nil || r.Execution != nil {
		return empty, errRunGone
	}
	next := r.snapshot()
	if err := s.retryTask(ctx, &next, taskID, dispatchID, reset); err != nil {
		return empty, err
	}
	if err := o.save(&next); err != nil {
		return empty, err
	}
	*r = next
	s.scheduleLocked(r)
	return o.copy(r), nil
}
func (s *AppService) retryTask(ctx context.Context, r *OrchestrationRun, taskID, dispatchID string, reset bool) error {
	i := r.taskIndex(taskID)
	if i < 0 || r.Legacy {
		return errors.New("任务不存在或为旧版只读记录")
	}
	w := r.Workers[i]
	if w.CompletedAt == 0 || w.Status == "completed" || w.DispatchID == "" || w.DispatchID != dispatchID || !r.approved(r.Config.Tasks[i], r.Tasks[i]) {
		return errors.New("该派发已失效或不能重试")
	}
	if w.Status == "cancelled" && !reset {
		return errors.New("已取消的派发需要用户明确确认后重试")
	}
	if w.TakenOver || w.StopReason == "abandoned" || w.ResourceState == "transferred" || w.ResourceState == "release_pending" || w.ResourceState == "release_unknown" || w.StopReason == "lost" && !reset {
		return errors.New("原工作者归属或状态未知，请核实后再试")
	}
	if w.Failures >= orchestration.MaxFailures && !reset {
		return errors.New("连续三次启动失败，请检查环境后确认解除暂停")
	}
	if l := s.orchestration.live[r.ID]; l != nil && (l.cancelled || l.coordinating) {
		return errors.New("编排正在结束或汇总")
	}
	task, err := s.confirmTask(ctx, r.Config, r.Config.Tasks[i])
	if err != nil {
		return err
	}
	if task.TargetIdentity != r.Tasks[i].TargetIdentity || task.Branch != r.Tasks[i].Branch {
		return errAutomationTarget
	}
	if reset {
		w.Failures = 0
	}
	n := newWorker(taskID)
	n.Attempt = w.Attempt
	n.Failures = w.Failures
	n.KeepOpen = w.KeepOpen
	if w.WorktreeID != "" {
		n.WorktreeID = w.WorktreeID
		n.WorktreeParent = w.WorktreeParent
		n.Setup = w.Setup
		n.WorkspacePath = w.WorkspacePath
		n.Identity = w.Identity
		n.Branch = w.Branch
	}
	if w.TerminalID != "" && w.ClosedAt == 0 {
		return errors.New("请先释放上次派发的终端")
	}
	r.Workers[i] = n
	r.Tasks[i].Status = "pending"
	r.Tasks[i].DispatchID = ""
	r.Tasks[i].Result = ""
	r.Tasks[i].Manual = false
	for j, old := range r.Workers {
		if old.Status == "skipped" && r.Config.dependsOn(j, i) {
			r.Workers[j] = newWorker(r.Tasks[j].ID)
			r.Tasks[j].Status = "pending"
			r.Tasks[j].Result = ""
			r.Tasks[j].DispatchID = ""
			for k := range r.Gates {
				gate := &r.Gates[k]
				if gate.TaskID == r.Tasks[j].ID && gate.Resolution == "cancelled" {
					gate.Resolution = ""
					gate.ResolvedAt = 0
				}
			}
		}
	}
	r.Status = "running"
	r.CompletedAt = 0
	r.Error = ""
	r.Summary = ""
	return nil
}
func workerReports(r *OrchestrationRun, limit int, all bool) string {
	var b strings.Builder
	for i, w := range r.Workers {
		if !all && !r.Config.dependsOn(limit, i) {
			continue
		}
		fmt.Fprintf(&b, "\n\n工作者 %d（%s，%s，%s）：\n%s", i+1, w.Status, w.Branch, w.WorkspacePath, workerText(w.Output+w.Error, 32768))
	}
	return b.String()
}
