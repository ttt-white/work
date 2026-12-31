package backend

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"ttjl/work/internal/orchestration"
	orchstore "ttjl/work/internal/orchestration/store"
	"unicode/utf8"
)

var errRunGone = errors.New("找不到这次编排，请刷新记录")
var errWorkerGone = errors.New("找不到这个工作者，请重新选择")

func workerText(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	for limit > 0 && !utf8.RuneStart(text[limit]) {
		limit--
	}
	return text[:limit] + "…"
}
func (r *OrchestrationRun) workerIndex(id string) int {
	return slices.IndexFunc(r.Workers, func(w OrchestrationWorker) bool { return w.ID == id })
}
func (o *orchestrationStore) open(projectFile string) error {
	if o.stopped {
		return errors.New("编排服务已停止")
	}
	if o.lock != nil {
		return nil
	}
	if projectFile == "" {
		return errors.New("找不到配置目录")
	}
	o.path = filepath.Join(filepath.Dir(projectFile), "orchestration")
	if err := os.MkdirAll(o.path, 0700); err != nil {
		return err
	}
	file, err := os.OpenFile(o.orchestrationFile("owner.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	if err = lockAutomationOwner(file); err != nil {
		file.Close()
		return errors.New("其他应用实例正在管理本机编排，请在该实例中操作")
	}
	o.lock = file
	return nil
}
func (o *orchestrationStore) signal() {
	if o.changed != nil {
		close(o.changed)
	}
	o.changed = make(chan struct{})
	if o.notify != nil {
		o.notify()
	}
}
func (o *orchestrationStore) commit(change orchestration.Change, kind string, runs ...*OrchestrationRun) error {
	for _, r := range runs {
		snap := *r
		snap.Revision++
		data, err := json.Marshal(snap)
		if err != nil {
			return err
		}
		change.Records = append(change.Records, orchestration.Record{ID: r.ID, Request: r.Config.RequestID, Kind: kind, Snapshot: data, Imported: kind == "imported"})
	}
	if err := o.db.Commit(change); err != nil {
		return fmt.Errorf("无法保存编排记录：%w", err)
	}
	for _, r := range runs {
		r.Revision++
		delete(o.dirty, r.ID)
		if r.Execution != nil {
			o.touchExecutionRun(r)
		} else if o.journal != nil && kind != "imported" && kind != "recovered" {
			o.journal.recordOrchestration(r)
		}
	}
	o.signal()
	return nil
}
func (o *orchestrationStore) save(r *OrchestrationRun) error {
	err := o.commit(orchestration.Change{}, r.Status, r)
	if err != nil {
		o.dirty[r.ID] = true
	}
	return err
}
func (o *orchestrationStore) copy(run *OrchestrationRun) OrchestrationRun {
	r := run.snapshot()
	if o.dirty[run.ID] {
		r.Warning = "记录写入失败，目前仅保留在内存中，请检查磁盘空间和配置目录权限。"
	}
	return r
}
func validWorkerRun(r *OrchestrationRun, id string) bool {
	if !validAutomationID(id) || id != r.ID || !validAutomationID(r.Config.RequestID) || r.Depth < 1 || r.CreatedAt <= 0 || len(r.Workers) == 0 && !r.Manual || len(r.Workers) > workerLimit || len(r.Workers) != len(r.Config.Tasks) {
		return false
	}
	seen := map[string]bool{}
	for _, w := range r.Workers {
		if !validAutomationID(w.ID) || seen[w.ID] {
			return false
		}
		seen[w.ID] = true
	}
	return validateGraph(r.Config.Tasks) == nil
}
func (o *orchestrationStore) recover(r *OrchestrationRun, legacy bool) error {
	// Keep archived plugin snapshots intact. Recovery can write a revision,
	// resume verification, or make queued work available to a new window.
	if r.Execution != nil && !r.Execution.current() {
		return nil
	}
	kind := "recovered"
	now := time.Now().UnixMilli()
	if legacy {
		kind = "imported"
		r.Legacy = true
		r.Tasks = nil
		r.Messages = nil
		r.Dispatches = nil
		r.Gates = nil
		for i := range r.Workers {
			w := &r.Workers[i]
			w.TaskID = "task_" + rand.Text()
			w.DispatchID = ""
			w.TerminalID = ""
			w.SessionID = ""
			w.Owned = false
			w.Thread = nil
			r.Tasks = append(r.Tasks, OrchestrationTask{ID: w.TaskID, Status: w.Status, Result: w.Output})
		}
	}
	changed := legacy
	verificationPending := false
	for i := range r.Workers {
		w := &r.Workers[i]
		if r.Config.Tasks[i].Verification == nil {
			continue
		}
		if w.Verification != nil && w.Verification.Status == "running" {
			w.Verification.Status = "interrupted"
			w.Verification.Revision++
			changed = true
		}
		if r.CompletedAt == 0 && w.Status == "completed" {
			if done, _ := r.verificationState(i); !done {
				verificationPending = true
			}
		}
	}
	queuedExecution := false
	for i := range r.Workers {
		w := &r.Workers[i]
		if w.TerminalID != "" && w.ClosedAt == 0 {
			w.ResourceState = "release_unknown"
			w.ReleaseAt = 0
			w.Owned = false
			changed = true
		}
		if w.CompletedAt != 0 || r.Manual && w.DispatchID == "" {
			continue
		}
		// A persisted reservation has never launched a process. After restart it
		// can be claimed by a new window, but still requires a fresh visible pane.
		if !legacy && r.Execution != nil && !r.Execution.Scheduled && r.CompletedAt == 0 && w.StartedAt == 0 && w.Status == "queued" {
			queuedExecution = true
			continue
		}
		if d := r.dispatch(w.DispatchID); d != nil {
			if m, ok := r.reportFor(w.DispatchID); ok {
				m = r.executionReport(i, m)
				// Accepted CLI reports were committed before sending a wake to the
				// scheduler. A crash between those two steps must not lose the answer.
				w.Status, r.Tasks[i].Status, d.Status = "completed", "completed", "succeeded"
				if m.Outcome == "failed" {
					w.Status, r.Tasks[i].Status, d.Status = "failed", "failed", "failed"
					w.Error, d.Error = m.Body, m.Body
				}
				w.CompletedAt, d.CompletedAt = m.CreatedAt, m.CreatedAt
				w.Outcome, w.Output, d.Result, r.Tasks[i].Result = m.Outcome, m.Body, m.Body, m.Body
				w.StopReason, d.StopReason = "worker_done", "worker_done"
				if w.TerminalID == "" {
					w.ClosedAt = now
					w.ResourceState = "released"
				}
				changed = true
				continue
			}
		}
		w.Status = "cancelled"
		if r.Execution != nil && w.StartedAt != 0 {
			w.Status = "unconfirmed"
		}
		w.CompletedAt = now
		w.StopReason = "lost"
		w.Error = "上次退出时未确认工作者结果，未自动重发。请核对后再重试。"
		if r.Execution != nil && w.StartedAt == 0 {
			w.Error = "上次退出时尚未启动，可重新派发。"
		}
		if w.TerminalID == "" {
			w.ClosedAt = now
		}
		r.Tasks[i].Status = "failed"
		r.Tasks[i].Result = w.Error
		if d := r.dispatch(w.DispatchID); d != nil {
			d.CompletedAt = now
			d.Status = "failed"
			d.StopReason = "lost"
			d.Error = w.Error
		}
		changed = true
	}
	if r.CompletedAt == 0 && r.Manual {
		if _, updated := r.readyTasks(); updated {
			changed = true
		}
		if r.Status == "running" {
			r.Status = "active"
			changed = true
		}
	}
	for i := range r.Workers {
		if r.CompletedAt == 0 && r.Config.Tasks[i].Verification != nil && r.Workers[i].Status == "completed" {
			if done, _ := r.verificationState(i); !done {
				verificationPending = true
			}
		}
	}
	if verificationPending {
		r.CompletedAt = 0
		r.Status = "waiting"
		changed = true
	}
	if r.CompletedAt == 0 && !r.Manual && !queuedExecution && !verificationPending {
		r.CompletedAt = now
		r.Status = "failed"
		r.Error = "应用在执行期间退出，未自动重发。请核对结果后重新运行。"
		hasRecovery := slices.ContainsFunc(r.Config.Tasks, func(t WorkerTask) bool { return len(t.RecoveryOf) > 0 })
		allPassed := true
		for i, w := range r.Workers {
			done, failed := r.verificationState(i)
			if w.Status != "completed" || !done || failed {
				allPassed = false
				break
			}
		}
		if !legacy && (!hasRecovery && allPassed || hasRecovery && r.recoveredGraphSuccessful()) {
			r.Status = "completed"
			r.Error = ""
			r.Warning = "已从持久化回执恢复工作者结果，未重新调用协调者。"
		}
		for j := range r.Gates {
			g := &r.Gates[j]
			if g.ResolvedAt == 0 {
				g.Resolution = "cancelled"
				g.ResolvedAt = now
			}
		}
		changed = true
	}
	if changed {
		return o.commit(orchestration.Change{}, kind, r)
	}
	return nil
}
func (s *AppService) orchestrationLocked() (*orchestrationStore, error) {
	o := &s.orchestration

	if o.journal == nil && s.plugins != nil {
		o.journal = &s.plugins.journal
	}
	if err := o.open(s.Projects.File); err != nil {
		return nil, err
	}
	if o.ready {
		return o, nil
	}
	prefs, err := o.workerPreferences()
	if err != nil {
		return nil, err
	}
	if o.db == nil {
		o.db, err = orchstore.Open(o.path)
		if err != nil {
			return nil, err
		}
	}
	o.autoRelease = prefs.WorkerAutoReleaseEnabled
	o.runs = make(map[string]*OrchestrationRun)
	o.live = make(map[string]*orchestrationExecution)
	o.terminals = make(map[string]*automationTerminal)
	o.dirty = map[string]bool{}
	o.changed = make(chan struct{})
	o.warnings = nil
	rows, seen, err := o.db.Load()
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		var r OrchestrationRun
		if decodeExecutionRecord(row.Snapshot, &r) != nil || !validWorkerRun(&r, row.ID) || len(r.Tasks) != len(r.Workers) || r.Config.RequestID != row.Request {
			o.warnings = append(o.warnings, fmt.Sprintf("编排 %s 损坏，未载入", row.ID))
			continue
		}
		if err := o.recover(&r, false); err != nil {
			return nil, err
		}
		o.runs[r.ID] = &r
		o.touchExecutionRun(&r)
	}
	dir := o.orchestrationFile("runs")
	entries, err := os.ReadDir(dir)
	if err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	for _, e := range entries {
		id, ok := strings.CutSuffix(e.Name(), ".json")
		if !ok || !validAutomationID(id) || seen[id] {
			continue
		}
		var run OrchestrationRun
		info, err := e.Info()
		var data []byte
		if err == nil && info.Mode().IsRegular() && info.Size() <= 32<<20 {
			data, err = os.ReadFile(filepath.Join(dir, e.Name()))
		}
		if err != nil || !utf8.Valid(data) || decodeExecutionRecord(data, &run) != nil || !validWorkerRun(&run, id) {
			o.warnings = append(o.warnings, fmt.Sprintf("旧编排 %s 无效，已保留原文件", id))
			continue
		}
		if err := o.recover(&run, true); err != nil {
			o.warnings = append(o.warnings, fmt.Sprintf("旧编排 %s 导入失败：%v", id, err))
			continue
		}
		o.runs[id] = &run
	}
	o.lifetime, o.shutdown = context.WithCancel(context.Background())
	o.ready = true
	for _, run := range o.runs {
		if run.Execution.current() && !run.Execution.Scheduled && run.CompletedAt == 0 {
			s.scheduleLocked(run)
		}
	}
	o.releaseDue(time.Now().UnixMilli())
	return o, nil
}
func (s *AppService) OrchestrationEvents(after int64) ([]orchestration.Event, error) {
	s.orchestration.mu.Lock()
	defer s.orchestration.mu.Unlock()
	o, err := s.orchestrationLocked()
	if err != nil {
		return nil, err
	}
	// A page containing only private events must not hide later public ones.
	for {
		rows, err := o.db.Events(after)
		if err != nil || len(rows) == 0 {
			return rows, err
		}
		after = rows[len(rows)-1].Sequence
		rows = slices.DeleteFunc(rows, func(event orchestration.Event) bool { r := o.runs[event.RunID]; return r != nil && r.Execution != nil })
		if len(rows) != 0 {
			return rows, nil
		}
	}
}
func (o *orchestrationStore) releaseDue(now int64) {
	for _, r := range o.runs {
		if r.Execution != nil && !r.Execution.current() {
			continue
		}
		changed := false
		if o.autoRelease {
			for i := range r.Workers {
				w := &r.Workers[i]
				if w.CompletedAt != 0 && w.ClosedAt == 0 && !w.KeepOpen && w.ReleaseAt > 0 && w.ReleaseAt <= now {
					_ = o.releaseWorker(w, now)
					changed = true
				}
			}
		}
		if changed || o.dirty[r.ID] {
			_ = o.save(r)
		}
	}
}
func (o *orchestrationStore) rescheduleRelease(enabled bool, now time.Time) {
	o.autoRelease = enabled
	for _, r := range o.runs {
		if r.Execution != nil && !r.Execution.current() {
			continue
		}
		changed := false
		for i := range r.Workers {
			w := &r.Workers[i]
			if w.CompletedAt == 0 || w.ClosedAt != 0 || w.KeepOpen || w.ResourceState == "release_unknown" || w.ResourceState == "release_pending" {
				continue
			}
			w.ReleaseAt = 0
			if enabled {
				w.ReleaseAt = now.Add(workerReleaseDelay).UnixMilli()
			}
			changed = true
		}
		if changed {
			_ = o.save(r)
		}
	}
}

// Release the conversation surface only. Worktrees, changes and transcripts
// belong to the user and must survive both auto-close and application exit.
func ReleaseFinishedWorkers(s *AppService, now time.Time) {
	m := &s.orchestration
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.ready && !m.stopped {
		m.releaseDue(now.UnixMilli())
	}
}
func (s *AppService) ListOrchestrations() ([]OrchestrationSummary, error) {
	m := &s.orchestration
	m.mu.Lock()
	defer m.mu.Unlock()
	o, err := s.orchestrationLocked()
	if err != nil {
		return nil, err
	}
	o.releaseDue(time.Now().UnixMilli())
	list := make([]OrchestrationSummary, 0, len(o.runs))
	for _, r := range o.runs {
		if r.Execution != nil {
			continue
		}
		list = append(list, r.summary())
	}
	slices.SortFunc(list, func(a, b OrchestrationSummary) int {
		return cmp.Or(cmp.Compare(b.CreatedAt, a.CreatedAt), cmp.Compare(b.ID, a.ID))
	})
	return list, nil
}
func (s *AppService) ReadOrchestration(id string) (OrchestrationRun, error) {
	return s.readRun(id, false)
}

func (s *AppService) readRun(id string, includeExecutions bool) (OrchestrationRun, error) {
	m := &s.orchestration
	m.mu.Lock()
	defer m.mu.Unlock()
	o, err := s.orchestrationLocked()
	if err != nil {
		return OrchestrationRun{}, err
	}
	r := o.runs[id]
	if r == nil || r.Execution != nil && (!includeExecutions || !r.Execution.current()) {
		return OrchestrationRun{}, errRunGone
	}
	o.releaseDue(time.Now().UnixMilli())
	return o.copy(r), nil
}
func (s *AppService) DeleteOrchestration(id string) error {
	m := &s.orchestration
	m.mu.Lock()
	defer m.mu.Unlock()
	o, err := s.orchestrationLocked()
	if err != nil {
		return err
	}
	if o.runs[id] == nil || o.runs[id].Execution != nil {
		return errRunGone
	}
	if o.acceptance.busy(id) {
		return errors.New("请先停止正在执行的验收检查")
	}
	if o.live[id] != nil {
		return errors.New("请先取消正在执行的编排")
	}
	for _, w := range o.runs[id].Workers {
		if w.Owned && w.TerminalID != "" && w.ClosedAt == 0 {
			return errors.New("请先释放或接管保留的工作者终端")
		}
	}
	if err := o.commit(orchestration.Change{Delete: []string{id}}, "deleted"); err != nil {
		return err
	}
	delete(o.runs, id)
	delete(o.dirty, id)
	_ = os.RemoveAll(o.orchestrationFile("acceptance", id))
	return nil
}
func (s *AppService) SetWorkerDisposition(id, workerID, action string) error {
	m := &s.orchestration
	m.mu.Lock()
	defer m.mu.Unlock()
	o, err := s.orchestrationLocked()
	if err != nil {
		return err
	}
	r := o.runs[id]
	if r == nil || r.Execution != nil {
		return errRunGone
	}
	i := r.workerIndex(workerID)
	if i < 0 {
		return errWorkerGone
	}
	if r.Legacy {
		return errors.New("旧版编排记录只读")
	}
	w := &r.Workers[i]
	if w.ClosedAt != 0 || w.StopReason == "abandoned" || w.ResourceState == "release_unknown" && action != "close" {
		return errors.New("此会话已释放、解除派发或状态未知")
	}
	prev := *w
	if w.TakenOver || w.ResourceState == "transferred" {
		return errors.New("此会话已经移交")
	}
	switch action {
	case "keep":
		w.ResourceState = "retained"
		w.KeepOpen = true
		w.ClosedAt = 0
		w.ReleaseAt = 0
	case "auto":
		w.ResourceState = "reclaimable"
		w.KeepOpen = false
		w.ClosedAt = 0
		w.ReleaseAt = 0
		if o.autoRelease && w.CompletedAt != 0 {
			w.ReleaseAt = time.Now().Add(workerReleaseDelay).UnixMilli()
		}
	case "close":
		if w.CompletedAt == 0 {
			return errors.New("请先停止工作者")
		}
		if _, err := o.releasable(w); err != nil {
			return err
		}
		if w.Owned && w.TerminalID != "" {
			w.ResourceState = "release_pending"
			if err := o.save(r); err != nil {
				*w = prev
				return err
			}
		}
		err := o.releaseWorker(w, time.Now().UnixMilli())
		return errors.Join(err, o.save(r))
	default:
		return errors.New("工作者操作无效")
	}
	if err := o.save(r); err != nil {
		*w = prev
		return err
	}
	return nil
}
func (s *AppService) CancelOrchestration(id, workerID string) error {
	return s.cancelOrchestration(id, workerID, nil)
}
func (s *AppService) cancelOrchestration(id, workerID string, source *ExecutionRunSource) error {
	m := &s.orchestration
	m.mu.Lock()
	defer m.mu.Unlock()
	o, err := s.orchestrationLocked()
	if err != nil {
		return err
	}
	r := o.runs[id]
	if r == nil || !sameExecutionSource(r.Execution, source) {
		return errRunGone
	}
	return s.cancelRunLocked(r, workerID)
}
func (s *AppService) cancelRunLocked(r *OrchestrationRun, workerID string) error {
	o := &s.orchestration
	live := o.live[r.ID]
	if live == nil && r.Manual && r.CompletedAt == 0 && !r.Legacy {
		live = o.execution(r.ID)
	}
	if live == nil {
		return errors.New("这次编排已经结束")
	}
	if workerID != "" {
		i := r.workerIndex(workerID)
		if i < 0 {
			return errWorkerGone
		}
		if r.Workers[i].CompletedAt > 0 {
			return errors.New("工作者已经结束")
		}
		if a := live.workers[i]; a != nil {
			if a.reported {
				return errors.New("工作者已经提交结果")
			}
			a.cancelled = true
			a.cancel()
		} else {
			reason := "工作者已取消"
			if r.Execution != nil {
				reason = "已收到停止该任务的请求"
				if r.Workers[i].StartedAt == 0 {
					reason += "，任务尚未启动"
				}
			}
			r.markStopped(i, "cancelled", reason)
			_ = o.save(r)
		}
	}
	if workerID == "" {
		live.cancelled = true
		live.cancel()
	}
	for _, child := range o.runs {
		if child.Config.ParentRunID == r.ID && (workerID == "" || child.Config.ParentWorkerID == workerID) && o.live[child.ID] != nil && !o.live[child.ID].cancelled {
			_ = s.cancelRunLocked(child, "")
		}
	}
	s.scheduleLocked(r)
	return nil
}
func StopOrchestrations(s *AppService) {
	o := &s.orchestration
	o.mu.Lock()
	o.stopped = true
	if o.shutdown != nil {
		o.shutdown()
	}
	o.notify = nil
	for _, l := range o.live {
		l.cancelled = true
		l.cancel()
	}
	o.signal()
	o.mu.Unlock()
	o.wg.Wait()
	o.mu.Lock()
	defer o.mu.Unlock()
	for id, t := range o.terminals {
		if t.session.WindowID == -1 && !t.detached {
			t.session.closePTY()
		}
		delete(o.terminals, id)
	}
	if o.db != nil {
		o.db.Close()
		o.db = nil
	}
	if o.lock != nil {
		o.lock.Close()
		o.lock = nil
	}
}
func startOrchestrationService(s *AppService) func() {
	ctx, cancel := context.WithCancel(context.Background())
	changed := make(chan struct{}, 1)
	done := make(chan struct{})
	s.orchestration.mu.Lock()
	s.orchestration.notify = func() {
		select {
		case changed <- struct{}{}:
		default:
		}
	}
	s.orchestration.mu.Unlock()
	stopIPC, err := StartOrchestrationIPC(ctx, s)
	if err != nil {
		log.Printf("本机编排服务未启动：%v", err)
	}
	go func() {
		defer close(done)
		tick := time.NewTicker(10 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-changed:
				_ = OrchestrationChanged.Broadcast(true)
				if s.plugins != nil {
					s.plugins.signalApplicationExecutions()
				}
			case now := <-tick.C:
				ReleaseFinishedWorkers(s, now)
			}
		}
	}()
	return func() {
		cancel()
		if stopIPC != nil {
			stopIPC()
		}
		<-done
		StopOrchestrations(s)
	}
}

// A window reads an initial snapshot and sequence under the same lock. Later
// refreshes transfer only the current summaries for changed run IDs.
type OrchestrationUpdates struct {
	Activity []WorkerActivity       `json:"activity"`
	Cursor   int64                  `json:"cursor"`
	More     bool                   `json:"more"`
	Initial  bool                   `json:"initial"`
	Rows     []OrchestrationSummary `json:"rows"`
	Removed  []string               `json:"removed"`
}

func (s *AppService) OrchestrationUpdates(after int64) (OrchestrationUpdates, error) {
	s.orchestration.mu.Lock()
	defer s.orchestration.mu.Unlock()
	out := OrchestrationUpdates{Rows: []OrchestrationSummary{}, Removed: []string{}}
	o, err := s.orchestrationLocked()
	if err != nil {
		return out, err
	}
	tail, err := o.db.Cursor()
	if err != nil {
		return out, err
	}
	// Tool changes do not advance the persistent cursor. A fresh snapshot
	// also invalidates previous attempts on completion, cancellation or retry.
	out.Activity = []WorkerActivity{}
	for id, live := range o.live {
		if r := o.runs[id]; r != nil && r.Execution != nil {
			continue
		}
		for _, attempt := range live.workers {
			if attempt.activity.DispatchID != "" && !attempt.cancelled && !attempt.abandoned {
				out.Activity = append(out.Activity, attempt.activity)
			}
		}
	}
	if after < 0 || after > tail {
		out.Cursor, out.Initial = tail, true
		for _, r := range o.runs {
			if r.Execution != nil {
				continue
			}
			out.Rows = append(out.Rows, r.summary())
		}
		return out, nil
	}
	out.Cursor = after
	if after == tail {
		return out, nil
	}
	events, err := o.db.Events(after)
	if err != nil {
		return out, err
	}
	seen := map[string]bool{}
	for _, event := range events {
		out.Cursor = event.Sequence
		if seen[event.RunID] {
			continue
		}
		seen[event.RunID] = true
		if r := o.runs[event.RunID]; r != nil {
			if r.Execution != nil {
				continue
			}
			out.Rows = append(out.Rows, r.summary())
		} else {
			out.Removed = append(out.Removed, event.RunID)
		}
	}
	out.More = out.Cursor < tail
	return out, nil
}

// Resolve links at activation time so an old task ID follows its latest retry.
// A link never adopts, closes or writes to a background process.
type OrchestrationTaskLocation struct {
	RunID      string `json:"runId"`
	TerminalID string `json:"terminalId"`
}

func (s *AppService) ResolveOrchestrationTask(taskID string) (OrchestrationTaskLocation, error) {
	o := &s.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	var out OrchestrationTaskLocation
	if _, err := s.orchestrationLocked(); err != nil {
		return out, err
	}
	for _, r := range o.runs {
		if r.Execution != nil {
			continue
		}
		i := r.taskIndex(taskID)
		if i < 0 {
			continue
		}
		out.RunID = r.ID
		w := r.Workers[i]
		if w.TakenOver {
			out.TerminalID = w.TerminalID
		} else if t := o.terminals[w.TerminalID]; w.Attached && w.CompletedAt == 0 && t != nil && t.job.RunID == w.DispatchID {
			out.TerminalID = w.TerminalID
		}
		return out, nil
	}
	return out, errWorkerGone
}
