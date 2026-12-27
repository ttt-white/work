package backend_test

import (
	"crypto/rand"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"ttjl/work/internal/backend"
)

func workerResponseFixture(t *testing.T, bin string) {
	t.Helper()
	file := filepath.Join(bin, "pi")
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "worker_done") {
		return
	}
	special := `task=$(printf '%s' "$line" | grep -oE 'task_[a-zA-Z0-9]+' | tail -1 || true)
dispatch=$(printf '%s' "$line" | grep -oE 'dispatch_[a-zA-Z0-9]+' | tail -1 || true)
report() { printf '{"orchestration":"worker_done","taskId":"%s","dispatchId":"%s","outcome":"%s","body":"%s"}' "$task" "$dispatch" "$1" "$2"; }
case "$line" in
 *只做规划*) response='{"mode":"parallel","prompts":["核对表单","审查单测"]}' ;;
 *只评估用户目标*) response='{"decision":"allow","reason":"只编辑用户指定的表单"}' ;;
 *根据上述答复*) response=$(report succeeded '收到了回复') ;;
 *请用中文对照原目标*) response='已检查，状态正常' ;;
 *仅正文*) response='未提供完成信号' ;;
 *照抄示例*) response=$(report succeeded '中文成果、验证证据和风险') ;;
 *模拟业务失败**) response=$(report failed '不能完成') ;;
 *迟到回执*) dispatch='dispatch_stale'; response=$(report succeeded '旧结果') ;;
 *需要决定*) response='{"orchestration":"ask","question":"使用哪个字段？"}' ;;
 *申请权限*) response='{"orchestration":"edit","question":"我要修改表单"}' ;;
 *) response=$(report succeeded '已检查，状态正常') ;;
esac
printf '%s\n' "$response" | sed 's/"/\\"/g;s/^/{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"/;s/$/"}}/'
`
	original := string(data)
	start := strings.Index(original, "echo '{\"type\":\"message_update\"")
	end := strings.Index(original, "echo '{\"type\":\"agent_end\"")
	writePickerFixture(t, file, original[:start]+special+original[end:])
}
func TestOrchestrationPlanQuestionAndFirstAnswer(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "handoff", "需要决定")
	workerResponseFixture(t, bin)
	plan, err := s.PlanOrchestration(t.Context(), c)
	if err != nil || plan.Mode != "parallel" || len(plan.Prompts) != 2 {
		t.Fatal(plan, err)
	}
	list, _ := s.ListOrchestrations()
	if len(list) > 0 {
		t.Fatal("规划时自行启动工作者")
	}
	r := startWorkers(t, s, c)
	r = checkWorkers(t, s, r.ID, func(r backend.OrchestrationRun) bool { return r.Workers[0].Status == "waiting" })
	w := r.Workers[0]
	id := w.Exchanges[0].ID
	if err := s.AnswerWorker(r.ID, "wrong", id, "reply", "坏回复"); err == nil {
		t.Fatal("错误的工作者")
	}
	if err := s.AnswerWorker(r.ID, w.ID, id, "allow", ""); err == nil {
		t.Fatal("用授权替代回复")
	}
	if err := s.AnswerWorker(r.ID, w.ID, id, "reply", "使用昵称字段"); err != nil {
		t.Fatal(err)
	}
	if err := s.AnswerWorker(r.ID, w.ID, id, "reply", "覆盖回复"); err == nil {
		t.Fatal("重复回复")
	}
	r = finishedWorkers(t, s, r.ID)
	if r.Workers[0].Output != "收到了回复" || r.Workers[0].Exchanges[0].By != "user" {
		t.Fatal(r)
	}
	data, _ := os.ReadFile(filepath.Join(bin, "prompts"))
	if !strings.Contains(string(data), "使用昵称字段") || strings.Contains(string(data), "覆盖回复") {
		t.Fatal(string(data))
	}
}
func TestOrchestrationApprovalsRequireBothGrants(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "handoff", "申请权限")
	workerResponseFixture(t, bin)
	c.Tasks[0].ReviewEdits = true
	if _, err := s.StartOrchestration(t.Context(), c); err == nil {
		t.Fatal("无授权自动批准")
	}
	_, err := s.SaveOrchestrationPreferences(backend.OrchestrationPreferences{CoordinatorApprovalsEnabled: true, NestedWorkerMaxDepth: 4})
	if err != nil {
		t.Fatal(err)
	}
	c.Tasks[0].ReviewEdits = false
	r := startWorkers(t, s, c)
	r = checkWorkers(t, s, r.ID, func(r backend.OrchestrationRun) bool { return r.Workers[0].Status == "waiting" })
	w := r.Workers[0]
	if err := s.AnswerWorker(r.ID, w.ID, w.Exchanges[0].ID, "deny", ""); err != nil {
		t.Fatal(err)
	}
	r = finishedWorkers(t, s, r.ID)
	data, _ := os.ReadFile(filepath.Join(bin, "args"))
	if r.Status != "completed" || strings.Contains(string(data), "edit,write") {
		t.Fatal(r, string(data))
	}
	c.RequestID = rand.Text()
	c.Tasks[0].ReviewEdits = true
	c.Tasks[0].Prompt = "改表单"
	r = finishedWorkers(t, s, startWorkers(t, s, c).ID)
	data, _ = os.ReadFile(filepath.Join(bin, "args"))
	w = r.Workers[0]
	if r.Status != "completed" || !strings.Contains(string(data), "edit,write") || w.Exchanges[0].By != "coordinator" || !strings.Contains(w.Exchanges[0].Answer, "只编辑用户指定的表单") {
		t.Fatal(r, string(data))
	}
}
func TestOrchestrationCancelPendingApproval(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "handoff", "需要决定")
	workerResponseFixture(t, bin)
	r := startWorkers(t, s, c)
	r = checkWorkers(t, s, r.ID, func(r backend.OrchestrationRun) bool { return r.Workers[0].Status == "waiting" })
	if err := s.CancelOrchestration(r.ID, ""); err != nil {
		t.Fatal(err)
	}
	w := r.Workers[0]
	if err := s.AnswerWorker(r.ID, w.ID, w.Exchanges[0].ID, "reply", "不可用"); err == nil {
		t.Fatal("停止后仍批准")
	}
	if r = finishedWorkers(t, s, r.ID); r.Status != "cancelled" {
		t.Fatal(r)
	}
}
