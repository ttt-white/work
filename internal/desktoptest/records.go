package desktoptest

import (
	"crypto/rand"
	"crypto/sha256"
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

// Records are keyed by the installation source and verified project identity.
// The native application name, title, selector text and inputs belong only to
// the transient session. No free-form error text is written to the timeline.
type Scheme struct {
	ID       string     `json:"id"`
	Name     string     `json:"name"`
	Revision int        `json:"revision"`
	Updated  int64      `json:"updated"`
	Steps    []Template `json:"steps"`
}
type Row struct {
	RowID    string `json:"rowId"`
	Seq      int    `json:"seq"`
	Line     int    `json:"line"`
	Action   string `json:"action"`
	Status   string `json:"status"`
	At       int64  `json:"at"`
	Duration int64  `json:"duration"`
	Category string `json:"category,omitempty"`
}
type Run struct {
	ID       string `json:"runId"`
	Status   string `json:"status"`
	Started  int64  `json:"started"`
	Duration int64  `json:"duration"`
	Total    int    `json:"total"`
	Current  int    `json:"current"`
	Revision int    `json:"revision,omitempty"`
	Modified bool   `json:"modified,omitempty"`
	Rows     []Row  `json:"rows"`
	Unsaved  bool   `json:"unsaved,omitempty"`
}
type entry struct {
	Run
	RequestHash string `json:"requestHash"`
	PreviewHash string `json:"previewHash"`
}
type records struct {
	plugin string
	Plans  []Scheme `json:"plans"`
	Runs   []*entry `json:"runs"`
}

var errStorage = errors.New("无法读写本机测试记录，请检查存储空间后重试")
var errConflict = errors.New("方案已在其他窗口更改，请刷新方案库或另存为新方案")

func digest(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}
func (r *entry) active() bool {
	return r.Status == "queued" || r.Status == "running" || r.Status == "stopping"
}
func (r *entry) snapshot() Run { v := r.Run; v.Rows = slices.Clone(r.Rows); return v }
func (r *entry) skip(reason string) {
	for i := range r.Rows {
		row := &r.Rows[i]
		switch row.Status {
		case "pending":
			row.Status = "skipped"
			row.Category = reason
		case "running":
			row.Status = "unknown"
			row.Category = "unconfirmed"
			r.Status = "unknown"
		}
	}
}
func (db *records) lookup(id, request string) *entry {
	hash := digest(request)
	for _, r := range db.Runs {
		if request != "" && r.RequestHash == hash || id != "" && r.ID == id {
			return r
		}
	}
	return nil
}
func (db *records) version(id string, version int) bool {
	if id == "" {
		return version == 0
	}
	return slices.ContainsFunc(db.Plans, func(p Scheme) bool { return p.ID == id && p.Revision == version })
}

// Compare only the saved template. Filling in a blank is expected and
// never changes the saved revision or sends a value to the review dialog.
func (db *records) modified(id string, steps []Step) bool {
	if id == "" {
		return false
	}
	for _, plan := range db.Plans {
		if plan.ID == id {
			return !slices.EqualFunc(plan.Steps, steps, func(a Template, b Step) bool { return a.Action == b.Action && a.Name == b.Name })
		}
	}
	return true
}

// Forget is called after the workbench has committed an uninstall. The only
// directory touched is this plugin's hashed namespace. A late run receipt
// retains its old database pointer and cannot write into a new installation.
func (m *Manager) Forget(plugin string) error {
	if plugin == "" || m.root == "" {
		return errStorage
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.picking != nil && m.picking.owner.Plugin == plugin {
		m.picking = nil
	}
	if s := m.current; s != nil && s.owner.Plugin == plugin {
		m.cancelLocked(s, errExpired)
	}
	for scope, db := range m.projects {
		if db.plugin == plugin {
			delete(m.projects, scope)
		}
	}
	if os.RemoveAll(filepath.Join(m.root, digest(plugin))) != nil {
		return errStorage
	}
	return nil
}

func (m *Manager) load(owner Owner) (*records, error) {
	scope := owner.Scope
	if db := m.projects[scope]; db != nil {
		if db.plugin != owner.Plugin {
			return nil, errDenied
		}
		return db, nil
	}
	db := &records{plugin: owner.Plugin, Plans: []Scheme{}, Runs: []*entry{}}
	path := filepath.Join(m.root, digest(owner.Plugin), digest(scope)+".json")
	data, err := os.ReadFile(path)
	if err == nil {
		if len(data) > 16<<20 || json.Unmarshal(data, db) != nil {
			return nil, errStorage
		}
		for _, r := range db.Runs {
			if r == nil || len(r.Rows) > 40 || !token.MatchString(r.ID) {
				return nil, errStorage
			}
			if r.active() {
				r.Status = "stopped"
				r.skip("interrupted")
			}
		}
	} else if !os.IsNotExist(err) {
		return nil, errStorage
	}
	m.projects[scope] = db
	return db, nil
}
func (m *Manager) persist(scope string, db *records) error {
	dir := filepath.Join(m.root, digest(db.plugin))
	if m.root == "" || m.projects[scope] != db || os.MkdirAll(dir, 0700) != nil {
		return errStorage
	}
	data, err := json.Marshal(db)
	if err != nil || len(data) > 16<<20 {
		return errStorage
	}
	f, err := os.CreateTemp(dir, ".desktop-*")
	if err != nil {
		return errStorage
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	closed := f.Close()
	if err != nil || closed != nil || os.Rename(f.Name(), filepath.Join(dir, digest(scope)+".json")) != nil {
		return errStorage
	}
	return nil
}
func (m *Manager) updatePlan(scope string, db *records, in Scheme, remove bool) (any, error) {
	if !db.version(in.ID, in.Revision) {
		return nil, errConflict
	}
	next := make([]Scheme, 0, len(db.Plans)+1)
	if !remove {
		if in.Name == "" || strings.TrimSpace(in.Name) != in.Name || !clean(in.Name) || utf8.RuneCountInString(in.Name) > 80 || len(in.Steps) < 1 || len(in.Steps) > 40 {
			return nil, errInvalid
		}
		for _, s := range in.Steps {
			if !validStep(s.Action, s.Name) {
				return nil, errInvalid
			}
		}
		for _, p := range db.Plans {
			if p.ID != in.ID && p.Name == in.Name {
				return nil, errors.New("已存在同名方案，请更换名称")
			}
		}
		if in.ID == "" {
			in.ID = rand.Text()
		}
		in.Revision++
		in.Updated = time.Now().UnixMilli()
		next = append(next, in)
	} else if in.ID == "" {
		return nil, errInvalid
	}
	for _, p := range db.Plans {
		if p.ID != in.ID {
			next = append(next, p)
		}
	}
	before := db.Plans
	db.Plans = next
	if err := m.persist(scope, db); err != nil {
		db.Plans = before
		return nil, err
	}
	if remove {
		return true, nil
	}
	return in, nil
}
func (m *Manager) saveRun(scope string, db *records, r *entry) error {
	r.Unsaved = false
	err := m.persist(scope, db)
	if err != nil {
		r.Unsaved = true
	}
	return err
}
func (db *records) list(cursor, size int) any {
	if size < 1 || size > 50 {
		size = 30
	}
	start := min(max(0, cursor), len(db.Runs))
	items := []Run{}
	for _, r := range db.Runs[start:min(start+size, len(db.Runs))] {
		item := r.Run
		item.Rows = nil
		items = append(items, item)
	}
	return object{"items": items, "total": len(db.Runs)}
}

// Remain below the normal host envelope, including escaped selector names.
// The next cursor is always a forward offset, never an application handle.
func (db *records) schemes(cursor int) object {
	start := min(max(0, cursor), len(db.Plans))
	items := []Scheme{}
	size := 0
	for _, scheme := range db.Plans[start:] {
		encoded, _ := json.Marshal(scheme)
		if len(items) > 0 && (size+len(encoded) > 120<<10 || len(items) == 50) {
			break
		}
		size += len(encoded) + 1
		scheme.Steps = slices.Clone(scheme.Steps)
		items = append(items, scheme)
	}
	result := object{"items": items, "total": len(db.Plans)}
	if next := start + len(items); next < len(db.Plans) {
		result["next"] = next
	}
	return result
}
