package backend

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestOrchestrationLiveTerminalPrompt(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX terminal")
	}
	root := t.TempDir()
	s := &AppService{Projects: &ProjectStore{File: filepath.Join(root, "projects.json")}}
	t.Cleanup(func() { StopOrchestrations(s) })
	if _, err := s.ListOrchestrations(); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("/bin/sh", "-c", `stty raw -echo; printf 'Allow once?'; dd bs=1 count=1 2>/dev/null; printf 'Answered'; exec sleep 15`)
	cmd.Env = os.Environ()
	p, err := startPTY(cmd, TerminalStartRequest{Agent: "codex"}, root, 120, 34, -1, "test-terminal", nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	await := func(text string) int64 {
		t.Helper()
		deadline := time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			p.Mu.Lock()
			data, offset := string(p.ScrollbackLocked()), p.outputOffset
			p.Mu.Unlock()
			if strings.Contains(data, text) {
				return int64(offset)
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal("终端没有显示", text)
		return -1
	}
	const dispatch = "dispatch_one"
	r := &OrchestrationRun{ID: "run_one", Depth: 1, CreatedAt: time.Now().UnixMilli(), Status: "running", Config: OrchestrationRequest{RequestID: "test", Tasks: []WorkerTask{{Agent: "codex", Surface: "terminal", NativeApproval: true}}}, Workers: []OrchestrationWorker{{ID: "w", TaskID: "t", TerminalID: p.ID, DispatchID: dispatch, Owned: true, Status: "running"}}, Tasks: []OrchestrationTask{{ID: "t", DispatchID: dispatch}}}
	o := &s.orchestration
	o.runs[r.ID] = r
	live := o.execution(r.ID)
	live.workers[0] = &workerAttempt{id: dispatch}
	o.terminals[p.ID] = &automationTerminal{session: p, claimed: true, submitted: true, job: AutomationTerminalJob{RunID: dispatch, DeliveryID: "handoff", Interactive: true}, result: make(chan terminalCompletion, 1), interaction: terminalInteraction{observed: true}}
	offset := await("Allow once?")
	if _, err := s.ObserveOrchestrationTerminal(ctx, dispatch, "old-handoff", offset, true); err == nil || r.Workers[0].Status != "running" {
		t.Fatal("迟到的派发回调改变了当前状态")
	}
	if err := StreamAutomationTerminal(s, ctx, dispatch, "handoff", func(string) error { t.Fatal("重复订阅"); return nil }); err == nil {
		t.Fatal("允许重复订阅")
	}

	if _, err := s.ObserveOrchestrationTerminal(ctx, dispatch, "handoff", offset-1, true); err == nil {
		t.Fatal("使用了过期终端画面")
	}
	prompt, err := s.ObserveOrchestrationTerminal(ctx, dispatch, "handoff", offset, true)
	if err != nil || prompt == "" || r.Workers[0].Status != "interacting" || r.summary().Waiting != 1 {
		t.Fatal(r, err)
	}
	if s.AdvanceAutomationTerminal(ctx, dispatch, "handoff", "completed", "") == nil {
		t.Fatal("等待操作时不应结束派发")
	}
	if s.SendOrchestrationKey(ctx, dispatch, prompt, "echo invalid") == nil || s.SendOrchestrationKey(context.WithValue(ctx, remoteWindowKey{}, -2), dispatch, prompt, "Enter") == nil {
		t.Fatal("接受了任意按键或其他窗口")
	}
	p.appendAndBroadcast([]byte("\r\nRedrawn"))
	if s.SendOrchestrationKey(ctx, dispatch, prompt, "Enter") == nil {
		t.Fatal("响应了旧画面")
	}
	id, err := s.ObserveOrchestrationTerminal(ctx, dispatch, "handoff", await("Redrawn"), true)
	if err != nil || id == prompt {
		t.Fatal(id, err)
	}
	if err := s.SendOrchestrationKey(ctx, dispatch, id, "2"); err != nil {
		t.Fatal(err)
	}
	if s.SendOrchestrationKey(ctx, dispatch, id, "1") == nil {
		t.Fatal("双击导致重复输入")
	}
	if _, err := s.ObserveOrchestrationTerminal(ctx, dispatch, "handoff", await("2Answered"), false); err != nil || r.Workers[0].Status != "running" {
		t.Fatal(r, err)
	}
	if s.SendOrchestrationKey(ctx, dispatch, id, "Enter") == nil {
		t.Fatal("弹窗消失后仍可操作")
	}
}

func TestOrchestrationTerminalPermissionFlags(t *testing.T) {
	for _, tc := range []struct {
		agent     string
		edit, ask bool
		args      []string
	}{
		{"codex", false, true, []string{"--sandbox", "read-only", "--ask-for-approval", "on-request"}},
		{"codex", true, false, []string{"--sandbox", "workspace-write", "--ask-for-approval", "never"}},
		{"claude", false, true, []string{"--permission-mode", "default", "--strict-mcp-config"}},
		{"pi", false, false, []string{"--no-extensions", "--no-mcp", "--no-approve", "--tools", "read,grep,find,ls"}},
	} {
		if got := workerTerminalArgs(tc.agent, tc.edit, tc.ask, nil); !slices.Equal(got, tc.args) {
			t.Fatal(tc.agent, got)
		}
	}
}

func TestTerminalDeliveryRequiresLiveFrameAndOwner(t *testing.T) {
	ctx := t.Context()
	s := new(AppService)
	p := &PTYSession{ID: "one", workerCapability: "origin", processExited: make(chan struct{}), outputOffset: 180}
	job := AutomationTerminalJob{RunID: "dispatch_attempt", DeliveryID: "first", Reused: true, Prompt: "only this task"}
	term := &automationTerminal{ctx: ctx, session: p, job: job, result: make(chan terminalCompletion, 1), interaction: terminalInteraction{observed: true, origin: 100}, capability: "origin"}
	o := &s.orchestration
	o.terminals = map[string]*automationTerminal{p.ID: term}
	r := &OrchestrationRun{ID: "run", Workers: []OrchestrationWorker{{TerminalID: p.ID, DispatchID: job.RunID, Status: "running", Attached: true, Inject: true}}}
	o.runs = map[string]*OrchestrationRun{r.ID: r}
	o.live = make(map[string]*orchestrationExecution)
	live := o.execution(r.ID)
	attempt := &workerAttempt{id: job.RunID, capability: "origin"}
	live.workers[0] = attempt
	check := func(action string, offset int64, expected string) {
		t.Helper()
		data, err := s.deliveryInput(ctx, term, true, job.DeliveryID, action, offset)
		if (err == nil) != (expected != "") || data != expected {
			t.Fatal(action, offset, data, err)
		}
	}
	check("paste", 79, "")
	attempt.cancelled = true
	check("paste", 80, "")
	attempt.cancelled = false
	r.Workers[0].TakenOver = true
	check("paste", 80, "")
	r.Workers[0].TakenOver = false
	p.workerCapability = "other"
	check("paste", 80, "")
	p.workerCapability = "origin"
	term.interaction.id = "approval"
	check("paste", 80, "")
	term.interaction.id = ""
	check("paste", 80, "\x1b[200~only this task\x1b[201~")
	check("submit", 80, "")
	p.outputOffset += 8
	check("submit", 80, "")
	p.userInput++
	check("submit", 88, "")
	p.userInput--
	term.job.DeliveryID = "second"
	check("submit", 88, "")
	term.job.DeliveryID = job.DeliveryID
	check("submit", 88, "\r")
	check("submit", 88, "")
}
