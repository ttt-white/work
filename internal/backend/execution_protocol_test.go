package backend

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/egoist/mygo"
	"ttjl/work/internal/plugins"
	"ttjl/work/internal/plugins/protocol"
)

func TestExecutionProtocolRejectsLegacyEnvelope(t *testing.T) {
	for _, marker := range []string{"bot", "botSource"} {
		claimed := map[string]any{"pluginKey": "local.test", "pluginApi": protocol.Number(), "topicId": "old"}
		raw, err := json.Marshal(map[string]any{"id": "old", marker: claimed, "execution": claimed})
		if err != nil {
			t.Fatal(err)
		}
		var r OrchestrationRun
		if err := decodeExecutionRecord(raw, &r); err != nil || r.ID != "old" || r.Execution == nil || r.Execution.PluginKey != "" || r.Execution.PluginAPI != nil || r.Execution.TopicID != "" {
			t.Fatalf("%s was converted into an active source: %+v, %v", marker, r.Execution, err)
		}
	}
}

func TestExecutionProtocolRecovery(t *testing.T) {
	s := pluginTestService(t)
	t.Cleanup(func() { StopOrchestrations(s.app) })
	const key = "local.test"
	w := &pluginWorker{owner: s, manifest: plugins.Manifest{Key: key, PluginAPI: protocol.Number(), Engine: ">=" + protocol.Engine()}}
	ctx := context.WithValue(t.Context(), executionCallerKey{}, executionCaller{key: key, window: 7, native: &mygo.Window{}})
	s.app.Models.Models = []Model{{Agent: "codex", Value: "mock/test", Default: true}}
	dir := s.app.Projects.Current
	scope, _, err := s.app.resolveExecutionScope(ctx, ExecutionScope{ProjectPath: dir, WorkspacePath: dir})
	if err != nil {
		t.Fatal(err)
	}
	// A plugin-supplied owner and protocol must never reach the store.
	req := OrchestrationRequest{ProjectPath: dir, WorkspacePath: dir, Mode: "graph", RequestID: "test_request", Goal: "test", Concurrency: 1, Tasks: []WorkerTask{{Agent: "codex", Surface: "chat"}}}
	source := ExecutionRunSource{PluginKey: "local.other", PluginAPI: new(protocol.Number() + 1), Scope: scope, TopicID: "topic", Web: []bool{false}}
	raw, err := json.Marshal(map[string]any{"request": req, "source": source})
	if err != nil {
		t.Fatal(err)
	}
	result, err := s.serviceCall(ctx, pluginScope{window: 7}, w, "execution.start", raw)
	if err != nil {
		t.Fatal(err)
	}
	accepted := result.(OrchestrationRun)
	if !accepted.Execution.ownedBy(key) || accepted.Workers[0].Status != "queued" {
		t.Fatalf("unexpected admission: %+v", accepted)
	}
	for id, src := range map[string]*ExecutionRunSource{
		"missing":   {PluginKey: key},
		"different": {PluginKey: key, PluginAPI: new(protocol.Number() + 1)},
		"ordinary":  nil,
	} {
		r := accepted.snapshot()
		r.ID, r.Config.RequestID, r.Execution = id, id, src
		r.Workers[0].StartedAt, r.Workers[0].Status = 1, "running"
		if err := s.app.orchestration.save(&r); err != nil {
			t.Fatal(err)
		}
	}
	StopOrchestrations(s.app)
	restarted := &AppService{Projects: s.app.Projects}
	t.Cleanup(func() { StopOrchestrations(restarted) })
	list, err := restarted.ListOrchestrations()
	if err != nil || len(list) != 1 || list[0].ID != "ordinary" || list[0].Status != "failed" {
		t.Fatalf("ordinary recovery: %+v, %v", list, err)
	}
	o := &restarted.orchestration
	current := o.runs[accepted.ID]
	if current == nil || !sameExecutionSource(accepted.Execution, current.Execution) || o.live[accepted.ID] == nil {
		t.Fatal("lost current protocol ownership or queued task on restart")
	}
	for _, id := range []string{"missing", "different"} {
		r := o.runs[id]
		if r == nil || r.Workers[0].Status != "running" || r.CompletedAt != 0 || r.Revision != accepted.Revision+1 {
			t.Fatalf("archived execution lost or rewritten: %+v", r)
		}
		restarted.scheduleLocked(r)
		if o.live[id] != nil {
			t.Errorf("archived execution %s resumed", id)
		}
		if _, err := restarted.readRun(id, true); !errors.Is(err, errRunGone) {
			t.Errorf("archived execution %s available for acceptance: %v", id, err)
		}
		ref := ExecutionTaskRef{id, r.Tasks[0].ID, r.Workers[0].DispatchID}
		if err := (&ExecutionService{restarted, key}).ControlTask(ctx, ExecutionControl{Ref: ref, Action: "stop"}); !errors.Is(err, errRunGone) {
			t.Errorf("archived execution %s control: %v", id, err)
		}
	}
}

func TestExecutionProtocolAuthority(t *testing.T) {
	s := pluginTestService(t)
	t.Cleanup(func() { StopOrchestrations(s.app) })
	if _, err := s.app.ListOrchestrations(); err != nil {
		t.Fatal(err)
	}
	const key = "local.test"
	w := &pluginWorker{owner: s, manifest: plugins.Manifest{Key: key, PluginAPI: protocol.Number(), Engine: ">=" + protocol.Engine()}}
	ctx := context.WithValue(t.Context(), executionCallerKey{}, executionCaller{key: key, window: 7})
	call := func(method string, params any) (any, error) {
		t.Helper()
		raw, err := json.Marshal(params)
		if err != nil {
			t.Fatal(err)
		}
		return s.serviceCall(ctx, pluginScope{window: 7}, w, "execution."+method, raw)
	}
	o := &s.app.orchestration
	o.executionRetryWindows = map[string]int{}
	refs := []ExecutionTaskRef{}
	for id, src := range map[string]*ExecutionRunSource{
		"current":   {PluginKey: key, PluginAPI: new(protocol.Number())},
		"missing":   {PluginKey: key},
		"different": {PluginKey: key, PluginAPI: new(protocol.Number() + 1)},
		"foreign":   {PluginKey: "local.other", PluginAPI: new(protocol.Number())},
	} {
		src.TopicID = "topic"
		r := &OrchestrationRun{ID: id, Execution: src,
			Config:     OrchestrationRequest{Tasks: []WorkerTask{{}}},
			Tasks:      []OrchestrationTask{{ID: "task"}},
			Workers:    []OrchestrationWorker{{TaskID: "task", DispatchID: id, Status: "failed", Output: id}},
			Dispatches: []WorkerDispatch{{ID: id, TaskID: "task"}},
		}
		o.runs[id], o.executionRetryWindows[id] = r, 7
		o.touchExecutionRun(r)
		ref := ExecutionTaskRef{id, "task", id}
		refs = append(refs, ref)
		if id == "current" {
			continue
		}
		for method, params := range map[string]any{
			"history": map[string]string{"topic": "topic", "beforeRun": id}, "snapshot": ref, "delivery": ref,
			"verification.read": VerificationOperation{Ref: ref}, "control": ExecutionControl{Ref: ref, Action: "stop"},
			"retryReadonly": map[string]any{"ref": ref},
		} {
			if _, err := call(method, params); !errors.Is(err, errRunGone) {
				t.Errorf("%s on %s: %v", method, id, err)
			}
		}
	}
	if active := s.applicationActive(key); active != 1 {
		t.Fatalf("unexpected drain count: %d", active)
	}
	for _, method := range []string{"tasks", "topicTasks", "changes", "snapshots", "feed", "retryCandidates"} {
		result, err := call(method, map[string]any{"topic": "topic", "refs": refs})
		if err != nil {
			t.Fatalf("%s: %v", method, err)
		}
		valid := false
		switch rows := result.(type) {
		case []ExecutionTaskBinding:
			valid = len(rows) == 1 && rows[0].Ref.RunID == "current"
		case ExecutionTaskPage:
			valid = len(rows.Tasks) == 1 && rows.Tasks[0].Ref.RunID == "current"
		case map[string]any:
			changes := rows["rows"].([]map[string]any)
			valid = len(changes) == 1 && changes[0]["id"] == "current"
		case []OrchestrationRun:
			valid = len(rows) == 1 && rows[0].ID == "current"
		case ExecutionTaskFeed:
			valid = len(rows.Rows) == 1 && rows.Rows[0].Ref.RunID == "current"
		case []any:
			valid = len(rows) == 1 && rows[0].(map[string]any)["ref"].(ExecutionTaskRef).RunID == "current"
		}
		if !valid {
			t.Errorf("%s leaked or lost a run: %+v", method, result)
		}
	}
}
