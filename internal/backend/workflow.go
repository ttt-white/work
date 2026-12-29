package backend

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// Scheduled workflows only accept a frozen graph of read-only chat tasks.
// Never inherit launch paths, terminal, chat sessions or setup permissions.
func workflowRequest(c AutomationConfig, id string) (OrchestrationRequest, error) {
	var data struct {
		Version     int          `json:"version"`
		Tasks       []WorkerTask `json:"tasks"`
		Concurrency int          `json:"concurrency"`
	}
	var req OrchestrationRequest
	invalid := errors.New("工作流快照无效，仅支持当前工作区的只读聊天步骤")
	if len(c.Workflow) > 256<<10 || json.Unmarshal([]byte(c.Workflow), &data) != nil || data.Version != 1 || len(data.Tasks) == 0 || len(data.Tasks) > workerLimit || c.Surface != "chat" || c.WorkspaceMode != "existing" || c.AllowEdits || c.ReuseSession || c.PluginHash != "" || c.ExtraAgentArgs != "" || c.PluginAction != "" || c.Retries != 0 || c.SetupHash != "" || c.Precheck != "" {
		return req, invalid
	}
	for i, t := range data.Tasks {
		if t.Surface != "chat" || t.needsExclusiveAccess() || t.NewWorktree || t.ChildWorktree || t.SetupHash != "" || t.ProjectPath != "" || t.WorkspacePath != "" || t.ParentID != "" || t.Agent == "antigravity" {
			return req, invalid
		}
		data.Tasks[i] = WorkerTask{Title: workerText(t.Title, 160), Agent: t.Agent, Model: t.Model, Effort: t.Effort, Prompt: t.Prompt, Surface: "chat", DependsOn: t.DependsOn, When: t.When}
	}
	return OrchestrationRequest{RequestID: id, ProjectPath: c.ProjectPath, WorkspacePath: c.WorkspacePath, Mode: "graph", Goal: c.Prompt, Concurrency: data.Concurrency, Tasks: data.Tasks, Coordinator: WorkerTask{Agent: c.Agent, Model: c.Model, Effort: c.Effort, Surface: "chat"}}, nil
}
func (s *AppService) runWorkflow(ctx context.Context, d *AutomationRunDetail, source *ExecutionRunSource) error {
	req, e := workflowRequest(d.Config, d.Run.ID)
	if e != nil {
		return e
	}
	run, e := s.startOrchestration(ctx, req, source)
	if e != nil {
		return e
	}
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		if run.CompletedAt != 0 {
			d.Output = fmt.Sprintf("编排 %s · %s\n%s", run.ID, run.Status, run.Summary)
			for i, w := range run.Workers {
				d.Output += fmt.Sprintf("\n%d. %s · %s\n%s%s", i+1, run.Config.Tasks[i].Agent, w.Status, w.Output, w.Error)
				d.Run.Tokens += w.Tokens
			}
			if run.Status != "completed" {
				return fmt.Errorf("编排未成功 %s · %s", run.Status, run.Error)
			}
			return nil
		}
		select {
		case <-ctx.Done():
			_ = s.cancelOrchestration(run.ID, "", source)
			return ctx.Err()
		case <-ticker.C:
			run, e = s.readRun(run.ID, source != nil)
			if e != nil {
				return e
			}
		}
	}
}
