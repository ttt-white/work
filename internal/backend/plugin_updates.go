package backend

import (
	"context"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"golang.org/x/mod/semver"
	"ttjl/work/internal/plugins"
)

const workCatalogURL = "https://github.com/ttt-white/work-plugin.git"
const maxPluginCatalogs = 12

// Subscribe once, after retiring the old Orca format. An empty list after
// initialization is a user choice and must survive restarts and upgrades.
func (db *pluginState) initializeWorkCatalog() bool {
	if db.WorkCatalogInitialized {
		return false
	}
	db.WorkCatalogInitialized = true
	if len(db.Catalogs) >= maxPluginCatalogs || slices.ContainsFunc(db.Catalogs, func(c PluginCatalog) bool {
		url := strings.TrimSuffix(strings.TrimRight(strings.ToLower(c.URL), "/"), ".git")
		url = strings.Replace(url, "ssh://git@", "https://", 1)
		return url+".git" == workCatalogURL
	}) {
		return true
	}
	db.Catalogs = append(db.Catalogs, PluginCatalog{URL: workCatalogURL, Ref: "main", Releases: []plugins.Release{}})
	// Let the next automatic check discover the catalog, even if another
	// source was checked today. Manual-only profiles stay manual.
	if db.AutoCheck {
		db.Checked = 0
	}
	return true
}

func (s *PluginService) CheckUpdates(ctx context.Context) error {
	if _, err := s.caller(ctx); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.openLocked(); err != nil {
		return err
	}
	s.beginCheckLocked("")
	return nil
}

// A refresh from a source row never inspects an unrelated folder or Git install.
func (s *PluginService) RefreshCatalog(ctx context.Context, url string) error {
	if _, err := s.caller(ctx); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.openLocked(); err != nil {
		return err
	}
	if !slices.ContainsFunc(s.db.Catalogs, func(c PluginCatalog) bool { return c.URL == url }) {
		return errPluginChanged
	}
	s.beginCheckLocked(url)
	return nil
}

// Packages installed from a catalog are checked only through that subscription.
// Never turn an old marketplace recommendation into a background Git download.
func checkPluginSource(source plugins.Source) bool {
	switch source.Kind {
	case "folder":
		return true
	case "git":
		// A commit pin cannot advance. Avoid fetching the same tree each day.
		if source.Ref != "" && source.Ref == source.Commit {
			return false
		}
		if source.URL == "https://github.com/wds980312/orca-dingtalk-copilot.git" && source.Ref == "" {
			return false
		}
		return !plugins.IsOrcaCatalog(source.URL)
	}
	return false
}

func (db *pluginState) hasUpdateSources() bool {
	if len(db.Catalogs) > 0 {
		return true
	}
	for _, item := range db.Installed {
		if checkPluginSource(item.Current.Source) {
			return true
		}
	}
	return false
}

func (s *PluginService) beginCheckLocked(only string) {
	if s.closed || !s.db.hasUpdateSources() {
		return
	}
	if s.checking {
		// Also covers adding a new source during the automatic startup check.
		if only != "" && !slices.Contains(s.queuedCatalogs, only) {
			s.queuedCatalogs = append(s.queuedCatalogs, only)
		}
		return
	}
	s.checking = true
	s.checkingCatalog = only
	snapshot := s.db
	if len(s.windows) > 0 {
		s.notifyLocked()
	}
	s.wg.Go(func() { s.refresh(only, snapshot, plugins.FetchCatalogWithPreviews) })
}
func (s *PluginService) AutoCheck(ctx context.Context, on bool) error {
	if _, err := s.caller(ctx); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.openLocked(); err != nil {
		return err
	}
	db := s.nextLocked()
	db.AutoCheck = on
	return s.commitLocked(db, "", "", false)
}
func (s *PluginService) Catalog(ctx context.Context, url, ref string, add bool) error {
	if _, err := s.caller(ctx); err != nil {
		return err
	}
	url = strings.TrimSpace(url)
	ref = strings.TrimSpace(ref)
	if ref == "" {
		ref = "main"
	}
	if err := plugins.ValidateCatalog(url, ref); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.openLocked(); err != nil {
		return err
	}
	db := s.nextLocked()
	i := slices.IndexFunc(db.Catalogs, func(c PluginCatalog) bool { return c.URL == url })
	if add {
		if i >= 0 || len(db.Catalogs) >= maxPluginCatalogs {
			return errors.New("目录已存在或数量已达到 12 个")
		}
		s.catalogSerial++
		db.Catalogs = append(db.Catalogs, PluginCatalog{revision: s.catalogSerial, URL: url, Ref: ref, Releases: []plugins.Release{}})
	} else {
		if i < 0 {
			return errPluginChanged
		}
		db.Catalogs = slices.Delete(db.Catalogs, i, i+1)
		for k, item := range db.Installed {
			if item.Update != nil && item.Update.Source.Catalog == url {
				item.Update = nil
				db.Installed[k] = item
			}
		}
	}
	if err := s.commitLocked(db, "", "已更改插件目录", false); err != nil {
		return err
	}
	if add {
		s.beginCheckLocked(url)
	} else {
		s.queuedCatalogs = slices.DeleteFunc(s.queuedCatalogs, func(v string) bool { return v == url })
	}
	return nil
}

// Network work never holds the registry lock. Each catalog publishes as soon as
// it is ready, without waiting for other repositories. The whole
// check owns a single persistence pass and at most three concurrent Git jobs.
func (s *PluginService) refresh(only string, snapshot pluginState,
	fetch func(context.Context, string, string, string) ([]plugins.Release, string, error)) {
	var jobs sync.WaitGroup
	slots := make(chan struct{}, 3)
	run := func(work func()) {
		select {
		case slots <- struct{}{}:
		case <-s.ctx.Done():
			return
		}
		jobs.Go(func() { defer func() { <-slots }(); work() })
	}
	for _, cat := range snapshot.Catalogs {
		if only != "" && only != cat.URL {
			continue
		}
		run(func() {
			rows, pin, err := fetch(s.ctx, cat.URL, cat.Ref, filepath.Join(s.root, "previews"))
			s.mu.Lock()
			defer s.mu.Unlock()
			if s.closed {
				return
			}
			db := s.nextLocked()
			i := slices.IndexFunc(db.Catalogs, func(c PluginCatalog) bool { return sameCatalog(c, cat) })
			if i < 0 {
				return
			}
			c := &db.Catalogs[i]
			if err != nil {
				c.Warning = err.Error()
			} else {
				c.Checked = time.Now().UnixMilli()
				c.Commit = pin
				c.Warning = ""
				c.Releases = rows
				s.catalogUpdatesLocked(&db, *c)
			}
			s.db = db
			s.notifyLocked()
		})
	}
	if only == "" {
		for key, item := range snapshot.Installed {
			r := item.Current
			if !checkPluginSource(r.Source) {
				continue
			}
			run(func() {
				source := r.Source
				source.Commit = ""
				next, _, err := plugins.Inspect(s.ctx, source, nil)
				s.mu.Lock()
				defer s.mu.Unlock()
				current, ok := s.db.Installed[key]
				if s.closed || !ok || current.Current.Manifest.Hash != r.Manifest.Hash || current.Current.Source != r.Source {
					return
				}
				if err != nil {
					current.UpdateError = workerText(err.Error(), 1024)
					current.UpdateFailedAt = time.Now().UnixMilli()
					db := s.nextLocked()
					db.Installed[key] = current
					s.db = db
					s.logLocked(key, "检查更新失败 "+err.Error())
					return
				}
				next = adaptIsolation(next, s.isolation.ready)
				current.UpdateError, current.UpdateFailedAt = "", 0
				current.Update = nil
				if next.NewerThan(r) {
					current.Update = &next
				}
				db := s.nextLocked()
				db.Installed[key] = current
				s.db = db
			})
		}
	}
	jobs.Wait()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.checking = false
	s.checkingCatalog = ""
	if s.closed {
		return
	}
	db := s.nextLocked()
	if only == "" {
		db.Checked = time.Now().UnixMilli()
	}
	if err := s.commitLocked(db, "", "已检查插件更新", false); err != nil {
		s.logLocked("", "保存目录缓存失败 "+err.Error())
		s.notifyLocked()
	}
	if len(s.queuedCatalogs) > 0 {
		url := s.queuedCatalogs[0]
		s.queuedCatalogs = s.queuedCatalogs[1:]
		s.beginCheckLocked(url)
	}
}
func sameCatalog(a, b PluginCatalog) bool {
	return a.URL == b.URL && a.Ref == b.Ref && a.revision == b.revision
}

func (s *PluginService) catalogUpdatesLocked(db *pluginState, cat PluginCatalog) {
	offers := map[string][]plugins.Release{}
	for _, r := range cat.Releases {
		offers[r.Manifest.Key] = append(offers[r.Manifest.Key], r)
	}
	for key, item := range db.Installed {
		source := item.Current.Source
		if source.Catalog != cat.URL {
			continue
		}
		item.Update = nil
		for _, r := range offers[key] {
			r = adaptIsolation(r, s.isolation.ready)
			if r.NewerThan(item.Current) && (item.Update == nil || semver.Compare("v"+r.Manifest.Version, "v"+item.Update.Manifest.Version) > 0) {
				item.Update = &r
			}
		}
		db.Installed[key] = item
	}
}
func (s *PluginService) watch() {
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	lastProblem := map[string]string{}
	for {
		select {
		case <-s.ctx.Done():
			return
		case now := <-ticker.C:
			s.mu.Lock()
			if !s.loaded || s.closed {
				s.mu.Unlock()
				continue
			}
			s.flushLogsLocked()
			s.stopEditorsLocked(func(r pluginPending) bool { return r.scope != s.scope(r.scope.window) })
			for id, r := range s.pending {
				if now.After(r.expires) || r.scope != s.scope(r.scope.window) {
					s.retireLocked(id)
				}
			}
			for id, r := range s.staged {
				if now.After(r.expires) || r.scope != s.scope(id) || r.revision != s.revisions[r.review.Release.Manifest.Key] {
					delete(s.staged, id)
				}
			}
			if s.db.AutoCheck && now.Sub(time.UnixMilli(s.db.Checked)) >= 24*time.Hour {
				s.beginCheckLocked("")
			}
			for k, w := range s.workers {
				if !w.application && w.scope != s.scope(w.scope.window) {
					s.stopLocked(k)
					s.notifyLocked()
				}
			}
			items := s.db.Installed
			s.mu.Unlock()
			for k, item := range items {
				if !item.Enabled || item.Current.Source.Kind != "development" {
					continue
				}
				r, t, err := plugins.Inspect(s.ctx, item.Current.Source, nil)
				if err == nil && r.Manifest.Hash == item.Current.Manifest.Hash {
					delete(lastProblem, k)
					continue
				}
				s.mu.Lock()
				if s.closed {
					s.mu.Unlock()
					return
				}
				if latest, e := s.currentLocked(k, item.Current.Manifest.Hash, true); e == nil {
					if err == nil && r.Manifest.Key != k {
						err = errPluginChanged
					}
					if err == nil {
						err = s.reloadLocked(latest, r, t)
					}
					if err != nil && lastProblem[k] != err.Error() {
						lastProblem[k] = err.Error()
						s.db.log(k, "开发目录重载失败 "+err.Error())
						s.notifyLocked()
					}
				}
				s.mu.Unlock()
			}
		}
	}
}
func (s *PluginService) reloadLocked(item PluginInstall, r plugins.Release, t *plugins.Tree) error {
	r = adaptIsolation(r, s.isolation.ready)
	if len(r.Manifest.Problems) > 0 {
		return errors.New(strings.Join(r.Manifest.Problems, "；"))
	}
	// The new release receives default access before its Worker restarts.
	if err := t.Publish(s.versions); err != nil {
		return err
	}
	next := freshInstall(r)
	next.Enabled = item.Enabled
	next.Previous = &item.Current
	next.Settings = retainSettings(r.Manifest, item.Settings)
	next.DisabledFeatures = disabledFeatures(r.Manifest, item)
	db := s.nextLocked()
	db.Installed[r.Manifest.Key] = next
	worker := s.workers[r.Manifest.Key]
	if err := s.commitLocked(db, r.Manifest.Key, "已重载开发目录", true); err != nil {
		s.releaseLocked(r.Manifest.Hash)
		return err
	}
	if item.Previous != nil {
		s.releaseLocked(item.Previous.Manifest.Hash)
	}
	s.restoreInstalledWorkerLocked(r.Manifest.Key, worker)
	return nil
}
