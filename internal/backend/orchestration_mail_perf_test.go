package backend

import (
	"fmt"
	"testing"

	"ttjl/work/internal/orchestration"
)

func pendingMailbox(size int) *cliSession {
	run := &OrchestrationRun{ID: "run", Workers: []OrchestrationWorker{{}}}
	for i := 0; i < size; i++ {
		id := fmt.Sprint(i)
		ex := WorkerExchange{ID: id, Kind: "ask", AnsweredAt: 1}
		if i+1 == size {
			ex.AnsweredAt = 0
		}
		run.Workers[0].Exchanges = append(run.Workers[0].Exchanges, ex)
		run.Messages = append(run.Messages, WorkerMessage{ID: id, Type: "question", CreatedAt: int64(i)})
	}
	return &cliSession{run: run, cmd: orchestration.Command{Name: "inbox", Args: map[string]string{"pending-questions": "true", "limit": "50"}}}
}

func BenchmarkPendingInbox(b *testing.B) {
	for _, size := range []int{100, 1000, 5000} {
		b.Run(fmt.Sprint(size), func(b *testing.B) {
			q := pendingMailbox(size)
			b.ReportAllocs()
			for b.Loop() {
				result, err := q.checkMail()
				if err != nil || len(result.(Frame)["messages"].([]Frame)) != 1 {
					b.Fatal(result, err)
				}
			}
		})
	}
}

func TestQuestionIndexPerRunAndRead(t *testing.T) {
	q := pendingMailbox(3)
	q.run.Workers = append(q.run.Workers, OrchestrationWorker{CompletedAt: 5, Exchanges: []WorkerExchange{{ID: "old"}, {ID: "done", AnsweredAt: 3}}})
	q.run.Messages = append(q.run.Messages, WorkerMessage{ID: "old", Type: "question"}, WorkerMessage{ID: "done", Type: "question"}, WorkerMessage{ID: "missing", Type: "question"})
	q.run.Messages[2].ReadAt = 2
	query := func() []Frame {
		result, err := q.checkMail()
		if err != nil {
			t.Fatal(err)
		}
		return result.(Frame)["messages"].([]Frame)
	}
	if rows := query(); len(rows) != 1 || rows[0]["id"] != "2" || rows[0]["handled"] != true {
		t.Fatal(rows)
	}
	q.run.Workers[0].Exchanges[2].AnsweredAt = 3
	if rows := query(); len(rows) != 0 {
		t.Fatal(rows)
	}
	delete(q.cmd.Args, "pending-questions")
	status := map[string]string{"0": "answered", "1": "answered", "2": "answered", "old": "closed", "done": "answered", "missing": "closed"}
	for _, row := range query() {
		id := row["id"].(string)
		if status[id] != row["questionStatus"] {
			t.Fatal(row)
		}
		delete(status, id)
	}
	if len(status) != 0 {
		t.Fatal(status)
	}
	q.cmd.Args["cursor"] = "1"
	q.cmd.Args["limit"] = "2"
	if rows := query(); len(rows) != 2 || rows[0]["id"] != "1" || rows[1]["id"] != "missing" {
		t.Fatal(rows)
	}
}

func TestInboxSnapshotSurvivesAnswerAndMailboxChanges(t *testing.T) {
	first, second := pendingMailbox(2), pendingMailbox(2)
	second.run.ID = "second"
	second.run.Workers[0].Exchanges[1].AnsweredAt = 3
	first.run.Messages[1].Subject = "before"
	store := &orchestrationStore{ready: true, runs: map[string]*OrchestrationRun{first.run.ID: first.run, second.run.ID: second.run}}
	q := cliSession{cmd: first.cmd, store: store}
	store.mu.Lock()
	view, err := q.inboxSelection(t.Context())
	store.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	// The next answer and read must not change a page that is about to be encoded.
	first.run.Messages[1].Subject = "after"
	first.run.Messages[1].ReadAt = 6
	first.run.Workers[0].Exchanges[1].AnsweredAt = 4
	rows := q.mailPage(view)["messages"].([]Frame)
	if len(rows) != 1 || rows[0]["runId"] != "run" || rows[0]["subject"] != "before" || rows[0]["handled"] != false || rows[0]["questionStatus"] != "pending" {
		t.Fatal(rows)
	}
	q.cmd.Args["run"] = "run"
	view, err = q.inboxSelection(t.Context())
	if err != nil || len(view.rows) != 0 {
		t.Fatal(view, err)
	}
}
