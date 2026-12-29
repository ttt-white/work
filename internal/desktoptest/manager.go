package desktoptest

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type object = map[string]any

// Owner is built exclusively from the trusted host frame, never the request.
type Owner struct {
	Scope, Frame, Plugin, Hash, Epoch string
	Generation                        uint64
	Granted                           bool
	Valid                             func() bool
	// Revoked is a lock-free check used after obtaining the manager lock.
	// Valid takes the workbench lock and may only be called outside it.
	Revoked func() bool
	Changed func()
}

func (o Owner) same(other Owner) bool {
	return o.Scope == other.Scope && o.Frame == other.Frame && o.Plugin == other.Plugin && o.Hash == other.Hash && o.Epoch == other.Epoch && o.Generation == other.Generation
}
func (o Owner) revoked() bool { return o.Revoked != nil && o.Revoked() }
func (o Owner) valid() bool   { return o.Granted && !o.revoked() && o.Valid != nil && o.Valid() }

type picker struct {
	owner   Owner
	ticket  string
	until   time.Time
	choices map[string]computerChoice
}
type preview struct {
	id, planID, request, ticket string
	version                     int
	modified                    bool
	until                       time.Time
	steps                       []Step
}
type session struct {
	owner  Owner
	id     string
	app    computerChoice
	window computerWindow
	view   ComputerView
	next   int
	plan   *preview
	ctx    context.Context
	cancel context.CancelCauseFunc
	timer  *time.Timer
	busy   bool
	run    *entry
}

// Acquire reserves capacity in the shared scheduler, when installed. A service
// disconnect must cancel the lease. The local controller is always exclusive.
type Acquire func(ctx context.Context, owner Owner, id string) (lease context.Context, release func(), err error)
type Manager struct {
	mu       sync.Mutex
	root     string
	projects map[string]*records
	picking  *picker
	current  *session
	granted  func() bool
	choices  func() ([]computerChoice, error)
	acquire  Acquire
	wg       sync.WaitGroup
	closed   bool
}

func New(root string, acquire Acquire) *Manager {
	return &Manager{root: root, projects: map[string]*records{}, granted: authorized, choices: computerChoices, acquire: acquire}
}
func (m *Manager) Close() {
	m.mu.Lock()
	m.closed = true
	m.picking = nil
	m.cancelLocked(m.current, errExpired)
	m.mu.Unlock()
	m.wg.Wait()
}
func (m *Manager) Detach(frame string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.picking != nil && m.picking.owner.Frame == frame {
		m.picking = nil
	}
	if s := m.current; s != nil && s.owner.Frame == frame {
		m.cancelLocked(s, errExpired)
	}
}
func (m *Manager) cancelLocked(s *session, cause error) {
	if s == nil || m.current != s {
		return
	}
	s.cancel(cause)
	if s.run != nil && s.run.active() {
		s.run.Status = "stopping"
	}
	if !s.busy {
		m.releaseLocked(s)
	}
}
func (m *Manager) releaseLocked(s *session) {
	if s.timer != nil {
		s.timer.Stop()
	}
	s.cancel(errExpired)
	if s.window != nil {
		s.window.close()
		s.window = nil
	}
	s.plan = nil
	s.view = ComputerView{}
	if m.current == s {
		m.current = nil
	}
}
func (m *Manager) expireLocked(s *session, d time.Duration) {
	if s.timer != nil {
		s.timer.Stop()
	}
	var timer *time.Timer
	timer = time.AfterFunc(d, func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if s.timer == timer && s.run == nil {
			m.cancelLocked(s, errExpired)
		}
	})
	s.timer = timer
}

type params struct {
	Kind, SessionID, PlanID, PreviewID, RequestID, RunID, RowID, ID, Name string
	Version, Cursor, Size, Revision                                       int
	Steps                                                                 json.RawMessage
	Current                                                               bool
}

func decode(data []byte, dst any) error {
	if !utf8.Valid(data) || len(data) > 128<<10 {
		return errInvalid
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if d.Decode(dst) != nil || d.Decode(new(any)) != io.EOF {
		return errInvalid
	}
	return nil
}

// Call is a fixed, schema-checked surface. Resolve is not an iframe method.
func (m *Manager) Call(ctx context.Context, o Owner, method string, data []byte) (any, error) {
	var p params
	if o.Scope == "" || o.Frame == "" || ctx.Err() != nil || decode(data, &p) != nil || p.Kind != "desktop" {
		return nil, errInvalid
	}
	if o.revoked() {
		return nil, errExpired
	}
	if method == "testing.desktop.status" {
		return object{"platform": runtime.GOOS, "version": systemVersion(), "supported": runtime.GOOS == "darwin", "authorized": m.granted(), "granted": o.Granted}, nil
	}
	if !o.valid() {
		return nil, errDenied
	}
	if method == "testing.desktop.select" {
		return m.selectApp(ctx, o)
	}
	if method == "testing.desktop.read" {
		return m.read(ctx, o, p)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || o.revoked() {
		return nil, errExpired
	}
	s := m.current
	if method == "testing.desktop.close" {
		if s != nil && s.owner.same(o) && s.id == p.SessionID {
			m.cancelLocked(s, errStopped)
		}
		return true, nil
	}
	db, err := m.load(o)
	if err != nil {
		return nil, err
	}
	switch method {
	case "testing.assets.list":
		return db.schemes(p.Cursor), nil
	case "testing.assets.save", "testing.assets.delete":
		in := Scheme{ID: p.ID, Name: p.Name, Revision: p.Revision}
		if method == "testing.assets.save" && decode(p.Steps, &in.Steps) != nil {
			return nil, errInvalid
		}
		return m.updatePlan(o.Scope, db, in, method == "testing.assets.delete")
	case "testing.reports.list":
		return db.list(p.Cursor, p.Size), nil
	case "testing.runs.get":
		if p.Current && p.RunID == "" && p.RequestID == "" {
			if len(db.Runs) == 0 {
				return nil, nil
			}
			return db.Runs[0].snapshot(), nil
		}
		if (p.RunID == "") == (p.RequestID == "") {
			return nil, errInvalid
		}
		r := db.lookup(p.RunID, p.RequestID)
		if r == nil {
			return nil, errors.New("未找到本次运行，请核对运行记录")
		}
		return r.snapshot(), nil
	case "testing.runs.stop":
		r := db.lookup(p.RunID, "")
		if r == nil {
			return nil, errInvalid
		}
		if s != nil && s.owner.Scope == o.Scope && s.run == r {
			m.cancelLocked(s, errStopped)
		}
		return true, nil
	case "testing.desktop.retryRecord":
		r := db.lookup(p.RunID, "")
		if r == nil || r.active() {
			return nil, errInvalid
		}
		return true, m.saveRun(o.Scope, db, r)
	case "testing.replay.list":
		r := db.lookup(p.RunID, "")
		if r == nil || p.RowID != r.ID || p.Cursor < 0 || p.Cursor > len(r.Rows) || p.Size < 0 {
			return nil, errInvalid
		}
		items := []object{}
		end := len(r.Rows)
		if p.Size > 0 && p.Size < end-p.Cursor {
			end = p.Cursor + p.Size
		}
		for _, row := range r.Rows[p.Cursor:end] {
			items = append(items, object{"seq": row.Seq, "source": "desktop", "title": verbs[row.Action], "duration": row.Duration, "at": row.At, "status": row.Status, "category": row.Category})
		}
		page := object{"items": items, "total": len(r.Rows)}
		if end < len(r.Rows) {
			page["nextCursor"] = end
		}
		return page, nil
	case "testing.runs.preview":
		if s == nil || !s.owner.same(o) || s.id != p.SessionID || s.busy || s.ctx.Err() != nil || s.window == nil || s.next != 0 || len(s.view.Controls) == 0 {
			return nil, errExpired
		}
		s.plan = nil
		var steps []Step
		if decode(p.Steps, &steps) != nil {
			return nil, errInvalid
		}
		if err := validate(steps); err != nil {
			return nil, err
		}
		if !db.version(p.PlanID, p.Version) {
			return nil, errConflict
		}
		for _, step := range steps {
			_, problem := controlIndex(s.view, step)
			if problem != nil && (problem != errMissing || step.Name == "") {
				return nil, fmt.Errorf("第 %d 行 · %w", step.Line, problem)
			}
		}
		pv := &preview{id: rand.Text(), planID: p.PlanID, version: p.Version, modified: db.modified(p.PlanID, steps), until: time.Now().Add(2 * time.Minute), steps: steps}
		s.plan = pv
		m.expireLocked(s, 2*time.Minute)
		return object{"previewId": pv.id, "expires": pv.until.UnixMilli(), "total": len(steps)}, nil
	case "testing.runs.start":
		if !token.MatchString(p.RequestID) || !token.MatchString(p.PreviewID) {
			return nil, errInvalid
		}
		if r := db.lookup("", p.RequestID); r != nil {
			if r.PreviewHash != digest(p.PreviewID) {
				return nil, errInvalid
			}
			return object{"runId": r.ID}, nil
		}
		if s == nil || !s.owner.same(o) || s.busy || s.ctx.Err() != nil || s.plan == nil || s.plan.id != p.PreviewID || time.Now().After(s.plan.until) {
			return nil, errExpired
		}
		pv := s.plan
		if pv.ticket != "" {
			return nil, errors.New("本次预览正在确认，请勿重复提交")
		}
		if !db.version(pv.planID, pv.version) {
			return nil, errConflict
		}
		if !m.granted() {
			m.cancelLocked(s, errDenied)
			return nil, errDenied
		}
		pv.ticket = rand.Text()
		pv.request = p.RequestID
		rows := []string{}
		for i, step := range pv.steps {
			text := fmt.Sprintf("%d. %s", i+1, verbs[step.Action])
			if step.Name != "" {
				text += "「" + step.Name + "」"
			}
			if step.Action == "fill" {
				text += fmt.Sprintf(" · %d 字 · 覆盖原内容", utf8.RuneCountInString(step.Value))
			}
			rows = append(rows, text)
		}
		return object{"ticket": pv.ticket, "review": "run", "app": s.app.name, "window": s.view.Window, "steps": rows, "version": pv.version, "modified": pv.modified}, nil
	}
	return nil, errInvalid
}
func (m *Manager) selectApp(ctx context.Context, o Owner) (any, error) {
	if !m.granted() {
		return nil, errDenied
	}
	choices, err := m.choices()
	if err != nil {
		return nil, err
	}
	if !o.valid() || ctx.Err() != nil {
		return nil, errExpired
	}
	slices.SortStableFunc(choices, func(a, b computerChoice) int { return strings.Compare(a.name, b.name) })
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || o.revoked() || !m.granted() {
		return nil, errExpired
	}
	if s := m.current; s != nil {
		if s.busy || !s.owner.same(o) {
			return nil, errBusy
		}
		m.releaseLocked(s)
	}
	if m.picking != nil && time.Now().Before(m.picking.until) && !m.picking.owner.same(o) {
		return nil, errBusy
	}
	pick := &picker{o, rand.Text(), time.Now().Add(90 * time.Second), map[string]computerChoice{}}
	items := []object{}
	for _, c := range choices {
		if c.name == "" || len(c.name) > 512 || !clean(c.name) {
			continue
		}
		key := rand.Text()
		pick.choices[key] = c
		items = append(items, object{"id": key, "name": c.name})
	}
	if len(items) == 0 {
		return nil, errors.New("没有可选的应用，请先打开测试应用")
	}
	m.picking = pick
	time.AfterFunc(time.Until(pick.until), func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.picking == pick {
			m.picking = nil
		}
	})
	return object{"ticket": pick.ticket, "review": "select", "choices": items}, nil
}

// Resolve consumes a trusted workbench decision. Both the ticket and the
// unselected application list stay outside the plugin's message channel.
func (m *Manager) Resolve(o Owner, ticket, choice string, approved bool) (any, error) {
	if !o.valid() || ticket == "" {
		return nil, errExpired
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || o.revoked() {
		return nil, errExpired
	}
	if p := m.picking; p != nil && p.ticket == ticket && p.owner.same(o) {
		m.picking = nil
		if !approved {
			return nil, nil
		}
		c, ok := p.choices[choice]
		if !ok || time.Now().After(p.until) || m.current != nil || !m.granted() {
			return nil, errExpired
		}
		ctx, cancel := context.WithCancelCause(context.Background())
		s := &session{owner: o, id: rand.Text(), app: c, ctx: ctx, cancel: cancel}
		m.current = s
		m.expireLocked(s, 5*time.Minute)
		return object{"sessionId": s.id, "app": c.name}, nil
	}
	s := m.current
	if s == nil || s.busy || !s.owner.same(o) || s.plan == nil || s.plan.ticket != ticket || s.ctx.Err() != nil {
		return nil, errExpired
	}
	pv := s.plan
	s.plan = nil
	if !approved {
		m.releaseLocked(s)
		return nil, errors.New("已取消执行")
	}
	db := m.projects[o.Scope]
	if choice != "" || time.Now().After(pv.until) || !m.granted() || db == nil || !db.version(pv.planID, pv.version) || db.lookup("", pv.request) != nil {
		m.releaseLocked(s)
		return nil, errExpired
	}
	return m.startLocked(s, pv, db)
}
