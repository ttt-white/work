package backend_test

import (
	"crypto/rand"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"ttjl/work/internal/backend"
)

func TestOrchestrationPlanningAssignments(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "handoff", "检查")
	modifyWorkerFixture(t, bin, " *只做规划*)", ` *只做规划*数量错误*) response='{"mode":"parallel","prompts":["一","二"],"assignments":[{}]}';;
 *只做规划*越界*) response='{"mode":"handoff","prompts":["一"],"assignments":[{"agent":"other"}]}';;
 *只做规划*分工*) response='{"mode":"graph","prompts":["开发","审查"],"dependencies":[[],[0]],"assignments":[{"agent":" Claude ","model":"m1","effort":"high","allowEdits":true},{"agent":"codex","model":"m2"}]}';;
 *只做规划*)`)
	c.Goal = "分工"
	plan, err := s.PlanOrchestration(t.Context(), c)
	if err != nil || len(plan.Assignments) != 2 || plan.Assignments[0] != (backend.OrchestrationAssignment{Agent: "claude", Model: "m1", Effort: "high"}) || plan.Assignments[1].Agent != "codex" {
		t.Fatal(plan, err)
	}
	for _, bad := range []string{"数量错误", "越界"} {
		c.Goal = bad
		if _, err = s.PlanOrchestration(t.Context(), c); err == nil {
			t.Fatal(bad)
		}
	}
	if rows, err := s.ListOrchestrations(); err != nil || len(rows) != 0 {
		t.Fatal(rows, err)
	}
}

func TestOrchestrationChatDirectiveAndContinue(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "handoff", "需要决定")
	c.SourceTab, c.Autonomous = "tab-one", true
	modifyWorkerFixture(t, bin, " *只做规划*)", ` *当前正在执行中途检查*昵称字段*)
 mid=$(printf '%s' "$line" | grep -oE 'msg_[a-zA-Z0-9]+' | head -1)
 response=$(printf '{"note":"已让工作者使用昵称","replies":[{"id":"%s","answer":"昵称字段"}]}' "$mid");;
 *当前正在执行中途检查*) response='{}';;
 *请用中文对照原目标*再核对边界*'"New\":true'*)
 target=$(printf '%s' "$line" | grep -oE 'task_[a-zA-Z0-9]+' | head -1)
 response=$(printf '{"note":"已安排复核","controls":[{"taskId":"%s","action":"continue","body":"复核边界"}]}' "$target");;
 *请用中文对照原目标*复核边界*) response='{"summary":"第二次完成"}';;
 *请用中文对照原目标*) response='{"summary":"第一次完成"}';;
 *只做规划*)`)
	r := checkWorkers(t, s, startWorkers(t, s, c).ID, func(r backend.OrchestrationRun) bool { return r.Workers[0].Status == "waiting" })
	requestID := rand.Text()
	guide := func(tab, body string, again bool) (backend.WorkerMessage, error) {
		return s.GuideOrchestration(t.Context(), r.ID, tab, requestID, body, again)
	}
	for _, bad := range []struct {
		tab, body string
		again     bool
	}{{"wrong", "昵称字段", false}, {c.SourceTab, " ", false}, {c.SourceTab, strings.Repeat("x", 32769), false}, {c.SourceTab, "昵称字段", true}} {
		if _, err := guide(bad.tab, bad.body, bad.again); err == nil {
			t.Fatal("接受了无效指令")
		}
	}
	m, err := guide(c.SourceTab, "昵称字段", false)
	if err != nil || m.Type != "directive" || m.From != "user" {
		t.Fatal(m, err)
	}
	duplicate, err := guide(c.SourceTab, "昵称字段", false)
	if err != nil || duplicate.ID != m.ID {
		t.Fatal(duplicate, err)
	}
	if _, err := guide(c.SourceTab, "手机号字段", false); err == nil {
		t.Fatal("同一请求不能有不同的内容")
	}
	r = finishedWorkers(t, s, r.ID)
	if r.Status != "completed" || r.Summary != "第一次完成" || r.Workers[0].Exchanges[0].By != "coordinator" {
		t.Fatal(r)
	}
	notes, directives := 0, 0
	for _, msg := range r.Messages {
		if msg.Type == "coordinator_note" && msg.Body == "已让工作者使用昵称" && msg.To == "tab:"+c.SourceTab {
			notes++
		}
		if msg.Type == "directive" && msg.ReadAt > 0 {
			directives++
		}
	}
	if notes != 1 || directives != 1 {
		t.Fatal(r.Messages)
	}
	requestID = rand.Text()
	if _, err := guide(c.SourceTab, "再核对边界", false); err == nil {
		t.Fatal("未选择继续时重新打开了编排")
	}
	previous := r.Workers[0]
	if _, err := guide(c.SourceTab, "再核对边界", true); err != nil {
		t.Fatal(err)
	}
	r = finishedWorkers(t, s, r.ID)
	if r.Status != "completed" || r.Summary != "第二次完成" || len(r.Workers) != 2 || len(r.Dispatches) != 2 || r.Workers[0].DispatchID != previous.DispatchID || r.Workers[0].Output != previous.Output || r.Workers[1].WorkspacePath != previous.WorkspacePath || r.Config.Tasks[1].Prompt != "复核边界" {
		t.Fatal(r)
	}
	if duplicate, err := guide(c.SourceTab, "再核对边界", true); err != nil || duplicate.ThreadID != requestID {
		t.Fatal(duplicate, err)
	}
	requestID = rand.Text()
	if _, err := backend.Git(t.Context(), c.WorkspacePath, "switch", "-c", "new-branch"); err != nil {
		t.Fatal(err)
	}
	if _, err := guide(c.SourceTab, "错分支", true); err == nil {
		t.Fatal("没有检查来源分支")
	}
}

func TestOrchestrationDirectiveDuringSummary(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "handoff", "核对")
	c.SourceTab, c.Autonomous = "source", true
	modifyWorkerFixture(t, bin, " *只做规划*)", ` *请用中文对照原目标*加入验收证据*) response='{"summary":"含验收证据"}';;
 *请用中文对照原目标*)
 while [ ! -f "$TEST_AUTOMATION/release" ]; do sleep 0.02; done
 response='{"tasks":[{"agent":"pi","prompt":"旧方案"}]}';;
 *只做规划*)`)
	r := checkWorkers(t, s, startWorkers(t, s, c).ID, func(r backend.OrchestrationRun) bool { return r.Status == "summarizing" })
	if _, err := s.GuideOrchestration(t.Context(), r.ID, c.SourceTab, rand.Text(), "加入验收证据", false); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, "release"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	r = finishedWorkers(t, s, r.ID)
	if len(r.Dispatches) != 1 || r.Summary != "含验收证据" || r.CoordinatorRounds != 2 {
		t.Fatal(r)
	}
}

func TestOrchestrationHoldAndActivity(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "parallel", "耗时的读取", "其他任务")
	c.Concurrency = 1
	modifyWorkerFixture(t, bin, " *只做规划*)", ` *恢复任务*) response=$(report succeeded '已恢复');;
 *耗时的读取*) echo '{"type":"tool_execution_start","toolCallId":"r1","toolName":"read","args":{"path":"target.txt"}}'; exec sleep 20;;
 *只做规划*)`)
	r := checkWorkers(t, s, startWorkers(t, s, c).ID, func(r backend.OrchestrationRun) bool {
		feed, err := s.OrchestrationUpdates(-1)
		if err != nil {
			t.Fatal(err)
		}
		if len(feed.Activity) == 0 {
			return false
		}
		again, err := s.OrchestrationUpdates(feed.Cursor)
		if err != nil || len(again.Activity) != 1 || again.Activity[0].DispatchID != r.Workers[0].DispatchID || !strings.Contains(again.Activity[0].Detail, "target.txt") {
			t.Fatal(again, err)
		}
		return true
	})
	id := r.Tasks[0].ID
	dispatch := r.Workers[0].DispatchID
	if err := s.HoldOrchestrationTask(r.ID, id, true); err != nil {
		t.Fatal(err)
	}
	r = checkWorkers(t, s, r.ID, func(r backend.OrchestrationRun) bool {
		return r.Workers[0].Status == "paused" && r.Workers[1].CompletedAt > 0
	})
	if !r.Tasks[0].Held || r.Workers[1].Status != "completed" {
		t.Fatal(r)
	}
	if feed, err := s.OrchestrationUpdates(-1); err != nil || len(feed.Activity) > 0 {
		t.Fatal(feed, err)
	}
	if err := s.HoldOrchestrationTask(r.ID, id, false); err != nil {
		t.Fatal(err)
	}
	r = finishedWorkers(t, s, r.ID)
	if r.Status != "completed" || r.Tasks[0].Held || r.Workers[0].Output != "已恢复" || r.Workers[0].DispatchID != dispatch || len(r.Dispatches) != 2 {
		t.Fatal(r)
	}
	if s.HoldOrchestrationTask(r.ID, id, true) == nil {
		t.Fatal("暂停了已经完成的任务")
	}
}
