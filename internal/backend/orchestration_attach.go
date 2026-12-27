package backend

import (
	"context"
	"errors"
	"time"
)

// A caller can attach only an actual agent launched by this desktop, never a
// shell, custom command or pane in another profile. It remains user-owned.
func (q *cliSession) attachSpec(i int, id string, t WorkerTask) (WorkerTask, error) {
	r, c := q.run, q.cmd
	for j, w := range r.Workers {
		if j != i && w.TerminalID == id && w.Owned && w.CompletedAt != 0 && w.ClosedAt == 0 && !w.TakenOver {
			term := q.store.terminals[id]
			if w.StopReason == "abandoned" || w.ResourceState == "release_unknown" || w.ResourceState == "release_pending" || term == nil || term.detached || !term.finished || term.job.RunID != w.DispatchID || exitedPTY(term) {
				return t, errors.New("终端已解除派发、退出或尚未确认空闲")
			}
			prev := r.Config.Tasks[j]
			t.Agent = prev.Agent
			t.Model = prev.Model
			t.Effort = prev.Effort
			t.Fast = prev.Fast
			t.Surface = "terminal"
			t.ProjectPath, _ = taskPaths(r.Config, prev)
			t.WorkspacePath = w.WorkspacePath
			t.AllowEdits = prev.AllowEdits
			t.ReviewEdits = prev.ReviewEdits
			t.NativeApproval = prev.NativeApproval
			r.Workers[i].TerminalID = id
			r.Workers[i].KeepOpen = w.KeepOpen
			r.Workers[i].Owned = true
			r.Workers[j].ClosedAt = time.Now().UnixMilli()
			r.Workers[j].Owned = false
			r.Workers[j].ReleaseAt = 0
			r.Workers[j].ResourceState = "transferred"
			return t, nil
		}
	}
	sess := q.localAgent(id)
	if sess == nil || sess.Workspace != r.Config.WorkspacePath {
		return t, errors.New("终端不在此工作区，或并非本机智能体终端")
	}
	for _, live := range q.store.live {
		for _, a := range live.workers {
			if a.capability == sess.workerCapability {
				return t, errors.New("此终端已有活动派发")
			}
		}
	}
	t.Agent = sess.Agent
	t.Model = ""
	t.Effort = ""
	t.Surface = "terminal"
	t.AllowEdits = false
	t.ReviewEdits = false
	t.NativeApproval = false
	t.ProjectPath = r.Config.ProjectPath
	t.WorkspacePath = sess.Workspace
	if err := q.service.resolveWorkerTask(&t); err != nil {
		return t, err
	}
	w := &r.Workers[i]
	w.Attached = true
	w.KeepOpen = true
	w.TerminalID = id
	w.Inject = c.Has("inject") || c.Name == "worker-start"
	return t, nil
}
func (s *AppService) waitAttached(ctx context.Context, r *OrchestrationRun, i int, a *workerAttempt, req TurnRequest, env workerEnvironment) (WorkerMessage, error) {
	o := &s.orchestration
	o.mu.Lock()
	w := &r.Workers[i]
	mgr := s.ensureTerminals()
	mgr.Mu.Lock()
	sess := mgr.Sessions[w.TerminalID]
	mgr.Mu.Unlock()
	if sess == nil || sess.custom || sess.Agent != req.Agent || sess.Workspace != req.Path || sess.workerCapability == "" {
		o.mu.Unlock()
		return WorkerMessage{}, errWorkerGone
	}
	a.capability = sess.workerCapability
	w.SessionMode = "attached"
	w.Owned = false
	w.KeepOpen = true
	t := &automationTerminal{ctx: ctx, session: sess, capability: sess.workerCapability, job: AutomationTerminalJob{Reused: true, RunID: a.id, Agent: req.Agent, Prompt: automationTerminalText(req.Prompt)}, target: env.target, claimed: !w.Inject, result: make(chan terminalCompletion, 1)}
	o.terminals[sess.ID] = t
	err := o.save(r)
	o.mu.Unlock()
	defer func() { o.mu.Lock(); delete(o.terminals, sess.ID); o.mu.Unlock() }()
	if err != nil {
		return WorkerMessage{}, err
	}
	select {
	case <-ctx.Done():
		return WorkerMessage{}, ctx.Err()
	case <-sess.Done:
		select {
		case message := <-a.finish:
			return message, nil
		default:
		}
		return WorkerMessage{}, errUnconfirmed
	case result := <-t.result:
		if result.status == "occupied" {
			return WorkerMessage{}, errTerminalOccupied
		}
		if result.status != "completed" {
			return WorkerMessage{}, errUnconfirmed
		}
		o.mu.Lock()
		copy := r.Workers[i]
		o.mu.Unlock()
		return terminalCompletionMessage(result.output, copy)
	case message := <-a.finish:
		return message, nil
	}
}
