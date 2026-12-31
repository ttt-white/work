package backend

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/plugins"
)

func pluginTestService(t *testing.T) *PluginService {
	t.Helper()
	project := t.TempDir()
	app := NewAppService()
	app.Projects = &ProjectStore{File: filepath.Join(t.TempDir(), "projects.json"), Current: project, Paths: []string{project, t.TempDir()}}
	s := NewPluginService(app)
	t.Cleanup(s.shutdown)
	if err := s.openLocked(); err != nil {
		t.Fatal(err)
	}
	return s
}
func pluginTestRef(s *PluginService, id int, key string) PluginRef {
	scope := s.scope(id)
	return PluginRef{key, s.db.Installed[key].Current.Manifest.Hash, scope.path, scope.identity, scope.epoch}
}
func pluginInstallSource(t *testing.T, s *PluginService, src plugins.Source) plugins.Release {
	t.Helper()
	r, tr, e := plugins.Inspect(t.Context(), src, nil)
	if e != nil {
		t.Fatal(e)
	}
	return pluginInstallRelease(t, s, r, tr)
}

func installTaskFixture(t *testing.T, s *PluginService, window int) PluginRef {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "work-plugin.json"), []byte(`{
  "manifestVersion": 0, "pluginApi": 0,
  "id": "test-task",
  "name": "测试任务",
  "description": "通过测试命令创建需要确认的任务草稿。",
  "version": "1.0.0",
  "execution": "declarative",
  "engines": { "work": ">=0.1.0" },
  "capabilities": ["chat:read", "agent:launch", "automation:write"],
  "commands": [
    {
      "id": "task",
      "title": "测试任务",
      "slash": "test-task",
      "messageAction": true,
      "template": "{{setting.instruction}}\n\n{{input}}"
    }
  ],
  "settings": [{ "key": "instruction", "type": "string", "title": "任务说明", "default": "请完成以下任务。" }]
}`), 0600); err != nil {
		t.Fatal(err)
	}
	r := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir})
	return pluginTestRef(s, window, r.Manifest.Key)
}

func themeFixture(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	for file, content := range map[string]string{
		"work-plugin.json": `{"manifestVersion":0,"pluginApi":0,"id":"test-theme","publisher":"demo","name":"Demo","version":"1.0.0","execution":"data","engines":{"work":">=0.1.0"},"contributes":{
            "themes":[{"id":"dark","title":"Dark","path":"theme.json"}],
            "terminalThemes":[{"id":"dark","title":"Dark","path":"terminal.json"}]}}`,
		"theme.json":    `{"base":"dark","tokens":{"--background":"#121212"}}`,
		"terminal.json": `{"mode":"dark","terminal":{"background":"#121212"}}`,
	} {
		if err := os.WriteFile(filepath.Join(dir, file), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func workTheme(t *testing.T) (plugins.Release, *plugins.Tree) {
	t.Helper()
	tree, err := plugins.ReadTree(themeFixture(t), false)
	if err != nil {
		t.Fatal(err)
	}
	m, err := plugins.Parse(tree, "")
	if err != nil || m.Key != "demo.test-theme" {
		t.Fatal(m.Key, err)
	}
	return plugins.Release{Manifest: m, Source: plugins.Source{Kind: "builtin", Path: m.Key}}, tree
}

func pluginInstallRelease(t *testing.T, s *PluginService, r plugins.Release, tr *plugins.Tree) plugins.Release {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	review, e := s.stageLocked(3, r, tr)
	if e != nil {
		t.Fatal(e)
	}
	if s.installLocked(9, review.ID, true) == nil {
		t.Fatal("wrong window")
	}
	if e = s.installLocked(3, review.ID, true); e != nil {
		t.Fatal(e)
	}
	if s.installLocked(3, review.ID, true) == nil {
		t.Fatal("replayed install")
	}
	return r
}
func TestPluginInstallUpdateRollback(t *testing.T) {
	s := pluginTestService(t)
	r, tree := workTheme(t)
	pluginInstallRelease(t, s, r, tree)
	key := r.Manifest.Key
	if _, _, err := r.Verify(s.versions); err != nil {
		t.Fatal(err)
	}
	db := s.nextLocked()
	db.Selected["themes"] = key + "/dark"
	if err := s.persistLocked(db); err != nil {
		t.Fatal(err)
	}
	if err := s.manageLocked(key, r.Manifest.Hash, "disable"); err != nil || len(s.db.Selected) != 0 {
		t.Fatal(err, s.db.Selected)
	}
	if err := s.manageLocked(key, r.Manifest.Hash, "enable"); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if err := os.CopyFS(dir, os.DirFS(r.Directory(s.versions))); err != nil {
		t.Fatal(err)
	}
	src := plugins.Source{Kind: "folder", Path: dir}
	old := pluginInstallSource(t, s, src)
	key = old.Manifest.Key
	filename := filepath.Join(dir, "work-plugin.json")
	data, _ := os.ReadFile(filename)
	var manifest map[string]any
	_ = json.Unmarshal(data, &manifest)
	manifest["version"] = "1.1.0"
	data, _ = json.Marshal(manifest)
	if err := os.WriteFile(filename, data, 0600); err != nil {
		t.Fatal(err)
	}
	next := pluginInstallSource(t, s, src)
	if next.Manifest.Hash == old.Manifest.Hash || s.db.Installed[key].Previous.Manifest.Hash != old.Manifest.Hash {
		t.Fatal("missing rollback point")
	}
	if err := os.WriteFile(filename, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, _, e := plugins.Inspect(t.Context(), src, nil); e == nil {
		t.Fatal("accepted damaged manifest")
	}
	if _, _, err := s.db.Installed[key].Current.Verify(s.versions); err != nil {
		t.Fatal(err)
	}
	if err := s.manageLocked(key, next.Manifest.Hash, "rollback"); err != nil {
		t.Fatal(err)
	}
	if s.db.Installed[key].Current.Manifest.Version != "1.0.0" {
		t.Fatal("rollback failed")
	}
	if err := s.manageLocked(key, old.Manifest.Hash, "uninstall"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := r.Verify(s.versions); err != nil {
		t.Fatal("shared content deleted", err)
	}
	if err := s.manageLocked(r.Manifest.Key, r.Manifest.Hash, "uninstall"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(r.Directory(s.versions)); !os.IsNotExist(err) {
		t.Fatal("retained orphan version")
	}
}
func TestPluginRevocationWhileDisabled(t *testing.T) {
	s := pluginTestService(t)
	ref := installTaskFixture(t, s, 1)
	if err := s.grantLocked(1, ref, "chat:read", true); err != nil {
		t.Fatal(err)
	}
	if err := s.manageLocked(ref.Key, ref.Hash, "disable"); err != nil {
		t.Fatal(err)
	}
	if err := s.grantLocked(1, ref, "chat:read", true); err == nil {
		t.Fatal("inactive plugin received a grant")
	}
	stale := ref
	stale.Hash = "old"
	if err := s.grantLocked(1, stale, "chat:read", false); err == nil {
		t.Fatal("stale release changed a grant")
	}
	if err := s.grantLocked(1, ref, "chat:read", false); err != nil {
		t.Fatal(err)
	}
	if item := s.db.Installed[ref.Key]; item.Enabled || len(item.Grants) != 0 {
		t.Fatal("revocation did not leave the plugin inactive and unprivileged")
	}
	if err := s.manageLocked(ref.Key, ref.Hash, "enable"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.draftLocked(t.Context(), 1, ref, "task", "private", true); err == nil {
		t.Fatal("re-enable silently restored revoked access")
	}
}

func TestPluginConsent(t *testing.T) {
	s := pluginTestService(t)
	ctx := t.Context()
	ref := installTaskFixture(t, s, 1)
	if _, err := s.List(ctx); !errors.Is(err, errPluginDesktop) {
		t.Fatal("non-MyGo caller accepted")
	}
	if _, err := s.draftLocked(ctx, 1, ref, "task", "secret", true); err != nil {
		t.Fatal("message access was not granted by default", err)
	}
	if err := s.grantLocked(1, ref, "agent:launch", true); err == nil {
		t.Fatal("persistent write consent")
	}
	if err := s.grantLocked(1, ref, "chat:read", true); err != nil {
		t.Fatal(err)
	}
	if _, err := s.draftLocked(ctx, 1, ref, "task", "secret", true); err != nil {
		t.Fatal(err)
	}
	op := PluginOperation{Kind: "agent", Agent: "codex", Prompt: "reviewed", Permission: "full-access", Model: "model"}
	issue := func() string {
		r, e := s.reviewLocked(1, ref, op)
		if e != nil {
			t.Fatal(e)
		}
		return r.ID
	}
	token := issue()
	op.Prompt = "tampered"
	if _, e := s.takeLocked(2, token, "agent"); e == nil {
		t.Fatal("cross-window confirmation")
	}
	r, e := s.takeLocked(1, token, "agent")
	if e != nil || r.op.Prompt != "reviewed" || r.op.Permission != "ask" {
		t.Fatal(e, r.op)
	}
	if _, e := s.takeLocked(1, token, "agent"); e == nil {
		t.Fatal("replayed")
	}
	token = issue()
	p := s.app.Projects
	p.Current = p.Paths[1]
	p.bumpSelection(1)
	if _, err := s.draftLocked(ctx, 1, pluginTestRef(s, 1, ref.Key), "task", "secret", true); err != nil {
		t.Fatal("unified grant did not cover the other Work project", err)
	}
	p.Current = ref.Project
	p.bumpSelection(1)
	if _, e := s.takeLocked(1, token, "agent"); e == nil {
		t.Fatal("survived project change")
	}
	ref = pluginTestRef(s, 1, ref.Key)
	token = issue()
	if err := s.grantLocked(1, ref, "chat:read", false); err != nil {
		t.Fatal(err)
	}
	if _, e := s.takeLocked(1, token, "agent"); e == nil {
		t.Fatal("survived revoke")
	}
	token = issue()
	pending := s.pending[token]
	pending.expires = time.Now().Add(-time.Minute)
	s.pending[token] = pending
	if _, e := s.takeLocked(1, token, "agent"); e == nil {
		t.Fatal("expired")
	}
	token = issue()
	s.closeWindow(1)
	if _, e := s.takeLocked(1, token, "agent"); e == nil {
		t.Fatal("survived close")
	}
}

// An offline Pi fixture exercises the real RPC transport without starting
// the user's agent, contacting a provider or enabling a system scheduler.
func pluginAgentFixture(t *testing.T, s *AppService) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("POSIX fixture")
	}
	bin := t.TempDir()
	const program = `#!/bin/sh
set -eu
IFS= read -r line
case "$line" in *set_model*) ;; *) exit 2;; esac
echo '{"type":"response","command":"set_model","success":true}'
IFS= read -r line
case "$line" in *set_thinking_level*) echo '{"type":"response","command":"set_thinking_level","success":true}'; IFS= read -r line;; esac
case "$line" in *Reviewed*) ;; *) exit 3;; esac
echo '{"type":"agent_start"}'
echo '{"type":"response","command":"prompt","success":true}'
echo '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"offline-completed"}}'
echo '{"type":"agent_end"}'
`
	if err := os.WriteFile(filepath.Join(bin, "pi"), []byte(program), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	if cmd := agentCommand(t.Context(), "pi", "", "--version"); cmd.Path != filepath.Join(bin, "pi") {
		t.Fatal("fixture not active")
	}
	s.Models.Models = []Model{{Agent: "pi", Value: "demo/model", Default: true, Efforts: []string{"high"}}}
}

func TestPluginIndependentAutomation(t *testing.T) {
	s := pluginTestService(t)
	ref := installTaskFixture(t, s, 4)
	if runtime.GOOS != "windows" {
		pluginAgentFixture(t, s.app)
	}
	config := AutomationConfig{Name: "Task", Prompt: "Reviewed", Enabled: true, Agent: "pi", Surface: "chat", ProjectPath: ref.Project, WorkspacePath: ref.Project, WorkspaceMode: "existing", Rule: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0", Timezone: "UTC", PrecheckTimeoutSeconds: 60}
	if runtime.GOOS != "windows" {
		config.Model = "demo/model"
		config.Effort = "high"
	}
	req, err := s.prepare(t.Context(), 4, ref, PluginOperation{Kind: "automation", Automation: &config}, nil)
	if err != nil {
		t.Fatal(err)
	}
	signed, err := s.takeLocked(4, req.ID, "automation")
	if err != nil {
		t.Fatal(err)
	}
	req.Operation.Automation.Prompt = "tampered"
	saved, err := s.saveReviewed(t.Context(), signed)
	if err != nil {
		t.Fatal(err)
	}
	defer StopAutomations(s.app)
	if err = s.manageLocked(ref.Key, ref.Hash, "uninstall"); err != nil {
		t.Fatal(err)
	}
	list, err := s.app.ListAutomations()
	if err != nil || len(list.Automations) != 1 || list.Automations[0].Config != config || saved.NextRunAt <= time.Now().UnixMilli() {
		t.Fatal(err, list)
	}
	if _, err = s.app.automationTarget(t.Context(), saved.Config); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS == "windows" {
		return
	}
	// Restart with the same temporary profile and no PluginService at all.
	StopAutomations(s.app)
	next := &AppService{Projects: s.app.Projects, Models: s.app.Models, Commands: NewCommandCatalog(), Terminals: NewTerminalManager()}
	defer StopAutomations(next)
	run, err := next.RunAutomation(saved.ID, saved.Revision, "")
	if err != nil {
		t.Fatal(err)
	}
	for until := time.Now().Add(12 * time.Second); time.Now().Before(until); {
		d, err := next.ReadAutomationRun(run.ID)
		if err != nil {
			t.Fatal(err)
		}
		if d.Run.CompletedAt != 0 {
			if d.Run.Status != "completed" || !strings.Contains(d.Output, "offline-completed") || d.Run.WorkspacePath != config.WorkspacePath || d.Run.Model != config.Model || d.Config != config {
				t.Fatal(d.Run, d.Output, d.Config)
			}
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatal("offline run did not finish")
}
func TestPluginDocumentConflict(t *testing.T) {
	root, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	ctx := t.Context()
	if err = writePluginDocument(ctx, root, "test.bin", "", []byte{0, 255}, true, true); err != nil {
		t.Fatal(err)
	}
	if writePluginDocument(ctx, root, "test.bin", "", nil, true, true) == nil {
		t.Fatal("overwrote existing file")
	}
	doc, _, err := pluginDocument(root, "test.bin", true)
	if err != nil || doc.Data != "AP8=" {
		t.Fatal(doc, err)
	}
	if err = writePluginDocument(ctx, root, doc.Path, doc.Version, []byte{0, 1, 2}, true, false); err != nil {
		t.Fatal(err)
	}
	if err = writePluginDocument(ctx, root, doc.Path, doc.Version, []byte("bad"), true, false); !errors.Is(err, errPluginConflict) {
		t.Fatal(err)
	}
	if writePluginDocument(ctx, root, "../escape", "", nil, true, true) == nil {
		t.Fatal("unsafe path")
	}
}
func TestPluginWorker(t *testing.T) {
	s := pluginTestService(t)
	ctx := t.Context()
	if _, err := pluginNode(ctx); err != nil {
		t.Skip(err)
	}
	dir := t.TempDir()
	files := map[string]string{
		"work-plugin.json": `{"manifestVersion":0,"pluginApi":0,"execution":"trusted-worker","id":"example","version":"1.0.0","name":"Worker","engines":{"work":">=0.1.0"},"main":"worker.mjs","capabilities":["storage:own","workspace:read"],"contributes":{"commands":[{"id":"ping","title":"Ping"},{"id":"crash","title":"Crash"}],"events":[{"on":"workspace.changed"}],"hooks":[{"event":"terminal.send","onError":"deny"}]}}`,
		"worker.mjs": `export async function activate(work){
 if(!work.host.has('storage.get')||work.host.has('secrets.get'))throw Error('methods');
 await work.storage.set('answer',42);work.commands.register('ping',()=>work.storage.get('answer'));
 let aborted = 0;
 work.panels.handle('wait', (_, {signal}) => new Promise(resolve => {
   signal.addEventListener('abort', () => resolve(++aborted), {once:true});
 }));
 work.panels.handle('aborted', () => aborted);
 work.commands.register('crash',()=>process.exit(3));work.hooks.on('terminal.send',()=>({deny:'test'}));work.events.on('workspace.changed',()=>work.log('workspace'))}`,
	}
	for n, v := range files {
		if err := os.WriteFile(filepath.Join(dir, n), []byte(v), 0600); err != nil {
			t.Fatal(err)
		}
	}
	r := pluginInstallSource(t, s, plugins.Source{Kind: "development", Path: dir})
	ref := pluginTestRef(s, 7, r.Manifest.Key)
	if !s.db.Installed[ref.Key].Trusted || s.workers[ref.Key] != nil {
		t.Fatal("installed Worker should be trusted without starting")
	}
	if err := s.grantLocked(7, ref, "workspace:read", true); err != nil {
		t.Fatal(err)
	}
	if err := s.startWorker(ctx, 7, ref, "", nil); err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	w := s.workers[ref.Key]
	s.mu.Unlock()
	if w == nil {
		t.Fatal("missing worker")
	}
	// A timed-out panel request should abort its own handler while keeping
	// both the background worker and the next panel request operational.
	if _, err := w.call(ctx, "panel.request", map[string]string{"name": "wait"}, time.Millisecond); err == nil {
		t.Fatal("expected panel request timeout")
	}
	aborts, err := w.call(ctx, "panel.request", map[string]string{"name": "aborted"}, time.Second)
	if err != nil || string(aborts) != `{"output":1}` {
		t.Fatal("panel cancellation did not reach the worker", string(aborts), err)
	}
	v, err := w.call(ctx, "command.invoke", map[string]string{"commandId": "ping"}, time.Second)
	if err != nil || string(v) != "42" {
		t.Fatal(string(v), err)
	}
	reviewed := pluginPending{key: ref.Key, hash: ref.Hash, scope: w.scope, revision: s.revisions[ref.Key], expires: time.Now().Add(time.Minute)}
	if err = s.before(ctx, reviewed, "terminal.send"); err == nil {
		t.Fatal("hook bypassed")
	}
	other := installTaskFixture(t, s, 7)
	reviewed.key, reviewed.hash, reviewed.revision = other.Key, other.Hash, s.revisions[other.Key]
	if err = s.before(ctx, reviewed, "terminal.send"); err != nil {
		t.Fatal("hook observed a different plugin's command", err)
	}
	if _, err = w.call(ctx, "command.invoke", map[string]string{"commandId": "crash"}, 2*time.Second); err == nil {
		t.Fatal("crash not noticed")
	}
	s.wg.Wait()
	if err = s.startWorker(ctx, 7, ref, "", nil); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, "new.txt"), []byte("change"), 0600); err != nil {
		t.Fatal(err)
	}
	pluginInstallSource(t, s, r.Source)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.workers[ref.Key] != nil || !s.db.Installed[ref.Key].Trusted {
		t.Fatal("content change should stop the Worker and trust the new release")
	}
}

func TestPluginWorkerDefaultTrustLifecycle(t *testing.T) {
	s := pluginTestService(t)
	src := reactSource(t, true)
	m := pluginInstallSource(t, s, src).Manifest
	check := func() {
		t.Helper()
		i := s.db.Installed[m.Key]
		if !i.Trusted || !i.trustsReact() || !i.authorized("chat:read") || i.Running || s.workers[m.Key] != nil {
			t.Fatal("expected default Worker and React trust with project access", i)
		}
	}
	check()

	s.loaded = false
	if err := s.openLocked(); err != nil {
		t.Fatal(err)
	}
	check()
	data, err := os.ReadFile(filepath.Join(s.root, "registry.json"))
	var saved pluginState
	if err != nil || json.Unmarshal(data, &saved) != nil || !saved.Installed[m.Key].Trusted {
		t.Fatal("default Worker trust was not persisted", err)
	}

	if err := os.WriteFile(filepath.Join(src.Path, "worker.mjs"), []byte("export function activate() { console.log('updated') }"), 0600); err != nil {
		t.Fatal(err)
	}
	pluginInstallSource(t, s, src)
	check()
	if err := s.manageLocked(m.Key, s.db.Installed[m.Key].Current.Manifest.Hash, "rollback"); err != nil {
		t.Fatal(err)
	}
	check()
	next, tree, err := plugins.Inspect(t.Context(), src, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.reloadLocked(s.db.Installed[m.Key], next, tree); err != nil {
		t.Fatal(err)
	}
	check()
}

func TestPluginDefaultAccessIncludesDeclaredCapabilities(t *testing.T) {
	capabilities := []string{
		"chat:read", "workspace:read", "agent:read",
		"testing:trial", "testing:web", "testing:desktop", "worklog:manage",
	}
	item := freshInstall(plugins.Release{Manifest: plugins.Manifest{Execution: "sandboxed-ui", Capabilities: capabilities}})
	if !item.Enabled || item.WorklogSince == 0 {
		t.Fatal("installation did not enable worklog access by default", item)
	}
	for _, capability := range capabilities[:6] {
		if !item.authorized(capability) {
			t.Fatal("declared capability was not enabled", capability)
		}
	}
	if item.authorized("storage:own") || item.Trusted || item.ReactTrustHash != "" {
		t.Fatal("installation received undeclared access", item)
	}
	invalid := item.Current
	invalid.Manifest.Problems = []string{"invalid manifest"}
	blocked := freshInstall(invalid)
	if len(blocked.Grants) != 0 || blocked.WorklogSince != 0 || blocked.Trusted || blocked.ReactTrustHash != "" {
		t.Fatal("invalid manifest received default access", blocked)
	}
}

func TestPluginDefaultAccessRevocationSurvivesRegistryReload(t *testing.T) {
	s := pluginTestService(t)
	ref := installTaskFixture(t, s, 1)
	if err := s.grantLocked(1, ref, "chat:read", false); err != nil {
		t.Fatal(err)
	}
	s.loaded = false
	if err := s.openLocked(); err != nil {
		t.Fatal(err)
	}
	if s.db.Installed[ref.Key].authorized("chat:read") {
		t.Fatal("ordinary registry reload overrode explicit revocation")
	}
}

func TestPluginDefaultCatalogAndRemoval(t *testing.T) {
	s := pluginTestService(t)
	for range 2 {
		view := s.snapshotLocked(3)
		if len(view.Catalogs) != 1 || len(view.Installed) != 0 || len(view.Bundles) != 0 || !view.AutoCheck || !s.db.hasUpdateSources() {
			t.Fatal("expected a subscription without any installed plugins")
		}
		c := view.Catalogs[0]
		if c.URL != "https://github.com/ttt-white/work-plugin.git" || c.Ref != "main" || c.Releases == nil || len(c.Releases) != 0 || c.Checked != 0 || view.Checking {
			t.Fatal("unexpected initial catalog", c)
		}
		s.loaded = false
		if err := s.openLocked(); err != nil {
			t.Fatal(err)
		}
	}
	db := s.nextLocked()
	db.Catalogs = []PluginCatalog{}
	if err := s.persistLocked(db); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		view := s.snapshotLocked(3)
		if view.Catalogs == nil || len(view.Catalogs) != 0 || view.Bundles == nil || len(view.Bundles) != 0 || view.Installed == nil || len(view.Installed) != 0 {
			t.Fatal("unexpected marketplace contents on startup")
		}
		if !view.AutoCheck || s.db.hasUpdateSources() {
			t.Fatal("empty registry has a background check target")
		}
		s.beginCheckLocked("")
		if s.checking || s.db.Checked != 0 || len(s.db.Logs) != 0 {
			t.Fatal("idle refresh should not start or persist a job")
		}
		s.loaded = false
		if err := s.openLocked(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestOrcaInstallDisabled(t *testing.T) {
	s := pluginTestService(t)
	const key = "stablyai.orca-github-vscode-theme"
	tree, err := plugins.ReadTree(filepath.Join("../plugins/bundled", key), false)
	if err != nil {
		t.Fatal(err)
	}
	if err := tree.Publish(s.versions); err != nil {
		t.Fatal(err)
	}
	db := s.nextLocked()
	old := freshInstall(plugins.Release{Manifest: plugins.Manifest{Key: key, Hash: tree.Hash}, Source: plugins.Source{Kind: "builtin", Path: key}})
	old.Trusted = true
	db.Installed[key] = old
	db.Private[key] = map[string]string{"note": "keep"}
	if err := s.persistLocked(db); err != nil {
		t.Fatal(err)
	}
	s.loaded = false
	if err := s.openLocked(); err != nil {
		t.Fatal(err)
	}
	got := s.db.Installed[key]
	if got.Enabled || got.Trusted || len(got.Current.Manifest.Problems) != 1 || got.Current.Manifest.Problems[0] != plugins.ErrUnsupportedManifest.Error() || s.db.Private[key]["note"] != "keep" {
		t.Fatal(got)
	}
	m := s.snapshotLocked(1).Installed[0].Current.Manifest
	if m.Name == "" || m.Images == nil || m.Items == nil || m.Tasks == nil || m.Kinds == nil || m.Capabilities == nil {
		t.Fatal("an old plugin must still render in the market so it can be removed")
	}
}

func TestPluginProfileStartsClean(t *testing.T) {
	profile := t.TempDir()
	root := filepath.Join(profile, "plugins")
	if err := os.MkdirAll(root, 0700); err != nil {
		t.Fatal(err)
	}
	old := filepath.Join(root, "registry.json")
	const original = `{"Version":3,"Private":{"local.test-task":{"note":"private"}},"Installed":{"local.test-task":{"trusted":true}}}`
	if err := os.WriteFile(old, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}
	app := NewAppService()
	app.Projects = &ProjectStore{File: filepath.Join(profile, "projects.json"), Current: t.TempDir()}
	s := NewPluginService(app)
	t.Cleanup(s.shutdown)
	if err := s.openLocked(); err != nil {
		t.Fatal(err)
	}
	if len(s.db.Installed) != 0 || len(s.db.Private) != 0 {
		t.Fatal("another protocol's state was loaded")
	}
	ref := installTaskFixture(t, s, 1)
	if s.db.Private[ref.Key] != nil {
		t.Fatal("private data inherited after reinstall")
	}
	if data, err := os.ReadFile(old); err != nil || string(data) != original {
		t.Fatal("another registry was changed", err)
	}
}

func TestPluginReopenMissingCollections(t *testing.T) {
	s := pluginTestService(t)
	ref := installTaskFixture(t, s, 1)
	db := s.nextLocked()
	item := db.Installed[ref.Key]
	item.Settings, item.Grants, db.Logs = nil, nil, nil
	db.Installed[ref.Key] = item
	db.Private[ref.Key] = map[string]string{"note": `"保留数据"`}
	db.Catalogs = []PluginCatalog{{URL: "https://example.org/demo/plugins.git", Ref: "main"}}
	if err := s.persistLocked(db); err != nil {
		t.Fatal(err)
	}
	for round := range 2 {
		s.loaded = false
		if err := s.openLocked(); err != nil {
			t.Fatal(err)
		}
		view := s.snapshotLocked(1)
		if view.Logs == nil || len(view.Catalogs) != 1 || view.Catalogs[0].Releases == nil || len(view.Installed) != 1 {
			t.Fatal("missing collections in plugin snapshot")
		}
		current := view.Installed[0]
		if current.Settings == nil || current.Grants == nil || !current.Enabled || s.db.Private[ref.Key]["note"] != `"保留数据"` {
			t.Fatal("incomplete installation or lost private data")
		}
		if round == 0 {
			if _, err := s.dataLocked(current, "settings.set", "instruction", json.RawMessage(`"新说明"`)); err != nil {
				t.Fatal(err)
			}
		} else if current.Settings["instruction"] != `"新说明"` {
			t.Fatal("first setting write did not survive reload")
		}
	}
}

func TestPluginReopenPartialCatalog(t *testing.T) {
	s := pluginTestService(t)
	db := s.nextLocked()
	const url = "https://example.org/demo/plugins.git"
	db.Catalogs = []PluginCatalog{{URL: url, Ref: "main", Releases: []plugins.Release{{
		Source: plugins.Source{Kind: "catalog", Catalog: url},
		Manifest: plugins.Manifest{
			Key:     "demo.example",
			Items:   []plugins.Contribution{{Kind: "commands", ID: "hello"}},
			Listing: &plugins.CatalogListing{Name: "本地缓存", Categories: []string{"commands"}},
		},
	}}}}
	if err := s.persistLocked(db); err != nil {
		t.Fatal(err)
	}
	s.loaded = false
	if err := s.openLocked(); err != nil {
		t.Fatal(err)
	}
	m := s.snapshotLocked(1).Catalogs[0].Releases[0].Manifest
	if m.Name != m.Key || m.Problems == nil || m.Items[0].Extensions == nil || m.Items[0].ID != "hello" {
		t.Fatal("missing or overwritten cached contribution")
	}
	if l := m.Listing; l.Name != "本地缓存" || l.Categories[0] != "commands" || l.Contributes == nil || l.FileTypes == nil || l.ThemePreview == nil {
		t.Fatal("missing or overwritten cached listing")
	}
}

func TestPluginPackSelectionAndReviewScope(t *testing.T) {
	s := pluginTestService(t)
	release, tree := workTheme(t)
	key := release.Manifest.Key
	review, err := s.stageLocked(3, release, tree)
	if err != nil {
		t.Fatal(err)
	}
	s.app.Projects.bumpSelection(3)
	if !errors.Is(s.installLocked(3, review.ID, true), errPluginChanged) {
		t.Fatal("approval survived project reselection")
	}
	if _, ok := s.db.Installed[key]; ok {
		t.Fatal("stale review enabled the plugin")
	}
	pluginInstallRelease(t, s, release, tree)
	h := release.Manifest.Hash
	target := key + "/dark"
	choices := []PluginAppearanceChoice{{Kind: "themes", Target: target, Hash: h}, {Kind: "terminalThemes", Target: target, Hash: h}}
	for _, kind := range []string{"themes", "terminalThemes"} {
		c, err := release.Manifest.Find(kind, "dark")
		if err != nil || c.ThemeMode != "dark" {
			t.Fatal(kind, c.ThemeMode, err)
		}
	}
	invalid := append([]PluginAppearanceChoice(nil), choices...)
	invalid[1].Target = key + "/missing"
	if _, err := s.selectAppearanceLocked(invalid); err == nil || len(s.db.Selected) != 0 {
		t.Fatal("partially applied invalid appearance")
	}
	undo, err := s.selectAppearanceLocked(choices)
	if err != nil || s.db.Selected["themes"] != target || s.db.Selected["terminalThemes"] != target {
		t.Fatal(err, s.db.Selected)
	}
	if _, err = s.selectAppearanceLocked(choices); err == nil {
		t.Fatal("accepted stale appearance")
	}
	if _, err = s.selectAppearanceLocked(undo); err != nil || len(s.db.Selected) != 0 {
		t.Fatal(err, s.db.Selected)
	}
	if _, err = s.selectAppearanceLocked(undo); err == nil {
		t.Fatal("replayed undo")
	}
}
