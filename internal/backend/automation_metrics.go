package backend

import (
	"context"
	"errors"
	"github.com/egoist/mygo"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

type AutomationMetric struct {
	ID           string `json:"id"`
	AutomationID string `json:"automationId"`
	Number       int    `json:"number"`
	At           int64  `json:"at"`
	Duration     int64  `json:"duration"`
	Status       string `json:"status"`
	Reason       string `json:"reason"`
	Tokens       int    `json:"tokens"`
}

func metricFor(r AutomationRun) AutomationMetric {
	at := r.CreatedAt
	if at == 0 {
		at = r.ScheduledFor
	}
	duration := int64(-1)
	if r.StartedAt > 0 && r.CompletedAt >= r.StartedAt {
		duration = r.CompletedAt - r.StartedAt
	}
	reason := ""
	if r.Status == "dispatch_failed" {
		reason = "执行失败"
		switch {
		case strings.Contains(r.Error, "超时") || strings.Contains(strings.ToLower(r.Error), "timeout"):
			reason = "超时"
		case strings.Contains(r.Error, "权限") || strings.Contains(r.Error, "登录"):
			reason = "权限或登录"
		case strings.Contains(r.Error, "网络") || strings.Contains(strings.ToLower(r.Error), "connection"):
			reason = "连接异常"
		case strings.Contains(r.Error, "工作树"):
			reason = "工作树"
		case strings.Contains(r.Error, "退出码"):
			reason = "命令失败"
		case strings.Contains(r.Error, "应用在上次"):
			reason = "应用退出"
		}
	}
	return AutomationMetric{r.ID, r.AutomationID, r.Number, at, duration, r.Status, reason, r.Tokens}
}

// The lightweight series shares the scheduler's atomic commit, never the detail cap.
func mergeMetrics(previous []AutomationMetric, next AutomationList, now int64) []AutomationMetric {
	cutoff := now - 32*24*time.Hour.Milliseconds()
	tasks := map[string]bool{}
	for _, a := range next.Automations {
		tasks[a.ID] = true
	}
	rows := make([]AutomationMetric, 0, len(previous)+len(next.Runs))
	seen := map[string]bool{}
	add := func(r AutomationMetric) {
		if r.At >= cutoff && tasks[r.AutomationID] && !seen[r.ID] {
			seen[r.ID] = true
			rows = append(rows, r)
		}
	}
	for _, r := range next.Runs {
		if !r.active() {
			add(metricFor(r))
		}
	}
	for _, r := range previous {
		add(r)
	}
	return rows
}
func (s *AppService) AutomationMetrics(id string) ([]AutomationMetric, error) {
	m := &s.automations
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.open(s.Projects.File); err != nil {
		return nil, err
	}
	rows := mergeMetrics(m.metrics, m.state, time.Now().UnixMilli())
	private := map[string]bool{}
	for _, a := range m.state.Automations {
		if a.Execution != nil {
			private[a.ID] = true
		}
	}
	rows = slices.DeleteFunc(rows, func(r AutomationMetric) bool { return private[r.AutomationID] })
	if id != "" {
		rows = slices.DeleteFunc(rows, func(r AutomationMetric) bool { return r.AutomationID != id })
	}
	return rows, nil
}
func (s *AppService) ExportMetrics(ctx context.Context, kind, csv string) (bool, error) {
	if kind != "automation" && kind != "usage" || len(csv) > 32<<20 {
		return false, errors.New("导出类型无效或文件超过 32 MiB")
	}
	path, err := mygo.Dialog.Save(mygo.SaveDialogOptions{Parent: mygo.CallerWindow(ctx), Title: "导出统计", DefaultPath: kind + ".csv", Filters: []mygo.FileFilter{{Name: "CSV", Extensions: []string{"csv"}}}})
	if err != nil || path == "" {
		return false, err
	}
	if !strings.EqualFold(filepath.Ext(path), ".csv") {
		return false, errors.New("请保存为 .csv 文件")
	}
	if err = writeAppSettings(path, []byte("\ufeff"+csv)); err != nil {
		return false, err
	}
	return true, nil
}

func retryAllowed(c AutomationConfig, r AutomationRun) bool {
	return r.Trigger == "scheduled" && r.Status == "dispatch_failed" && c.Enabled && c.Retries > r.Retry && c.Retries <= 2 && c.Surface == "chat" && !c.AllowEdits && c.PluginAction == "" && c.SetupHash == "" && c.WorkspaceMode == "existing" && c.Precheck == "" && !c.ReuseSession
}
func (s *AppService) retryAutomation(a Automation, r AutomationRun) {
	m := &s.automations
	m.mu.Lock()
	defer m.mu.Unlock()
	i, err := m.state.index(a.ID, a.Revision)
	if err != nil || m.stopped || m.busy(a.ID) || !retryAllowed(a.Config, r) || m.state.Automations[i].RunCount != r.Number {
		return
	}
	_, err = s.queueAutomation(i, m.state.Automations[i], "scheduled", r.ScheduledFor, time.Now().UnixMilli(), r.ID, "pending", "")
	if err != nil {
		m.state.Warning = "无法安排重试，" + err.Error()
	}
}
