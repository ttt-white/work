package backend_test

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"ttjl/work/internal/backend"
	"ttjl/work/internal/orchestration"
)

// Use the same subscription origin as the WebView. The fixture PTY echoes
// every paste, so submit can only follow a freshly rendered frame.
func deliverTerminalJob(t *testing.T, s *backend.AppService, job backend.AutomationTerminalJob) {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	offsets := make(chan int64, 128)
	done := make(chan error, 1)
	go func() {
		var rendered int64
		done <- backend.StreamAutomationTerminal(s, ctx, job.RunID, job.DeliveryID, func(data string) error {
			b, err := base64.StdEncoding.DecodeString(data)
			if err != nil {
				return err
			}
			rendered += int64(len(b))
			select {
			case offsets <- rendered:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		})
	}()
	var offset int64
	for _, step := range []string{"paste", "submit"} {
		deadline := time.After(4 * time.Second)
		for {
			select {
			case offset = <-offsets:
			case err := <-done:
				t.Fatal("stream ended", err)
			case <-deadline:
				t.Fatal("no rendered frame", step)
			}
			if s.WriteAutomationTerminal(ctx, job.RunID, job.DeliveryID, step, offset-1) == nil {
				t.Fatal("accepted stale frame")
			}
			if err := s.WriteAutomationTerminal(ctx, job.RunID, job.DeliveryID, step, offset); err != nil {
				if strings.Contains(err.Error(), "画面已变化") {
					continue
				}
				t.Fatal(step, err)
			}
			if s.WriteAutomationTerminal(ctx, job.RunID, job.DeliveryID, step, offset) == nil {
				t.Fatal("duplicate delivery", step)
			}
			break
		}
	}
	cancel()
	<-done
}

func claimWorker(t *testing.T, s *backend.AppService, dispatch string) backend.AutomationTerminalJob {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		job := s.ClaimAutomationTerminal(t.Context())
		if job.RunID == "" {
			continue
		}
		if job.RunID != dispatch || s.ClaimAutomationTerminal(t.Context()).RunID != "" {
			t.Fatal("wrong or duplicate claim", job.RunID, dispatch)
		}
		deliverTerminalJob(t, s, job)
		return job
	}
	t.Fatal("terminal not claimed", dispatch)
	return backend.AutomationTerminalJob{}
}
func completeTerminal(t *testing.T, s *backend.AppService, r backend.OrchestrationRun, job backend.AutomationTerminalJob, body string) {
	t.Helper()
	w := r.Workers[0]
	response := fmt.Sprintf(`{"orchestration":"worker_done","taskId":%q,"dispatchId":%q,"outcome":"succeeded","body":%q}`, w.TaskID, w.DispatchID, body)
	if err := s.AdvanceAutomationTerminal(t.Context(), w.DispatchID, job.DeliveryID, "completed", "● "+response+"\nReady>"); err != nil {
		t.Fatal(err)
	}
}
func TestOrchestrationTerminalReuseRelease(t *testing.T) {
	s, c, _ := orchestrationFixture(t, "handoff", "核查")
	c.Tasks[0].Surface = "terminal"
	r := startWorkers(t, s, c)
	job := claimWorker(t, s, r.Workers[0].DispatchID)
	if job.Reused {
		t.Fatal("first job marked reused")
	}
	completeTerminal(t, s, r, job, "第一次完成")
	r = finishedWorkers(t, s, r.ID)
	w := r.Workers[0]
	if !w.Owned || w.TerminalID == "" || w.Status != "completed" || w.Output != "第一次完成" {
		t.Fatal(r)
	}
	if err := s.SetWorkerDisposition(r.ID, w.ID, "keep"); err != nil {
		t.Fatal(err)
	}
	backend.ReleaseFinishedWorkers(s, time.Now().Add(10*time.Minute))
	original, _ := s.ReadOrchestration(r.ID)
	if original.Workers[0].ClosedAt != 0 {
		t.Fatal("closed pinned terminal")
	}
	c.RequestID = rand.Text()
	c.FollowUp = true
	c.ParentRunID = r.ID
	c.ParentWorkerID = w.ID
	child := startWorkers(t, s, c)
	c.RequestID = rand.Text()
	if _, err := s.StartOrchestration(t.Context(), c); err == nil {
		t.Fatal("double follow-up")
	}
	nextJob := claimWorker(t, s, child.Workers[0].DispatchID)
	if !nextJob.Reused {
		t.Fatal("reuse not guarded")
	}
	completeTerminal(t, s, child, nextJob, "再核查")
	next := finishedWorkers(t, s, child.ID).Workers[0]
	if next.TerminalID != w.TerminalID || next.SessionMode != "reused" || !next.KeepOpen {
		t.Fatal(next)
	}
	if err := s.SetWorkerDisposition(child.ID, next.ID, "auto"); err != nil {
		t.Fatal(err)
	}
	backend.ReleaseFinishedWorkers(s, time.Now().Add(10*time.Minute))
	next = finishedWorkers(t, s, child.ID).Workers[0]
	if next.ResourceState != "released" || next.ClosedAt == 0 || next.Output != "再核查" {
		t.Fatal(next)
	}
}
func TestOrchestrationTerminalIdleAfterQuestion(t *testing.T) {
	s, c, _ := orchestrationFixture(t, "handoff", "核对说明文档")
	c.Tasks[0].Surface = "terminal"
	r := startWorkers(t, s, c)
	w := r.Workers[0]
	job := claimWorker(t, s, w.DispatchID)
	question := `{"orchestration":"ask","question":"依据哪个版本？"}`
	if err := s.AdvanceAutomationTerminal(t.Context(), w.DispatchID, job.DeliveryID, "completed", question); err != nil {
		t.Fatal(err)
	}
	r = checkWorkers(t, s, r.ID, func(r backend.OrchestrationRun) bool { return r.Workers[0].Status == "waiting" })
	if err := s.AnswerWorker(r.ID, w.ID, r.Workers[0].Exchanges[0].ID, "reply", "当前版本"); err != nil {
		t.Fatal(err)
	}
	next := claimWorker(t, s, w.DispatchID)
	if !next.Reused || job.DeliveryID == next.DeliveryID || s.AdvanceAutomationTerminal(t.Context(), w.DispatchID, job.DeliveryID, "idle", "late") == nil {
		t.Fatal("accepted stale handoff")
	}
	if !strings.Contains(next.Prompt, w.TaskID+" "+w.DispatchID) || !strings.Contains(next.Prompt, "当前版本") {
		t.Fatal(next)
	}
	// The new turn returned prose. Its scrollback still contains the old question.
	if err := s.AdvanceAutomationTerminal(t.Context(), w.DispatchID, next.DeliveryID, "idle", question+"\n已经检查过。\nReady>"); err != nil {
		t.Fatal(err)
	}
	r = finishedWorkers(t, s, r.ID)
	if w = r.Workers[0]; w.Status != "unconfirmed" || len(w.Exchanges) != 1 || !strings.Contains(r.Dispatches[0].TerminalOutput, "已经检查过") {
		t.Fatal(w)
	}
	if err := s.SetWorkerDisposition(r.ID, w.ID, "close"); err != nil {
		t.Fatal(err)
	}
}

func TestOrchestrationTerminalUnconfirmedAndAdopt(t *testing.T) {
	s, c, _ := orchestrationFixture(t, "handoff", "核查")
	c.Tasks[0].Surface = "terminal"
	for _, action := range []string{"completed", "disconnected", "active"} {
		c.RequestID = rand.Text()
		r := startWorkers(t, s, c)
		job := claimWorker(t, s, r.Workers[0].DispatchID)
		if action != "active" {
			if err := s.AdvanceAutomationTerminal(t.Context(), job.RunID, job.DeliveryID, action, job.Prompt); err != nil {
				t.Fatal(err)
			}
			r = finishedWorkers(t, s, r.ID)
			if r.Workers[0].Status != "unconfirmed" {
				t.Fatal("accepted prompt echo", r)
			}
			if action == "disconnected" {
				backend.ReleaseFinishedWorkers(s, time.Now().Add(time.Hour))
				r = finishedWorkers(t, s, r.ID)
				if r.Workers[0].ResourceState != "release_unknown" || !r.Workers[0].Owned || r.Workers[0].ClosedAt != 0 {
					t.Fatal(r)
				}
				if err := s.SetWorkerDisposition(r.ID, r.Workers[0].ID, "close"); err == nil {
					t.Fatal("closed unknown process")
				}
			}
		}
		term, err := s.AdoptOrchestrationTerminal(t.Context(), r.ID, r.Workers[0].ID)
		if err != nil {
			t.Fatal(err)
		}
		r = finishedWorkers(t, s, r.ID)
		w := r.Workers[0]
		if !w.TakenOver || w.Owned || w.ReleaseAt != 0 {
			t.Fatal(w)
		}
		backend.ReleaseFinishedWorkers(s, time.Now().Add(time.Hour))
		if err = s.TerminalWrite(t.Context(), term.ID, "still-open\r"); err != nil {
			t.Fatal(err)
		}
		if err = s.TerminalClose(t.Context(), term.ID); err != nil {
			t.Fatal(err)
		}
	}
}
func TestOrchestrationCLIQueuedTerminalTransfer(t *testing.T) {
	s, cli, _ := cliFixture(t)
	first := cli("worker-start", "agent", "pi", "spec", "核查")
	id := cliValue(t, first, "runId")
	d := cliValue(t, first, "dispatchId")
	job := claimWorker(t, s, d)
	r, err := s.ReadOrchestration(id)
	if err != nil {
		t.Fatal(err)
	}
	completeTerminal(t, s, r, job, "初次完成")
	old := checkWorkers(t, s, id, func(r backend.OrchestrationRun) bool { return r.Workers[0].Status == "completed" }).Workers[0]
	writer := cli("worker-start", "agent", "pi", "surface", "chat", "spec", "需要决定", "allow-edits", "true")
	checkWorkers(t, s, id, func(r backend.OrchestrationRun) bool { return len(r.Workers) > 1 && r.Workers[1].Status == "waiting" })
	defer cli("worker-stop", "dispatch", cliValue(t, writer, "dispatchId"))
	next := cli("worker-start", "spec", "复用旧终端", "terminal", old.TerminalID)
	nextID := cliValue(t, next, "dispatchId")
	if out := cli("worker-stop", "dispatch", nextID); out["terminalState"] != "retained" || out["processAction"] != "none" {
		t.Fatal(out)
	}
	if out := cli("worker-release", "dispatch", d); out["error"] == nil {
		t.Fatal("原派发不能关闭新所有者的终端", out)
	}
	if out := cli("worker-release", "dispatch", nextID); out["terminalState"] != "released" || out["processAction"] != "released" {
		t.Fatal("排队取消后终端无法释放", out)
	}
}

func TestOrchestrationCLIStopAndAbandon(t *testing.T) {
	s, cli, _ := cliFixture(t)
	for _, command := range []string{"worker-stop", "worker-abandon"} {
		out := cli("worker-start", "agent", "pi", "spec", "检查")
		d := cliValue(t, out, "dispatchId")
		run := cliValue(t, out, "runId")
		claimWorker(t, s, d)
		receipt := cli(command, "dispatch", d, "requestId", command)
		again := cli(command, "dispatch", d, "requestId", command)
		if again["stopReason"] != receipt["stopReason"] || receipt["status"] != "failed" {
			t.Fatal(receipt, again)
		}
		r, _ := s.ReadOrchestration(run)
		w := r.Workers[len(r.Workers)-1]
		if command == "worker-stop" {
			if receipt["processAction"] != "stopped" || w.ResourceState != "released" || w.ClosedAt == 0 {
				t.Fatal(receipt, w)
			}
		} else {
			if receipt["processAction"] != "none" || !w.KeepOpen || w.StopReason != "abandoned" {
				t.Fatal(receipt, w)
			}
			if cli("worker-release", "dispatch", d)["error"] == nil {
				t.Fatal("terminated abandoned worker")
			}
			term, err := s.AdoptOrchestrationTerminal(t.Context(), r.ID, w.ID)
			if err != nil {
				t.Fatal(err)
			}
			if err = s.TerminalClose(t.Context(), term.ID); err != nil {
				t.Fatal(err)
			}
		}
	}
}
func TestOrchestrationCLIAttachMailAndAnswer(t *testing.T) {
	s, cli, path := cliFixture(t)
	bin := os.Getenv("TEST_AUTOMATION")
	modifyWorkerFixture(t, bin, "printf '\\033[?2004hReady> '", `printf '%s' "$WORK_ORCHESTRATION_TERMINAL" > "$TEST_AUTOMATION/terminal-id"; printf '\033[?2004hReady> '`)
	term, err := s.TerminalStart(t.Context(), backend.TerminalStartRequest{WorkspacePath: path, Agent: "pi", Model: "demo/model"})
	if err != nil {
		t.Fatal(err)
	}
	defer s.TerminalClose(t.Context(), term.ID)
	var terminal []byte
	for deadline := time.Now().Add(2 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		terminal, _ = os.ReadFile(filepath.Join(bin, "terminal-id"))
		if len(terminal) > 0 {
			break
		}
	}
	if len(terminal) == 0 {
		t.Fatal("missing terminal identity")
	}
	invoke := func(name string, args map[string]string) map[string]any {
		ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
		defer cancel()
		resp, err := orchestration.Call(ctx, os.Getenv("WORK_ORCHESTRATION_PROFILE"), orchestration.Command{Name: name, ID: rand.Text(), Args: args, Cwd: path, Terminal: string(terminal)})
		var out map[string]any
		if err != nil || !resp.OK || json.Unmarshal(resp.Result, &out) != nil {
			return map[string]any{"error": fmt.Sprint(resp.Error, err)}
		}
		return out
	}
	if out := invoke("run-current", nil); out["error"] != nil {
		t.Fatal(out)
	}
	for _, v := range []string{"第一封", "第二封"} {
		if out := cli("send", "to", term.ID, "subject", v, "body", "普通终端私信"); out["queued"] != true {
			t.Fatal(out)
		}
	}
	if out := cli("check", "terminal", term.ID); out["error"] == nil {
		t.Fatal("external consumer", out)
	}
	if out := cli("check", "terminal", term.ID, "peek", "true"); len(out["messages"].([]any)) != 2 || out["deliveryId"] != nil {
		t.Fatal(out)
	}
	if out := cli("inbox"); len(out["messages"].([]any)) != 2 {
		t.Fatal("全局收件箱未包含本机终端", out)
	}
	if rows, err := s.ListOrchestrations(); err != nil || len(rows) != 0 {
		t.Fatal("unexpected implicit run", rows, err)
	}
	for i, v := range []string{"第一封", "第二封"} {
		args := map[string]string{"limit": "1", "format": "true"}
		if i == 1 {
			args["terminal"] = term.ID
		}
		if out := invoke("check", args); out["empty"] != false || !strings.Contains(cliValue(t, out, "formatted"), v) || out["deliveryId"] == nil {
			t.Fatal(out)
		}
	}
	if out := invoke("check", nil); out["empty"] != true {
		t.Fatal(out)
	}
	if out := invoke("inbox", map[string]string{"terminal": term.ID}); len(out["messages"].([]any)) != 2 {
		t.Fatal(out)
	}
	run := cliValue(t, cli("run-create", "objective", "验证"), "runId")
	if out := invoke("task-create", map[string]string{"run": run, "spec": "越权写入"}); out["error"] == nil {
		t.Fatal(out)
	}
	if out := invoke("reset", map[string]string{"all": "true"}); out["error"] == nil {
		t.Fatal(out)
	}
	task := cliValue(t, cli("task-create", "spec", "检查正文"), "taskId")
	dry := cli("dispatch", "task", task, "to", term.ID, "dry-run", "true")
	if dry["error"] != nil || len(cli("worker-list")["workers"].([]any)) != 0 {
		t.Fatal(dry)
	}
	started := cli("dispatch", "task", task, "to", term.ID, "return-preamble", "true")
	d := cliValue(t, started, "dispatchId")
	if !strings.Contains(cliValue(t, started, "preamble"), d) {
		t.Fatal(started)
	}
	checkWorkers(t, s, run, func(r backend.OrchestrationRun) bool { return r.Workers[0].SessionMode == "attached" })
	if loc, err := s.ResolveOrchestrationTask(task); err != nil || loc.RunID != run || loc.TerminalID != term.ID {
		t.Fatal(loc, err)
	}
	if s.ClaimAutomationTerminal(t.Context()).RunID != "" {
		t.Fatal("unexpected injection")
	}
	if out := invoke("task-update", map[string]string{"id": task, "note": "已收到"}); out["note"] != "已收到" {
		t.Fatal(out)
	}
	if out := invoke("run-create", map[string]string{"objective": "越权"}); out["error"] == nil {
		t.Fatal(out)
	}
	if cli("send", "to", "@pi", "subject", "信息一", "body", "内容")["error"] != nil {
		t.Fatal("no group")
	}
	if out := invoke("check", map[string]string{}); out["empty"] != false {
		t.Fatal(out)
	}
	ask := invoke("ask", map[string]string{"question": "哪一个？", "options": "a,b"})
	mid := cliValue(t, ask, "id")
	if out := invoke("ask", map[string]string{"resume": mid, "timeout-ms": "30"}); out["error"] == nil {
		t.Fatal("no timeout")
	}
	if out := cli("reply", "id", mid, "body", "a"); out["answer"] != "a" {
		t.Fatal(out)
	}
	if out := invoke("ask", map[string]string{"resume": mid, "timeout-ms": "1000"}); out["answer"] != "a" {
		t.Fatal(out)
	}
	if out := invoke("send", map[string]string{"subject": "结束", "type": "worker_done", "task-id": task, "dispatch-id": d, "outcome": "succeeded", "body": "已核对"}); out["outcome"] != "succeeded" {
		t.Fatal(out)
	}
	checkWorkers(t, s, run, func(r backend.OrchestrationRun) bool { return r.Workers[0].Status == "completed" })
	out := cli("worker-start", "terminal", term.ID, "spec", "接管第二次")
	d2 := cliValue(t, out, "dispatchId")
	claimWorker(t, s, d2)
	if out = cli("worker-stop", "dispatch", d2); out["processAction"] != "none" {
		t.Fatal(out)
	}
	if err = s.TerminalWrite(t.Context(), term.ID, "open\r"); err != nil {
		t.Fatal(err)
	}
}

func TestOrchestrationTerminalArchive(t *testing.T) {
	s, cli, _ := cliFixture(t)
	started := cli("worker-start", "agent", "pi", "spec", "核查历史输出")
	id, d := cliValue(t, started, "runId"), cliValue(t, started, "dispatchId")
	job := claimWorker(t, s, d)
	r, _ := s.ReadOrchestration(id)
	completeTerminal(t, s, r, job, "仍可读取")
	checkWorkers(t, s, id, func(r backend.OrchestrationRun) bool { return r.Workers[0].CompletedAt > 0 })
	first := cli("worker-read", "dispatch", d, "limit", "5")
	cursor := cliValue(t, first, "nextCursor")
	if first["source"] != "terminal" || first["hasMore"] != true {
		t.Fatal(first)
	}
	if res := cli("worker-release", "dispatch", d); res["terminalState"] != "released" {
		t.Fatal(res)
	}
	last := cli("worker-read", "dispatch", d, "cursor", cursor)
	if last["source"] != "terminal" || !strings.Contains(cliValue(t, last, "text"), "仍可读取") {
		t.Fatal(last)
	}
	if res := cli("worker-read", "dispatch", d, "source", "transcript", "cursor", cursor); res["error"] == nil {
		t.Fatal(res)
	}
	if res := cli("worker-read", "dispatch", d, "source", "transcript"); res["text"] != "仍可读取" {
		t.Fatal(res)
	}
}
