package backend

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"ttjl/work/internal/plugins"
)

const pluginActionRunning = "正在执行插件动作…"

// An opt-in binding is pinned to reviewed plugin bytes. Never inherit it
// from a worker proposal or redirect it to a new recipient after an update.
func (s *PluginService) automationAction(c AutomationConfig) (string, plugins.Contribution, error) {
	key, id, ok := strings.Cut(c.PluginAction, "/")
	if !ok || id == "" || c.PluginHash == "" {
		return "", plugins.Contribution{}, errors.New("请重新选择自动化的插件动作")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	i, err := s.currentLocked(key, c.PluginHash, true)
	if err != nil {
		return "", plugins.Contribution{}, errors.New("插件已停用、更新或移除，请在自动化中重新选择")
	}
	a, err := i.Current.Manifest.Find("automationActions", id)
	if err != nil {
		return "", a, err
	}
	if !i.featureEnabled(a.Kind, id) {
		return "", a, errPluginFeatureDisabled
	}
	if (a.Action == workerHandler) != (c.PluginPlan != "") {
		return "", a, errActionReview
	}
	if (a.Action == buildHandler) != (c.BuildPlan != "") {
		return "", a, errBuildReview
	}
	if (a.Action == buildHandler || a.Action == workerHandler) && !validBackgroundAction(i, id, a.Action) {
		return "", a, errActionUnavailable
	}
	if a.Action == "worklog.summarize" && (i.WorklogSince <= 0 || !i.has(worklogCapability)) {
		return "", a, errWorklogDenied
	}
	return key, a, nil
}
func (s *PluginService) runSuccessAction(ctx context.Context, d AutomationRunDetail, answer string, generate workGenerator) (string, error) {
	if d.Run.Status != "completed" || d.Run.CompletedAt == 0 || ctx.Err() != nil {
		return "", errors.New("原任务未成功完成")
	}
	key, action, err := s.automationAction(d.Config)
	if err != nil {
		return "", err
	}
	switch action.Action {
	case buildHandler, workerHandler:
		if d.Config.background() {
			return "", errBuildReview
		}
		return s.runBackground(ctx, d)
	case "worklog.summarize":
		date := workDate(d.Run.CompletedAt)
		day, err := s.journal.summarize(ctx, key, d.Config.PluginHash, date, d.Run.Agent, d.Run.Model, generate, true)
		if err != nil {
			return "", err
		}
		if day.Preview != "" {
			return action.Title + " · " + date + " 已生成新版预览，保留了编辑内容", nil
		}
		return action.Title + " · " + date + " 已写入", nil
	case "storage.receive":
		// A small, declarative inbox for other plugins. The last receipt is
		// retained even with no panel open. No process output or prompt is shared.
		e := automationEntry(d, answer)
		raw, err := json.Marshal(map[string]any{"runId": d.Run.ID, "title": e.Title, "status": e.Status, "completedAt": e.At, "result": e.Result})
		if err != nil {
			return "", err
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		i, err := s.currentLocked(key, d.Config.PluginHash, true)
		if err != nil {
			return "", err
		}
		if !i.has("storage:own") || !i.featureEnabled(action.Kind, action.ID) || ctx.Err() != nil {
			return "", errPluginChanged
		}
		_, err = s.dataLocked(i, "storage.set", "automation."+action.ID, raw)
		return action.Title + " · 已写入插件收件箱", err
	default:
		return "", errors.New("不支持的自动化动作")
	}
}

// Complete the ordinary task first. Never hold the scheduler or plugin lock
// during model IO, re-run a task, or change its outcome on delivery failure.
func (s *AppService) finishPluginAction(ctx context.Context, d AutomationRunDetail, answer string) {
	var message string
	err := errPluginDesktop
	if d.Config.plan() != "" && !s.currentActionRun(d) {
		err = errors.New("自动化已更改，未执行插件动作")
	} else if s.plugins != nil {
		message, err = s.plugins.runSuccessAction(ctx, d, answer, s.generateWorkText)
	}
	if err != nil {
		message = "插件动作未完成 · " + err.Error()
	}
	m := &s.automations
	m.mu.Lock()
	defer m.mu.Unlock()
	if d.Config.plan() != "" {
		delete(m.live, d.Run.ID)
	}
	for i, r := range m.state.Runs {
		if r.ID == d.Run.ID && r.PluginResult == pluginActionRunning {
			next := m.state.copy()
			next.Runs[i].PluginResult = message
			if m.persist(next) != nil {
				m.state.Warning = "无法保存插件动作状态，请在插件中核对结果"
				if m.notify != nil {
					m.notify()
				}
			}
			return
		}
	}
}
