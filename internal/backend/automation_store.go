package backend

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const automationHistoryLimit = 100
const automationCheckHistoryLimit = 10

var errAutomationChanged = errors.New("自动化任务已在其他窗口更改，请刷新后重试")
var errAutomationRunGone = errors.New("找不到这次运行，记录可能已删除或已过期")

type automationSnapshot struct {
	Metrics []AutomationMetric `json:"metricsV1,omitempty"`
	Version int                `json:"version"`
	Items   []Automation       `json:"automations"`
	Runs    []AutomationRun    `json:"runs"`
	Retired []json.RawMessage  `json:"retired,omitempty"`
}

type retiredAutomationFields struct {
	retiredExecutionFields
	BotID    string `json:"botId"`
	BotTopic string `json:"botTopic"`
}

func (f retiredAutomationFields) retired() bool {
	return f.present() || f.BotID != "" || f.BotTopic != ""
}

// Earlier releases also scheduled other targets in this file. Their project
// path alone must never give an old job permission to run as a project task.
// Keep the original rows outside the scheduler when publishing the next edit.
func decodeAutomationSnapshot(data []byte) (automationSnapshot, error) {
	// Decode only active rows into the current schema. An incompatible old
	// payload must not prevent unrelated project automations from loading.
	var source struct {
		automationSnapshot
		Items []json.RawMessage `json:"automations"`
		Runs  []json.RawMessage `json:"runs"`
	}
	if err := json.Unmarshal(data, &source); err != nil {
		return automationSnapshot{}, err
	}
	snap := source.automationSnapshot
	if source.Items == nil || source.Runs == nil {
		return snap, errors.New("自动化配置缺少任务或运行列表")
	}
	removed := map[string]bool{}
	snap.Items = make([]Automation, 0, len(source.Items))
	for _, raw := range source.Items {
		var row struct {
			retiredAutomationFields
			ID        string                  `json:"id"`
			Config    retiredAutomationFields `json:"config"`
			Execution *ExecutionRunSource     `json:"executionSource"`
		}
		if err := json.Unmarshal(raw, &row); err != nil {
			return snap, err
		}
		if row.retired() || row.Config.retired() || row.Execution != nil && !row.Execution.current() {
			removed[row.ID] = true
			snap.Retired = append(snap.Retired, raw)
			continue
		}
		var item Automation
		if err := json.Unmarshal(raw, &item); err != nil {
			return snap, err
		}
		snap.Items = append(snap.Items, item)
	}
	snap.Runs = make([]AutomationRun, 0, len(source.Runs))
	for _, raw := range source.Runs {
		var row struct {
			retiredAutomationFields
			AutomationID string `json:"automationId"`
		}
		if err := json.Unmarshal(raw, &row); err != nil {
			return snap, err
		}
		if row.retired() || removed[row.AutomationID] {
			snap.Retired = append(snap.Retired, raw)
			continue
		}
		var run AutomationRun
		if err := json.Unmarshal(raw, &run); err != nil {
			return snap, err
		}
		snap.Runs = append(snap.Runs, run)
	}
	return snap, nil
}

// Validate persisted choices without probing Git or the CLI. A missing project
// or an offline agent must not prevent the user from pausing a task.
func (snap automationSnapshot) valid() bool {
	if snap.Version != 1 || snap.Items == nil || snap.Runs == nil {
		return false
	}
	tasks := make(map[string]int, len(snap.Items))
	executionTopics := make(map[string]string)
	for _, item := range snap.Items {
		c := item.Config
		if src := item.Execution; src != nil {
			if !src.Scheduled || !validAutomationID(src.TopicID) || src.Scope.Identity != item.TargetIdentity || src.Scope.ProjectPath != c.ProjectPath || src.Scope.WorkspacePath != c.WorkspacePath {
				return false
			}
			if _, err := workflowRequest(c, "checked_workflow"); err != nil {
				return false
			}
			executionTopics[item.ID] = src.TopicID
		}
		identity, err := hex.DecodeString(item.TargetIdentity)
		_, duplicate := tasks[item.ID]
		if duplicate || !validAutomationID(item.ID) || item.Revision < 1 || item.RunCount < 0 || item.NextRunAt <= 0 || err != nil || len(identity) != 32 || !filepath.IsAbs(c.ProjectPath) {
			return false
		}
		if c.WorkspaceMode == "existing" {
			if !filepath.IsAbs(c.WorkspacePath) || c.SetupHash != "" || c.BaseBranch != "" {
				return false
			}
		} else if c.WorkspaceMode != "new_per_run" || c.BaseBranch == "" || c.WorkspacePath != "" || c.ReuseSession {
			return false
		}
		if c.SetupHash != "" {
			if digest, err := hex.DecodeString(c.SetupHash); err != nil || len(digest) != 32 {
				return false
			}
		}
		normal := c
		if normalizeAutomation(&normal) != nil || normal != c {
			return false
		}
		if _, err := parseAutomationSchedule(c.Rule, c.Timezone); err != nil {
			return false
		}
		tasks[item.ID] = item.RunCount
	}
	ids := make(map[string]bool, len(snap.Runs))
	for _, r := range snap.Runs {
		if r.ExecutionTopic != executionTopics[r.AutomationID] {
			return false
		}
		if ids[r.ID] || !validAutomationID(r.ID) || r.Number < 1 || r.Number > tasks[r.AutomationID] || r.ScheduledFor <= 0 || r.Trigger != "manual" && r.Trigger != "scheduled" {
			return false
		}
		switch r.Status {
		case "pending", "dispatching", "dispatched", "completed", "cancelled", "dispatch_failed", "skipped_missed", "skipped_precheck", "skipped_unavailable", "skipped_needs_interactive_auth":
		default:
			return false
		}
		ids[r.ID] = true
	}
	return true
}

func (m *automationManager) open(projectFile string) error {
	if m.stopped {
		return errors.New("自动化服务已停止")
	}
	if m.loaded {
		return nil
	}
	if projectFile == "" {
		return errors.New("找不到本机应用配置目录")
	}
	dir := filepath.Dir(projectFile)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	if m.lock == nil {
		lock, err := os.OpenFile(filepath.Join(dir, "automations.lock"), os.O_CREATE|os.O_RDWR, 0600)
		if err != nil {
			return err
		}
		if err = lockAutomationOwner(lock); err != nil {
			lock.Close()
			return errors.New("其他应用实例正在管理本机自动化，请在该实例中操作或关闭后重试")
		}
		m.lock = lock
	}
	m.path = filepath.Join(dir, "automations.json")
	m.live = make(map[string]*automationExecution)
	m.terminals = make(map[string]*automationTerminal)
	m.held = make(map[string]bool)
	info, err := os.Lstat(m.path)
	if errors.Is(err, os.ErrNotExist) {
		m.state = AutomationList{Automations: []Automation{}, Runs: []AutomationRun{}}
		m.loaded = true
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("自动化配置必须是普通文件")
	}
	data, err := os.ReadFile(m.path)
	if err != nil {
		return err
	}
	snapshot, decodeErr := decodeAutomationSnapshot(data)
	if !utf8.Valid(data) || decodeErr != nil || !snapshot.valid() {
		return errors.New("自动化配置损坏或版本不兼容，已保留原文件并停止调度")
	}
	m.metrics = snapshot.Metrics
	m.retired = snapshot.Retired
	m.snapshot = info
	list := AutomationList{Automations: snapshot.Items, Runs: snapshot.Runs}
	newest := make(map[string]string)
	for _, r := range list.Runs {
		if r.Trigger == "scheduled" && newest[r.AutomationID] == "" {
			newest[r.AutomationID] = r.ID
		}
	}
	changed := false
	for i, run := range list.Runs {
		if run.PluginResult == pluginActionRunning {
			list.Runs[i].PluginResult = "上次退出时插件动作未确认，请查看插件中的结果"
			changed = true
		}
		if run.Status == "pending" && newest[run.AutomationID] == run.ID {
			m.held[run.ID] = true
			continue
		}
		// A dispatching row may already have reached the provider. Never resend it.
		if run.active() {
			run.Status = "dispatch_failed"
			run.Error = "应用在上次运行期间退出，未自动重发。请检查结果后按需重新运行。"
			run.CompletedAt = time.Now().UnixMilli()
			list.Runs[i] = run
			changed = true
		}
	}
	if changed {
		if err = m.persist(list); err != nil {
			return err
		}
	} else {
		m.state = list
	}
	m.loaded = true
	return nil
}

func validAutomationID(id string) bool {
	return len(id) > 0 && len(id) <= 80 && strings.Trim(id, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_") == ""
}

// Summary and scheduling cursor are one atomic file. Large outputs are only
// loaded for the selected run. Publish a summary only after its detail exists.
func (m *automationManager) persist(next AutomationList) error {
	// A different build or a manual restore may have replaced the file despite
	// the profile lock. Do not overwrite that newer copy with our cached state.
	info, statErr := os.Lstat(m.path)
	if (m.snapshot == nil && !os.IsNotExist(statErr)) || (m.snapshot != nil && (statErr != nil || !os.SameFile(m.snapshot, info) || m.snapshot.Size() != info.Size() || !m.snapshot.ModTime().Equal(info.ModTime()))) {
		m.state.Warning = "自动化配置已在应用外更改，请重新启动应用以读取新配置。"
		return errors.New(m.state.Warning)
	}
	metrics := mergeMetrics(m.metrics, next, time.Now().UnixMilli())
	bytes, err := json.Marshal(automationSnapshot{Version: 1, Metrics: metrics, Items: next.Automations, Runs: next.Runs, Retired: m.retired})
	if err == nil {
		err = writeAppSettings(m.path, bytes)
	}
	if err != nil {
		m.state.Warning = "无法写入自动化记录，请检查磁盘空间和配置目录权限。"
		return err
	}
	m.snapshot, err = os.Lstat(m.path)
	if err != nil {
		return err
	}
	m.metrics = metrics
	next.Warning = ""
	m.state = next
	if m.notify != nil {
		m.notify()
	}
	return nil
}
func (m *automationManager) detailPath(id string) string {
	return filepath.Join(filepath.Dir(m.path), "automation-runs", id+".json")
}
func (m *automationManager) saveDetail(detail AutomationRunDetail) error {
	if !validAutomationID(detail.Run.ID) {
		return errAutomationRunGone
	}
	data, err := json.Marshal(detail)
	if err != nil {
		return err
	}
	return writeAppSettings(m.detailPath(detail.Run.ID), data)
}
func (m *automationManager) detail(run AutomationRun) (AutomationRunDetail, error) {
	if live := m.live[run.ID]; live != nil {
		return live.detail, nil
	}
	var d AutomationRunDetail
	if !validAutomationID(run.ID) {
		return d, errAutomationRunGone
	}
	data, err := os.ReadFile(m.detailPath(run.ID))
	if err != nil || json.Unmarshal(data, &d) != nil || d.Run.ID != run.ID || d.Run.AutomationID != run.AutomationID {
		return AutomationRunDetail{}, errors.New("无法读取这次运行的详细记录")
	}
	// A partially migrated index can disagree with the original detail. Do
	// not replay the pending prompt or reuse its conversation in a project.
	var targets struct {
		retiredAutomationFields
		Run    retiredAutomationFields `json:"run"`
		Config retiredAutomationFields `json:"config"`
	}
	if json.Unmarshal(data, &targets) != nil || targets.retired() || targets.Run.retired() || targets.Config.retired() {
		return AutomationRunDetail{}, errAutomationRunGone
	}
	// A crash between detail and index writes may leave a newer dispatch
	// marker here. Never replay a pending index row in that situation.
	if run.Status == "pending" && d.Run != run {
		return AutomationRunDetail{}, errors.New("运行记录已变化，无法安全补跑")
	}
	d.Run = run
	if _, ok := m.terminals[run.ID]; !ok {
		d.TerminalID = ""
	}
	return d, nil
}
func (m *automationManager) removeDetails(ids []string) {
	for _, id := range ids {
		if validAutomationID(id) {
			_ = os.Remove(m.detailPath(id))
		}
		m.releaseTerminal(id)
	}
}
func (list AutomationList) copy() AutomationList {
	return AutomationList{Automations: slices.Clone(list.Automations), Runs: slices.Clone(list.Runs), Warning: list.Warning}
}
func (list AutomationList) index(id string, revision int) (int, error) {
	i := slices.IndexFunc(list.Automations, func(a Automation) bool { return id == a.ID })
	if i < 0 || list.Automations[i].Revision != revision {
		return -1, errAutomationChanged
	}
	return i, nil
}
func (list AutomationList) run(id string) (AutomationRun, error) {
	for _, run := range list.Runs {
		if run.ID == id {
			return run, nil
		}
	}
	return AutomationRun{}, errAutomationRunGone
}
func (list *AutomationList) prune(id string, remove bool) []string {
	kept, skipped := 0, 0
	var expired []string
	list.Runs = slices.DeleteFunc(list.Runs, func(r AutomationRun) bool {
		if r.AutomationID != id || r.active() {
			return false
		}
		if r.Status == "skipped_precheck" {
			skipped++
		}
		if remove || kept >= automationHistoryLimit || r.Status == "skipped_precheck" && skipped > automationCheckHistoryLimit {
			expired = append(expired, r.ID)
			return true
		}
		kept++
		return false
	})
	return expired
}

func (s *AppService) ListAutomations() (AutomationList, error) {
	m := &s.automations
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.open(s.Projects.File); err != nil {
		return AutomationList{}, err
	}
	list := m.state.copy()
	list.Automations = slices.DeleteFunc(list.Automations, func(a Automation) bool { return a.Execution != nil })
	list.Runs = slices.DeleteFunc(list.Runs, func(r AutomationRun) bool { return r.ExecutionTopic != "" })
	return list, nil
}
func (s *AppService) ReadAutomationRun(id string) (AutomationRunDetail, error) {
	m := &s.automations
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.open(s.Projects.File); err != nil {
		return AutomationRunDetail{}, err
	}
	run, err := m.state.run(id)
	if err != nil {
		return AutomationRunDetail{}, err
	}
	if run.ExecutionTopic != "" {
		return AutomationRunDetail{}, errAutomationRunGone
	}
	return m.detail(run)
}

func (s *AppService) SaveAutomation(ctx context.Context, id string, revision int, config AutomationConfig) (Automation, error) {
	if config.PluginPlan != "" || config.Surface == pluginSurface {
		return Automation{}, errActionReview
	}
	if config.plan() != "" || config.background() {
		return Automation{}, errBuildReview
	}
	identity, err := s.validateAutomation(ctx, &config)
	if err != nil {
		return Automation{}, err
	}
	return s.saveValidatedAutomation(ctx, id, revision, config, identity)
}

func (s *AppService) saveValidatedAutomation(ctx context.Context, id string, revision int, config AutomationConfig, identity string) (Automation, error) {

	var err error
	m := &s.automations
	m.mu.Lock()
	defer m.mu.Unlock()
	if err = m.open(s.Projects.File); err != nil {
		return Automation{}, err
	}
	if err = ctx.Err(); err != nil {
		return Automation{}, err
	}
	now := time.Now()
	next := m.state.copy()
	idx := -1
	a := Automation{ID: rand.Text(), CreatedAt: now.UnixMilli()}
	if id != "" {
		idx, err = next.index(id, revision)
		if err != nil {
			return Automation{}, err
		}
		a = next.Automations[idx]
		if a.Execution != nil {
			return Automation{}, errAutomationChanged
		}
	} else if revision != 0 {
		return Automation{}, errAutomationChanged
	}
	if idx < 0 || a.Config.Rule != config.Rule || a.Config.Timezone != config.Timezone || a.Config.Enabled != config.Enabled {
		times, err := AutomationOccurrences(config.Rule, config.Timezone, now, 1)
		if err != nil {
			return Automation{}, err
		}
		a.NextRunAt = times[0]
	}
	a.Config = config
	a.TargetIdentity = identity
	a.UpdatedAt = now.UnixMilli()
	a.Revision++
	if idx < 0 {
		next.Automations = append([]Automation{a}, next.Automations...)
	} else {
		next.Automations[idx] = a
	}
	if err = m.persist(next); err != nil {
		return Automation{}, err
	}
	return a, nil
}

// Pausing and deleting must still work if a CLI has been removed or the
// workspace is offline. Resuming never adopts a new directory at an old path.
func (s *AppService) SetAutomationEnabled(id string, revision int, enabled bool) (Automation, error) {
	return s.setAutomationEnabled(id, revision, enabled, "")
}
func (s *AppService) setAutomationEnabled(id string, revision int, enabled bool, topic string) (Automation, error) {
	m := &s.automations
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.open(s.Projects.File); err != nil {
		return Automation{}, err
	}
	idx, err := m.state.index(id, revision)
	if err != nil {
		return Automation{}, err
	}
	next := m.state.copy()
	a := next.Automations[idx]
	if topic == "" && a.Execution != nil || topic != "" && (a.Execution == nil || a.Execution.TopicID != topic) {
		return Automation{}, errAutomationChanged
	}
	if enabled == a.Config.Enabled {
		return a, nil
	}
	now := time.Now()
	if enabled {
		times, err := AutomationOccurrences(a.Config.Rule, a.Config.Timezone, now, 1)
		if err != nil {
			return Automation{}, err
		}
		a.NextRunAt = times[0]

	}
	a.Config.Enabled = enabled
	a.Revision++
	a.UpdatedAt = now.UnixMilli()
	next.Automations[idx] = a
	if err = m.persist(next); err != nil {
		return Automation{}, err
	}
	return a, nil
}

func (s *AppService) DeleteAutomation(id string, revision int) error {
	m := &s.automations
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.open(s.Projects.File); err != nil {
		return err
	}
	idx, err := m.state.index(id, revision)
	if err != nil {
		return err
	}
	if m.state.Automations[idx].Execution != nil {
		return errAutomationChanged
	}
	if m.busy(id) {
		return errors.New("请先取消正在执行的运行，或等待它完成后再删除任务")
	}
	next := m.state.copy()
	next.Automations = slices.Delete(next.Automations, idx, idx+1)
	expired := next.prune(id, true)
	if err = m.persist(next); err != nil {
		return err
	}
	m.removeDetails(expired)
	return nil
}
