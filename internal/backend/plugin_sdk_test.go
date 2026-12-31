package backend

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"ttjl/work/internal/plugins"
	"ttjl/work/packages/plugin-sdk"
)

func TestPluginSDKCreateAndLoad(t *testing.T) {
	s := pluginTestService(t)
	snapshot := s.snapshotLocked(1)
	if snapshot.SDKFile == "" || snapshot.SDKFile != pluginsdk.Filename() {
		t.Fatal("market does not advertise the embedded SDK")
	}
	input := PluginScaffold{snapshot.Project, snapshot.Identity, snapshot.Epoch, "team-notes", `周报 "研发" & 笔记`, ""}
	ctx := t.Context()
	if _, err := s.DownloadSDK(ctx); !errors.Is(err, errPluginDesktop) {
		t.Fatal("non-workbench caller opened the save dialog", err)
	}
	if _, err := s.CreatePlugin(ctx, input); !errors.Is(err, errPluginDesktop) {
		t.Fatal("non-workbench caller created a plugin", err)
	}
	p := s.app.Projects
	dir, err := p.createPlugin(ctx, 1, input)
	if err != nil || dir != filepath.Join(input.Project, "plugins", input.ID) {
		t.Fatal(dir, err)
	}
	if len(s.staged) != 0 || len(s.db.Installed) != len(snapshot.Installed) {
		t.Fatal("generating source changed the plugin registry")
	}
	for _, path := range []string{".agents/skills/work-plugin-ui/SKILL.md", "ui/components/ui/button.tsx", "ui/panel.tsx", "check-ui.mjs", "package.json"} {
		if info, err := os.Stat(filepath.Join(dir, path)); err != nil || !info.Mode().IsRegular() {
			t.Fatal("missing developer resource", path, err)
		}
	}
	src := plugins.Source{Kind: "development", Path: filepath.Join(dir, "src")}
	release := pluginInstallSource(t, s, src)
	m := release.Manifest
	if m.Key != "local."+input.ID || m.Name != input.Name || m.Execution != "sandboxed-ui" || m.Main != "" || len(m.Problems) != 0 {
		t.Fatalf("unexpected generated plugin: %+v", m)
	}
	if len(m.Tasks) != 1 || m.Tasks[0].Slash != input.ID || !m.Tasks[0].MessageAction {
		t.Fatalf("unexpected chat command: %+v", m.Tasks)
	}
	ref := pluginTestRef(s, 1, m.Key)
	if _, err := s.draftLocked(ctx, 1, ref, m.Tasks[0].ID, "private", true); err != nil {
		t.Fatal("generated plugin did not receive default message access", err)
	}
	draft, err := s.draftLocked(ctx, 1, ref, m.Tasks[0].ID, "今天完成联调", false)
	if err != nil || !strings.Contains(draft, "简明笔记") || !strings.HasSuffix(draft, "今天完成联调") {
		t.Fatal(draft, err)
	}
	_, tree, err := release.Verify(s.versions)
	if err != nil {
		t.Fatal(err)
	}
	panel, err := m.Find("panels", "notes")
	if err != nil || panel.Title != input.Name {
		t.Fatal(panel, err)
	}
	page, err := tree.Asset(panel)
	if err != nil || !strings.Contains(page, "storage.set") || !strings.Contains(page, "<style>") || !strings.Contains(page, "--work-foreground") || strings.Contains(page, `src="./panel.js"`) {
		t.Fatal("could not load the offline React panel", err)
	}
	full, err := m.FindAsset("leftSidebar", "notes")
	if err != nil || full.LeftSidebarTitle != input.Name || full.Entry != "page.html" || panel.Entry != "panel.html" {
		t.Fatal("page and panel must have independent entries", full, err)
	}
	html, err := tree.Asset(full)
	if err != nil || html == page || !strings.Contains(html, "storage.set") || !strings.Contains(html, "<style>") || strings.Contains(html, "./page.js") {
		t.Fatal("could not load the offline React page", err)
	}
	// Refuse to overwrite real developer edits and leave no staging directory.
	file := filepath.Join(dir, "ui", "panel.tsx")
	if err := os.WriteFile(file, []byte("// developer changes"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := p.createPlugin(ctx, 1, input); err == nil || !strings.Contains(err.Error(), "已存在") {
		t.Fatal("existing directory was not protected", err)
	}
	if data, err := os.ReadFile(file); err != nil || string(data) != "// developer changes" {
		t.Fatal(string(data), err)
	}
	if entries, err := os.ReadDir(filepath.Dir(dir)); err != nil || len(entries) != 1 {
		t.Fatal(entries, err)
	}
}

func TestPluginSDKProjectBoundary(t *testing.T) {
	s := pluginTestService(t)
	p := s.app.Projects
	scope := s.scope(1)
	input := PluginScaffold{scope.path, scope.identity, scope.epoch, "notes", "记事本", ""}
	for _, id := range []string{"", "../other", "dir/sub", `dir\sub`, "Bad", "aux", "com1", "-start", "end-", "two--parts", "constructor", strings.Repeat("x", 65)} {
		bad := input
		bad.ID = id
		if _, err := p.createPlugin(t.Context(), 1, bad); err == nil {
			t.Errorf("invalid ID %q", id)
		}
	}
	for _, name := range []string{" ", "test\nname", "\u202etest"} {
		bad := input
		bad.Name = name
		if _, err := p.createPlugin(t.Context(), 1, bad); err == nil {
			t.Errorf("invalid name %q", name)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := p.createPlugin(ctx, 1, input); !errors.Is(err, context.Canceled) {
		t.Fatal("ignored canceled request", err)
	}
	for _, bad := range []PluginScaffold{
		{p.Paths[1], input.Identity, input.Epoch, input.ID, input.Name, ""},
		{input.Project, "old", input.Epoch, input.ID, input.Name, ""},
		{input.Project, input.Identity, "old", input.ID, input.Name, ""},
	} {
		if _, err := p.createPlugin(t.Context(), 1, bad); !errors.Is(err, errPluginChanged) {
			t.Fatal("accepted stale scope", err)
		}
	}
	p.remotePath = "remote"
	if _, err := p.createPlugin(t.Context(), 1, input); !errors.Is(err, errPluginChanged) {
		t.Fatal("accepted remote workspace", err)
	}
	p.remotePath = ""
	p.Turns = map[string]int{scope.path: 1}
	if _, err := p.createPlugin(t.Context(), 1, input); err == nil {
		t.Fatal("wrote into an active workspace")
	}
	p.Turns = nil
	if _, err := os.Lstat(filepath.Join(scope.path, "plugins")); !os.IsNotExist(err) {
		t.Fatal("invalid input touched the project", err)
	}
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(scope.path, "plugins")); err != nil {
		t.Skip(err)
	}
	if _, err := p.createPlugin(t.Context(), 1, input); err == nil {
		t.Fatal("followed a linked plugins directory")
	}
	if rows, err := os.ReadDir(outside); err != nil || len(rows) != 0 {
		t.Fatal(rows, err)
	}
}

func TestPluginSDKReactMenu(t *testing.T) {
	s := pluginTestService(t)
	scope := s.scope(1)
	input := PluginScaffold{Project: scope.path, Identity: scope.identity, Epoch: scope.epoch, ID: "react-notes", Name: "React 便签", MenuFrame: "unknown"}
	if _, err := s.app.Projects.createPlugin(t.Context(), 1, input); err == nil {
		t.Fatal("unknown menu renderer")
	}
	input.MenuFrame = "react"
	dir, err := s.app.Projects.createPlugin(t.Context(), 1, input)
	if err != nil {
		t.Fatal(err)
	}
	m := pluginInstallSource(t, s, plugins.Source{Kind: "development", Path: filepath.Join(dir, "src")}).Manifest
	if m.Engine != ">=0.1.0" || m.Execution != "trusted-ui" || !s.db.Installed[m.Key].trustsReact() {
		t.Fatal("unexpected generated trust or manifest", m)
	}
	panel, err := m.FindAsset("panels", "notes")
	if err != nil || panel.Frame != "iframe" || panel.Entry != "panel.html" {
		t.Fatal(panel, err)
	}
	page, err := m.FindAsset("leftSidebar", "notes")
	if err != nil || page.Frame != "react" || page.Entry != "notebook.react.mjs" || page.LeftSidebarTitle != input.Name {
		t.Fatal(page, err)
	}
	ref := pluginTestRef(s, 1, m.Key)
	req, err := s.reviewLocked(1, ref, PluginOperation{Kind: "react", Surface: "leftSidebar", Command: "notes"})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.trustReactLocked(1, req.ID); err != nil {
		t.Fatal(err)
	}
	bundle, err := s.reactPanel(t.Context(), 1, ref, "leftSidebar", "notes", "sdk-react-instance")
	if err != nil || !strings.Contains(bundle.Source, "export default function") || !strings.Contains(bundle.Source, "--work-foreground") || !strings.Contains(bundle.Source, "storage.set") {
		t.Fatal("could not load prebuilt React menu", err)
	}
}

func TestPluginSDKDeclarativeMenu(t *testing.T) {
	s := pluginTestService(t)
	scope := s.scope(1)
	dir, err := s.app.Projects.createPlugin(t.Context(), 1, PluginScaffold{Project: scope.path, Identity: scope.identity, Epoch: scope.epoch, ID: "template-note", Name: "声明式", MenuFrame: "declarative"})
	if err != nil {
		t.Fatal(err)
	}
	m := pluginInstallSource(t, s, plugins.Source{Kind: "development", Path: filepath.Join(dir, "src")}).Manifest
	page, err := m.FindAsset("leftSidebar", "notes")
	if err != nil || m.Engine != ">=0.1.0" || m.Execution != "sandboxed-ui" || page.Frame != "declarative" || page.Entry != "note.json" {
		t.Fatal(err, m, page)
	}
	panel, err := m.FindAsset("panels", "notes")
	if err != nil || panel.Frame != "iframe" {
		t.Fatal(err, panel)
	}
	ref := pluginTestRef(s, 1, m.Key)
	const instance = "declared-view-instance"
	methods, err := s.methodsLocked(1, ref, "leftSidebar", "notes", instance)
	if err != nil || strings.Join(methods, ",") != "storage.get,storage.set" {
		t.Fatal(methods, err)
	}
	if _, err := s.reactPanel(t.Context(), 1, ref, "leftSidebar", "notes", "other-instance"); err == nil {
		t.Fatal("loaded a module for data")
	}
	if _, err := s.reviewLocked(1, ref, PluginOperation{Kind: "react", Surface: "leftSidebar", Command: "notes"}); err == nil {
		t.Fatal("offered React trust for template")
	}
	call := func(method string) error {
		_, err := s.host(t.Context(), scope, m.Key, m.Hash, "leftSidebar", instance, method, []byte(`{"key":"note","value":"draft"}`), nil)
		return err
	}
	if err := call("storage.set"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.host(t.Context(), scope, m.Key, m.Hash, "leftSidebar", instance, "storage.get", []byte(`{"key":"other"}`), nil); err == nil {
		t.Fatal("read another storage key")
	}
	if err := call("storage.delete"); err == nil {
		t.Fatal("unlisted method exposed to declarative entry")
	}
	if err := s.setFeatureEnabledLocked(m.Key, m.Hash, "leftSidebar", "notes", false); err != nil {
		t.Fatal(err)
	}
	if err := call("storage.get"); err == nil {
		t.Fatal("disabled view not retired")
	}
}

func TestPluginDeclarativeDashboardAccess(t *testing.T) {
	s := pluginTestService(t)
	dir := t.TempDir()
	for file, contents := range map[string]string{
		"work-plugin.json": `{"manifestVersion":0,"pluginApi":0,"id":"dash","name":"Dashboard","version":"1.0.0","execution":"declarative","engines":{"work":">=0.1.0"},"capabilities":["storage:own"],"contributes":{"panels":[{"id":"stats","title":"概览","frame":"declarative","entry":"view.json"}]},"leftSidebar":[{"panel":"stats","title":"概览"}]}`,
		"view.json":        `{"view":"dashboard","title":"概览","field":"stats","fields":[{"id":"total","label":"总数"}]}`,
	} {
		if err := os.WriteFile(filepath.Join(dir, file), []byte(contents), 0600); err != nil {
			t.Fatal(err)
		}
	}
	m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir}).Manifest
	// Grants are derived again when the registry is reopened.
	s.loaded = false
	if err := s.openLocked(); err != nil {
		t.Fatal(err)
	}
	ref := pluginTestRef(s, 1, m.Key)
	for _, surface := range []string{"panels", "leftSidebar"} {
		instance := "data-instance-" + surface
		methods, err := s.methodsLocked(1, ref, surface, "stats", instance)
		if err != nil || strings.Join(methods, ",") != "storage.get" {
			t.Fatal(methods, err)
		}
		call := func(method, key string) error {
			_, err := s.host(t.Context(), s.scope(1), m.Key, m.Hash, surface, instance, method, []byte(`{"key":"`+key+`","value":{}}`), nil)
			return err
		}
		if err := call("storage.get", "stats"); err != nil {
			t.Fatal(err)
		}
		if call("storage.get", "other") == nil || call("storage.set", "stats") == nil || call("storage.keys", "stats") == nil {
			t.Fatal("dashboard permitted an undeclared operation")
		}
	}
}
