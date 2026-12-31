package backend

import (
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"ttjl/work/internal/plugins"
)

const featureManifest = `{
    "manifestVersion":0,"pluginApi":0,"id":"build-center","name":"构建中心","version":"1.0.0",
    "engines":{"work":">=0.1.0"},"execution":"sandboxed-ui",
    "capabilities":["storage:own","agent:launch","chat:read","automation:write"],
    "commands":[{"id":"build","slash":"build-center","messageAction":true,"title":"审阅构建中心","template":"{{input}}"}],
    "contributes":{"panels":[{"id":"build","title":"构建中心","entry":"panel.html","defaultEnabled":false}]},
    "leftSidebar":[{"panel":"build","title":"构建中心","entry":"page.html","defaultEnabled":true}],
    "automationActions":[{"id":"build","title":"保存记录","handler":"storage.receive"}]
}`

func pluginFeatureSource(t *testing.T) plugins.Source {
	t.Helper()
	dir := t.TempDir()
	for name, body := range map[string]string{"work-plugin.json": featureManifest, "panel.html": "<main>侧栏</main>", "page.html": "<main>整页</main>"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return plugins.Source{Kind: "folder", Path: dir}
}

func TestPluginFeaturePreferences(t *testing.T) {
	s := pluginTestService(t)
	src := pluginFeatureSource(t)
	m := pluginInstallSource(t, s, src).Manifest
	key := m.Key
	check := func(expected ...string) {
		t.Helper()
		want := map[string]bool{}
		for _, name := range expected {
			want[name] = true
		}
		if got := s.db.Installed[key].DisabledFeatures; !maps.Equal(got, want) {
			t.Fatalf("disabled = %v, want %v", got, want)
		}
	}
	set := func(kind string, enabled bool) {
		t.Helper()
		if err := s.setFeatureEnabledLocked(key, m.Hash, kind, "build", enabled); err != nil {
			t.Fatal(err)
		}
	}
	check("panels/build")
	if err := s.SetFeatureEnabled(t.Context(), key, m.Hash, "panels", "build", true); !errors.Is(err, errPluginDesktop) {
		t.Fatal("accepted non-desktop caller", err)
	}
	for _, pair := range [][2]string{{"panels", "missing"}, {"panels/build", ""}, {"leftSidebar", "undefined"}, {"keybindings", "build"}, {"settings", "build"}, {"worker", "build"}} {
		if err := s.setFeatureEnabledLocked(key, m.Hash, pair[0], pair[1], false); err == nil {
			t.Fatal("accepted unknown feature", pair)
		}
	}
	if err := s.setFeatureEnabledLocked(key, "old", "chat", "build", false); !errors.Is(err, errPluginChanged) {
		t.Fatal("stale hash", err)
	}
	prior := s.db.Installed[key]
	set("panels", true)
	if prior.featureEnabled("panels", "build") {
		t.Fatal("changed an earlier snapshot")
	}
	check()
	// Empty disabledFeatures is omitted in JSON. An opt-in must survive a restart.
	s.loaded = false
	if err := s.openLocked(); err != nil {
		t.Fatal(err)
	}
	check()
	set("leftSidebar", false)
	set("chat", false)
	before := len(s.db.Logs)
	set("chat", false)
	if len(s.db.Logs) != before {
		t.Fatal("repeated write created a duplicate log")
	}
	if err := s.manageLocked(key, m.Hash, "disable"); err != nil {
		t.Fatal(err)
	}
	if err := s.setFeatureEnabledLocked(key, m.Hash, "chat", "build", true); !errors.Is(err, errPluginChanged) {
		t.Fatal(err)
	}
	if err := s.manageLocked(key, m.Hash, "enable"); err != nil {
		t.Fatal(err)
	}
	s.loaded = false
	if err := s.openLocked(); err != nil {
		t.Fatal(err)
	}
	check("leftSidebar/build", "chat/build")
	// Existing flags take precedence over package defaults. New IDs start at their own defaults.
	next := strings.Replace(featureManifest, `"1.0.0"`, `"1.1.0"`, 1)
	next = strings.Replace(next, `"panels":[`, `"panels":[{"id":"logs","title":"日志","entry":"panel.html","defaultEnabled":false},`, 1)
	file := filepath.Join(src.Path, "work-plugin.json")
	if err := os.WriteFile(file, []byte(next), 0600); err != nil {
		t.Fatal(err)
	}
	update := pluginInstallSource(t, s, src)
	check("leftSidebar/build", "chat/build", "panels/logs")
	if err := s.manageLocked(key, update.Manifest.Hash, "rollback"); err != nil {
		t.Fatal(err)
	}
	check("leftSidebar/build", "chat/build")
	r, tree, err := plugins.Inspect(t.Context(), src, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.reloadLocked(s.db.Installed[key], r, tree); err != nil {
		t.Fatal(err)
	}
	check("leftSidebar/build", "chat/build", "panels/logs")
}

func TestPluginFeatureFramesAndReviews(t *testing.T) {
	s := pluginTestService(t)
	m := pluginInstallSource(t, s, pluginFeatureSource(t)).Manifest
	ref := pluginTestRef(s, 1, m.Key)
	set := func(kind string, enabled bool) {
		t.Helper()
		if err := s.setFeatureEnabledLocked(m.Key, m.Hash, kind, "build", enabled); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.grantLocked(1, ref, "chat:read", true); err != nil {
		t.Fatal(err)
	}
	if _, err := s.methodsLocked(1, ref, "panels", "build", "panel-instance"); !errors.Is(err, errPluginFeatureDisabled) {
		t.Fatal(err)
	}
	if _, err := s.methodsLocked(1, ref, "leftSidebar", "other", "other-instance"); err == nil {
		t.Fatal("undeclared page")
	}
	methods, err := s.methodsLocked(1, ref, "leftSidebar", "build", "page-instance")
	if err != nil || !slices.Contains(methods, "storage.set") {
		t.Fatal(methods, err)
	}
	set("panels", true)
	if _, err = s.methodsLocked(1, ref, "panels", "build", "panel-instance"); err != nil {
		t.Fatal(err)
	}
	scope := s.scope(1)
	if _, err = s.host(t.Context(), scope, m.Key, m.Hash, "leftSidebar", "page-instance", "storage.set", []byte(`{"key":"draft","value":"keep"}`), nil); err != nil {
		t.Fatal(err)
	}
	op := PluginOperation{Kind: "agent", Command: "build", Agent: "codex", Model: "model", Prompt: "reviewed"}
	request, err := s.reviewLocked(1, ref, op)
	if err != nil {
		t.Fatal(err)
	}
	approved := s.pending[request.ID]
	// Failed persistence must leave the old registry, live frames and reviews intact.
	root := s.root
	s.root = filepath.Join(root, "registry.json")
	err = s.setFeatureEnabledLocked(m.Key, m.Hash, "leftSidebar", "build", false)
	s.root = root
	if err == nil || !s.db.Installed[m.Key].featureEnabled("leftSidebar", "build") || len(s.frames) != 2 || len(s.pending) != 1 {
		t.Fatal("partial toggle", err)
	}
	set("leftSidebar", false)
	if len(s.frames) != 1 || s.frames["panel-instance"].key != m.Key || len(s.pending) != 1 {
		t.Fatal("retired unrelated state")
	}
	if _, err = s.host(t.Context(), scope, m.Key, m.Hash, "leftSidebar", "page-instance", "storage.get", []byte(`{"key":"draft"}`), nil); !errors.Is(err, errPluginChanged) {
		t.Fatal("old page could access data", err)
	}
	if _, err = s.host(t.Context(), scope, m.Key, m.Hash, "panels", "panel-instance", "storage.get", []byte(`{"key":"draft"}`), nil); err != nil {
		t.Fatal(err)
	}
	if _, err = s.draftLocked(t.Context(), 1, ref, "build", "hello", true); err != nil {
		t.Fatal(err)
	}
	set("chat", false)
	if err = s.recheckLocked(approved); !errors.Is(err, errPluginFeatureDisabled) {
		t.Fatal(err)
	}
	for _, message := range []bool{false, true} {
		if _, err = s.draftLocked(t.Context(), 1, ref, "build", "hello", message); !errors.Is(err, errPluginFeatureDisabled) {
			t.Fatal(err)
		}
	}
	for _, kind := range []string{"agent", "automation"} {
		op.Kind = kind
		if _, err = s.reviewLocked(1, ref, op); !errors.Is(err, errPluginFeatureDisabled) {
			t.Fatal(kind, err)
		}
	}
	set("chat", true)
	if _, err = s.takeLocked(1, request.ID, "agent"); !errors.Is(err, errPluginExpired) {
		t.Fatal("old review revived", err)
	}
	if !s.db.Installed[m.Key].granted(scope, "chat:read") || s.db.Private[m.Key]["draft"] != `"keep"` {
		t.Fatal("lost grant or data")
	}
	set("leftSidebar", true)
	if _, err = s.methodsLocked(1, ref, "leftSidebar", "build", "new-page-instance"); err != nil {
		t.Fatal(err)
	}
	set("panels", false)
	if len(s.frames) != 1 || s.frames["new-page-instance"].key != m.Key {
		t.Fatal("disabling panel also retired page")
	}
	cfg := AutomationConfig{PluginAction: m.Key + "/build", PluginHash: m.Hash}
	if _, _, err = s.automationAction(cfg); err != nil {
		t.Fatal(err)
	}
	set("automationActions", false)
	if _, _, err = s.automationAction(cfg); !errors.Is(err, errPluginFeatureDisabled) {
		t.Fatal(err)
	}
}

func TestPluginFeatureAppearance(t *testing.T) {
	s := pluginTestService(t)
	m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: themeFixture(t)}).Manifest
	target := m.Key + "/dark"
	choices := []PluginAppearanceChoice{{Kind: "themes", Hash: m.Hash, Target: target}, {Kind: "terminalThemes", Hash: m.Hash, Target: target}}
	if _, err := s.selectAppearanceLocked(choices); err != nil {
		t.Fatal(err)
	}
	if err := s.setFeatureEnabledLocked(m.Key, m.Hash, "themes", "dark", false); err != nil {
		t.Fatal(err)
	}
	if len(s.db.Selected) != 1 || s.db.Selected["terminalThemes"] != target {
		t.Fatal(s.db.Selected)
	}
	if _, err := s.selectAppearanceLocked(choices[:1]); !errors.Is(err, errPluginFeatureDisabled) {
		t.Fatal(err)
	}
}

func TestWorkerPanelView(t *testing.T) {
	for _, tc := range [][3]string{{"panels", "panels", "panel"}, {"leftSidebar", "panels", "page"}, {"customEditors", "customEditors", "editor"}} {
		got := workerPanel("build", tc[0])
		if got["id"] != "build" || got["surface"] != tc[1] || got["view"] != tc[2] {
			t.Fatal(tc, got)
		}
	}
}
