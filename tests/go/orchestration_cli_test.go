package backend_test

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"ttjl/work/internal/backend"
	"ttjl/work/internal/orchestration"
)

func cliFixture(t *testing.T) (*backend.AppService, func(string, ...string) map[string]any, string) {
	t.Helper()
	s, c, _ := orchestrationFixture(t, "handoff", "检查")
	stop, err := backend.StartOrchestrationIPC(t.Context(), s)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(stop)
	root := filepath.Join(filepath.Dir(s.Projects.File), "orchestration")
	t.Setenv("WORK_ORCHESTRATION_PROFILE", root)
	t.Setenv("WORK_ORCHESTRATION_CAPABILITY", "")
	t.Setenv("WORK_ORCHESTRATION_TERMINAL", "")
	cli := func(name string, args ...string) map[string]any {
		t.Helper()
		cmd := orchestration.Command{Name: name, Args: map[string]string{}, ID: rand.Text(), Cwd: c.ProjectPath}
		for i := 0; i < len(args); i += 2 {
			if args[i] == "requestId" {
				cmd.ID = args[i+1]
			} else {
				cmd.Args[args[i]] = args[i+1]
			}
		}
		ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		defer cancel()
		reply, err := orchestration.Call(ctx, root, cmd)
		if err != nil {
			t.Fatal(err)
		}
		if !reply.OK {
			return map[string]any{"error": reply.Error}
		}
		var out map[string]any
		if json.Unmarshal(reply.Result, &out) != nil {
			t.Fatal(string(reply.Result))
		}
		return out
	}
	return s, cli, c.ProjectPath
}
func cliValue(t *testing.T, response map[string]any, key string) string {
	t.Helper()
	value, _ := response[key].(string)
	if value == "" {
		t.Fatalf("%s not in %v", key, response)
	}
	return value
}
func TestOrchestrationCLIRegisteredProjectAlias(t *testing.T) {
	s, cli, project := cliFixture(t)
	alias := filepath.Join(t.TempDir(), "项目别名")
	if err := os.Symlink(project, alias); err != nil {
		t.Skip(err)
	}
	id := cliValue(t, cli("run-create", "objective", "核查文件", "repo", alias), "runId")
	r, err := s.ReadOrchestration(id)
	if err != nil || r.Config.ProjectPath != project || r.Config.WorkspacePath != project {
		t.Fatal(r.Config, err)
	}
	if cli("run-create", "objective", "未登记项目", "repo", t.TempDir())["error"] == nil {
		t.Fatal("accepted an unregistered project")
	}
}

func TestOrchestrationCLIAndDesktop(t *testing.T) {
	s, cli, _ := cliFixture(t)
	id := cliValue(t, cli("run-create", "objective", "本地任务", "requestId", "same"), "runId")
	if replay := cli("run-create", "objective", "本地任务", "requestId", "same"); replay["runId"] != id {
		t.Fatal(replay)
	}
	if cli("run-create", "objective", "另一个目标", "requestId", "same")["error"] == nil {
		t.Fatal("conflicting payload accepted")
	}
	if cli("request-show", "request", "same")["status"] != "completed" {
		t.Fatal("no receipt")
	}
	if cli("run-current")["runId"] != id {
		t.Fatal("no binding")
	}
	a := cliValue(t, cli("task-create", "spec", "核查"), "taskId")
	b := cliValue(t, cli("task-create", "spec", "依赖", "deps", `["`+a+`"]`), "taskId")
	if cli("task-update", "id", a, "deps", `["`+b+`"]`)["error"] == nil {
		t.Fatal("cycle accepted")
	}
	gate := cliValue(t, cli("gate-create", "task", a, "question", "是否继续", "options", `["yes","no"]`), "id")
	if cli("worker-start", "task", a, "agent", "pi", "surface", "chat")["error"] == nil {
		t.Fatal("ignored gate")
	}
	if err := s.ResolveOrchestrationGate(t.Context(), id, gate, "yes"); err != nil {
		t.Fatal(err)
	}
	if cli("gate-resolve", "id", gate, "resolution", "yes")["resolution"] != "yes" || cli("gate-resolve", "id", gate, "resolution", "no")["error"] == nil {
		t.Fatal("invalid gate resolution")
	}
	d := cliValue(t, cli("worker-start", "task", a, "agent", "pi", "surface", "chat", "requestId", "start-once"), "dispatchId")
	if cli("worker-start", "task", a, "agent", "pi", "surface", "chat", "requestId", "start-once")["dispatchId"] != d {
		t.Fatal("different replay")
	}
	r := checkWorkers(t, s, id, func(r backend.OrchestrationRun) bool { return r.Workers[0].CompletedAt > 0 })
	if len(r.Dispatches) != 1 || r.Tasks[1].Status != "ready" || r.Workers[1].StartedAt > 0 {
		t.Fatal(r)
	}
	if cli("worker-read", "dispatch", d)["text"] != "已检查，状态正常" {
		t.Fatal("wrong transcript")
	}
	if cli("worker-show", "dispatch", d)["status"] != "succeeded" {
		t.Fatal("missing dispatch result")
	}
	if cli("send", "type", "worker_done", "task-id", a, "dispatch-id", d, "subject", "伪造", "outcome", "succeeded", "body", "bad")["error"] == nil {
		t.Fatal("untrusted completion accepted")
	}
	if cli("check", "peek", "true")["empty"] != false {
		t.Fatal("missing completion")
	}
	if cli("check", "requestId", "receive")["empty"] != false || cli("check")["empty"] != true || cli("check", "requestId", "receive")["empty"] != false {
		t.Fatal("unexpected check behavior")
	}
	if cli("check", "wait", "true", "timeout-ms", "60")["error"] == nil {
		t.Fatal("wait ignored timeout")
	}
	if cli("send", "to", "@all", "subject", "x", "on", "elsewhere")["error"] == nil {
		t.Fatal("remote sent locally")
	}
	if cli("worker-retain", "dispatch", d)["keepOpen"] != true {
		t.Fatal("alias failed")
	}
	r, _ = s.ReadOrchestration(id)
	if !r.Workers[0].KeepOpen {
		t.Fatal("desktop missed CLI edit")
	}
	if cli("worker-release", "dispatch", d)["terminalState"] != "released" {
		t.Fatal("release failed")
	}
	if _, err := s.OrchestrationEvents(0); err != nil {
		t.Fatal(err)
	}
}
func TestOrchestrationCLIExecutable(t *testing.T) {
	s, _, root := cliFixture(t)
	binary := filepath.Join(t.TempDir(), "work")
	build := exec.CommandContext(t.Context(), "go", "build", "-o", binary, "../../cmd/work")
	if data, err := build.CombinedOutput(); err != nil {
		t.Fatal(err, string(data))
	}
	run := func(input string, args ...string) map[string]any {
		t.Helper()
		cmd := exec.CommandContext(t.Context(), binary, append([]string{"orchestration"}, args...)...)
		cmd.Dir = root
		cmd.Stdin = strings.NewReader(input)
		data, err := cmd.CombinedOutput()
		var out struct {
			OK     bool
			Result map[string]any
		}
		if err != nil || json.Unmarshal(data, &out) != nil || !out.OK {
			t.Fatal(err, string(data))
		}
		return out.Result
	}
	run("", "run-create", "--objective", "CLI 测试", "--json")
	spec := filepath.Join(t.TempDir(), "spec.txt")
	if err := os.WriteFile(spec, []byte("核对表单"), 0600); err != nil {
		t.Fatal(err)
	}
	info := run("", "worker-start", "--spec-file", spec, "--surface", "chat", "--agent", "pi", "--json")
	id := cliValue(t, info, "runId")
	checkWorkers(t, s, id, func(r backend.OrchestrationRun) bool { return r.Workers[0].CompletedAt > 0 })
	run("消息中文\n第二行", "send", "--subject", "测试", "--body-file", "-", "--json")
	out := run("", "check", "--full", "--json")
	if len(out["messages"].([]any)) != 2 {
		t.Fatal(out)
	}
}

func TestOrchestrationCLIRetryAndDependencyRecovery(t *testing.T) {
	s, cli, _ := cliFixture(t)
	run := cliValue(t, cli("run-create", "objective", "命令行重试"), "runId")
	first := cliValue(t, cli("task-create", "spec", "模拟业务失败"), "taskId")
	deps := `["` + first + `"]`
	cliValue(t, cli("task-create", "spec", "等待重试", "deps", deps), "taskId")
	held := cliValue(t, cli("task-create", "spec", "人工暂停", "deps", deps), "taskId")
	if out := cli("task-update", "id", held, "status", "blocked", "result", "等待决定"); out["status"] != "blocked" {
		t.Fatal(out)
	}
	d := cliValue(t, cli("worker-start", "task", first, "agent", "pi", "surface", "chat", "model", "demo/model", "effort", "high"), "dispatchId")
	r := checkWorkers(t, s, run, func(r backend.OrchestrationRun) bool { return r.Workers[0].CompletedAt > 0 })
	if r.Tasks[1].Status != "blocked" || r.Tasks[2].Status != "blocked" {
		t.Fatal(r.Tasks)
	}
	modifyWorkerFixture(t, os.Getenv("TEST_AUTOMATION"), "report failed '不能完成'", "report succeeded '恢复成功'")
	retry := cli("worker-start", "task", first, "retry-of", d)
	if retry["dispatchId"] == d || retry["effort"] != "high" || retry["agent"] != "pi" || retry["surface"] != "chat" {
		t.Fatal(retry)
	}
	r = checkWorkers(t, s, run, func(r backend.OrchestrationRun) bool { return r.Workers[0].CompletedAt > 0 })
	if r.Tasks[0].Status != "completed" || r.Tasks[1].Status != "ready" || r.Tasks[2].Status != "blocked" || r.Workers[1].StartedAt != 0 || len(r.Dispatches) != 2 {
		t.Fatal(r.Tasks, r.Dispatches)
	}
	if out := cli("task-update", "id", held, "status", "ready"); out["status"] != "ready" {
		t.Fatal(out)
	}
	if out := cli("worker-start", "task", first, "retry-of", d); out["error"] == nil {
		t.Fatal(out)
	}
}

func TestOrchestrationCLIQueuedDispatchAcrossRuns(t *testing.T) {
	s, cli, _ := cliFixture(t)
	owner := cli("worker-start", "spec", "需要决定", "agent", "pi", "surface", "chat", "allow-edits", "true")
	id := cliValue(t, owner, "runId")
	r := checkWorkers(t, s, id, func(r backend.OrchestrationRun) bool { return r.Workers[0].Status == "waiting" })
	other := cliValue(t, cli("run-create", "objective", "排队"), "runId")
	queued := func() string {
		d := cliValue(t, cli("worker-start", "spec", "排队核对", "agent", "pi", "surface", "chat"), "dispatchId")
		if row := cli("worker-show", "dispatch", d); row["status"] != "queued" {
			t.Fatal(row)
		}
		return d
	}
	stopped, d := queued(), queued()
	if out := cli("worker-stop", "dispatch", stopped); out["processAction"] != "none" || out["stopReason"] != "cancelled" {
		t.Fatal(out)
	}
	if err := s.DeleteOrchestration(other); err == nil {
		t.Fatal("deleted queued worker")
	}
	if err := s.AnswerWorker(id, r.Workers[0].ID, r.Workers[0].Exchanges[0].ID, "reply", "确认"); err != nil {
		t.Fatal(err)
	}
	r = checkWorkers(t, s, other, func(r backend.OrchestrationRun) bool { return r.Workers[1].CompletedAt != 0 })
	if r.Workers[0].StartedAt != 0 || r.Workers[1].Status != "completed" || r.Workers[1].DispatchID != d || len(r.Dispatches) != 2 || r.Dispatches[1].Attempt != 1 {
		t.Fatal(r)
	}
}

func TestOrchestrationCLIUseResetAndUpdates(t *testing.T) {
	s, cli, _ := cliFixture(t)
	updates := func(cursor int64) backend.OrchestrationUpdates {
		u, err := s.OrchestrationUpdates(cursor)
		if err != nil {
			t.Fatal(err)
		}
		return u
	}
	first := updates(-1)
	if !first.Initial || first.Cursor != 0 || first.Rows == nil || first.Removed == nil {
		t.Fatal(first)
	}
	id := cliValue(t, cli("run-create", "objective", "一", "from", "one"), "runId")
	next := updates(first.Cursor)
	if next.Initial || len(next.Rows) != 1 || next.Rows[0].ID != id || next.Cursor <= first.Cursor || next.More {
		t.Fatal(next)
	}
	id2 := cliValue(t, cli("run-create", "objective", "二", "from", "two"), "runId")
	if out := cli("run-use", "from", "two", "id", id); out["runId"] != id || out["previousCoordinator"] == nil {
		t.Fatal(out)
	}
	if cli("run-current", "from", "one")["runId"] != nil || cli("run-current", "from", "two")["runId"] != id {
		t.Fatal("binding not exclusive")
	}
	if out := cli("task-create", "run", id, "from", "one", "spec", "不可创建"); out["error"] == nil {
		t.Fatal(out)
	}
	cliValue(t, cli("task-create", "from", "two", "spec", "核查"), "taskId")
	if out := cli("reset", "tasks", "true", "messages", "true"); out["error"] == nil {
		t.Fatal(out)
	}
	if out := cli("reset", "tasks", "true"); out["reset"] != true {
		t.Fatal(out)
	}
	if out := cli("run-show", "id", id, "removed", "true"); out["removedWork"].(map[string]any)["tasks"] != float64(1) {
		t.Fatal(out)
	}
	if out := cli("task-list", "run", id); len(out["tasks"].([]any)) != 0 {
		t.Fatal(out)
	}
	if err := s.DeleteOrchestration(id2); err != nil {
		t.Fatal(err)
	}
	delta := updates(next.Cursor)
	if len(delta.Rows) != 1 || delta.Rows[0].ID != id || len(delta.Removed) != 1 || delta.Removed[0] != id2 || delta.Cursor <= next.Cursor {
		t.Fatal(delta)
	}
	if again := updates(delta.Cursor); again.Initial || again.More || len(again.Rows)+len(again.Removed) > 0 {
		t.Fatal(again)
	}
	if reset := updates(delta.Cursor + 10); !reset.Initial || len(reset.Rows) != 1 || reset.Cursor != delta.Cursor {
		t.Fatal(reset)
	}
	if out := cli("reset", "all", "true"); out["reset"] != true {
		t.Fatal(out)
	}
	if out := cli("run-current", "from", "two"); out["error"] != nil || out["runId"] != nil {
		t.Fatal(out)
	}
}

func TestOrchestrationCLIPriorityAndMailboxPages(t *testing.T) {
	_, cli, _ := cliFixture(t)
	first := cliValue(t, cli("run-create", "objective", "第一组"), "runId")
	for _, v := range []string{"普通一", "普通二"} {
		cliValue(t, cli("send", "subject", v), "id")
	}
	cliValue(t, cli("send", "subject", "紧急", "priority", "urgent", "type", "escalation"), "id")
	cliValue(t, cli("send", "subject", "优先", "priority", "high"), "id")
	if cli("send", "subject", "异常", "priority", "unknown")["error"] == nil {
		t.Fatal("无效优先级")
	}
	subjects := func(out map[string]any) string {
		t.Helper()
		rows, ok := out["messages"].([]any)
		if !ok {
			t.Fatal(out)
		}
		var names []string
		for _, row := range rows {
			names = append(names, row.(map[string]any)["subject"].(string))
		}
		return strings.Join(names, ",")
	}
	if rows := subjects(cli("check", "peek", "true", "types", "escalation")); rows != "紧急" {
		t.Fatal(rows)
	}
	batch := cli("check", "limit", "3", "types", "escalation")
	if rows := subjects(batch); rows != "普通一,紧急,优先" {
		t.Fatal(rows)
	}
	if rows := subjects(cli("check", "cursor", cliValue(t, batch, "nextCursor"))); rows != "普通二" {
		t.Fatal(rows)
	}
	if rows := subjects(cli("check", "all", "true", "limit", "2")); rows != "优先,紧急" {
		t.Fatal(rows)
	}
	cliValue(t, cli("run-create", "objective", "第二组"), "runId")
	cliValue(t, cli("send", "subject", "第二组更新"), "id")
	time.Sleep(2 * time.Millisecond)
	cliValue(t, cli("send", "run", first, "subject", "第一组后发"), "id")
	page := cli("inbox", "limit", "2")
	if rows := subjects(page); rows != "第一组后发,第二组更新" {
		t.Fatal(rows)
	}
	if rows := subjects(cli("inbox", "limit", "2", "cursor", cliValue(t, page, "nextCursor"))); rows != "优先,紧急" {
		t.Fatal(rows)
	}
}

func TestOrchestrationCLIQuestionLink(t *testing.T) {
	s, cli, _ := cliFixture(t)
	cliValue(t, cli("run-create", "objective", "复查变更"), "runId")
	started := cli("worker-start", "agent", "pi", "surface", "chat", "spec", "需要决定")
	run := cliValue(t, started, "runId")
	initial := checkWorkers(t, s, run, func(r backend.OrchestrationRun) bool { return r.Workers[0].Status == "waiting" })
	question := initial.Workers[0].Exchanges[0].ID
	worker := func(forID string) map[string]any {
		return cli("worker-start", "agent", "pi", "surface", "chat", "spec", "核对证据", "for", forID)
	}
	linked := worker(question)
	d := cliValue(t, linked, "dispatchId")
	if linked["forQuestion"].(map[string]any)["linked"] != true || linked["questionNotLinked"] != nil {
		t.Fatal(linked)
	}
	r := checkWorkers(t, s, run, func(r backend.OrchestrationRun) bool { return r.Workers[1].CompletedAt != 0 })
	last := r.Messages[len(r.Messages)-1]
	if last.Type != "worker_done" || last.ReplyTo != question || r.Workers[0].Status != "waiting" {
		t.Fatal(last, r.Workers[0])
	}
	if out := cli("send", "to", "@all", "subject", "参考", "for", question); out["error"] == nil {
		t.Fatal("linked broadcast", out)
	}
	if out := cli("send", "to", "dispatch:"+d, "subject", "复核", "for", question); out["followUp"] != true || out["forQuestion"].(map[string]any)["linked"] != true {
		t.Fatal(out)
	}
	if out := cli("reply", "id", question, "body", "已收到证据"); out["answer"] != "已收到证据" {
		t.Fatal(out)
	}
	if out := worker(question); out["questionNotLinked"] == nil || out["dispatchId"] == nil {
		t.Fatal("已答复的问题不能阻止正常派发", out)
	}
}

func TestOrchestrationCLIDeliveryReplay(t *testing.T) {
	_, cli, _ := cliFixture(t)
	cliValue(t, cli("run-create", "objective", "投递"), "runId")
	for _, v := range []string{"第一条", "第二条"} {
		cliValue(t, cli("send", "subject", v), "id")
	}
	if out := cli("check", "all", "true"); len(out["messages"].([]any)) != 2 || out["deliveryId"] != nil {
		t.Fatal(out)
	}
	batch := cli("check", "limit", "1")
	ack := cliValue(t, batch, "deliveryId")
	for range 2 {
		out := cli("check", "ack", ack, "wait", "true", "timeout-ms", "250", "requestId", "consume-once")
		if out["empty"] != false || out["messages"].([]any)[0].(map[string]any)["subject"] != "第二条" {
			t.Fatal(out)
		}
	}
	if out := cli("check"); out["empty"] != true {
		t.Fatal(out)
	}
}

func TestOrchestrationCLICoordinatorRequiresGrant(t *testing.T) {
	s, cli, _ := cliFixture(t)
	id := cliValue(t, cli("run-create", "objective", "代协调", "from", "agent"), "runId")
	start := func(spec string) map[string]any {
		return cli("worker-start", "from", "agent", "agent", "pi", "spec", spec, "surface", "chat")
	}
	out := start("申请权限")
	gate := cliValue(t, out, "gateId")
	if out["status"] != "blocked" || cli("gate-resolve", "from", "agent", "id", gate, "resolution", "allow")["error"] == nil {
		t.Fatal("self authorization", out)
	}
	r, _ := s.ReadOrchestration(id)
	if r.Workers[0].StartedAt != 0 || len(r.Grants) != 0 {
		t.Fatal(r)
	}
	if err := s.ResolveOrchestrationGate(t.Context(), id, gate, "allow"); err != nil {
		t.Fatal(err)
	}
	r = checkWorkers(t, s, id, func(r backend.OrchestrationRun) bool { return r.Workers[0].Status == "waiting" })
	w := r.Workers[0]
	answer := func(verb string) map[string]any {
		return cli(verb, "from", "agent", "dispatch", w.DispatchID, "prompt", w.Exchanges[0].ID, "reason", "仅允许读取")
	}
	if answer("approve")["error"] == nil || answer("deny")["decision"] != "deny" || answer("approve")["error"] == nil {
		t.Fatal("approval scope")
	}
	checkWorkers(t, s, id, func(r backend.OrchestrationRun) bool { return r.Workers[0].CompletedAt > 0 })
	out = start("授权范围内增加任务")
	if out["status"] != "queued" || out["gateId"] != nil {
		t.Fatal(out)
	}
	checkWorkers(t, s, id, func(r backend.OrchestrationRun) bool { return r.Workers[1].CompletedAt > 0 })
	out = cli("worker-start", "from", "agent", "agent", "pi", "spec", "变更权限", "surface", "chat", "allow-edits", "true")
	if err := s.ResolveOrchestrationGate(t.Context(), id, cliValue(t, out, "gateId"), "deny"); err != nil {
		t.Fatal(err)
	}
	r, _ = s.ReadOrchestration(id)
	if r.Workers[2].StartedAt != 0 || r.Workers[2].Status != "cancelled" || len(r.Grants) != 1 || r.Dispatches[2].Status != "failed" {
		t.Fatal(r)
	}
	if cli("worker-start", "from", "agent", "task", r.Tasks[2].ID, "retry-of", r.Workers[2].DispatchID, "reset-breaker", "true")["error"] == nil {
		t.Fatal("denied scope retried")
	}
}

func TestOrchestrationCLIInterruptedChat(t *testing.T) {
	s, cli, _ := cliFixture(t)
	bin := os.Getenv("TEST_AUTOMATION")
	modifyWorkerFixture(t, bin, "*wait-for-cancel*) exec sleep 30", "*新指令*) ;; *wait-for-cancel*) exec sleep 30")
	out := cli("worker-start", "agent", "pi", "spec", "wait-for-cancel", "surface", "chat")
	d := cliValue(t, out, "dispatchId")
	for deadline := time.Now().Add(3 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if _, err := os.Stat(filepath.Join(bin, "prompts")); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("no prompt")
		}
	}
	if row := cli("send", "to", "dispatch:"+d, "subject", "紧急", "body", "新指令", "delivery", "immediate"); row["error"] == nil {
		t.Fatal("busy worker", row)
	}
	if row := cli("send", "to", "dispatch:"+d, "subject", "补充", "body", "新指令", "interrupt", "true"); row["interrupted"] != true {
		t.Fatal(row)
	}
	r := checkWorkers(t, s, cliValue(t, out, "runId"), func(r backend.OrchestrationRun) bool { return r.Workers[0].CompletedAt != 0 })
	prompts, _ := os.ReadFile(filepath.Join(bin, "prompts"))
	if r.Workers[0].Status != "completed" || len(r.Dispatches) != 1 || strings.Count(string(prompts), "新指令") != 1 || strings.Contains(string(prompts), "紧急") {
		t.Fatal(r, string(prompts))
	}
}
