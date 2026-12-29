//go:build plugin_native

package backend

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"ttjl/work/internal/frontend"
)

// Render the production desktop build against a real plugin registry. Keep
// unrelated services offline and never open a real project, provider or shell.
type nativeMarketShell struct{}

func (nativeMarketShell) Workspace(string) Workspace {
	return Workspace{Path: nativePlugins.app.Projects.Current, Files: []string{}, Changes: []FileChange{}, Recent: []Project{}, Branches: []Branch{}}
}
func (s nativeMarketShell) SelectWorkspace(p string) Workspace             { return s.Workspace(p) }
func (s nativeMarketShell) WorkspaceDetails(p, _ string, _ bool) Workspace { return s.Workspace(p) }
func (nativeMarketShell) Catalog() any {
	return map[string]any{"models": []any{map[string]any{"agent": "codex", "value": "codex", "label": "Codex", "default": true, "efforts": []string{"high"}}}, "unavailable": []string{}}
}
func (nativeMarketShell) SessionHistoryDepth(int) []SessionRecord  { return []SessionRecord{} }
func (nativeMarketShell) CachedSessionHistory(int) []SessionRecord { return []SessionRecord{} }
func (nativeMarketShell) ListAutomations() any {
	return map[string]any{"automations": []string{}, "runs": []string{}, "warning": ""}
}
func (nativeMarketShell) GetAwakeStatus() any {
	return map[string]any{"mode": "off", "screen": false, "revision": 1}
}
func (nativeMarketShell) SetWindowCloseState(bool, bool)      {}
func (nativeMarketShell) WorkspaceColumns() []WorkspaceColumn { return []WorkspaceColumn{} }
func (nativeMarketShell) ClaimAutomationTerminal() any        { return map[string]string{"runId": ""} }
func (nativeMarketShell) WorkspacePorts() []int               { return []int{} }

// A profile with automatic checks off and then no subscriptions must stay offline.
// Refuse all outgoing Go HTTP requests, even if this test regresses.
type offlineMarket struct{ requests atomic.Int32 }

func (f *offlineMarket) RoundTrip(req *http.Request) (*http.Response, error) {
	f.requests.Add(1)
	return nil, fmt.Errorf("offline test: unexpected request to %s", req.URL.Host)
}

func TestPluginNativeMarket(t *testing.T) {
	dist := os.Getenv("WORK_PLUGIN_DIST")
	if dist == "" {
		t.Skip("set WORK_PLUGIN_DIST for the desktop market")
	}
	// Also exercise the production archive reader and its on-demand inflation
	// of the card and detail chunks, without unpacking or modifying the app.
	if filepath.Ext(dist) == ".zip" {
		digest := os.Getenv("WORK_PLUGIN_DIST_SHA256")
		if digest == "" {
			t.Fatal("set WORK_PLUGIN_DIST_SHA256 to the packaged build's frontendDigest")
		}
		ui, err := frontend.Open(dist, digest)
		if err != nil {
			t.Fatal(err)
		}
		defer ui.Close()
		mygo.SetFrontend(ui)
	} else {
		if _, err := os.Stat(filepath.Join(dist, "index.html")); err != nil {
			t.Fatal(err)
		}
		mygo.SetFrontend(os.DirFS(dist))
	}
	offline := &offlineMarket{}
	transport := http.DefaultTransport
	http.DefaultTransport = offline
	defer func() { http.DefaultTransport = transport }()
	t.Setenv("PATH", t.TempDir())
	nativePlugins.mu.Lock()
	nativePlugins.db.AutoCheck = false
	nativePlugins.mu.Unlock()
	defer func() {
		nativePlugins.mu.Lock()
		nativePlugins.db.AutoCheck = false
		nativePlugins.mu.Unlock()
	}()
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	w := newAppWindow(mygo.WindowOptions{Title: "Work plugin market", Width: 527, Height: 429, Hidden: true,
		Page: mygo.PageOptions{Session: mygo.NewEphemeralSession(), BackgroundThrottling: mygo.ThrottlingOff, PreloadScript: `
    localStorage.setItem('work-shell-preferences', '{"theme":"light"}');
    window.issues = [];
    addEventListener('error', e => issues.push(String(e.message)));
    addEventListener('unhandledrejection', e => issues.push(String(e.reason)));`}})
	w.OnClosed(func() { nativePlugins.closeWindow(w.ID()) })
	defer w.Destroy()
	ready := make(chan struct{}, 1)
	w.Page().OnDidFinishLoad(func() {
		select {
		case ready <- struct{}{}:
		default:
		}
	})
	if err := w.Page().LoadURL("/"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-ready:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	run := func(script string) any {
		t.Helper()
		v, err := w.Page().EvalContext(ctx, `(async () => {
   const $ = s => document.querySelector(s);
   const until = async fn => {
     for(let i = 0; i < 200; i++) {
       if(fn()) return;
       await new Promise(r => setTimeout(r, 35));
     }
     throw Error('Timed out: ' + fn + ' ' + JSON.stringify(issues) + ' ' + document.body.innerText.slice(0, 180));
   };
   // An offscreen WKWebView can suspend requestAnimationFrame indefinitely.
   // Each step already waits for the actual DOM above.
   const paint = () => new Promise(r => setTimeout(r, 180));
   const empty = '[data-plugins-page] [data-plugin-empty]';
   const boxes = () => JSON.stringify(['[aria-label="搜索插件"]', empty].map(s => {
     const {x, y, width, height} = $(s).getBoundingClientRect();
     return [x, y, width, height];
   }));
   `+script+`})()`)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	shot := func(name string) {
		t.Helper()
		dir := os.Getenv("WORK_PLUGIN_SHOTS")
		if dir == "" {
			return
		}
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		data, err := w.CapturePage()
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "native-market-"+name+".png"), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	run(`
   const initial = await mygo.call('PluginService.List');
   const catalog = initial.catalogs[0];
   if (initial.checking || initial.checked || initial.catalogs.length !== 1 || catalog.releases.length ||
       catalog.url !== 'https://github.com/ttt-white/work-plugin.git' || catalog.ref !== 'main')
     throw Error('Missing Work catalog or unsolicited download');
   await mygo.call('PluginService.Catalog', catalog.url, catalog.ref, false);
   await mygo.call('PluginService.AutoCheck', true);
 `)
	t.Log(run(`
   const entry = () => $('.app-sidebar-mobile-header button[aria-label="插件"]');
   const sidebar = () => $('[aria-label="打开项目列表"],[aria-label="显示工作区侧边栏"]');
   await until(() => sidebar() || entry()?.offsetWidth);
   if(!entry()?.offsetWidth) sidebar().click();
   await until(() => entry()?.offsetWidth);
   const start = performance.now();
   let gaps = 0, firstSearch, firstRows, input;
   const observer = new MutationObserver(() => {
     if(!$('[data-app-rail-item="plugins"][aria-current="page"]')) return;
     const now = performance.now() - start;
     firstSearch ??= now;
     input ??= $('[aria-label="搜索插件"]');
     if(!input || $('[aria-label="搜索插件"]') !== input ||
        !($('[data-plugins-page] [data-plugin-loading]') || $(empty)) ||
        /正在加载插件|正在打开插件市场/.test(document.body.innerText)) gaps++;
     if($(empty)) {firstRows = now; observer.disconnect()}
   });
   observer.observe(document.body,{attributes:true,subtree:true,childList:true});
   entry().click();
   await until(() => $(empty));
   await document.fonts.ready;
   await paint();
   if(gaps || !input || firstRows === undefined || issues.length) throw Error('First render: ' + JSON.stringify({gaps, issues}));
   const state = await mygo.call('PluginService.List');
   if(state.catalogs.length || state.bundles.length || state.installed.length || state.checking || state.checked ||
      $('[data-plugin-cover-pending], [data-plugin-group="popular"], [aria-label="按目录筛选"]')) throw Error('Unexpected remote market');
   window.initialLayout = boxes();
   return {innerWidth, innerHeight, devicePixelRatio, firstSearch, firstRows, gaps, initialLayout};
 `))
	shot("ready")
	run(`
   await mygo.call('PluginService.CheckUpdates');
   await paint();
   const state = await mygo.call('PluginService.List');
   if(!state.autoCheck || state.checked || state.checking || state.catalogs.length || initialLayout !== boxes() || issues.length)
     throw Error('Refresh changed local profile: ' + boxes() + ' ' + JSON.stringify(issues));
   if (!$(empty).textContent.includes('暂无可浏览的插件')) throw Error('Missing empty state');
 `)
	shot("empty")
	// Exercise the production card and detail chunks against a real, local
	// installation. A changed input alone does not prove the host saved it.
	ref := installTaskFixture(t, nativePlugins, w.ID())
	defer func() {
		nativePlugins.mu.Lock()
		defer nativePlugins.mu.Unlock()
		if err := nativePlugins.manageLocked(ref.Key, ref.Hash, "uninstall"); err != nil {
			t.Error(err)
		}
	}()
	run(`
   const row = () => $('[data-plugin-key="local.test-task"] [data-plugin-row-name]');
   await until(row);
   row().click();
   const field = () => $('[data-plugin-details] input[aria-label="任务说明"]');
   await until(field);
   const initial = field().value;
   const value = '请保留这条说明。';
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field(), value);
   field().dispatchEvent(new Event('input', {bubbles:true}));
   const save = () => [...document.querySelectorAll('[data-plugin-details] button')].find(b => b.textContent === '保存');
   await until(() => save() && !save().disabled);
   save().click();
   const reset = () => $('[data-plugin-details] button[aria-label="重置 任务说明"]');
   await until(() => reset() && !reset().disabled);
   const settings = async () => (await mygo.call('PluginService.List')).installed.find(i => i.current.manifest.key === 'local.test-task').settings;
   if (!initial || (await settings()).instruction !== JSON.stringify(value)) throw Error('Setting did not reach the host');
   reset().click();
   await until(() => !reset() && field()?.value === initial && !field().disabled);
   if ('instruction' in await settings() || issues.length) throw Error('Reset failed: ' + JSON.stringify(issues));
   await paint();
 `)
	shot("detail")
	t.Log("verified local plugin details, save and reset with the real desktop bindings")
	feature := pluginInstallSource(t, nativePlugins, pluginFeatureSource(t)).Manifest
	defer func() {
		nativePlugins.mu.Lock()
		defer nativePlugins.mu.Unlock()
		if err := nativePlugins.manageLocked(feature.Key, feature.Hash, "uninstall"); err != nil {
			t.Error(err)
		}
	}()
	run(`
   $('[data-plugin-details] button[aria-label="返回插件"]').click();
   const row = () => $('[data-plugin-key="local.build-center"] [data-plugin-row-name]');
   await until(row);
   row().click();
   const toggle = label => $('[data-plugin-details] [role="switch"][aria-label="'+label+'"]');
   const panel = '侧栏面板 · 构建中心', page = '菜单面板 · 构建中心', task = '聊天任务 · 审阅构建中心';
   const enabled = label => toggle(label)?.getAttribute('aria-checked') === 'true';
   await until(() => toggle(panel) && toggle(page) && toggle(task));
   if (enabled(panel) || !enabled(page) || !enabled(task)) throw Error('Incorrect feature defaults');
   for (const label of [panel, page, task]) {
     await until(() => !toggle(label).disabled);
     toggle(label).click();
     await until(() => enabled(label) === (label === panel) && !toggle(label).disabled);
   }
   const item = (await mygo.call('PluginService.List')).installed.find(i => i.current.manifest.key === 'local.build-center');
   const disabled = Object.keys(item.disabledFeatures).sort().join(',');
   if (disabled !== 'chat/build,leftSidebar/build' || !item.enabled || issues.length) throw Error('Unexpected feature state: ' + disabled + ' ' + JSON.stringify(issues));
   const button = name => [...document.querySelectorAll('[data-plugin-details] button')].find(b => b.textContent === name);
   if (!button('打开草稿').disabled || !button('打开页面').disabled || button('打开面板').disabled) throw Error('Wrong feature buttons');
   await paint();
 `)
	shot("features")
	t.Log("verified independent menu, sidebar and task switches through the desktop registry")
	t.Log(run(`
   const {project,identity,epoch} = await mygo.call('PluginService.List');
   const path = await mygo.call('PluginService.CreatePlugin',{project,identity,epoch,id:'react-note',name:'React 便签',menuFrame:'react'});
   const stage = await mygo.call('PluginService.Inspect',{kind:'folder',path:path+'/src'},'','');
   await mygo.call('PluginService.Install',stage.id,true);
   const {key,hash}=stage.release.manifest;
   const menu = () => $('[data-app-rail-item="panel:local.react-note/notes"]');
   await until(menu);
   menu().click();
   const button = name => [...document.querySelectorAll('button')].find(b=>b.textContent===name);
   await until(()=>button('审查 React 界面'));
   if ($('[data-plugin-renderer="react"]')) throw Error('React loaded before approval');
   button('审查 React 界面').click();
   const approve=()=>button('信任此版本并加载');
   await until(approve);
   if (!approve().disabled) throw Error('missing acknowledgement');
   $('[data-plugin-review="react"] [role="checkbox"]').click();
   await until(()=>!approve().disabled);
   approve().click();
   const note=()=>$('[data-plugin-renderer="react"] > div')?.shadowRoot?.querySelector('textarea');
   await until(()=>note() && !note().disabled);
   const initial=note();
   Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(initial,'保留 React 草稿');
   initial.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
   await until(()=>initial.getRootNode().textContent.includes('尚未保存'));
   $('[aria-label="关闭 React 便签"]').click();
   await until(()=>!$('#plugin-page'));
   menu().click();
   await until(()=>$('#plugin-page'));
   if(note()!==initial || note().value!=='保留 React 草稿' || $('#plugin-page iframe')) throw Error('React page was remounted');
   await mygo.call('PluginService.Manage',key,hash,'untrust-react');
   await until(()=>button('审查 React 界面'));
   if (initial.isConnected || issues.length) throw Error('React teardown: '+JSON.stringify(issues));
   await mygo.call('PluginService.Manage',key,hash,'uninstall');
   return 'verified native React review, hooks, cached draft and revocation';
 `))
	t.Log(run(`
   const {project,identity,epoch} = await mygo.call('PluginService.List');
   const path = await mygo.call('PluginService.CreatePlugin',{project,identity,epoch,id:'data-note',name:'数据便签',menuFrame:'declarative'});
   const stage = await mygo.call('PluginService.Inspect',{kind:'folder',path:path+'/src'},'','');
   await mygo.call('PluginService.Install',stage.id,true);
   const {key,hash}=stage.release.manifest;
   const menu=()=>$('[data-app-rail-item="panel:local.data-note/notes"]');
   const note=() => $('#plugin-page [data-plugin-renderer="declarative"] textarea');
   const save=() => $('#plugin-page [data-plugin-renderer="declarative"] button');
   await until(menu);
   menu().click();
   await until(note);
   const initial=note();
   const edit=value=>{
     Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(note(),value);
     note().dispatchEvent(new Event('input',{bubbles:true}));
   };
   edit('保存到插件存储');
   await until(()=>!save().disabled);
   save().click();
   await until(()=>$('#plugin-page').textContent.includes('已与本机存储同步'));
   edit('未保存的草稿');
   await until(()=>!save().disabled);
   $('[aria-label="关闭 数据便签"]').click();
   await until(()=>!$('#plugin-page'));
   menu().click();
   await until(note);
   if (note()!==initial || note().value!=='未保存的草稿' || $('#plugin-page iframe')) throw Error('Declarative page was remounted');
   await mygo.call('PluginService.SetFeatureEnabled',key,hash,'leftSidebar','notes',false);
   await until(()=>!menu() && !initial.isConnected);
   await mygo.call('PluginService.SetFeatureEnabled',key,hash,'leftSidebar','notes',true);
   await until(menu);
   menu().click();
   await until(note);
   if (note().value!=='保存到插件存储' || issues.length) throw Error('Incorrect saved value or stale draft: '+JSON.stringify(issues));
   await mygo.call('PluginService.Manage',key,hash,'uninstall');
   return 'verified native declarative scaffold, storage, cached draft and cleanup';
 `))
	if calls := offline.requests.Load(); calls != 0 {
		t.Fatalf("unexpected HTTP requests: %d", calls)
	}
	t.Log("no catalog, statistics, cover or update requests on launch and refresh")
}
