package backend

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

func TestMobileControlReceipt(t *testing.T) {
	ctx := t.Context()
	s := &AppService{Projects: &ProjectStore{File: filepath.Join(t.TempDir(), "projects.json"), Current: "/a"}}
	defer StopOrchestrations(s)
	router := newRemoteRouter(s)
	w := router.owner(ctx, "peer")
	if _, err := s.ListOrchestrations(); err != nil {
		t.Fatal(err)
	}
	o := &s.orchestration
	o.mu.Lock()
	r := &OrchestrationRun{ID: "run", Config: OrchestrationRequest{ProjectPath: "/a", Tasks: []WorkerTask{{}}}, Workers: []OrchestrationWorker{{ID: "w", TaskID: "t", DispatchID: "d", Status: "running"}}, Tasks: []OrchestrationTask{{ID: "t"}}}
	o.runs[r.ID] = r
	live := o.execution(r.ID)
	calls := 0
	live.workers[0] = &workerAttempt{id: "d", cancel: func() { calls++ }}
	o.mu.Unlock()
	op := mobileOperation{ID: "0123456789abcdef", Run: "run", Worker: "w", Dispatch: "d", Action: "stop", Grant: "yes", Project: "/a"}
	if s.mobileAction(w, "peer", op) == nil {
		t.Fatal("unapproved")
	}
	s.mobile.grants = map[string]string{"peer": "yes"}
	if s.mobileAction(router.owner(ctx, "other"), "other", op) == nil {
		t.Fatal("other device")
	}
	if _, err := s.mobileRuns(w, "peer", "/b", "run", ""); err == nil {
		t.Fatal("other project")
	}
	for range 2 {
		if err := s.mobileAction(w, "peer", op); err != nil {
			t.Fatal(err)
		}
	}
	if calls != 1 {
		t.Fatal(calls)
	}
	v, e := router.Handle(ctx, "peer", "mobileRuns", json.RawMessage(`["/a","run","0123456789abcdef"]`))
	if e != nil || !strings.Contains(string(v.(json.RawMessage)), `"received":true`) {
		t.Fatal(e, v)
	}
	op.Action = "resume"
	if s.mobileAction(w, "peer", op) == nil {
		t.Fatal("different operation")
	}
	o.mu.Lock()
	delete(o.live, "run")
	delete(o.runs, "run")
	live.cancel()
	o.mu.Unlock()
}
