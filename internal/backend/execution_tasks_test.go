package backend

import (
	"fmt"
	"strings"
	"testing"

	"ttjl/work/internal/plugins/protocol"
)

func TestExecutionTaskTextHidesWorkerEnvelopes(t *testing.T) {
	ref := ExecutionTaskRef{TaskID: "task1", DispatchID: "dispatch1"}
	const ask = `{"orchestration":"ask","question":"哪个字段？"}`
	const edit = `{"question":"可否编辑？", "orchestration":"edit"}`
	const report = `{"orchestration":"worker_done","taskId":"task1","dispatchId":"dispatch1","outcome":"succeeded","body":"检查通过"}`
	const ordinary = `{"question":"保留这段 JSON", "type":"example"}`
	fence := func(body string) string { return "```json\n" + body + "\n```" }
	for in, want := range map[string]string{
		ask: "", fence(edit): "", report: "检查通过", fence(report): "检查通过",
		strings.Replace(report, "dispatch1", "other", 1):    "",
		strings.Replace(report, "orchestration", "type", 1): "检查通过",
		strings.Split(report, "检查")[0]:                      "", strings.Split(fence(ask), "哪个")[0]: "",
		ordinary: ordinary, fence(ordinary): fence(ordinary), "请参考\n" + ask: "请参考\n" + ask,
	} {
		if got := executionTaskText(in, ref); got != want {
			t.Errorf("executionTaskText(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestExecutionHistoryKeepsWholeRunsWhenNewReportArrives(t *testing.T) {
	o := &orchestrationStore{runs: map[string]*OrchestrationRun{}}
	add := func(n int, topic string) {
		id := fmt.Sprintf("run_%03d", n)
		o.runs[id] = &OrchestrationRun{
			ID: id, CreatedAt: 100, CompletedAt: 200, Execution: &ExecutionRunSource{PluginKey: "local.test", PluginAPI: new(protocol.Number()), TopicID: topic, Scheduled: n != 0},
			Config:  OrchestrationRequest{Tasks: []WorkerTask{{}, {DependsOn: []int{0}}}},
			Tasks:   []OrchestrationTask{{ID: id + "_task1"}, {ID: id + "_task2"}},
			Workers: []OrchestrationWorker{{Status: "completed"}, {Status: "completed"}},
		}
	}
	for i := range 37 {
		add(i, "topic")
	}
	add(38, "other")
	add(39, "topic")
	o.runs["run_039"].Execution.PluginAPI = nil
	add(40, "topic")
	o.runs["run_040"].Execution.PluginKey = "local.other"
	page := o.executionTasksLocked(1, "topic", nil, nil, "local.test")
	if len(page.Tasks) != 2*executionHistoryPageSize || !page.More {
		t.Fatalf("unexpected first page %+v", page)
	}
	add(37, "topic")
	for n := 36; ; {
		for _, task := range page.Tasks {
			if task.Ref.RunID != fmt.Sprintf("run_%03d", n) || task.TopicID != "topic" || task.Scheduled != (n != 0) {
				t.Fatalf("missing or repeated run %d %+v", n, task)
			}
			if task.Index == 1 {
				n--
			}
		}
		if !page.More {
			if n != -1 {
				t.Fatalf("missing %d older runs", n+1)
			}
			break
		}
		cursor := o.runs[page.Tasks[len(page.Tasks)-1].Ref.RunID]
		page = o.executionTasksLocked(1, "topic", nil, cursor, "local.test")
	}
}

func TestExecutionWindowOwnership(t *testing.T) {
	s := &AppService{}
	o := &s.orchestration
	o.live = map[string]*orchestrationExecution{}
	o.runs = map[string]*OrchestrationRun{}
	primary, secondary := 1, 2
	add := func(id string, window *int, scheduled bool, at int64) {
		o.runs[id] = &OrchestrationRun{
			ID: id, CreatedAt: at, Execution: &ExecutionRunSource{PluginKey: "local.test", PluginAPI: new(protocol.Number()), Scheduled: scheduled},
			Config:  OrchestrationRequest{Concurrency: 9, Tasks: []WorkerTask{{}}},
			Tasks:   []OrchestrationTask{{ID: id + "-task", Status: "ready", TargetIdentity: id}},
			Workers: []OrchestrationWorker{{DispatchID: id + "-dispatch", Status: "queued"}},
		}
		o.live[id] = &orchestrationExecution{executionWindow: window, workers: map[int]*workerAttempt{}}
	}
	add("main", &primary, false, 10)
	add("second", &secondary, false, 11)
	add("scheduled", nil, true, 5)
	add("unclaimed", nil, false, 8)
	add("already-started", &primary, false, 9)
	add("archived", &primary, false, 1)
	o.runs["archived"].Execution.PluginAPI = new(protocol.Number() + 1)
	o.live["already-started"].workers[0] = &workerAttempt{}
	check := func(window int, dispatch string) {
		t.Helper()
		offers := o.executionCandidates(window)
		if dispatch == "" && len(offers) != 0 || dispatch != "" && (len(offers) != 1 || !offers[dispatch]) {
			t.Fatalf("window=%d offers=%v, want %q", window, offers, dispatch)
		}
	}
	check(primary, "main-dispatch")
	check(secondary, "second-dispatch")
	check(0, "")
	s.releaseExecutionWindow(primary)
	check(primary, "")
	check(secondary, "second-dispatch")
	if o.live["main"].executionWindow != nil || o.live["already-started"].executionWindow != nil || o.executionBusy() != 1 {
		t.Fatal("closing a window must release ownership without stopping or rescheduling active workers")
	}
	o.live["main"].executionWindow = &secondary
	o.live["second"].workers[0] = &workerAttempt{}
	check(secondary, "main-dispatch")
}

func TestExecutionWebCompletionMergesToolLabels(t *testing.T) {
	d := &WorkerDispatch{}
	d.addExecutionTool(StreamedToolEvent{CallID: "web", Kind: "web_search", Label: "联网搜索", Detail: "query", State: "running"})
	d.addExecutionTool(StreamedToolEvent{CallID: "web", State: "failed"})
	if d.ExecutionWebSuccess || len(d.ExecutionTools) != 1 || !d.ExecutionTools[0].Web {
		t.Fatal(d)
	}
	d.addExecutionTool(StreamedToolEvent{CallID: "web", State: "completed"})
	if !d.ExecutionWebSuccess || len(d.ExecutionTools) != 1 || !d.ExecutionTools[0].Web || d.ExecutionTools[0].Label != "联网搜索" || d.ExecutionTools[0].Detail != "query" {
		t.Fatal(d)
	}
}
