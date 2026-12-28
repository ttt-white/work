package backend

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// User documents live outside the plugin registry. Only fresh events from an
// active grant are recorded. No chat history or project directory is scanned.
const worklogCapability = "worklog:manage"

var errWorklogDenied = errors.New("请先授权此版本访问本机工作日志")
var errWorklogChanged = errors.New("日志已在其他窗口更新，请保留草稿并重新加载")

type workEntry struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Project string `json:"project"`
	Title   string `json:"title"`
	Status  string `json:"status"`
	Request string `json:"request,omitempty"`
	Result  string `json:"result,omitempty"`
	At      int64  `json:"at"`
}

// Only the trusted renderer receives these fields. They never enter the
// iframe, Markdown or model input. A caller cannot supply a target path.
type workRoute struct {
	Kind    string `json:"kind"`
	Path    string `json:"path,omitempty"`
	Tab     string `json:"tab,omitempty"`
	Session string `json:"session,omitempty"`
	Message string `json:"message,omitempty"`
	Run     string `json:"run,omitempty"`
	Task    string `json:"task,omitempty"`
}
type workDay struct {
	Date     string      `json:"date"`
	Revision int         `json:"revision"`
	Summary  string      `json:"summary"`
	Notes    string      `json:"notes"`
	Edited   bool        `json:"edited"`
	Preview  string      `json:"preview"`
	Entries  []workEntry `json:"entries"`
}
type journalFile struct {
	workDay
	Routes map[string]workRoute `json:"routes"`
}
type workCard struct {
	Date    string `json:"date"`
	Count   int    `json:"count"`
	Text    string `json:"text"`
	Notes   bool   `json:"notes"`
	Preview bool   `json:"preview"`
}
type journalGrant struct {
	hash  string
	since int64
	ctx   context.Context
	stop  context.CancelFunc
	// A board is persisted on every chat, mail and control event. Skip
	// unchanged work rather than re-reading the day for every worker.
	seen map[string]workEntry
}
type workJournal struct {
	mu      sync.Mutex
	root    string
	active  map[string]*journalGrant
	busy    map[string]chan struct{}
	wake    chan struct{}
	warning map[string]bool
}

func (j *workJournal) init(base string) {
	j.root = filepath.Join(base, "worklogs")
	j.busy = map[string]chan struct{}{}
	j.wake = make(chan struct{}, 1)
	j.warning = map[string]bool{}
}
func (j *workJournal) configure(installed map[string]PluginInstall) {
	j.mu.Lock()
	defer j.mu.Unlock()
	next := map[string]*journalGrant{}
	for key, i := range installed {
		if !i.Enabled || !i.has(worklogCapability) || i.WorklogSince <= 0 || len(i.Current.Manifest.Problems) > 0 || i.Current.Manifest.Execution != "sandboxed-ui" {
			continue
		}
		hash := i.Current.Manifest.Hash
		if prev := j.active[key]; prev != nil && prev.hash == hash && prev.since == i.WorklogSince {
			next[key] = prev
			continue
		}
		ctx, stop := context.WithCancel(context.Background())
		next[key] = &journalGrant{hash: hash, since: i.WorklogSince, ctx: ctx, stop: stop, seen: make(map[string]workEntry)}
	}
	for k, g := range j.active {
		if g != next[k] {
			g.stop()
		}
	}
	j.active = next
}
func (j *workJournal) enabled() bool { j.mu.Lock(); defer j.mu.Unlock(); return len(j.active) > 0 }
func (j *workJournal) access(key, hash string) (*journalGrant, error) {
	g := j.active[key]
	if g == nil || g.hash != hash {
		return nil, errWorklogDenied
	}
	return g, nil
}
func (j *workJournal) signal() {
	select {
	case j.wake <- struct{}{}:
	default:
	}
}
func (s *PluginService) watchJournal() {
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-s.journal.wake:
			s.mu.Lock()
			for id, f := range s.frames {
				if isPanelSurface(f.surface) && s.db.Installed[f.key].WorklogSince > 0 && s.db.Installed[f.key].has(worklogCapability) {
					s.sendFrameLocked(id, "worklog.changed", struct{}{})
				}
			}
			s.mu.Unlock()
		}
	}
}
func workDate(t int64) string { return time.UnixMilli(t).Local().Format(time.DateOnly) }
func validWorkDate(date string) bool {
	t, e := time.Parse(time.DateOnly, date)
	return e == nil && t.Year() >= 1 && t.Format(time.DateOnly) == date
}
func (j *workJournal) path(key, date string) (string, error) {
	if !validWorkDate(date) || !filepath.IsAbs(j.root) || key == "" || filepath.Base(key) != key || !filepath.IsLocal(key) || key == "." {
		return "", errors.New("工作日志目录或日期无效")
	}
	for _, dir := range []string{j.root, filepath.Join(j.root, key)} {
		if info, err := os.Lstat(dir); (!os.IsNotExist(err) && err != nil) || info != nil && !info.IsDir() {
			return "", errors.New("工作日志目录不可用")
		}
	}
	return filepath.Join(j.root, key, date+".json"), nil
}
func (j *workJournal) read(key, date string) (journalFile, error) {
	var d journalFile
	path, err := j.path(key, date)
	if err != nil {
		return d, err
	}
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return journalFile{workDay: workDay{Date: date, Entries: []workEntry{}}, Routes: map[string]workRoute{}}, nil
	}
	if err != nil || !info.Mode().IsRegular() {
		return d, errors.New("无法读取工作日志")
	}
	data, err := os.ReadFile(path)
	if err != nil || json.Unmarshal(data, &d) != nil || d.Date != date || d.Routes == nil || d.Entries == nil {
		return journalFile{}, errors.New("工作日志文件损坏或无法读取，已保留原文件")
	}
	return d, nil
}
func (j *workJournal) write(key string, d journalFile) error {
	path, err := j.path(key, d.Date)
	if err != nil {
		return err
	}
	data, err := json.Marshal(d)
	if err != nil || writeAppSettings(path, data) != nil {
		return errors.New("工作日志保存失败，请检查磁盘空间和目录权限")
	}
	j.signal()
	return nil
}
func (j *workJournal) day(key, hash, date string) (workDay, error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if _, err := j.access(key, hash); err != nil {
		return workDay{}, err
	}
	d, err := j.read(key, date)
	return d.workDay, err
}
func (j *workJournal) source(key, hash, date, id string) (workRoute, error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if _, err := j.access(key, hash); err != nil {
		return workRoute{}, err
	}
	d, err := j.read(key, date)
	if err != nil {
		return workRoute{}, err
	}
	route, ok := d.Routes[id]
	if !ok {
		return workRoute{}, errors.New("找不到这条记录的来源")
	}
	return route, nil
}
func (j *workJournal) month(key, hash, month string) (any, error) {
	first, err := time.Parse("2006-01", month)
	if err != nil || first.Year() < 1 {
		return nil, errors.New("月份无效")
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if _, err = j.access(key, hash); err != nil {
		return nil, err
	}
	cards := []workCard{}
	unavailable := 0
	for t := first; t.Month() == first.Month(); t = t.AddDate(0, 0, 1) {
		d, e := j.read(key, t.Format(time.DateOnly))
		if e != nil {
			unavailable++
			continue
		}
		text := cmp.Or(strings.TrimSpace(d.Summary), strings.TrimSpace(d.Notes))
		if text == "" && len(d.Entries) > 0 {
			text = d.Entries[0].Title
		}
		if text != "" || d.Preview != "" {
			cards = append(cards, workCard{d.Date, len(d.Entries), clipWorkText(strings.Join(strings.Fields(text), " "), 95), d.Notes != "", d.Preview != ""})
		}
	}
	warning := ""
	if j.warning[key] {
		warning = "部分工作记录未能保存，请检查本机存储空间"
	}
	if unavailable > 0 {
		warning = fmt.Sprintf("有 %d 天的日志无法读取，原文件已保留", unavailable)
	}
	return map[string]any{"cards": cards, "warning": warning}, nil
}

type workEdit struct {
	Date     string  `json:"date"`
	Revision int     `json:"revision"`
	Notes    *string `json:"notes,omitempty"`
	Summary  *string `json:"summary,omitempty"`
	Decision string  `json:"decision,omitempty"`
}

func (j *workJournal) edit(key, hash string, p workEdit) (workDay, error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if _, err := j.access(key, hash); err != nil {
		return workDay{}, err
	}
	d, err := j.read(key, p.Date)
	if err != nil {
		return workDay{}, err
	}
	if d.Revision != p.Revision {
		return workDay{}, errWorklogChanged
	}
	for _, v := range []*string{p.Summary, p.Notes} {
		if v != nil && (len(*v) > 48<<10 || !utf8.ValidString(*v) || strings.ContainsRune(*v, 0)) {
			return workDay{}, errors.New("内容无效或单个分区超过 48 KiB")
		}
	}
	if p.Notes != nil {
		d.Notes = *p.Notes
	}
	if p.Summary != nil && d.Summary != *p.Summary {
		d.Summary = *p.Summary
		d.Edited = true
	}
	if p.Decision != "" {
		if d.Preview == "" || p.Summary != nil || (p.Decision != "accept" && p.Decision != "dismiss") {
			return workDay{}, errors.New("新版预览已失效")
		}
		if p.Decision == "accept" {
			d.Summary = d.Preview
			d.Edited = false
		}
		d.Preview = ""
	}
	d.Revision++
	return d.workDay, j.write(key, d)
}
func (j *workJournal) put(key, date string, e workEntry, route workRoute) error {
	d, err := j.read(key, date)
	if err != nil {
		return err
	}
	idx := slices.IndexFunc(d.Entries, func(v workEntry) bool { return v.ID == e.ID })
	if idx < 0 {
		d.Entries = append(d.Entries, e)
	} else {
		// Reopening a completed run after an app restart must not erase its
		// captured final answer. The live capture isn't kept in run snapshots.
		if e.Kind == "orchestration" && e.Result == "" && e.At == d.Entries[idx].At && e.Status == d.Entries[idx].Status {
			e.Result = d.Entries[idx].Result
		}
		if d.Entries[idx] == e && d.Routes[e.ID] == route {
			return nil
		}
		d.Entries[idx] = e
	}
	d.Routes[e.ID] = route
	slices.SortStableFunc(d.Entries, func(a, b workEntry) int { return cmp.Compare(b.At, a.At) })
	return j.write(key, d)
}
func (j *workJournal) record(start int64, e workEntry, route workRoute) {
	if start <= 0 || e.ID == "" || e.At < start {
		return
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	for key, g := range j.active {
		if start < g.since || (e.Kind == "orchestration" && g.seen[e.ID] == e) {
			continue
		}
		date := workDate(e.At)
		if original := workDate(start); original != date {
			// A task spanning midnight has one start and one completion. Do not
			// insert a new entry for an earlier day when the app returns.
			if d, err := j.read(key, original); err == nil && d.Routes[e.ID].Kind != "" {
				prior := e
				prior.At = start
				prior.Status = "continued"
				prior.Result = ""
				if j.put(key, original, prior, route) != nil {
					j.warning[key] = true
					j.signal()
				}
			}
		}
		if j.put(key, date, e, route) != nil {
			j.warning[key] = true
			j.signal()
		} else if e.Kind == "orchestration" {
			if len(g.seen) >= 1024 {
				clear(g.seen)
			}
			g.seen[e.ID] = e
		}
	}
}
