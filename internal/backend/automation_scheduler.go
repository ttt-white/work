package backend

import (
	"context"
	"crypto/rand"
	"errors"
	"log"
	"os"
	"path/filepath"
	"slices"
	"time"
)

func startAutomationScheduler(s *AppService) func() {
	ctx, cancel := context.WithCancel(context.Background())
	changed := make(chan struct{}, 1)
	done := make(chan struct{})
	m := &s.automations
	m.mu.Lock()
	m.notify = func() {
		select {
		case changed <- struct{}{}:
		default:
		}
	}
	m.mu.Unlock()
	go func() {
		defer close(done)
		tick := time.NewTicker(15 * time.Second)
		defer tick.Stop()
		lastError := ""
		check := func() {
			// A profile with no tasks has nothing to lock or write at startup.
			if _, err := os.Stat(filepath.Join(filepath.Dir(s.Projects.File), "automations.json")); errors.Is(err, os.ErrNotExist) {
				return
			}
			if err := TickAutomations(s, time.Now()); err != nil {
				if lastError != err.Error() {
					log.Print("自动化调度：", err)
					lastError = err.Error()
				}
			} else {
				lastError = ""
			}
		}
		check()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				check()
			case <-changed:
				_ = AutomationsChanged.Broadcast(true)
			}
		}
	}()
	return func() { cancel(); <-done; StopAutomations(s) }
}

// Stop accepting work before draining active providers and releasing the owner
// lock. Closing a single WebView does not stop schedules used by other windows.
func StopAutomations(s *AppService) {
	StopOrchestrations(s)
	m := &s.automations
	m.mu.Lock()
	m.stopped = true
	m.notify = nil
	for _, live := range m.live {
		live.cancel()
	}
	m.mu.Unlock()
	m.wg.Wait()

	m.mu.Lock()
	defer m.mu.Unlock()
	for id := range m.terminals {
		m.releaseTerminal(id)
	}
	if m.lock != nil {
		_ = m.lock.Close()
		m.lock = nil
	}
}

func (m *automationManager) busy(id string) bool {
	if len(m.held) > 0 {
		for _, r := range m.state.Runs {
			if r.AutomationID == id && m.held[r.ID] {
				return true
			}
		}
	}
	for _, live := range m.live {
		if live.detail.Run.AutomationID == id {
			return true
		}
	}
	return false
}

func missedAutomation(c AutomationConfig, now, due, spread int64) bool {
	return now-due-spread > int64(c.MissedRunGraceMinutes+2)*time.Minute.Milliseconds()
}

func pendingAutomationDue(a Automation, r AutomationRun, now int64) bool {
	if r.Status != "pending" || r.Trigger != "scheduled" || r.ScheduledFor > now {
		return false
	}
	return a.Config.Enabled && a.NextRunAt > now
}

// Only a scheduled occurrence whose dispatch never started can safely be
// resumed. Its cursor and run number are already durable; keep both unchanged.
func (s *AppService) settlePending(now int64) error {
	m := &s.automations
	for id := range m.held {
		r, err := m.state.run(id)
		if err != nil {
			delete(m.held, id)
			continue
		}
		idx := slices.IndexFunc(m.state.Automations, func(a Automation) bool { return a.ID == r.AutomationID })
		if idx < 0 {
			return errAutomationRunGone
		}
		a := m.state.Automations[idx]
		if a.Execution != nil {
			delete(m.held, id)
			continue
		}
		d, err := m.detail(r)
		spread := a.spread(a.NextRunAt - r.ScheduledFor)
		if err == nil && d.Config == a.Config && pendingAutomationDue(a, r, now) && !missedAutomation(a.Config, now, r.ScheduledFor, spread) {
			delete(m.held, id)
			s.launchAutomation(a, d)
			continue
		}
		next := m.state.copy()
		for i := range next.Runs {
			if next.Runs[i].ID == id {
				r.Status = "dispatch_failed"
				r.Error = "上次退出时任务尚未启动，计划已更新、过期或暂停。"
				r.CompletedAt = now
				next.Runs[i] = r
				break
			}
		}
		if err := m.persist(next); err != nil {
			return err
		}
		if r.ExecutionTopic != "" {

		}
		delete(m.held, id)
	}
	return nil
}

func (s *AppService) launchAutomation(a Automation, d AutomationRunDetail) {
	m := &s.automations
	ctx, cancel := context.WithCancel(context.Background())
	m.live[d.Run.ID] = &automationExecution{detail: d, cancel: cancel}
	m.wg.Go(func() { defer cancel(); s.executeAutomation(ctx, a, d) })
}

func (a Automation) spread(gap int64) int64 {
	if a.Execution != nil || a.Config.background() {
		return 0
	}
	return automationSpread(a.ID, gap)
}

// Stagger hourly/daily jobs by a stable 0–3 minutes, as Orca does. Short
// polling intervals keep their exact minute. Jitter never consumes Grace.
func automationSpread(id string, gap int64) int64 {
	if gap < 15*time.Minute.Milliseconds() {
		return 0
	}
	h := uint32(0x811c9dc5)
	for _, c := range id {
		h ^= uint32(c)
		h *= 0x01000193
	}
	h ^= h >> 16
	h *= 0x85ebca6b
	h ^= h >> 13
	h *= 0xc2b2ae35
	h ^= h >> 16
	return int64(uint64(h) * 180000 >> 32)
}

// TickAutomations is shared by startup, periodic wake-up and deterministic
// calendar tests. Coalesce downtime to the most recent occurrence per task.
func TickAutomations(s *AppService, now time.Time) error {
	m := &s.automations
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.open(s.Projects.File); err != nil {
		return err
	}
	if err := s.settlePending(now.UnixMilli()); err != nil {
		return err
	}
	var firstErr error
	for i := range m.state.Automations {
		a := m.state.Automations[i]
		c := a.Config
		if a.Execution != nil || !c.Enabled || a.NextRunAt > now.UnixMilli() {
			continue
		}
		schedule, err := parseAutomationSchedule(c.Rule, c.Timezone)
		if err != nil {
			firstErr = err
			continue
		}
		due, err := schedule.occurrence(now, false)
		if err != nil {
			firstErr = err
			continue
		}
		next, err := schedule.occurrence(now, true)
		if err != nil {
			firstErr = err
			continue
		}
		spread := a.spread(next.UnixMilli() - due.UnixMilli())
		if due.UnixMilli() < a.NextRunAt || now.UnixMilli() < due.UnixMilli()+spread {
			continue
		}
		a.NextRunAt = next.UnixMilli()
		status, reason := "pending", ""
		if missedAutomation(c, now.UnixMilli(), due.UnixMilli(), spread) {
			status, reason = "skipped_missed", "已超过补跑宽限时间"
		} else if m.busy(a.ID) {
			status, reason = "skipped_unavailable", "上一次运行仍在执行，已跳过本次计划"
		}
		if _, err = s.queueAutomation(i, a, "scheduled", due.UnixMilli(), now.UnixMilli(), "", status, reason); err != nil {
			firstErr = err
		}
	}
	return firstErr
}

func (s *AppService) RunAutomation(id string, revision int, rerunOf string) (AutomationRun, error) {
	m := &s.automations
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.open(s.Projects.File); err != nil {
		return AutomationRun{}, err
	}
	i, err := m.state.index(id, revision)
	if err != nil {
		return AutomationRun{}, err
	}
	if m.state.Automations[i].Execution != nil {
		return AutomationRun{}, errors.New("请在原话题发起新的派单")
	}
	if m.busy(id) {
		return AutomationRun{}, errors.New("此任务正在执行，请等待运行结束")
	}
	now := time.Now().UnixMilli()
	due := now
	if rerunOf != "" {
		source, err := m.state.run(rerunOf)
		if err != nil || source.AutomationID != id || source.active() {
			return AutomationRun{}, errors.New("只能重新运行同一任务已结束的记录")
		}
		due = source.ScheduledFor
	}
	return s.queueAutomation(i, m.state.Automations[i], "manual", due, now, rerunOf, "pending", "")
}

// Caller holds m.mu. Persist the occurrence and next cursor together before any
// project script, worktree creation or agent can start, even on manual runs.
func (s *AppService) queueAutomation(idx int, a Automation, trigger string, due, now int64, rerunOf, status, reason string) (AutomationRun, error) {
	m := &s.automations
	if a.Execution != nil {
		return AutomationRun{}, errAutomationChanged
	}
	c := a.Config
	a.RunCount++
	a.LastRunAt = now
	run := AutomationRun{ID: rand.Text(), AutomationID: a.ID, Number: a.RunCount, Name: c.Name, ProjectPath: c.ProjectPath, WorkspacePath: c.WorkspacePath, Agent: c.Agent, Model: c.Model, Surface: c.Surface, Trigger: trigger, ScheduledFor: due, CreatedAt: now, RerunOf: rerunOf, Status: status, Error: reason}
	if trigger == "scheduled" && rerunOf != "" {
		source, err := m.state.run(rerunOf)
		if err != nil {
			return AutomationRun{}, err
		}
		run.Retry = source.Retry + 1
	}
	if !run.active() {
		run.CompletedAt = now
	}
	d := AutomationRunDetail{Run: run, Config: c}
	next := m.state.copy()
	next.Automations[idx] = a
	next.Runs = append([]AutomationRun{run}, next.Runs...)
	expired := next.prune(a.ID, false)
	if err := m.saveDetail(d); err != nil {
		return AutomationRun{}, err
	}
	if err := m.persist(next); err != nil {
		_ = os.Remove(m.detailPath(run.ID))
		return AutomationRun{}, err
	}
	m.removeDetails(expired)
	if run.active() {
		s.launchAutomation(a, d)
	}
	return run, nil
}
func (s *AppService) CancelAutomationRun(id string) error {
	m := &s.automations
	m.mu.Lock()
	defer m.mu.Unlock()
	if run, err := m.state.run(id); err == nil && run.ExecutionTopic != "" {
		return errAutomationRunGone
	}
	if live := m.live[id]; live != nil {
		live.cancel()
		return nil
	}
	if m.held[id] {
		next := m.state.copy()
		for i, r := range next.Runs {
			if r.ID != id {
				continue
			}
			next.Runs[i].Status = "cancelled"
			next.Runs[i].Error = "运行已取消"
			next.Runs[i].CompletedAt = time.Now().UnixMilli()
			if err := m.persist(next); err != nil {
				return err
			}
			delete(m.held, id)
			return nil
		}
	}
	return errors.New("此运行已结束或不存在")
}

// A failed final flush must not leave the UI permanently busy. Preserve the
// result in memory, surface the storage failure and do not retry the agent.
func (m *automationManager) checkpoint(d AutomationRunDetail) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	live := m.live[d.Run.ID]
	if live == nil {
		return errAutomationRunGone
	}
	live.detail = d
	next := m.state.copy()
	idx := slices.IndexFunc(next.Runs, func(r AutomationRun) bool { return d.Run.ID == r.ID })
	if idx < 0 {
		return errAutomationRunGone
	}
	next.Runs[idx] = d.Run
	// A post-success build may run for a long time. Keep its cancellation
	// handle until delivery finishes, including when Work is shutting down.
	if !d.Run.active() && !(d.Config.plan() != "" && d.Run.PluginResult == pluginActionRunning) {
		delete(m.live, d.Run.ID)
	}
	expired := next.prune(d.Run.AutomationID, false)
	err := m.saveDetail(d)
	if err == nil {
		err = m.persist(next)
	}
	if err != nil {
		if !d.Run.active() {
			delete(m.live, d.Run.ID)
			m.state.Runs[idx] = d.Run
		}
		m.state.Warning = "无法保存运行结果，请检查磁盘空间和配置目录权限。"
		if m.notify != nil {
			m.notify()
		}
		return err
	}
	m.removeDetails(expired)
	return nil
}
