//go:build plugin_native && darwin && arm64

package backend

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"golang.org/x/sys/unix"
)

// Exercise the actual production desktop chunks. Only installation uses a Go
// binding directly; navigation, authorization and closure go through Work UI.
func TestPluginNativePage(t *testing.T) {
	dist, plugin := os.Getenv("WORK_PLUGIN_DIST"), os.Getenv("WORK_NATIVE_PLUGIN_DIST")
	if dist == "" || plugin == "" {
		t.Skip("set WORK_PLUGIN_DIST and WORK_NATIVE_PLUGIN_DIST")
	}
	if _, err := os.Stat(filepath.Join(dist, "index.html")); err != nil {
		t.Fatal(err)
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	t.Setenv("SHELL", "/bin/zsh")
	prior := http.DefaultTransport
	http.DefaultTransport = &offlineMarket{}
	defer func() { http.DefaultTransport = prior }()
	mygo.SetFrontend(os.DirFS(dist))
	ctx, cancel := context.WithTimeout(t.Context(), 55*time.Second)
	defer cancel()
	w := newAppWindow(mygo.WindowOptions{Title: "Work · 原生插件页面测试", Width: 1050, Height: 720, Hidden: true,
		Page: mygo.PageOptions{Session: mygo.NewEphemeralSession(), BackgroundThrottling: mygo.ThrottlingOff,
			PreloadScript: `
if (self === top) {
  window.issues = [];
  addEventListener('error', e => issues.push(String(e.message)));
  addEventListener('unhandledrejection', e => issues.push(String(e.reason)));
}`}})
	w.OnClosed(func() { nativePlugins.closeWindow(w.ID()) })
	defer w.Destroy()
	ready := make(chan struct{})
	w.Page().OnDidFinishLoad(sync.OnceFunc(func() { close(ready) }))
	if err := w.Page().LoadURL("/"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	case <-ready:
	}
	w.Show()
	w.Focus()
	path, _ := json.Marshal(plugin)
	run := func(script string) {
		t.Helper()
		value, err := w.Page().EvalContext(ctx, `(async () => {
  const $ = s => document.querySelector(s);
  const button = (parent,label) => [...document.querySelectorAll(parent+' button')].find(b => b.textContent.trim()===label);
  const until = async fn => {
    for(let i=0; i<350; i++) {
      if(await fn()) return;
      await new Promise(r => setTimeout(r,32));
    }
    throw Error('Timed out: '+fn+' '+JSON.stringify(issues)+' '+document.body.innerText.slice(-450));
  };
  const list = async () => (await mygo.call('PluginService.List')).installed.find(i => i.current.manifest.key===window.key);
  const rail = () => $('[data-app-rail-item="panel:'+window.key+'/'+window.panel+'"]');
  const consent = '[data-plugin-review="native"]';
  const close = () => $('[aria-label="关闭 '+window.titleName+'"]');
  `+script+`})()`)
		if err != nil {
			t.Fatal(err)
		}
		t.Log(value)
	}
	run(`
  await until(() => $('[data-app-rail-item=workspaces]'));
  const stage = await mygo.call('PluginService.Inspect',{kind:'folder',path:` + string(path) + `},'','');
  const m=stage.release.manifest;
  if (m.execution!=='trusted-native' || m.problems.length) throw Error('Not a native page: '+m.problems);
  window.key=m.key; window.hash=m.hash; window.panel=m.items[0].id; window.titleName=m.items[0].leftSidebarTitle;
  window.framesShown=[];
  mygo.on('plugin-signaled', event => {
    if(event.type==='native' && event.key===key) {
      const signal=JSON.parse(event.data);
      if(signal.kind==='presented') framesShown.push(signal.id);
    }
  });
  await mygo.call('PluginService.Install',stage.id,true);
  await until(rail);
  if(rail().getAttribute('aria-label')!==window.titleName) throw Error('Unexpected menu title');
  if(m.items[0].icon==='icon.png') {
    const image=()=>rail().querySelector('svg[data-plugin-icon] image');
    await until(image);
    window.packageIcon=image().getAttribute('href');
    const decoded=new Image();
    decoded.src=window.packageIcon;
    await decoded.decode();
    if(!packageIcon.startsWith('data:image/png;base64,') || decoded.naturalWidth<16 || image().getBoundingClientRect().width<14)
      throw Error('Rail did not display package artwork');
  }
  const before=performance.now();
  rail().click();
  await until(() => button(consent,'信任并运行'));
  const initial=await list();
  if(initial.running || initial.nativeTrustHash || initial.grants.length) throw Error('Unexpected default authorization');
  return {installed:key,title:window.titleName,packageIcon:!!window.packageIcon,consentMilliseconds:performance.now()-before};`)
	run(`
  const start=performance.now();
  $(consent+' [role=checkbox]').click();
  await until(() => $(consent+' [aria-checked=true]'));
  button(consent,'信任并运行').click();
  await until(() => framesShown.length > 0);
  const shown=performance.now()-start;
  const app=await list();
  if(!app.grants.some(g=>g.capability==='workspace:read')) throw Error('Missing workspace grant');
  const box=$('[data-native-plugin-view]').getBoundingClientRect();
  if(!app.running || app.nativeTrustHash!==window.hash || box.width < 500 || box.height < 200 || $('#plugin-page iframe')) throw Error('Missing native content area');
  $('[data-app-rail-item=workspaces]').click();
  await until(() => !$('#plugin-page'));
  if(!(await list()).running) throw Error('Leaving the page stopped the child');
  return {firstFrameMilliseconds:shown,width:box.width,height:box.height};`)
	visible := func(want bool) {
		t.Helper()
		for range 120 {
			nativePlugins.mu.Lock()
			ok := false
			for _, v := range nativePlugins.nativeViews {
				if v.window == w && v.view != nil && v.visible == want {
					ok = true
				}
			}
			nativePlugins.mu.Unlock()
			if ok {
				return
			}
			time.Sleep(25 * time.Millisecond)
		}
		t.Fatalf("native page visibility did not become %t", want)
	}
	visible(false)
	run(`
  const count=framesShown.length;
  rail().click();
  await until(() => framesShown.length > count);
  if(new Set(framesShown).size!==1) throw Error('Page switch restarted the child');
  close().click();
  await until(() => button('[role=dialog]','取消'));
  return 'retained the same process and requested close confirmation';`)
	visible(false)
	run(`
  button('[role=dialog]','取消').click();
  await until(() => !$('[role=dialog]'));
  return 'cancelled close';`)
	visible(true)
	// The crash belongs exclusively to this test window's helper, never any
	// instance running in the developer's own app.
	var pid int32
	nativePlugins.mu.Lock()
	for _, v := range nativePlugins.nativeViews {
		if v.window == w && v.visible && v.view != nil {
			pid = v.pid
		}
	}
	nativePlugins.mu.Unlock()
	process, err := unix.SysctlKinfoProc("kern.proc.pid", int(pid))
	if err != nil || pid < 2 || process.Proc.P_pid != pid || int(process.Eproc.Ppid) != os.Getpid() || int(process.Eproc.Ucred.Uid) != os.Getuid() {
		t.Fatal("unexpected process identity for this window")
	}
	if err = unix.Kill(int(pid), unix.SIGKILL); err != nil {
		t.Fatal(err)
	}
	run(`
  const retry=() => button('[data-native-plugin-view]','重新启动');
  await until(retry);
  $('[data-app-rail-item=workspaces]').click();
  await until(() => !$('#plugin-page'));
  rail().click();
  await until(retry);
  if((await list()).running) throw Error('Crashed process restarted without an explicit click');
  retry().click();
  await until(() => new Set(framesShown).size===2);
  return 'crash survived page remount and explicit restart presented a new process';`)
	run(`
  close().click();
  await until(() => button('[role=dialog]','结束会话并关闭'));
  button('[role=dialog]','结束会话并关闭').click();
  await until(async () => !$('#plugin-page') && !(await list()).running);
  $('[data-app-rail-item=plugins]').click();
  const row='[data-plugin-key="'+key+'"] [data-plugin-row-name]';
  await until(() => $(row));
  const matchesIcon=prefix=>$(prefix+' svg[data-plugin-icon] image')?.getAttribute('href')===window.packageIcon;
  if(window.packageIcon) await until(() => matchesIcon('[data-plugin-key="'+key+'"]'));
  $(row).click();
  await until(() => button('[data-plugin-details]','权限'));
  if(window.packageIcon) await until(() => matchesIcon('[data-plugin-details] header'));
  // Radix Tabs commits a primary mouse down, not an isolated synthetic click.
  button('[data-plugin-details]','权限').dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));
  await until(() => button('[data-plugin-details]','撤销原生运行授权'));
  button('[data-plugin-details]','撤销原生运行授权').click();
  await until(async () => !(await list()).nativeTrustHash);
  rail().click();
  await until(() => button(consent,'信任并运行'));
  if((await list()).running || issues.length) throw Error('Revocation or renderer error: '+JSON.stringify(issues));
  await mygo.call('PluginService.Manage',key,window.hash,'uninstall');
  await until(() => !rail());
  return 'confirmed close, revoked trust, verified fresh consent and uninstalled';`)
}
