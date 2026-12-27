package backend

import "time"

// Only record mutations that have a receipt. The record is saved in the
// same transaction as the action. Retries that replay a receipt never get
// here. Keep reads (including inbox peeks) side-effect free.
func (q *cliSession) recordCommand(result any) {
	r, c := q.run, q.cmd
	if c.Name == "check" {
		return
	}
	entry := OrchestrationCommand{At: time.Now().UnixMilli(), Name: c.Name, Role: "local"}
	switch {
	case q.coordinator != nil:
		entry.Role = "coordinator"
	case q.workerRun != nil:
		entry.Role = "worker"
		if r.ID == q.workerRun.ID {
			entry.TaskID = r.Tasks[q.workerIndex].ID
			entry.DispatchID = r.Tasks[q.workerIndex].DispatchID
		}
	case q.terminalID != "":
		entry.Role = "terminal"
	}
	if c.Name == "send" && c.Args["type"] == "worker_done" {
		entry.Name = "send --type worker_done"
	}
	if c.Name == "task-update" && c.Has("note") {
		entry.Name = "task-update --note"
	}
	// Resolve task and dispatch IDs against this run. Never copy an arbitrary
	// string supplied by a provider into the activity history.
	if q.workerRun == nil || r.ID != q.workerRun.ID {
		task, dispatch := c.Args["task"], c.Args["dispatch"]
		if row, ok := result.(Frame); ok {
			if id, _ := row["taskId"].(string); id != "" {
				task = id
			}
			if id, _ := row["dispatchId"].(string); id != "" {
				dispatch = id
			}
			entry.Blocked = row["status"] == "blocked"
		}
		if c.Name == "reply" {
			if i, ex := r.question(c.Args["id"]); ex != nil {
				task = r.Tasks[i].ID
			}
		}
		if d := r.dispatch(dispatch); d != nil {
			entry.TaskID, entry.DispatchID = d.TaskID, d.ID
		} else if i := r.taskIndex(task); i >= 0 {
			entry.TaskID = r.Tasks[i].ID
		}
	}
	r.CommandLog = append(r.CommandLog, entry)
	if n := len(r.CommandLog); n > 100 {
		r.CommandLog = r.CommandLog[n-100:]
	}
}
