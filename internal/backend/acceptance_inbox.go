package backend

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
)

type PendingWork struct {
	Kind    string `json:"kind"`
	Project string `json:"project"`
	ID      string `json:"id"`
	RunID   string `json:"runId"`
	TaskID  string `json:"taskId"`
	Title   string `json:"title"`
	Detail  string `json:"detail"`
	When    int64  `json:"when"`
	Failed  bool   `json:"failed"`
}

// Keep inbox reads independent of Git and of the model transcript. A decision
// is always checked against the actual checkout when the detail view opens.
func (a *AcceptanceService) Inbox(ctx context.Context) ([]PendingWork, error) {
	s := a.app
	if workspaceWindowID(ctx) < 0 || s.remote != nil && s.remote.window(ctx) != "" {
		return nil, errors.New("仅适用于本机工作台")
	}
	o := &s.orchestration
	o.mu.Lock()
	if _, err := s.orchestrationLocked(); err != nil {
		o.mu.Unlock()
		return nil, err
	}
	items := []PendingWork{}
	var candidates []PendingWork
	for _, r := range o.runs {
		if r.Legacy || r.Execution != nil {
			continue
		}
		for _, gate := range r.Gates {
			if gate.ResolvedAt == 0 && r.CompletedAt == 0 {
				items = append(items, PendingWork{"worker", r.Config.ProjectPath, gate.ID, r.ID, gate.TaskID, workerText(r.Config.Goal, 256), workerText(gate.Question, 256), gate.CreatedAt, false})
			}
		}
		for i, w := range r.Workers {
			project, _ := taskPaths(r.Config, r.Config.Tasks[i])
			title := workerText(r.Config.Goal, 256)
			if w.Status == "waiting" && w.CompletedAt == 0 {
				for _, e := range w.Exchanges {
					if e.AnsweredAt == 0 {
						items = append(items, PendingWork{"worker", project, e.ID, r.ID, w.TaskID, title, workerText(e.Question, 256), e.CreatedAt, false})
					}
				}
			}
			if w.Status == "completed" && w.CompletedAt > 0 && validAutomationID(w.DispatchID) {
				candidates = append(candidates, PendingWork{"acceptance", project, w.DispatchID, r.ID, w.TaskID, title, workerText(r.Config.Tasks[i].Prompt, 256), w.CompletedAt, false})
			}
		}
	}
	o.mu.Unlock()
	for _, item := range candidates {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		dir := o.orchestrationFile("acceptance", item.RunID, item.ID)
		if _, err := os.Stat(filepath.Join(dir, "delivery.json")); err != nil {
			continue
		}
		var h acceptanceHistory
		if err := readAcceptance(filepath.Join(dir, "history.json"), &h); err != nil && !os.IsNotExist(err) {
			return nil, err
		}
		if n := len(h.Attempts); n > 0 {
			last := h.Attempts[n-1]
			if last.Decision != "" {
				continue
			}
			if last.Status == "running" {
				o.mu.Lock()
				active := o.acceptance.jobs[item.RunID+"/"+item.ID] != nil
				o.mu.Unlock()
				if active {
					continue
				}
			}
			item.When = max(item.When, last.FinishedAt, last.StartedAt)
			item.Failed = last.Status != "passed"
			if item.Failed {
				item.Detail = "验证未通过 · " + item.Detail
			}
		}
		items = append(items, item)
	}
	slices.SortFunc(items, func(a, b PendingWork) int {
		if a.When > b.When {
			return -1
		}
		if a.When < b.When {
			return 1
		}
		return 0
	})
	return items, nil
}
