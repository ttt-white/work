package backend

import (
	"context"
	"encoding/json"
	"errors"
	"time"
	"ttjl/work/internal/orchestration"
)

// Persist the intent before touching any process. Retrying the same request
// observes the original dispatch and can never stop a replacement worker.
func (s *AppService) finishWorkerCommand(ctx context.Context, cmd orchestration.Command, data json.RawMessage, owner string) (json.RawMessage, error) {
	var initial struct{ RunID, DispatchID, Status string }
	if json.Unmarshal(data, &initial) != nil || initial.Status != "stopping" && initial.Status != "releasing" {
		return data, nil
	}
	o := &s.orchestration
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	for {
		o.mu.Lock()
		if o.stopped {
			o.mu.Unlock()
			return nil, errors.New("本机编排服务已停止")
		}
		r := o.runs[initial.RunID]
		if r == nil {
			o.mu.Unlock()
			return nil, errRunGone
		}
		d := r.dispatch(initial.DispatchID)
		if d == nil {
			o.mu.Unlock()
			return nil, errWorkerGone
		}
		i := r.taskIndex(d.TaskID)
		if i < 0 || r.Workers[i].DispatchID != d.ID {
			o.mu.Unlock()
			return nil, errors.New("dispatch_inactive: 派发已经变更")
		}
		w := &r.Workers[i]
		if w.CompletedAt != 0 {
			defer o.mu.Unlock()
			if initial.Status == "releasing" && w.ClosedAt == 0 {
				if w.ResourceState != "release_pending" {
					return nil, errors.New("release_unknown: 终端状态已变更，请重新核实")
				}
				if err := o.releaseWorker(w, time.Now().UnixMilli()); err != nil {
					_ = o.save(r)
					return nil, err
				}
			}
			action := "none"
			if initial.Status == "stopping" && !w.Attached && cmd.Name != "worker-abandon" {
				if w.StopReason == "lost" || w.TerminalID != "" && w.ClosedAt == 0 || w.TakenOver {
					return nil, errors.New("stop_unknown: 无法确认进程退出，请检查 worker-show")
				}
				action = "stopped"
			}
			if initial.Status == "releasing" && w.TerminalID != "" && !w.Attached {
				action = "released"
			}
			out, err := json.Marshal(Frame{"runId": r.ID, "dispatchId": d.ID, "status": d.Status, "stopReason": d.StopReason, "processAction": action, "terminalState": w.ResourceState, "keepOpen": w.KeepOpen})
			if err != nil {
				return nil, err
			}
			receipt := &orchestration.Receipt{ID: cmd.ID, Owner: owner, RunID: r.ID, Result: out}
			err = o.commit(orchestration.Change{Settled: receipt}, cmd.Name, r)
			if err != nil {
				o.dirty[r.ID] = true
			}
			return out, err
		}
		changed := o.changed
		o.mu.Unlock()
		select {
		case <-ctx.Done():
			return nil, errors.New("stop_unknown: 尚未确认停止，请检查 worker-show")
		case <-changed:
		}
	}
}
