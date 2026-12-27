package backend_test

import (
	"crypto/rand"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
	"ttjl/work/internal/backend"
)

func orchestrationFixture(t *testing.T, mode string, prompts ...string) (*backend.AppService, backend.OrchestrationRequest, string) {
	t.Helper()
	s, c, bin := automationFixture(t)
	workerResponseFixture(t, bin)
	branch, _ := backend.CurrentBranch(t.Context(), c.ProjectPath)
	req := backend.OrchestrationRequest{Goal: "验证录入流程", Context: "之前已做完界面", Mode: mode, ProjectPath: c.ProjectPath, WorkspacePath: c.ProjectPath, BaseBranch: branch, RequestID: rand.Text(), Coordinator: backend.WorkerTask{Agent: c.Agent, Model: c.Model}}
	for _, prompt := range prompts {
		req.Tasks = append(req.Tasks, backend.WorkerTask{Agent: c.Agent, Prompt: prompt})
	}
	return s, req, bin
}
func startWorkers(t *testing.T, s *backend.AppService, req backend.OrchestrationRequest) backend.OrchestrationRun {
	t.Helper()
	r, err := s.StartOrchestration(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	return r
}
func checkWorkers(t *testing.T, s *backend.AppService, id string, condition func(backend.OrchestrationRun) bool) backend.OrchestrationRun {
	t.Helper()
	deadline := time.Now().Add(12 * time.Second)
	var r backend.OrchestrationRun
	for time.Now().Before(deadline) {
		var err error
		r, err = s.ReadOrchestration(id)
		if err != nil {
			t.Fatal(err)
		}
		if condition(r) {
			return r
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("未等到预期状态：%+v", r)
	return r
}
func finishedWorkers(t *testing.T, s *backend.AppService, id string) backend.OrchestrationRun {
	t.Helper()
	return checkWorkers(t, s, id, func(r backend.OrchestrationRun) bool { return r.CompletedAt != 0 })
}
func TestOrchestrationSetupAndHistory(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "sequence", "确认字段", "确认表单")
	setup, err := s.ReadOrchestrationSetup(t.Context())
	if err != nil || setup.Preferences.NestedWorkerMaxDepth != 4 || setup.Preferences.CoordinatorApprovalsEnabled || !setup.Preferences.WorkerAutoReleaseEnabled || !slices.Contains(setup.Agents, "pi") || setup.SkillStatus != "missing" {
		t.Fatal(setup, err)
	}
	setup, err = s.InstallOrchestrationSkill(t.Context())
	if err != nil || setup.SkillStatus != "current" {
		t.Fatal(setup, err)
	}
	if !strings.HasPrefix(setup.SkillPath, filepath.Dir(s.Projects.File)) {
		t.Fatal(setup.SkillPath)
	}
	guide, err := os.ReadFile(setup.SkillPath)
	if err != nil || !strings.Contains(string(guide), "description: 编排多个智能体分工协作，确认计划后执行并汇总结果。") || strings.Contains(strings.ToLower(string(guide)), "orca") {
		t.Fatal("编排说明应使用内置中文文案", err)
	}
	c.Summarize = true
	r := startWorkers(t, s, c)
	if another := startWorkers(t, s, c); r.ID != another.ID {
		t.Fatal("重复派发")
	}
	c.Tasks[0].Prompt = "外部变更"
	if _, err := s.StartOrchestration(t.Context(), c); err == nil || !strings.Contains(err.Error(), "已派发") {
		t.Fatalf("同一请求标识不能用于不同的计划：%v", err)
	}
	r = finishedWorkers(t, s, r.ID)
	if r.Status != "completed" || r.Summary != "已检查，状态正常" || r.Workers[1].StartedAt < r.Workers[0].CompletedAt || r.Workers[0].ReleaseAt-r.Workers[0].CompletedAt != 120000 {
		t.Fatal(r)
	}
	data, _ := os.ReadFile(filepath.Join(bin, "prompts"))
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if !strings.Contains(lines[0], "编排任务 · 确认字段") || strings.Contains(lines[0], "name: orchestration") {
		t.Fatal("会话应直接展示任务，不附带技能元数据", lines[0])
	}
	if len(lines) != 3 || strings.Contains(lines[0], "确认表单") || !strings.Contains(lines[0], "之前已做完界面") || !strings.Contains(lines[0], "确认字段") || !strings.Contains(lines[1], r.Summary) || strings.Contains(string(data), "内部过程") || !strings.Contains(lines[0], "/orchestration") {
		t.Fatal(lines)
	}
	if err := s.SetWorkerDisposition(r.ID, r.Workers[1].ID, "keep"); err != nil {
		t.Fatal(err)
	}
	backend.ReleaseFinishedWorkers(s, time.Now().Add(3*time.Minute))
	history, err := s.ListOrchestrations()
	if err != nil || len(history) != 1 || history[0].Open != 1 || history[0].Finished != 2 {
		t.Fatal(history, err)
	}
	backend.StopAutomations(s)
	other := &backend.AppService{Projects: s.Projects, Models: s.Models}
	defer backend.StopAutomations(other)
	restored := finishedWorkers(t, other, r.ID)
	if !restored.Workers[1].KeepOpen || restored.Workers[0].ClosedAt == 0 || restored.Workers[0].Output != r.Summary {
		t.Fatal(restored)
	}
	if err := other.DeleteOrchestration(r.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := other.ReadOrchestration(r.ID); err == nil {
		t.Fatal("删除后仍可读取")
	}
}
func TestOrchestrationParallelAndGraphCancellation(t *testing.T) {
	s, c, _ := orchestrationFixture(t, "graph", "wait-for-cancel", "核对界面", "依赖第一项", "依赖第二项")
	c.Tasks[2].DependsOn = []int{0}
	c.Tasks[3].DependsOn = []int{1}
	c.Tasks[1].AllowEdits = true
	if _, err := s.StartOrchestration(t.Context(), c); err == nil {
		t.Fatal("共享工作区并行写入")
	}
	c.Tasks[1].AllowEdits = false
	r := startWorkers(t, s, c)
	r = checkWorkers(t, s, r.ID, func(r backend.OrchestrationRun) bool {
		return r.Workers[0].Status == "running" && r.Workers[3].CompletedAt != 0
	})
	if r.Workers[2].StartedAt != 0 || r.Workers[3].Status != "completed" {
		t.Fatal(r)
	}
	if err := s.DeleteOrchestration(r.ID); err == nil {
		t.Fatal("移除了活动记录")
	}
	if err := s.CancelOrchestration(r.ID, r.Workers[0].ID); err != nil {
		t.Fatal(err)
	}
	r = finishedWorkers(t, s, r.ID)
	if r.Status != "cancelled" || r.Workers[2].Status != "skipped" || r.Workers[3].Status != "completed" {
		t.Fatal(r)
	}
	c.RequestID = rand.Text()
	c.Mode = "sequence"
	r = startWorkers(t, s, c)
	if err := s.CancelOrchestration(r.ID, ""); err != nil {
		t.Fatal(err)
	}
	r = finishedWorkers(t, s, r.ID)
	if r.Status != "cancelled" {
		t.Fatal(r)
	}
}
func TestOrchestrationWorktreesAndHandoff(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "worktrees", "改动一", "改动二")
	c.Tasks[0].AllowEdits = true
	r := finishedWorkers(t, s, startWorkers(t, s, c).ID)
	if r.Status != "completed" || r.Workers[0].WorkspacePath == r.Workers[1].WorkspacePath || r.Workers[0].WorkspacePath == c.WorkspacePath || r.Workers[1].WorktreeID == "" {
		t.Fatal(r)
	}
	data, _ := os.ReadFile(filepath.Join(bin, "dirs"))
	for _, w := range r.Workers {
		if !strings.Contains(string(data), w.WorkspacePath) {
			t.Fatal(string(data), r)
		}
	}
	c.RequestID = rand.Text()
	c.Mode = "worktree-handoff"
	c.Tasks = c.Tasks[:1]
	c.WorkspacePath = r.Workers[1].WorkspacePath
	c.ParentRunID = r.ID
	c.ParentWorkerID = r.Workers[0].ID
	next := finishedWorkers(t, s, startWorkers(t, s, c).ID)
	if next.Status != "completed" || next.Depth != 2 || next.Workers[0].WorktreeID != r.Workers[1].WorktreeID {
		t.Fatal(next)
	}
	data, _ = os.ReadFile(filepath.Join(bin, "prompts"))
	if !strings.Contains(string(data), "上一个工作者的目标") {
		t.Fatal(string(data))
	}
	c.RequestID = rand.Text()
	c.WorkspacePath = t.TempDir()
	if _, err := s.StartOrchestration(t.Context(), c); err == nil {
		t.Fatal("未注册工作区")
	}
}
func TestOrchestrationPreferencesAndDepth(t *testing.T) {
	s, c, _ := orchestrationFixture(t, "handoff", "交接")
	prefs := backend.OrchestrationPreferences{NestedWorkerMaxDepth: 1}
	if _, err := s.SaveOrchestrationPreferences(prefs); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SaveOrchestrationPreferences(prefs); err == nil {
		t.Fatal("过时的设置被保存")
	}
	r := finishedWorkers(t, s, startWorkers(t, s, c).ID)
	if r.Workers[0].ReleaseAt != 0 {
		t.Fatal(r)
	}
	c.RequestID = rand.Text()
	c.ParentRunID = r.ID
	c.ParentWorkerID = r.Workers[0].ID
	if _, err := s.StartOrchestration(t.Context(), c); err == nil {
		t.Fatal("绕过层数限制")
	}
	c.FollowUp = true
	next := finishedWorkers(t, s, startWorkers(t, s, c).ID)
	if next.Depth != 1 || next.Status != "completed" {
		t.Fatal(next)
	}
	first := finishedWorkers(t, s, r.ID)
	if first.Workers[0].ClosedAt == 0 {
		t.Fatal(first)
	}
}
func TestOrchestrationInterruptedIsNeverResent(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "handoff", "检查")
	r := finishedWorkers(t, s, startWorkers(t, s, c).ID)
	backend.StopAutomations(s)
	r.CompletedAt = 0
	r.Status = "running"
	r.Workers[0].Status = "running"
	r.Workers[0].CompletedAt = 0
	data, _ := json.Marshal(r)
	root := filepath.Join(filepath.Dir(s.Projects.File), "orchestration")
	// Simulate an upgrade from a profile with only the original JSON files.
	if err := os.Rename(filepath.Join(root, "orchestration.db"), filepath.Join(root, "saved.db")); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "runs"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "runs", r.ID+".json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	other := &backend.AppService{Projects: s.Projects, Models: s.Models}
	defer backend.StopAutomations(other)
	recovered := finishedWorkers(t, other, r.ID)
	if recovered.Status != "failed" || recovered.Workers[0].Status != "cancelled" {
		t.Fatal(recovered)
	}
	data, _ = os.ReadFile(filepath.Join(bin, "prompts"))
	if strings.Count(string(data), "\n") != 1 {
		t.Fatal("重复发送")
	}
}
