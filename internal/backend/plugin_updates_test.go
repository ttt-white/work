package backend

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/plugins"
)

func TestPluginAddWorkCatalogToExistingRegistry(t *testing.T) {
	for _, automatic := range []bool{true, false} {
		s := pluginTestService(t)
		db := s.nextLocked()
		db.WorkCatalogInitialized = false
		db.AutoCheck, db.Checked = automatic, 100
		custom := PluginCatalog{URL: "https://example.org/team/custom.git", Ref: "stable", Checked: 42, Commit: "keep", Releases: []plugins.Release{{Manifest: plugins.Manifest{Key: "team.example"}}}}
		db.Catalogs = []PluginCatalog{custom}
		if err := s.persistLocked(db); err != nil {
			t.Fatal(err)
		}
		for range 2 {
			s.loaded = false
			if err := s.openLocked(); err != nil {
				t.Fatal(err)
			}
			if len(s.db.Catalogs) != 2 || s.db.Catalogs[1].URL != workCatalogURL || s.db.AutoCheck != automatic || s.checking {
				t.Fatal("lost subscription or changed automatic check preference", s.db)
			}
			if c := s.db.Catalogs[0]; !sameCatalog(c, custom) || c.Commit != custom.Commit || c.Checked != custom.Checked || len(c.Releases) != 1 {
				t.Fatal("existing catalog cache changed", c)
			}
			if automatic && s.db.Checked != 0 || !automatic && s.db.Checked != 100 {
				t.Fatal("unexpected check schedule", s.db.Checked)
			}
		}
	}
}

func TestPluginWorkCatalogKeepsExistingSubscriptionOrFullList(t *testing.T) {
	for _, url := range []string{workCatalogURL, "https://github.com/TTT-WHITE/work-plugin", "ssh://git@github.com/ttt-white/work-plugin.git"} {
		db := pluginState{AutoCheck: true, Checked: 200, Catalogs: []PluginCatalog{{URL: url, Ref: "stable", Commit: "keep"}}}
		if !db.initializeWorkCatalog() || db.initializeWorkCatalog() || len(db.Catalogs) != 1 || db.Checked != 200 || db.Catalogs[0].Ref != "stable" || db.Catalogs[0].Commit != "keep" {
			t.Fatal("duplicated Work catalog or replaced its update channel", db)
		}
	}
	db := pluginState{Catalogs: make([]PluginCatalog, maxPluginCatalogs)}
	if !db.initializeWorkCatalog() || len(db.Catalogs) != maxPluginCatalogs {
		t.Fatal("exceeded the catalog limit")
	}
	db.Catalogs = db.Catalogs[:maxPluginCatalogs-1]
	if db.initializeWorkCatalog() || len(db.Catalogs) != maxPluginCatalogs-1 {
		t.Fatal("reused a slot freed by the user")
	}
}

func TestPluginRefreshPublishesBeforeSlowSources(t *testing.T) {
	s := pluginTestService(t)
	const origin = "https://example.org/demo/plugins.git"
	r, tree := workTheme(t)
	r.Source = plugins.Source{Kind: "catalog", Catalog: origin, URL: origin, Commit: strings.Repeat("a", 40)}
	s.db.Catalogs = []PluginCatalog{{URL: origin, Ref: "main", Releases: []plugins.Release{r}}}
	pluginInstallRelease(t, s, r, tree)
	newer := r
	newer.Source.Commit = strings.Repeat("f", 40)
	newer.Manifest.Hash = strings.Repeat("f", 64)
	newer.Manifest.Version = "2.0.0"
	const custom = "https://example.org/plugins/extra.git"
	s.db.Catalogs = append(s.db.Catalogs, PluginCatalog{URL: custom, Ref: "main", Checked: 50, Commit: "old", Releases: []plugins.Release{r}})
	s.checking = true
	snapshot := s.db
	slow := make(chan struct{})
	changed := make(chan struct{}, 5)
	s.changed = func() {
		select {
		case changed <- struct{}{}:
		default:
		}
	}
	pin := strings.Repeat("a", 40)
	s.wg.Go(func() {
		s.refresh("", snapshot, func(ctx context.Context, url, ref, root string) ([]plugins.Release, string, error) {
			if url == custom {
				select {
				case <-slow:
				case <-ctx.Done():
					return nil, "", ctx.Err()
				}
				return nil, "", errors.New("offline")
			}
			return []plugins.Release{newer}, pin, nil
		})
	})
	select {
	case <-changed:
	case <-time.After(3 * time.Second):
		t.Fatal("fast catalog blocked on another origin")
	}
	s.mu.Lock()
	first := s.snapshotLocked(1)
	item := s.db.Installed[r.Manifest.Key]
	s.mu.Unlock()
	if first.Catalogs[0].Commit != pin || !first.Checking || first.Checked != 0 || item.Update == nil || item.Current.Manifest.Hash != r.Manifest.Hash {
		t.Fatal("no early result, no update, or applied without consent")
	}
	close(slow)
	s.wg.Wait()
	final := s.snapshotLocked(1)
	if final.Checking || final.Checked == 0 || len(final.Catalogs[0].Counts) != 0 || final.Catalogs[0].Commit != pin {
		t.Fatal("unexpected statistics or missing state update")
	}
	if c := final.Catalogs[1]; c.Commit != "old" || c.Checked != 50 || c.Warning != "offline" || len(c.Releases) != 1 || len(c.Counts) != 0 {
		t.Fatal("lost offline copy", c)
	}
	if snapshot.Catalogs[0].Commit == pin || snapshot.Installed[r.Manifest.Key].Update != nil {
		t.Fatal("modified earlier snapshot")
	}
}

func TestPluginRefreshSpecificSourceAndReadd(t *testing.T) {
	s := pluginTestService(t)
	const custom = "https://example.org/plugins/extra.git"
	s.db.Catalogs = []PluginCatalog{
		{URL: "https://example.org/team/other.git", Ref: "main", Commit: "keep"},
		{URL: custom, Ref: "main", Checked: 50, revision: 1},
	}
	snapshot := s.db
	fetch := func(ctx context.Context, url, ref, root string) ([]plugins.Release, string, error) {
		if url != custom || ref != "main" || root == "" {
			t.Error("unexpected repository", url, ref, root)
		}
		return []plugins.Release{}, strings.Repeat("b", 40), nil
	}
	s.refresh(custom, snapshot, fetch)
	if s.db.Checked != 0 || s.db.Catalogs[0].Commit != "keep" || s.db.Catalogs[1].Checked == 50 {
		t.Fatal("targeted refresh changed daily schedule")
	}
	db := s.nextLocked()
	db.Catalogs[1] = PluginCatalog{URL: custom, Ref: "main", revision: 2}
	s.db = db
	s.refresh(custom, snapshot, fetch)
	if s.db.Catalogs[1].Checked != 0 || len(s.db.Catalogs[1].Commit) > 0 {
		t.Fatal("applied stale result to a replacement source")
	}
}

func TestPluginRefreshAfterMigration(t *testing.T) {
	s := pluginTestService(t)
	const custom = "https://example.org/team/catalog.git"
	db := s.nextLocked()
	db.Version = 1
	db.Catalogs = []PluginCatalog{{URL: plugins.Official}, {URL: plugins.Community}, {URL: custom, Ref: "stable"}}
	former := plugins.Release{Manifest: plugins.Manifest{Key: "wds980312.dingtalk-personal-copilot"}, Source: plugins.Source{
		Kind: "git", URL: "https://github.com/wds980312/orca-dingtalk-copilot.git", Commit: strings.Repeat("1", 40),
	}}
	item := freshInstall(former)
	item.Update = &former
	db.Installed[former.Manifest.Key] = item
	if !db.migrateCatalogs() || db.Installed[former.Manifest.Key].Update != nil {
		t.Fatal("kept a pending download from an old recommendation")
	}
	s.db = db
	// Any accidental Git subprocess would fail locally instead of reaching the network.
	t.Setenv("PATH", t.TempDir())
	calls := 0
	s.refresh("", db, func(ctx context.Context, url, ref, root string) ([]plugins.Release, string, error) {
		calls++
		if url != custom || ref != "stable" {
			t.Error("unexpected fetch", url, ref)
		}
		return []plugins.Release{}, strings.Repeat("d", 40), nil
	})
	if calls != 1 || len(s.db.Logs) != 1 || s.db.Logs[0].Message != "已检查插件更新" || s.db.Catalogs[0].Checked == 0 {
		t.Fatal("unexpected automatic refresh", calls, s.db.Logs)
	}
	for _, src := range []plugins.Source{
		former.Source,
		{Kind: "git", URL: former.Source.URL, Ref: former.Source.Commit, Commit: former.Source.Commit},
		{Kind: "git", URL: custom, Ref: former.Source.Commit, Commit: former.Source.Commit},
		{Kind: "git", URL: plugins.Official},
		{Kind: "catalog", Catalog: plugins.Official},
		{Kind: "builtin"},
	} {
		if checkPluginSource(src) {
			t.Fatal("unsubscribed install scheduled a Git fetch", src)
		}
	}
	for _, src := range []plugins.Source{
		{Kind: "folder"},
		{Kind: "git", URL: "https://example.org/team/tool.git"},
		{Kind: "git", URL: former.Source.URL, Ref: "stable", Commit: former.Source.Commit},
	} {
		if !checkPluginSource(src) {
			t.Fatal("lost custom update channel", src)
		}
	}
}
