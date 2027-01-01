package backend

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
	"ttjl/work/internal/desktoptest"
	"ttjl/work/internal/plugins"
	"ttjl/work/internal/plugins/protocol"
	"ttjl/work/packages/plugin-sdk"
)

var PluginsChanged = mygo.NewEvent[bool]("plugins-changed")
var errPluginDesktop = errors.New("插件仅支持本机桌面工作台")
var errPluginChanged = errors.New("插件、项目或窗口已更改，请重新操作")
var errPluginExpired = errors.New("插件请求已过期或已处理")

type PluginGrant struct {
	Capability string `json:"capability"`
}
type PluginLog struct {
	Time    int64  `json:"time"`
	Key     string `json:"key"`
	Message string `json:"message"`
}
type PluginTransition struct {
	Action  string           `json:"action"`
	Release *plugins.Release `json:"release,omitempty"`
}
type PluginPresentation struct {
	Panel    string `json:"panel"`
	Allocate bool   `json:"allocate"`
}
type PluginInstall struct {
	WorkerRecovery   *PluginWorkerRecovery `json:"workerRecovery,omitempty"`
	Presentation     *PluginPresentation   `json:"presentation,omitempty"`
	Transition       *PluginTransition     `json:"transition,omitempty"`
	Badge            int                   `json:"badge,omitempty"`
	Draining         string                `json:"draining,omitempty"`
	UpdateError      string                `json:"updateError,omitempty"`
	UpdateFailedAt   int64                 `json:"updateFailedAt,omitempty"`
	WorklogSince     int64                 `json:"worklogSince,omitempty"`
	Current          plugins.Release       `json:"current"`
	Previous         *plugins.Release      `json:"previous,omitempty"`
	Update           *plugins.Release      `json:"update,omitempty"`
	Enabled          bool                  `json:"enabled"`
	DisabledFeatures map[string]bool       `json:"disabledFeatures,omitempty"`
	Directories      []pluginDirectory     `json:"directories,omitempty"`
	ProjectLinks     []string              `json:"projectLinks,omitempty"`
	ReactTrustHash   string                `json:"reactTrustHash,omitempty"`
	Trusted          bool                  `json:"trusted"`
	Running          bool                  `json:"running"`
	Grants           []PluginGrant         `json:"grants"`
	Denied           []string              `json:"denied,omitempty"`
	Settings         map[string]string     `json:"settings"`
	Status           []PluginStatus        `json:"status,omitempty"`
}
type PluginCatalog struct {
	revision uint64            // Distinguishes a removed catalog from a newly added one at the same URL.
	Commit   string            `json:"commit,omitempty"`
	Counts   map[string]int64  `json:"counts,omitempty"`
	URL      string            `json:"url"`
	Ref      string            `json:"ref"`
	Checked  int64             `json:"checked"`
	Warning  string            `json:"warning"`
	Releases []plugins.Release `json:"releases"`
}
type PluginSnapshot struct {
	SDKFile           string            `json:"sdkFile,omitempty"`
	CheckingCatalog   string            `json:"checkingCatalog,omitempty"`
	IsolationReady    bool              `json:"isolationReady"`
	CheckingIsolation bool              `json:"checkingIsolation"`
	IsolationProblem  string            `json:"isolationProblem"`
	Installed         []PluginInstall   `json:"installed"`
	Bundles           []plugins.Release `json:"bundles"`
	Catalogs          []PluginCatalog   `json:"catalogs"`
	Logs              []PluginLog       `json:"logs"`
	Selected          map[string]string `json:"selected"`
	Project           string            `json:"project"`
	Identity          string            `json:"identity"`
	Epoch             string            `json:"epoch"`
	Checking          bool              `json:"checking"`
	Checked           int64             `json:"checked"`
	AutoCheck         bool              `json:"autoCheck"`
}
type pluginState struct {
	Version     int
	Installed   map[string]PluginInstall
	Catalogs    []PluginCatalog
	Logs        []PluginLog
	Selected    map[string]string
	VMInstances map[string]string
	AutoCheck   bool
	Checked     int64
	Private     map[string]map[string]string
}

type PluginReview struct {
	ID       string          `json:"id"`
	Release  plugins.Release `json:"release"`
	Replaces string          `json:"replaces"`
}
type pluginStaging struct {
	review   PluginReview
	tree     *plugins.Tree
	prevHash string
	scope    pluginScope
	revision uint64
	expires  time.Time
}
type PluginService struct {
	traySnapshot             atomic.Pointer[pluginTraySnapshot]
	trayDirty                chan struct{}
	backgroundWorkers        map[*pluginWorker]bool
	actionReviews            map[string]actionReview
	webTimed                 map[string]webOwner
	webClockDone             chan struct{}
	webTests                 *webRuntime
	webReviews               map[string]webTicket
	webProjects              map[string]webOwner
	webOwners                map[string]webOwner
	desktopTests             *desktoptest.Manager
	journal                  workJournal
	app                      *AppService
	mu                       sync.Mutex
	vmMu                     sync.Mutex
	root                     string
	versions                 string
	db                       pluginState
	lock                     *os.File
	loaded, checking, closed bool
	checkingCatalog          string
	catalogSerial            uint64
	queuedCatalogs           []string
	changed                  func()
	staged                   map[int]pluginStaging
	pending                  map[string]pluginPending
	drains                   map[string]bool
	starting                 map[string]*pluginWorker
	workerRetries            map[string]context.CancelFunc
	workers                  map[string]*pluginWorker
	revisions                map[string]uint64
	windows                  map[int]*mygo.Window
	startedScopes            map[int]pluginScope
	typography               map[int]json.RawMessage
	frames                   map[string]pluginFrame
	nativeViews              map[string]*pluginNativeView
	logsChanged              bool
	isolation                pluginIsolation
	ctx                      context.Context
	cancel                   context.CancelFunc
	wg                       sync.WaitGroup
}

func NewPluginService(app *AppService) *PluginService {
	ctx, cancel := context.WithCancel(context.Background())
	s := &PluginService{app: app, ctx: ctx, cancel: cancel, staged: map[int]pluginStaging{}, pending: map[string]pluginPending{}, workers: map[string]*pluginWorker{}, revisions: map[string]uint64{}, windows: map[int]*mygo.Window{}, typography: map[int]json.RawMessage{}, frames: map[string]pluginFrame{}}
	if app.Projects.File != "" {
		// Keep the registry, package cache and private data in one protocol namespace.
		s.root = filepath.Join(filepath.Dir(app.Projects.File), "plugins", fmt.Sprintf("api-%d", protocol.Number()))
		s.versions = filepath.Join(s.root, "versions")
		s.webTests = newWebRuntime(filepath.Join(s.root, "testing-web"))
		s.webTimed = map[string]webOwner{}
		s.webClockDone = make(chan struct{})
		go func() { defer close(s.webClockDone); s.webClock() }()
		s.webReviews = map[string]webTicket{}
		s.webProjects = map[string]webOwner{}
		s.webOwners = map[string]webOwner{}
		s.desktopTests = desktoptest.New(filepath.Join(s.root, "testing-desktop"), nil)
	}
	app.plugins = s
	s.journal.init(s.root)
	return s
}
func (s *PluginService) caller(ctx context.Context) (int, error) {
	w := mygo.CallerWindow(ctx)
	if w == nil || w.IsDestroyed() || mygo.CallerPage(ctx) != w.Page() || workspaceWindowID(ctx) != w.ID() || s.app.remote != nil && s.app.remote.window(ctx) != "" {
		return 0, errPluginDesktop
	}
	switch runtime.GOOS {
	case "darwin", "windows", "linux":
		return w.ID(), ctx.Err()
	}
	return 0, errPluginDesktop
}
func (s *PluginService) start() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.initIsolationLocked()
	s.changed = func() { _ = PluginsChanged.Broadcast(true) }
	// Restore opted-in collectors before the first scheduled job. A new
	// profile still creates no plugin data until its first local visit.
	if _, err := os.Stat(filepath.Join(s.root, "registry.json")); s.root != "" && err == nil {
		_ = s.openLocked()
	}
	s.trayDirty = make(chan struct{}, 1)
	s.refreshTrayLocked()
	s.wg.Go(s.watchTray)
	s.wg.Go(s.restoreApplicationServices)
	s.wg.Go(s.watchJournal)
	s.wg.Go(s.watch)
}
func (s *PluginService) closeWindow(id int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.staged, id)
	for token, review := range s.actionReviews {
		if review.window == id {
			delete(s.actionReviews, token)
		}
	}
	delete(s.windows, id)
	delete(s.startedScopes, id)
	s.stopNativeLocked(func(v *pluginNativeView) bool { return v.scope.window == id })
	for _, w := range s.workers {
		w.mu.Lock()
		for token, c := range w.connections {
			if c.scope.window == id {
				delete(w.connections, token)
			}
		}
		w.mu.Unlock()
	}
	s.stopEditorsLocked(func(r pluginPending) bool { return r.scope.window == id })
	delete(s.typography, id)
	s.invalidateFramesLocked(func(f pluginFrame) bool { return f.scope.window == id })
	for k, r := range s.pending {
		if r.scope.window == id {
			s.retireLocked(k)
		}
	}
	for k, w := range s.workers {
		if !w.application && w.scope.window == id {
			s.stopLocked(k)
		}
	}
}
func (s *PluginService) shutdown() {
	s.mu.Lock()
	s.closed = true
	s.refreshTrayLocked()
	// Application services own child processes. Give them the same bounded
	// drain on normal exit before cancelling the Worker process context.
	var services []*pluginWorker
	for _, w := range s.workers {
		if w.application && w.running() && !w.drained {
			w.draining = true
			services = append(services, w)
		}
	}
	s.mu.Unlock()
	var draining sync.WaitGroup
	for _, w := range services {
		draining.Go(func() {
			_, _ = w.call(context.Background(), "service.drain", map[string]string{"reason": "quit"}, 10*time.Second)
		})
	}
	draining.Wait()
	s.mu.Lock()
	s.stopNativeLocked(func(*pluginNativeView) bool { return true })
	s.journal.configure(nil)
	s.stopEditorsLocked(func(pluginPending) bool { return true })
	s.cancel()
	for k := range s.workers {
		s.stopLocked(k)
	}
	for id := range s.pending {
		s.retireLocked(id)
	}
	clear(s.windows)
	clear(s.frames)
	s.flushLogsLocked()
	clear(s.staged)
	s.mu.Unlock()
	if s.webClockDone != nil {
		<-s.webClockDone
	}
	if s.desktopTests != nil {
		s.desktopTests.Close()
	}
	if s.webTests != nil {
		s.webTests.close()
	}
	s.wg.Wait()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.lock != nil {
		s.lock.Close()
		s.lock = nil
	}
}

// The desktop client expects arrays. Older cached manifests may omit empty
// fields, especially when an unsupported installation cannot be parsed again.
func ensurePluginSlice[T any](items *[]T) {
	if *items == nil {
		*items = []T{}
	}
}

func normalizeCachedManifest(m *plugins.Manifest) {
	if m.Name == "" {
		m.Name = m.Key
	}
	ensurePluginSlice(&m.Problems)
	ensurePluginSlice(&m.Kinds)
	ensurePluginSlice(&m.Capabilities)
	ensurePluginSlice(&m.Items)
	ensurePluginSlice(&m.Tasks)
	ensurePluginSlice(&m.Images)
	for i := range m.Items {
		ensurePluginSlice(&m.Items[i].Extensions)
		ensurePluginSlice(&m.Items[i].Filenames)
		ensurePluginSlice(&m.Items[i].Faces)
	}
	if listing := m.Listing; listing != nil {
		ensurePluginSlice(&listing.Categories)
		ensurePluginSlice(&listing.Contributes)
		ensurePluginSlice(&listing.FileTypes)
		ensurePluginSlice(&listing.ThemePreview)
	}
}

// openLocked is lazy. No local data, background checks or Worker starts on a
// renderer-only, mobile or remote visit.
func (s *PluginService) openLocked() error {
	if s.closed || s.root == "" {
		return errPluginDesktop
	}
	if s.loaded {
		return nil
	}
	if err := os.MkdirAll(s.versions, 0700); err != nil {
		return err
	}
	if s.lock == nil {
		lock, err := os.OpenFile(filepath.Join(s.root, "owner.lock"), os.O_RDWR|os.O_CREATE, 0600)
		if err != nil {
			return err
		}
		if lockAutomationOwner(lock) != nil {
			lock.Close()
			return errors.New("其他 Work 实例正在管理插件")
		}
		s.lock = lock
		// Only the registry owner may clean up runtimes left by an interrupted exit.
		s.cleanNativeCacheLocked()
	}
	data, err := os.ReadFile(filepath.Join(s.root, "registry.json"))
	db := pluginState{Version: -1} // A missing version must not decode as protocol zero.
	fresh := errors.Is(err, os.ErrNotExist)
	if fresh {
		db = pluginState{
			Version: protocol.Number(), AutoCheck: true,
			Installed: map[string]PluginInstall{}, Private: map[string]map[string]string{},
			Selected: map[string]string{}, Logs: []PluginLog{},
			Catalogs: []PluginCatalog{{URL: workCatalogURL, Ref: "main", Releases: []plugins.Release{}}},
		}
	} else if err != nil {
		return err
	} else if json.Unmarshal(data, &db) != nil || db.Version != protocol.Number() || db.Installed == nil || db.Selected == nil || db.Private == nil {
		return errors.New("插件配置已损坏或版本不兼容，已保留原文件")
	}
	ensurePluginSlice(&db.Catalogs)
	ensurePluginSlice(&db.Logs)
	for i := range db.Catalogs {
		catalog := &db.Catalogs[i]
		ensurePluginSlice(&catalog.Releases)
		for j := range catalog.Releases {
			normalizeCachedManifest(&catalog.Releases[j].Manifest)
		}
	}
	accessChanged := false
	for key, item := range db.Installed {
		item.Running = false
		ensurePluginSlice(&item.Grants)
		if item.Settings == nil {
			item.Settings = map[string]string{}
		}
		if item.Previous != nil && item.Previous.Manifest.CheckRuntime() != nil {
			item.Previous = nil
			accessChanged = true
		}
		if item.Previous != nil {
			normalizeCachedManifest(&item.Previous.Manifest)
		}
		if item.Update != nil && item.Update.Manifest.CheckRuntime() != nil {
			item.Update = nil
			accessChanged = true
		}
		if item.Update != nil {
			normalizeCachedManifest(&item.Update.Manifest)
		}
		r, _, e := item.Current.Verify(s.versions)
		if e != nil || r.Manifest.Key != key {
			accessChanged = accessChanged || item.Enabled || item.Trusted || item.ReactTrustHash != "" || item.Transition != nil
			item.Transition, item.Draining = nil, ""
			item.Enabled = false
			item.Trusted = false
			item.ProjectLinks = nil
			item.Directories = nil
			item.ReactTrustHash = ""
			normalizeCachedManifest(&item.Current.Manifest)
			item.Current.Manifest.Problems = []string{"已安装文件损坏，请卸载后重新安装或回滚"}
			if errors.Is(e, plugins.ErrUnsupportedManifest) {
				item.Current.Manifest.Problems = []string{e.Error()}
			}
		} else {
			item.Current = r
			if len(adaptIsolation(r, true).Manifest.Problems) > 0 {
				item.Enabled = false
			}
		}
		db.Installed[key] = item
	}
	if fresh || accessChanged {
		if err := s.persistLocked(db); err != nil {
			return err
		}
	}
	s.db = db
	s.loaded = true
	s.journal.configure(db.Installed)
	return nil
}

func freshInstall(r plugins.Release) PluginInstall {
	i := PluginInstall{Current: r, Enabled: true, Settings: map[string]string{}, DisabledFeatures: disabledFeatures(r.Manifest, PluginInstall{})}
	i.defaultAccess()
	return i
}

// A previous protocol must not supply preferences, access decisions or a
// rollback target. All supported version changes share this policy.
func replaceInstall(r plugins.Release, old PluginInstall) PluginInstall {
	if old.Current.Manifest.CheckRuntime() != nil {
		return freshInstall(r)
	}
	next := PluginInstall{
		Current: r, Previous: &old.Current, Enabled: old.Enabled, Denied: old.Denied,
		Settings: retainSettings(r.Manifest, old.Settings), DisabledFeatures: disabledFeatures(r.Manifest, old),
		WorklogSince: old.WorklogSince,
	}
	next.defaultAccess()
	return next
}

// Keep refusals even while a release no longer declares a capability. Never
// mutate the slice held by earlier snapshots or an in-flight installation.
func (i *PluginInstall) setDenied(name string, denied bool) {
	if slices.Contains(i.Denied, name) == denied {
		return
	}
	i.Denied = slices.Clone(i.Denied)
	if denied {
		i.Denied = append(i.Denied, name)
	} else {
		i.Denied = slices.DeleteFunc(i.Denied, func(v string) bool { return v == name })
	}
}

func (i *PluginInstall) defaultAccess() {
	m := i.Current.Manifest
	i.Trusted = defaultWorkerTrust(m) && !slices.Contains(i.Denied, "trust:worker")
	i.ReactTrustHash = ""
	i.Grants = []PluginGrant{}
	// Installed plugins use their declared capabilities without a separate
	// native execution grant. Processes start only when their page opens.
	if len(m.Problems) != 0 {
		i.WorklogSince = 0
		return
	}
	if !slices.Contains(i.Denied, "trust:react") && (m.Execution == "trusted-ui" || slices.ContainsFunc(m.Items, func(c plugins.Contribution) bool {
		return c.Kind == "panels" && (c.Frame == "react" || c.LeftSidebarFrame == "react")
	})) {
		i.ReactTrustHash = m.Hash
	}
	for _, capability := range m.Capabilities {
		if pluginGlobalCapability(capability) && !slices.Contains(i.Denied, capability) {
			i.Grants = append(i.Grants, PluginGrant{Capability: capability})
		}
	}
	if !i.has(worklogCapability) || slices.Contains(i.Denied, worklogCapability) {
		i.WorklogSince = 0
	} else if i.WorklogSince == 0 {
		i.WorklogSince = time.Now().UnixMilli()
	}
}
func defaultWorkerTrust(m plugins.Manifest) bool {
	return m.Execution == "trusted-worker" && m.Main != "" && len(m.Problems) == 0
}
func (s *PluginService) persistLocked(db pluginState) error {
	data, err := json.Marshal(db)
	if err != nil {
		return err
	}
	if err = writeAppSettings(filepath.Join(s.root, "registry.json"), data); err != nil {
		return err
	}
	s.db = db
	s.journal.configure(db.Installed)
	return nil
}
func (s *PluginService) notifyLocked() {
	s.refreshTrayLocked()
	if s.changed != nil && !s.closed {
		s.changed()
	}
}
func (s *PluginService) logLocked(key, message string) {
	s.db.log(key, message)
	s.logsChanged = true
}
func (s *PluginService) flushLogsLocked() {
	if !s.logsChanged || !s.loaded {
		return
	}
	if err := s.persistLocked(s.db); err == nil {
		s.logsChanged = false
	}
	s.notifyLocked()
}
func (db *pluginState) log(key, message string) {
	if len(message) > 2048 {
		message = message[:2048] + "…"
	}
	db.Logs = append([]PluginLog{{time.Now().UnixMilli(), key, message}}, db.Logs[:min(299, len(db.Logs))]...)
}

// All nested values are immutable once published. Clone only the containers
// being changed so readers in other windows see an atomic snapshot.
func (s *PluginService) nextLocked() pluginState {
	db := s.db
	db.Installed = maps.Clone(db.Installed)
	db.Selected = maps.Clone(db.Selected)
	db.Catalogs = slices.Clone(db.Catalogs)
	db.Private = maps.Clone(db.Private)
	return db
}
func (s *PluginService) commitLocked(db pluginState, key, message string, invalidate bool) error {
	if message != "" {
		db.log(key, message)
	}
	if invalidate {
		for kind, v := range db.Selected {
			if strings.HasPrefix(v, key+"/") {
				item, ok := db.Installed[key]
				_, err := item.Current.Manifest.Find(kind, strings.TrimPrefix(v, key+"/"))
				if !ok || !item.Enabled || err != nil || !item.featureEnabled(kind, strings.TrimPrefix(v, key+"/")) {
					delete(db.Selected, kind)
				}
			}
		}
	}
	if err := s.persistLocked(db); err != nil {
		return err
	}
	if invalidate {
		s.revisions[key]++
		s.stopNativeLocked(func(v *pluginNativeView) bool { return v.key == key })
		s.revokeActionsLocked(key, "")
		s.webRevokeLocked(key)
		for id, f := range s.frames {
			if f.key == key {
				s.invalidateDesktopLocked(id, f)
			}
		}
		s.stopEditorsLocked(func(r pluginPending) bool { return r.key == key })
		s.invalidateFramesLocked(func(f pluginFrame) bool {
			item := db.Installed[key]
			return f.key == key && (!item.Enabled || item.Current.Manifest.Hash != f.hash || f.react && !item.trustsReact())
		})
		for id, r := range s.pending {
			if r.key == key {
				s.retireLocked(id)
			}
		}
		s.stopLocked(key)
	}
	s.notifyLocked()
	return nil
}
func (s *PluginService) releaseLocked(hash string) {
	if hash == "" {
		return
	}
	for _, i := range s.db.Installed {
		if i.Current.Manifest.Hash == hash || i.Previous != nil && i.Previous.Manifest.Hash == hash || i.Transition != nil && i.Transition.Release != nil && i.Transition.Release.Manifest.Hash == hash {
			return
		}
	}
	_ = plugins.RemoveVersion(s.versions, hash)
}
func (s *PluginService) currentLocked(key, hash string, active bool) (PluginInstall, error) {
	if err := s.openLocked(); err != nil {
		return PluginInstall{}, err
	}
	i, ok := s.db.Installed[key]
	if !ok || hash != i.Current.Manifest.Hash || active && (!i.Enabled || len(i.Current.Manifest.Problems) > 0) {
		return PluginInstall{}, errPluginChanged
	}
	return i, nil
}
func (s *PluginService) List(ctx context.Context) (PluginSnapshot, error) {
	id, err := s.caller(ctx)
	if err != nil {
		return PluginSnapshot{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err = s.openLocked(); err != nil {
		return PluginSnapshot{}, err
	}
	if s.db.AutoCheck && time.Since(time.UnixMilli(s.db.Checked)) >= 24*time.Hour && !s.checking {
		s.beginCheckLocked("")
	}
	s.windows[id] = mygo.CallerWindow(ctx)
	s.resumeEditorsLocked()
	scope := s.scope(id)
	s.pruneScopeLocked(scope)
	if previous, ok := s.startedScopes[id]; !ok || previous != scope {
		if s.startedScopes == nil {
			s.startedScopes = map[int]pluginScope{}
		}
		s.startedScopes[id] = scope
		window := mygo.CallerWindow(ctx)
		s.wg.Go(func() { s.restoreWindowWorkers(scope, window) })
	}
	return s.snapshotLocked(id), nil
}
func (s *PluginService) snapshotLocked(id int) PluginSnapshot {
	scope := s.scope(id)
	out := PluginSnapshot{CheckingCatalog: s.checkingCatalog, IsolationReady: s.isolation.ready, CheckingIsolation: s.isolation.checking, IsolationProblem: s.isolation.problem, Installed: []PluginInstall{}, Bundles: []plugins.Release{}, Catalogs: slices.Clone(s.db.Catalogs), Selected: s.db.Selected, Logs: s.db.Logs, Project: scope.path, Identity: scope.identity, Epoch: scope.epoch, Checking: s.checking, Checked: s.db.Checked, AutoCheck: s.db.AutoCheck}
	out.SDKFile = pluginsdk.Filename()
	for n, cat := range out.Catalogs {
		cat.Releases = slices.Clone(cat.Releases)
		for j, r := range cat.Releases {
			cat.Releases[j] = adaptIsolation(r, s.isolation.ready)
		}
		out.Catalogs[n] = cat
	}
	for _, k := range slices.Sorted(maps.Keys(s.db.Installed)) {
		i := s.db.Installed[k]
		w := s.workers[k]
		i.Running = w != nil && (w.application || w.scope == scope) && w.running()
		if i.Running {
			if w.draining {
				i.Draining = "正在等待已接收任务完成"
			}
			i.Status = slices.Clone(w.status)
		}
		if i.Current.Manifest.Execution == plugins.ExecutionTrustedNative {
			i.Running = s.nativeRunningLocked(k, scope)
		}
		out.Installed = append(out.Installed, i)
	}
	return out
}
func (s *PluginService) ChooseFolder(ctx context.Context) (string, error) {
	if _, err := s.caller(ctx); err != nil {
		return "", err
	}
	dirs, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: mygo.CallerWindow(ctx), Title: "选择插件目录", Directory: true, ButtonLabel: "检查插件"})
	if err != nil || len(dirs) == 0 {
		return "", err
	}
	return dirs[0], nil
}
func (s *PluginService) findLocked(key, hash string, source plugins.Source) (plugins.Release, bool) {
	for _, catalog := range s.db.Catalogs {
		for _, r := range catalog.Releases {
			if r.Source.Kind == "catalog" && r.Source.Catalog == catalog.URL && r.Manifest.Key == key && r.Manifest.Hash == hash && r.Source == source {
				return r, true
			}
		}
	}
	return plugins.Release{}, false
}
func (s *PluginService) Inspect(ctx context.Context, source plugins.Source, key, hash string) (PluginReview, error) {
	id, err := s.caller(ctx)
	if err != nil {
		return PluginReview{}, err
	}
	s.mu.Lock()
	if err = s.openLocked(); err != nil {
		s.mu.Unlock()
		return PluginReview{}, err
	}
	scope := s.scope(id)
	var pin *plugins.Release
	if source.Kind == "catalog" {
		r, ok := s.findLocked(key, hash, source)
		if !ok {
			s.mu.Unlock()
			return PluginReview{}, errPluginChanged
		}
		pin = &r
	}
	s.mu.Unlock()
	r, t, err := plugins.Inspect(ctx, source, pin)
	if err != nil {
		return PluginReview{}, err
	}
	if _, err = s.caller(ctx); err != nil {
		return PluginReview{}, err
	}
	if needsIsolation(r.Manifest) {
		if err = s.checkIsolation(ctx); err != nil {
			return PluginReview{}, err
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if scope != s.scope(id) || key != "" && r.Manifest.Key != key || hash != "" && r.Manifest.Hash != hash {
		return PluginReview{}, errPluginChanged
	}
	return s.stageLocked(id, r, t)
}
func (s *PluginService) stageLocked(id int, r plugins.Release, t *plugins.Tree) (PluginReview, error) {
	if err := r.Manifest.CheckRuntime(); err != nil {
		return PluginReview{}, err
	}
	if s.closed {
		return PluginReview{}, errPluginDesktop
	}
	r = adaptIsolation(r, s.isolation.ready)
	prev := s.db.Installed[r.Manifest.Key].Current
	if prev.Manifest.Hash != "" && !prev.Source.Same(r.Source) {
		return PluginReview{}, errors.New("同名插件已从不同来源安装，请先检查来源并卸载旧插件")
	}
	if prev.Manifest.Hash == r.Manifest.Hash {
		return PluginReview{}, errors.New("已安装相同内容")
	}
	review := PluginReview{rand.Text(), r, prev.Manifest.Version}
	s.staged[id] = pluginStaging{review: review, tree: t, prevHash: prev.Manifest.Hash, scope: s.scope(id), revision: s.revisions[r.Manifest.Key], expires: time.Now().Add(5 * time.Minute)}
	return review, nil
}
func (s *PluginService) Install(ctx context.Context, request string, confirm bool) error {
	id, err := s.caller(ctx)
	if err != nil {
		return err
	}
	return s.install(ctx, id, request, confirm, mygo.CallerWindow(ctx))
}
func (s *PluginService) install(ctx context.Context, id int, request string, confirm bool, window *mygo.Window) error {
	s.mu.Lock()
	stage := s.staged[id]
	err := s.installLocked(id, request, confirm)
	s.mu.Unlock()
	if err == nil && confirm {
		m := stage.review.Release.Manifest
		s.startInstalledWorker(ctx, stage.scope, PluginRef{m.Key, m.Hash, stage.scope.path, stage.scope.identity, stage.scope.epoch}, window)
	}
	return err
}
func (s *PluginService) installLocked(id int, request string, confirm bool) (result error) {
	stage, ok := s.staged[id]
	if !ok || stage.review.ID != request {
		return errPluginExpired
	}
	delete(s.staged, id)
	if !confirm {
		return nil
	}
	if time.Now().After(stage.expires) {
		return errPluginExpired
	}
	r := stage.review.Release
	key := r.Manifest.Key
	old, exists := s.db.Installed[key]
	if stage.prevHash != old.Current.Manifest.Hash || stage.revision != s.revisions[key] || stage.scope != s.scope(id) || s.closed {
		return errPluginChanged
	}
	if r.Source.Kind == "catalog" {
		if _, ok := s.findLocked(key, r.Manifest.Hash, r.Source); !ok {
			return errPluginChanged
		}
	}
	if exists {
		// Only confirmed updates for this exact installation create activity.
		defer func() {
			if result == nil {
				return
			}
			old.UpdateError = workerText(result.Error(), 1024)
			old.UpdateFailedAt = time.Now().UnixMilli()
			db := s.nextLocked()
			db.Installed[key] = old
			s.db = db
			s.logLocked(key, "更新失败 "+old.UpdateError)
			s.flushLogsLocked()
		}()
	}
	if len(r.Manifest.Problems) > 0 {
		return errors.New(strings.Join(r.Manifest.Problems, "；"))
	}
	if err := stage.tree.Publish(s.versions); err != nil {
		return err
	}
	if w := s.workers[key]; w != nil && w.application && !w.drained {
		return s.beginDrainLocked(w, "update", &r)
	}
	next := replaceInstall(r, old)
	verb := "已安装 "
	if exists {
		verb = "已更新至 "
	}
	db := s.nextLocked()
	db.Installed[key] = next
	if err := s.commitLocked(db, key, verb+r.Manifest.Version, true); err != nil {
		s.releaseLocked(r.Manifest.Hash)
		return err
	}
	if old.Previous != nil {
		s.releaseLocked(old.Previous.Manifest.Hash)
	}
	if exists && next.Previous == nil {
		s.releaseLocked(old.Current.Manifest.Hash)
	}
	return nil
}
func retainSettings(m plugins.Manifest, old map[string]string) map[string]string {
	out := map[string]string{}
	for k, v := range old {
		if _, err := m.Setting(k, v); err == nil {
			out[k] = v
		}
	}
	return out
}
func (s *PluginService) Manage(ctx context.Context, key, hash, action string) error {
	id, err := s.caller(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	if action == "retry-worker" {
		scope := s.scope(id)
		ref := PluginRef{key, hash, scope.path, scope.identity, scope.epoch}
		w, err := s.startWorkerLocked(id, ref, "", mygo.CallerWindow(ctx), true)
		s.mu.Unlock()
		if err != nil {
			return err
		}
		return w.waitReady(ctx)
	}
	err = s.manageLocked(key, hash, action)
	scope := s.scope(id)
	item := s.db.Installed[key]
	s.mu.Unlock()
	if err == nil && (action == "enable" || action == "rollback") {
		s.startInstalledWorker(ctx, scope, PluginRef{key, item.Current.Manifest.Hash, scope.path, scope.identity, scope.epoch}, mygo.CallerWindow(ctx))
	}
	return err
}
func (s *PluginService) manageLocked(key, hash, action string) error {
	if w := s.workers[key]; w != nil && w.application && !w.drained && (action == "disable" || action == "uninstall" || action == "rollback") {
		if _, e := s.currentLocked(key, hash, false); e != nil {
			return e
		}
		return s.beginDrainLocked(w, action, nil)
	}

	item, err := s.currentLocked(key, hash, false)
	if err != nil {
		return err
	}
	if action != "untrust-react" {
		item.Transition = nil
		item.Draining = ""
	}
	db := s.nextLocked()
	var message string
	switch action {
	case "enable":
		r, _, err := item.Current.Verify(s.versions)
		if err != nil {
			return err
		}
		r = adaptIsolation(r, s.isolation.ready)
		if len(r.Manifest.Problems) > 0 {
			return errors.New(strings.Join(r.Manifest.Problems, "；"))
		}
		item.Current = r
		if !item.Enabled && item.WorklogSince > 0 {
			// Re-enabling resumes the existing grant without importing work
			// performed while the plugin was disabled.
			item.WorklogSince = time.Now().UnixMilli()
		}
		item.Enabled = true
		item.defaultAccess()
		message = "已启用"
	case "disable":
		item.Enabled = false
		item.ReactTrustHash = ""
		message = "已停用"
	case "untrust-react":
		item.setDenied("trust:react", true)
		item.ReactTrustHash = ""
		db.Installed[key] = item
		if err := s.commitLocked(db, key, "已撤销 React 界面信任", false); err != nil {
			return err
		}
		s.invalidateFramesLocked(func(f pluginFrame) bool { return f.key == key && f.react })
		for token, r := range s.pending {
			if r.key == key && r.op.Kind == "react" {
				s.retireLocked(token)
			}
		}
		return nil
	case "untrust":
		item.setDenied("trust:worker", true)
		item.Trusted = false
		item.ProjectLinks = nil
		item.Directories = nil
		message = "已撤销原生 Worker 信任"
	case "uninstall":
		delete(db.Installed, key)
		message = "已卸载，已保留插件数据"
	case "rollback":
		if item.Previous == nil {
			return errors.New("没有可回滚版本")
		}
		prev, _, e := item.Previous.Verify(s.versions)
		if e != nil {
			return e
		}
		prev = adaptIsolation(prev, s.isolation.ready)
		if len(prev.Manifest.Problems) > 0 {
			return errors.New("上一版本不兼容")
		}
		item = replaceInstall(prev, item)
		message = "已回滚至 " + prev.Manifest.Version
	default:
		return errors.New("未知的插件操作")
	}
	if action != "uninstall" {
		db.Installed[key] = item
	}
	if err = s.commitLocked(db, key, message, true); err != nil {
		return err
	}
	if action == "uninstall" {
		if s.desktopTests != nil && s.desktopTests.Forget(key) != nil {
			s.logLocked(key, "卸载后仍有本机测试数据未能清除，请检查存储权限")
		}
		s.releaseLocked(hash)
		if item.Previous != nil {
			s.releaseLocked(item.Previous.Manifest.Hash)
		}
	}
	return nil
}
func (s *PluginService) Select(ctx context.Context, key, hash, kind, id string) error {
	if _, err := s.caller(ctx); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	item, err := s.currentLocked(key, hash, true)
	if err != nil {
		return err
	}
	if !slices.Contains([]string{"themes", "terminalThemes", "iconThemes", "fonts", "languagePacks"}, kind) {
		return errors.New("外观类型无效")
	}
	db := s.nextLocked()
	if id == "" {
		delete(db.Selected, kind)
	} else {
		if !item.featureEnabled(kind, id) {
			return errPluginFeatureDisabled
		}
		if _, err = item.Current.Manifest.Find(kind, id); err != nil {
			return err
		}
		if _, _, err = item.Current.Verify(s.versions); err != nil {
			return err
		}
		db.Selected[kind] = key + "/" + id
	}
	return s.commitLocked(db, key, fmt.Sprintf("已调整外观 %s %s", kind, id), false)
}
func (s *PluginService) Asset(ctx context.Context, key, hash, kind, id string) (string, error) {
	if _, err := s.caller(ctx); err != nil {
		return "", err
	}
	return s.asset(key, hash, kind, id)
}
func (s *PluginService) asset(key, hash, kind, id string) (string, error) {
	// Package artwork is visible before trust and while disabled. Only the
	// declared, verified PNG is available here, never the native entry point.
	if kind == "panelIcon" {
		s.mu.Lock()
		item, err := s.currentLocked(key, hash, false)
		s.mu.Unlock()
		if err != nil {
			return "", err
		}
		r, t, err := item.Current.Verify(s.versions)
		if err != nil {
			return "", err
		}
		return t.PanelIcon(r.Manifest, id)
	}
	s.mu.Lock()
	item, err := s.currentLocked(key, hash, true)
	s.mu.Unlock()
	if err != nil {
		return "", err
	}
	if !item.featureEnabled(kind, id) {
		return "", errPluginFeatureDisabled
	}
	if item.Current.Manifest.Execution == plugins.ExecutionTrustedNative {
		return "", errPluginChanged
	}
	r, t, err := item.Current.Verify(s.versions)
	if err != nil {
		return "", err
	}
	c, err := r.Manifest.FindAsset(kind, id)
	if err != nil {
		return "", err
	}
	result, err := t.Asset(c)
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if item, err = s.currentLocked(key, hash, true); err != nil {
		return "", err
	}
	if !item.featureEnabled(kind, id) {
		return "", errPluginFeatureDisabled
	}
	return result, nil
}
func (s *PluginService) Screenshot(ctx context.Context, key, hash string, source plugins.Source, index int) (string, error) {
	if _, err := s.caller(ctx); err != nil {
		return "", err
	}
	s.mu.Lock()
	if err := s.openLocked(); err != nil {
		s.mu.Unlock()
		return "", err
	}
	item := s.db.Installed[key]
	r, ok := s.findLocked(key, hash, source)
	var media plugins.Source
	if ok {
		for _, catalog := range s.db.Catalogs {
			if catalog.URL == r.Source.Catalog {
				media = plugins.Source{Kind: "catalog", URL: catalog.URL, Ref: catalog.Ref, Commit: catalog.Commit}
				break
			}
		}
	}
	s.mu.Unlock()
	if item.Current.Manifest.Hash == hash && item.Current.Source == source {
		r, t, err := item.Current.Verify(s.versions)
		if err != nil {
			return "", err
		}
		if index >= 0 && index < len(r.Manifest.Images) {
			return t.Image(r.Manifest.Images[index])
		}
	}
	if !ok || index < 0 || index >= len(r.Manifest.Images) {
		return "", errPluginChanged
	}
	// Older caches did not store the catalog pin. Reuse their verified images
	// only when the release is from that same repository.
	if media.Commit == "" && media.URL == r.Source.URL {
		media.Commit = r.Source.Commit
	}
	return plugins.CachedPreview(ctx, filepath.Join(s.root, "previews"), media, r.Manifest.Images[index])
}
func (s *PluginService) SetSetting(ctx context.Context, key, hash, name, raw, expected string) error {
	if _, err := s.caller(ctx); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	item, err := s.currentLocked(key, hash, false)
	if err != nil {
		return err
	}
	if item.Settings[name] != expected {
		return errors.New("此设置已被其他窗口修改，请刷新并比较草稿")
	}
	if _, err = item.Current.Manifest.Setting(name, raw); err != nil {
		return err
	}
	item.Settings = maps.Clone(item.Settings)
	if raw == "" {
		delete(item.Settings, name)
	} else {
		item.Settings[name] = raw
	}
	db := s.nextLocked()
	db.Installed[key] = item
	if err = s.commitLocked(db, key, "已保存设置 "+name, false); err == nil {
		s.dataChangedLocked(key, "settings", name)
	}
	return err
}
