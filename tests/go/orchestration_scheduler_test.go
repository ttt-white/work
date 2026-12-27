package backend_test

import (
	"crypto/rand"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"ttjl/work/internal/backend"
	"ttjl/work/internal/orchestration"
	orchstore "ttjl/work/internal/orchestration/store"
)

func modifyWorkerFixture(t *testing.T, bin, before, after string) {
	t.Helper()
	file := filepath.Join(bin, "pi")
	data, err := os.ReadFile(file)
	if err != nil || !strings.Contains(string(data), before) {
		t.Fatalf("fixture missing %s: %v", before, err)
	}
	writePickerFixture(t, file, strings.Replace(string(data), before, after, 1))
}

func TestOrchestrationStrictCompletionAndRetry(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "graph", "模拟业务失败", "核对", "独立")
	c.Tasks[1].DependsOn = []int{0}
	for _, test := range []struct{ prompt, state string }{{"仅正文", "unconfirmed"}, {"照抄示例", "unconfirmed"}, {"迟到回执", "unconfirmed"}, {"模拟业务失败", "failed"}} {
		c.RequestID = rand.Text()
		c.Tasks[0].Prompt = test.prompt
		r := finishedWorkers(t, s, startWorkers(t, s, c).ID)
		if r.Status != "failed" || r.Workers[0].Status != test.state || r.Workers[1].Status != "skipped" || r.Workers[2].Status != "completed" || r.Workers[0].Failures != 0 {
			t.Fatal(r)
		}
		if r.Workers[1].StartedAt != 0 || len(r.Dispatches) != 2 {
			t.Fatal(r)
		}
		if test.state != "failed" {
			continue
		}
		task := r.Tasks[0]
		first := r.Workers[0]
		modifyWorkerFixture(t, bin, "report failed '不能完成'", "report succeeded '恢复成功'")
		if _, err := s.RetryOrchestrationTask(t.Context(), r.ID, task.ID, first.DispatchID, false); err != nil {
			t.Fatal(err)
		}
		r = finishedWorkers(t, s, r.ID)
		if r.Tasks[0].ID != task.ID || r.Workers[0].DispatchID == first.DispatchID || r.Workers[0].Attempt != 2 || r.Workers[2].Attempt != 1 || r.Workers[1].Status != "completed" || r.Status != "completed" || len(r.Dispatches) != 4 || r.Dispatches[0].Status != "failed" || r.Dispatches[0].Result != "不能完成" {
			t.Fatal(r)
		}
		if _, err := s.RetryOrchestrationTask(t.Context(), r.ID, task.ID, first.DispatchID, true); err == nil {
			t.Fatal("accepted stale retry")
		}
	}
}
func TestOrchestrationConcurrencyAndOrdering(t *testing.T) {
	s, c, _ := orchestrationFixture(t, "parallel", "需要决定", "需要决定", "独立", "独立二")
	c.Concurrency = 2
	r := startWorkers(t, s, c)
	r = checkWorkers(t, s, r.ID, func(r backend.OrchestrationRun) bool {
		return r.Workers[0].Status == "waiting" && r.Workers[1].Status == "waiting"
	})
	if len(r.Dispatches) != 2 || r.Workers[2].StartedAt != 0 {
		t.Fatal(r)
	}
	w := r.Workers[1]
	if err := s.AnswerWorker(r.ID, w.ID, w.Exchanges[0].ID, "reply", "只读核对"); err != nil {
		t.Fatal(err)
	}
	r = checkWorkers(t, s, r.ID, func(r backend.OrchestrationRun) bool { return r.Workers[3].CompletedAt != 0 })
	if r.Workers[2].StartedAt < r.Workers[1].CompletedAt || r.Workers[3].StartedAt < r.Workers[2].CompletedAt {
		t.Fatal(r)
	}
	if err := s.CancelOrchestration(r.ID, ""); err != nil {
		t.Fatal(err)
	}
	finishedWorkers(t, s, r.ID)
	c.Mode = "graph"
	c.RequestID = rand.Text()
	c.Tasks = c.Tasks[:3]
	c.Tasks[0].DependsOn = []int{1}
	c.Tasks[1].DependsOn = []int{2}
	c.Tasks[2].DependsOn = []int{0}
	if _, err := s.StartOrchestration(t.Context(), c); err == nil {
		t.Fatal("accepted cycle")
	}
	c.Tasks[2].DependsOn = nil
	c.Tasks[0].AllowEdits = true
	c.Tasks[0].Prompt = "执行"
	c.Tasks[1].Prompt = "分析"
	r = finishedWorkers(t, s, startWorkers(t, s, c).ID)
	if r.Status != "completed" || r.Workers[0].StartedAt < r.Workers[1].CompletedAt {
		t.Fatal(r)
	}
}
func TestOrchestrationLaunchBreaker(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "handoff", "核对")
	file := filepath.Join(bin, "pi")
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	writePickerFixture(t, file, "#!/no-such-interpreter-for-work-test\n")
	r := finishedWorkers(t, s, startWorkers(t, s, c).ID)
	retry := func(reset bool) error {
		_, err := s.RetryOrchestrationTask(t.Context(), r.ID, r.Tasks[0].ID, r.Workers[0].DispatchID, reset)
		return err
	}
	for round := 1; round <= 3; round++ {
		if r.Workers[0].Failures != round || r.Workers[0].StopReason != "launch_failed" {
			t.Fatal(r)
		}
		if round != 3 {
			if err := retry(false); err != nil {
				t.Fatal(err)
			}
			r = finishedWorkers(t, s, r.ID)
		}
	}
	if r.Workers[0].Status != "paused" || retry(false) == nil {
		t.Fatal("breaker ignored")
	}
	writePickerFixture(t, file, string(data))
	if err := retry(true); err != nil {
		t.Fatal(err)
	}
	r = finishedWorkers(t, s, r.ID)
	if r.Status != "completed" || r.Workers[0].Failures != 0 || len(r.Dispatches) != 4 {
		t.Fatal(r)
	}
}
func TestOrchestrationCoordinatorReplansAndAsks(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "sequence", "分析", "原始待办")
	c.Autonomous = true
	modifyWorkerFixture(t, bin, " *只做规划*)", ` *当前正在执行中途检查*原始待办*)
 target=$(printf '%s' "$line" | grep -oE 'task_[a-zA-Z0-9]+' | tail -1)
 response=$(printf '{"changes":[{"taskId":"%s","task":{"agent":"pi","prompt":"修订后的待办","dependsOn":[0]}}],"tasks":[{"agent":"pi","prompt":"独立核查","dependsOn":[0]},{"agent":"pi","prompt":"申请扩大范围","allowEdits":true,"dependsOn":[0]}]}' "$target");;
 *当前正在执行中途检查*) response='{}';;
 *请用中文对照原目标*) response='{"summary":"验证完成"}';;
 *只做规划*)`)
	r := checkWorkers(t, s, startWorkers(t, s, c).ID, func(r backend.OrchestrationRun) bool {
		return len(r.Workers) == 4 && r.Workers[2].CompletedAt != 0 && r.Workers[1].CompletedAt != 0
	})
	if r.Config.Tasks[1].Prompt != "修订后的待办" || len(r.Gates) != 1 || r.Gates[0].Kind != "scope" || r.Workers[3].StartedAt != 0 || r.Gates[0].Proposal.ProjectPath != c.ProjectPath {
		t.Fatal(r)
	}
	if err := s.ResolveOrchestrationGate(t.Context(), r.ID, r.Gates[0].ID, "allow"); err != nil {
		t.Fatal(err)
	}
	if err := s.ResolveOrchestrationGate(t.Context(), r.ID, r.Gates[0].ID, "deny"); err == nil {
		t.Fatal("overwrote decision")
	}
	r = finishedWorkers(t, s, r.ID)
	if r.Status != "completed" || r.Summary != "验证完成" || r.Workers[3].Status != "completed" || len(r.Grants) != 2 {
		t.Fatal(r)
	}
}
func TestOrchestrationCoordinatorDeniedReassignment(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "sequence", "分析", "只读原案")
	c.Autonomous = true
	modifyWorkerFixture(t, bin, " *只做规划*)", ` *当前正在执行中途检查*只读原案*)
 target=$(printf '%s' "$line" | grep -oE 'task_[a-zA-Z0-9]+' | tail -1)
 response=$(printf '{"changes":[{"taskId":"%s","task":{"agent":"pi","prompt":"请求编辑","allowEdits":true,"dependsOn":[0]}}]}' "$target");;
 *只做规划*)`)
	r := checkWorkers(t, s, startWorkers(t, s, c).ID, func(r backend.OrchestrationRun) bool { return len(r.Gates) > 0 })
	if err := s.ResolveOrchestrationGate(t.Context(), r.ID, r.Gates[0].ID, "deny"); err != nil {
		t.Fatal(err)
	}
	r = finishedWorkers(t, s, r.ID)
	args, _ := os.ReadFile(filepath.Join(bin, "args"))
	if r.Status != "completed" || r.Config.Tasks[1].Prompt != "只读原案" || strings.Contains(string(args), "edit,write") {
		t.Fatal(r, string(args))
	}
}
func TestOrchestrationCoordinatorAnswersQuestion(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "handoff", "需要决定")
	c.Autonomous = true
	modifyWorkerFixture(t, bin, " *只做规划*)", ` *当前正在执行中途检查*使用哪个字段*)
 mid=$(printf '%s' "$line" | grep -oE 'msg_[a-zA-Z0-9]+' | head -1)
 response=$(printf '{"replies":[{"id":"%s","answer":"按已确认的目标使用昵称"}]}' "$mid");;
 *只做规划*)`)
	r := finishedWorkers(t, s, startWorkers(t, s, c).ID)
	if r.Status != "completed" || len(r.Workers[0].Exchanges) != 1 || r.Workers[0].Exchanges[0].By != "coordinator" {
		t.Fatal(r)
	}
}
func TestOrchestrationImportAndConflict(t *testing.T) {
	s, c, _ := orchestrationFixture(t, "handoff", "核对")
	root := filepath.Join(filepath.Dir(s.Projects.File), "orchestration")
	dir := filepath.Join(root, "runs")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	legacy := backend.OrchestrationRun{ID: rand.Text(), CreatedAt: time.Now().UnixMilli(), Depth: 1, Status: "completed", CompletedAt: 1, Config: c, Workers: []backend.OrchestrationWorker{{ID: rand.Text(), Status: "completed", CompletedAt: 1}}}
	legacy.Config.Tasks[0].Agent = "cursor"
	data, _ := json.Marshal(legacy)
	if err := os.WriteFile(filepath.Join(dir, legacy.ID+".json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, rand.Text()+".json"), []byte("{broken"), 0600); err != nil {
		t.Fatal(err)
	}
	r, err := s.ReadOrchestration(legacy.ID)
	if err != nil || !r.Legacy {
		t.Fatal(r, err)
	}
	setup, err := s.ReadOrchestrationSetup(t.Context())
	if err != nil || len(setup.Warnings) != 1 {
		t.Fatal(setup, err)
	}
	if err = os.MkdirAll(filepath.Dir(setup.SkillPath), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(setup.SkillPath, []byte("other"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = s.InstallOrchestrationSkill(t.Context()); err == nil {
		t.Fatal("overwrote conflict")
	}
	if err = s.DeleteOrchestration(r.ID); err != nil {
		t.Fatal(err)
	}
	backend.StopAutomations(s)
	other := &backend.AppService{Projects: s.Projects, Models: s.Models}
	defer backend.StopAutomations(other)
	if rows, err := other.ListOrchestrations(); err != nil || len(rows) != 0 {
		t.Fatal(rows, err)
	}
	if _, err = os.Stat(filepath.Join(dir, r.ID+".json")); err != nil {
		t.Fatal(err)
	}
}

func TestOrchestrationNestedCancelAndGates(t *testing.T) {
	s, c, _ := orchestrationFixture(t, "handoff", "需要决定")
	r := startWorkers(t, s, c)
	wait := func(id string) backend.OrchestrationRun {
		return checkWorkers(t, s, id, func(r backend.OrchestrationRun) bool { return r.Workers[0].Status == "waiting" })
	}
	parent := wait(r.ID)
	children := []backend.OrchestrationRun{parent}
	for depth := 2; depth <= 4; depth++ {
		c.RequestID = rand.Text()
		c.ParentRunID = parent.ID
		c.ParentWorkerID = parent.Workers[0].ID
		parent = wait(startWorkers(t, s, c).ID)
		if parent.Depth != depth {
			t.Fatal(parent.Depth)
		}
		children = append(children, parent)
	}
	c.RequestID = rand.Text()
	c.ParentRunID = parent.ID
	c.ParentWorkerID = parent.Workers[0].ID
	if _, err := s.StartOrchestration(t.Context(), c); err == nil {
		t.Fatal("depth 5")
	}
	if err := s.CancelOrchestration(r.ID, r.Workers[0].ID); err != nil {
		t.Fatal(err)
	}
	for _, child := range children {
		r := finishedWorkers(t, s, child.ID)
		w := r.Workers[0]
		if w.Status != "cancelled" || s.AnswerWorker(r.ID, w.ID, w.Exchanges[0].ID, "reply", "过期") == nil {
			t.Fatal(r)
		}
	}
}

func TestOrchestrationNestedReaderAndReport(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "handoff", "需要决定")
	c.Tasks[0].AllowEdits = true
	wait := func(id string) backend.OrchestrationRun {
		return checkWorkers(t, s, id, func(r backend.OrchestrationRun) bool { return r.Workers[0].Status == "waiting" })
	}
	parent := wait(startWorkers(t, s, c).ID)
	pw := parent.Workers[0]
	c.ParentRunID, c.ParentWorkerID = parent.ID, pw.ID
	c.RequestID = rand.Text()
	if _, err := s.StartOrchestration(t.Context(), c); err == nil || !strings.Contains(err.Error(), "独立工作树") {
		t.Fatal("同一目录的写助手不能等待父任务", err)
	}
	c.Tasks = []backend.WorkerTask{{Agent: "pi", Prompt: "只读检查，需要决定"}}
	child := wait(startWorkers(t, s, c).ID)
	reply := func(r backend.OrchestrationRun, body string) error {
		w := r.Workers[0]
		return s.AnswerWorker(r.ID, w.ID, w.Exchanges[0].ID, "reply", body)
	}
	if err := reply(parent, "提前写入"); err == nil || !strings.Contains(err.Error(), "助手") {
		t.Fatal("父任务在助手读取期间提前恢复", err)
	}
	if err := reply(child, "只读确认"); err != nil {
		t.Fatal(err)
	}
	done := finishedWorkers(t, s, child.ID)
	current, err := s.ReadOrchestration(parent.ID)
	if err != nil || current.Workers[0].Status != "waiting" || current.Workers[0].Exchanges[0].AnsweredAt != 0 {
		t.Fatal(current, err)
	}
	last := current.Messages[len(current.Messages)-1]
	if last.To != "dispatch:"+pw.DispatchID || last.From != "run:"+child.ID || last.ReadAt != 0 || !strings.Contains(last.Body, done.Workers[0].Output) {
		t.Fatal(last)
	}
	if err := reply(parent, "恢复写入"); err != nil {
		t.Fatal(err)
	}
	finished := finishedWorkers(t, s, parent.ID)
	data, err := os.ReadFile(filepath.Join(bin, "prompts"))
	if err != nil || finished.Status != "completed" || !strings.Contains(string(data), "助手已结束") || strings.Contains(string(data), "提前写入") {
		t.Fatal(finished, err)
	}
}

func TestOrchestrationWorktreeSetupRetry(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "graph", "模拟业务失败")
	root := c.ProjectPath
	setup := func(script string) string {
		t.Helper()
		explorerFixture(t, root, "orca.yaml", "scripts:\n  setup: |\n    "+script+"\n")
		for _, args := range [][]string{{"add", "orca.yaml"}, {"-c", "user.name=fixture", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "setup"}} {
			if _, err := backend.Git(t.Context(), root, args...); err != nil {
				t.Fatal(err)
			}
		}
		result, err := s.PreviewAutomationSetup(t.Context(), root, "refs/heads/main")
		if err != nil || result.Hash == "" {
			t.Fatal(result, err)
		}
		return result.Hash
	}
	spec := &c.Tasks[0]
	spec.NewWorktree = true
	spec.ChildWorktree = true
	spec.BaseBranch = "refs/heads/main"
	spec.SetupHash = setup("echo once >> marker; test $(wc -l < marker) -gt 1")
	r := finishedWorkers(t, s, startWorkers(t, s, c).ID)
	w := r.Workers[0]
	if w.Setup == nil || w.Setup.Error == "" || w.WorktreeID == "" || w.WorktreeParent == "" {
		t.Fatal(w)
	}
	if _, err := os.Stat(filepath.Join(bin, "prompts")); !os.IsNotExist(err) {
		t.Fatal("ran provider before setup")
	}
	retry := func() {
		t.Helper()
		if _, err := s.RetryOrchestrationTask(t.Context(), r.ID, r.Tasks[0].ID, r.Workers[0].DispatchID, false); err != nil {
			t.Fatal(err)
		}
		r = finishedWorkers(t, s, r.ID)
	}
	retry()
	if item := r.Workers[0]; item.WorktreeID != w.WorktreeID || item.Outcome != "failed" || item.Setup == nil || item.Setup.Error != "" {
		t.Fatal(item)
	}
	modifyWorkerFixture(t, bin, "report failed '不能完成'", "report succeeded '恢复成功'")
	retry()
	text, err := os.ReadFile(filepath.Join(w.WorkspacePath, "marker"))
	if err != nil || string(text) != "once\nonce\n" || r.Status != "completed" || r.Workers[0].WorktreeID != w.WorktreeID {
		t.Fatal(r, string(text), err)
	}
	setup("echo changed > marker")
	c.RequestID = rand.Text()
	if _, err := s.StartOrchestration(t.Context(), c); err == nil {
		t.Fatal("ran modified setup")
	}
}

func TestOrchestrationRetryRevalidatesTarget(t *testing.T) {
	s, c, _ := orchestrationFixture(t, "handoff", "模拟业务失败")
	r := finishedWorkers(t, s, startWorkers(t, s, c).ID)
	retry := func() error {
		_, err := s.RetryOrchestrationTask(t.Context(), r.ID, r.Tasks[0].ID, r.Workers[0].DispatchID, true)
		return err
	}
	if _, err := backend.Git(t.Context(), c.ProjectPath, "switch", "-c", "other"); err != nil {
		t.Fatal(err)
	}
	if retry() == nil {
		t.Fatal("retried on different branch")
	}
	if _, err := backend.Git(t.Context(), c.ProjectPath, "switch", "main"); err != nil {
		t.Fatal(err)
	}
	old := filepath.Join(t.TempDir(), "original")
	if err := os.Rename(c.ProjectPath, old); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(c.ProjectPath, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(old, ".git"), filepath.Join(c.ProjectPath, ".git")); err != nil {
		t.Fatal(err)
	}
	if retry() == nil {
		t.Fatal("retried on replaced checkout")
	}
}

func TestOrchestrationRestartAcceptedReport(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "handoff", "核查提交")
	r := finishedWorkers(t, s, startWorkers(t, s, c).ID)
	backend.StopAutomations(s)
	r.CompletedAt = 0
	r.Status = "running"
	w, d, task := &r.Workers[0], &r.Dispatches[0], &r.Tasks[0]
	w.CompletedAt, w.Status, w.Output, w.StopReason, w.Outcome = 0, "running", "", "", ""
	d.CompletedAt, d.Status, d.Result, d.StopReason = 0, "active", "", ""
	task.Status, task.Result = "dispatched", ""
	data, _ := json.Marshal(r)
	store, err := orchstore.Open(filepath.Join(filepath.Dir(s.Projects.File), "orchestration"))
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Commit(orchestration.Change{Records: []orchestration.Record{{ID: r.ID, Request: c.RequestID, Snapshot: data, Kind: "send"}, {ID: "bad_row", Request: "corrupt", Snapshot: []byte(`{"id":"bad_row"}`), Kind: "invalid"}}}); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	restored := &backend.AppService{Projects: s.Projects, Models: s.Models}
	defer backend.StopAutomations(restored)
	result := finishedWorkers(t, restored, r.ID)
	if result.Status != "completed" || result.Workers[0].Output != "已检查，状态正常" || result.Dispatches[0].Status != "succeeded" || len(result.Messages) != 1 {
		t.Fatal(result)
	}
	setup, err := restored.ReadOrchestrationSetup(t.Context())
	if err != nil || len(setup.Warnings) != 1 {
		t.Fatal(setup, err)
	}
	prompts, _ := os.ReadFile(filepath.Join(bin, "prompts"))
	if strings.Count(string(prompts), "\n") != 1 {
		t.Fatal("provider call was replayed")
	}
}
