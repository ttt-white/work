package desktoptest

import (
	"context"
	"crypto/rand"
	"errors"
	"slices"
	"time"
)

func viewPage(s *session, start int) ComputerView {
	v := s.view
	end := min(len(v.Controls), start+48)
	v.Controls = slices.Clone(v.Controls[start:end])
	v.Next = 0
	if v.Controls == nil {
		v.Controls = []ComputerControl{}
	}
	if end < len(s.view.Controls) {
		v.Next = end
	}
	s.next = v.Next
	return v
}
func (m *Manager) read(ctx context.Context, o Owner, p params) (any, error) {
	m.mu.Lock()
	s := m.current
	if m.closed || o.revoked() || s == nil || !s.owner.same(o) || s.id != p.SessionID || s.busy || s.ctx.Err() != nil || p.Cursor < 0 || p.Cursor != 0 && p.Cursor != s.next {
		m.mu.Unlock()
		return nil, errExpired
	}
	if !m.granted() {
		m.cancelLocked(s, errDenied)
		m.mu.Unlock()
		return nil, errDenied
	}
	if p.Cursor != 0 {
		page := viewPage(s, p.Cursor)
		m.mu.Unlock()
		return page, nil
	}
	s.busy = true
	// Shutdown must wait for a live AX read as well as running batches.
	m.wg.Add(1)
	defer m.wg.Done()
	s.plan = nil
	s.view = ComputerView{}
	s.next = 0
	m.mu.Unlock()
	// Never hold the manager's mutex while waiting on another application.
	read, cancel := context.WithTimeout(s.ctx, 6*time.Second)
	defer cancel()
	stop := context.AfterFunc(ctx, cancel)
	defer stop()
	var err error
	if s.window == nil {
		s.window, err = s.app.open()
	}
	var view ComputerView
	if err == nil {
		view, err = s.window.read(read)
	}
	if err == nil {
		err = read.Err()
	}
	if err == nil && !m.granted() {
		err = errDenied
	}
	if err == nil && (!o.valid() || len(view.Controls) > 240 || len(view.Window) > 4096) {
		err = errWindowChanged
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	s.busy = false
	if s.ctx.Err() != nil || ctx.Err() != nil {
		err = errExpired
	}
	if err != nil {
		m.releaseLocked(s)
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, errors.New("读取窗口超时，请缩小内容范围后重试")
		}
		return nil, err
	}
	s.view = view
	m.expireLocked(s, 5*time.Minute)
	return viewPage(s, 0), nil
}
func (m *Manager) startLocked(s *session, pv *preview, db *records) (any, error) {
	r := &entry{Run: Run{ID: rand.Text(), Status: "queued", Started: time.Now().UnixMilli(), Total: len(pv.steps), Revision: pv.version, Modified: pv.modified}, RequestHash: digest(pv.request), PreviewHash: digest(pv.id)}
	for i, step := range pv.steps {
		r.Rows = append(r.Rows, Row{RowID: rand.Text(), Seq: i + 1, Line: step.Line, Action: step.Action, Status: "pending"})
	}
	// Persist a receipt before any native action. An interrupted process can
	// surface uncertainty, but never replays this request on restart.
	before := db.Runs
	db.Runs = append([]*entry{r}, before[:min(len(before), 499)]...)
	if err := m.saveRun(s.owner.Scope, db, r); err != nil {
		db.Runs = before
		m.releaseLocked(s)
		return nil, errors.New("无法保存运行凭据，已取消执行")
	}
	s.timer.Stop()
	s.run = r
	s.busy = true
	s.view = ComputerView{}
	m.wg.Go(func() { m.execute(s, db, pv) })
	return object{"runId": r.ID}, nil
}
func signal(o Owner) {
	if o.Changed != nil {
		o.Changed()
	}
}
func pause(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return context.Cause(ctx)
	case <-t.C:
		return nil
	}
}
func (m *Manager) ready(ctx context.Context, s *session) error {
	if cause := context.Cause(s.ctx); cause != nil {
		return cause
	}
	if ctx.Err() != nil {
		return errOffline
	}
	if !s.owner.valid() {
		return errExpired
	}
	if !m.granted() {
		return errDenied
	}
	return nil
}
func (m *Manager) step(ctx context.Context, s *session, step Step, db *records, revision *preview) error {
	deadline := time.Now().Add(3 * time.Second)
	for {
		if err := m.ready(ctx, s); err != nil {
			return err
		}
		read, cancel := context.WithTimeout(ctx, 6*time.Second)
		v, err := s.window.read(read)
		if err == nil {
			err = read.Err()
		}
		cancel()
		if stopped := m.ready(ctx, s); stopped != nil {
			return stopped
		}
		if err != nil {
			return err
		}
		index, err := controlIndex(v, step)
		if err == errMissing && !v.Truncated && time.Now().Before(deadline) {
			if err := pause(ctx, 200*time.Millisecond); err != nil {
				if reason := m.ready(ctx, s); reason != nil {
					return reason
				}
				return err
			}
			continue
		}
		if err != nil {
			return err
		}
		m.mu.Lock()
		valid := db.version(revision.planID, revision.version)
		m.mu.Unlock()
		if !valid {
			return errConflict
		}
		if err = m.ready(ctx, s); err != nil {
			return err
		}
		// Consume exactly this observation. The native driver rechecks owner,
		// window, kind and name immediately before the single AX operation.
		err = s.window.act(ctx, index, step.Action, step.Value)
		if err != nil && step.Action != "check" && (errors.Is(err, context.DeadlineExceeded) || errors.Is(err, errUnconfirmed)) {
			return errUnconfirmed
		}
		return err
	}
}
func result(err error) (string, string) {
	switch {
	case err == nil:
		return "passed", ""
	case errors.Is(err, errUnconfirmed):
		return "unknown", "unconfirmed"
	case errors.Is(err, errDenied):
		return "stopped", "denied"
	case errors.Is(err, errOffline):
		return "stopped", "offline"
	case errors.Is(err, errConflict):
		return "stopped", "revision"
	case errors.Is(err, errExpired):
		return "stopped", "hidden"
	case errors.Is(err, errStopped), errors.Is(err, context.Canceled):
		return "stopped", "stopped"
	case errors.Is(err, errWindowChanged):
		return "failed", "changed"
	case errors.Is(err, errTruncated):
		return "failed", "truncated"
	case errors.Is(err, errAmbiguous):
		return "failed", "ambiguous"
	case errors.Is(err, errBoundary):
		return "failed", "boundary"
	case errors.Is(err, errMissing):
		return "failed", "missing"
	case errors.Is(err, context.DeadlineExceeded):
		return "failed", "timeout"
	default:
		return "failed", "control"
	}
}
func (m *Manager) execute(s *session, db *records, pv *preview) {
	r := s.run
	scope := s.owner.Scope
	ctx := s.ctx
	var failure error
	defer func() {
		m.mu.Lock()
		r.Status, _ = result(failure)
		reason := "previous"
		if r.Status == "stopped" {
			_, reason = result(failure)
		}
		r.skip(reason)
		r.Duration = max(0, time.Now().UnixMilli()-r.Started)
		_ = m.saveRun(scope, db, r)
		m.releaseLocked(s)
		m.mu.Unlock()
		signal(s.owner)
	}()
	signal(s.owner)
	if m.acquire != nil {
		var release func()
		ctx, release, failure = m.acquire(ctx, s.owner, r.ID)
		if failure != nil {
			if s.ctx.Err() != nil {
				failure = context.Cause(s.ctx)
			} else {
				failure = errOffline
			}
			return
		}
		defer release()
	}
	for i, step := range pv.steps {
		if failure = m.ready(ctx, s); failure != nil {
			return
		}
		m.mu.Lock()
		if s.ctx.Err() != nil || !db.version(pv.planID, pv.version) {
			failure = context.Cause(s.ctx)
			if failure == nil {
				failure = errConflict
			}
			m.mu.Unlock()
			return
		}
		r.Status = "running"
		r.Current = i + 1
		row := &r.Rows[i]
		row.At = time.Now().UnixMilli()
		row.Status = "running"
		if err := m.saveRun(scope, db, r); err != nil {
			row.Status = "stopped"
			row.Category = "interrupted"
			failure = errStopped
			m.mu.Unlock()
			return
		}
		m.mu.Unlock()
		signal(s.owner)
		failure = m.step(ctx, s, step, db, pv)
		m.mu.Lock()
		row.Duration = max(0, time.Now().UnixMilli()-row.At)
		row.Status, row.Category = result(failure)
		r.Duration = max(0, time.Now().UnixMilli()-r.Started)
		m.mu.Unlock()
		if failure != nil {
			return
		}
		if i+1 < len(pv.steps) {
			if failure = pause(ctx, 180*time.Millisecond); failure != nil {
				if s.ctx.Err() == nil {
					failure = errOffline
				}
				return
			}
		}
	}
}
