//go:build plugin_native

package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"testing/fstest"
	"time"

	"github.com/egoist/mygo"
	"ttjl/work/internal/pluginwindow"
)

// Opt-in native integration. No user project, plugin registry, AI provider or
// scheduler is opened. The optional market test also binds a stub shell.
var nativePlugins *PluginService
var nativeTestShell any = nativeMarketShell{}

func TestMain(m *testing.M) {
	root, err := os.MkdirTemp("", "work-plugin-host-test-")
	if err != nil {
		panic(err)
	}
	project := filepath.Join(root, "workspace")
	if err = os.Mkdir(project, 0700); err != nil {
		panic(err)
	}
	app := &AppService{Projects: &ProjectStore{File: filepath.Join(root, "projects.json"), Paths: []string{project}, Current: project}, Models: &ModelCatalog{}, Commands: NewCommandCatalog(), Terminals: NewTerminalManager()}
	nativePlugins = NewPluginService(app)
	if err := nativePlugins.openLocked(); err != nil {
		panic(err)
	}
	nativePlugins.db.AutoCheck = false
	mygo.Bind(nativePlugins)
	if os.Getenv("WORK_PLUGIN_DIST") != "" {
		mygo.BindAs("AppService", nativeTestShell)
	}
	mygo.App.OnWindowAllClosed(func() {})
	done := make(chan int, 1)
	mygo.App.WhenReady(func() {
		nativePlugins.start()
		go func() { done <- m.Run(); mygo.App.Quit() }()
	})
	if err := mygo.App.Run(); err != nil {
		panic(err)
	}
	nativePlugins.shutdown()
	_ = os.RemoveAll(root)
	select {
	case code := <-done:
		os.Exit(code)
	default:
		os.Exit(1)
	}
}

func TestPluginNativeHost(t *testing.T) {
	installTaskFixture(t, nativePlugins, 1)
	mygo.SetFrontend(fstest.MapFS{"index.html": {Data: []byte(`<!doctype html><meta charset="UTF-8"><title>Work plugin integration</title><script>window.changed=0;window.call=(method,...args)=>mygo.call('PluginService.'+method,...args);mygo.on('plugins-changed',()=>{window.changed++});</script>`)}})
	ctx, cancel := context.WithTimeout(t.Context(), 70*time.Second)
	defer cancel()
	window := func() *mygo.Window {
		w := mygo.NewWindow(mygo.WindowOptions{Hidden: true, Title: "Plugin host test", Page: mygo.PageOptions{Session: mygo.NewEphemeralSession(), BackgroundThrottling: mygo.ThrottlingOff}})
		w.OnClosed(func() { nativePlugins.closeWindow(w.ID()) })
		t.Cleanup(w.Destroy)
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
		return w
	}
	first, second := window(), window()
	eval := func(w *mygo.Window, js string) any {
		t.Helper()
		got, err := w.Page().EvalContext(ctx, "(async()=>{"+js+"})()")
		if err != nil {
			t.Fatal(js, err)
		}
		return got
	}
	assert := func(w *mygo.Window, js string) {
		t.Helper()
		if got := eval(w, js); got != true {
			t.Fatalf("wanted true, got %v for %s", got, js)
		}
	}
	for _, w := range []*mygo.Window{first, second} {
		assert(w, `const s=await call('List');const m=s.installed[0].current.manifest;window.task={key:m.key,hash:m.hash,identity:s.identity,epoch:s.epoch,project:s.project};return !s.autoCheck&&m.key==='local.test-task'&&!!s.identity;`)
	}
	assert(first, `if(!(await call('Draft',task,'task','first',true)).endsWith('first'))return false;
      await call('Grant',task,'chat:read',false);
      try {await call('Draft',task,'task','revoked',true);return false}catch{return true}`)
	nativePlugins.mu.Lock()
	nativePlugins.loaded = false
	err := nativePlugins.openLocked()
	nativePlugins.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	assert(second, `try {await call('Draft',task,'task','revoked',true);return false}catch{return (await call('List')).installed[0].grants.length===0}`)
	assert(first, `await call('Grant',task,'chat:read',true);return (await call('Draft',task,'task','only this',true)).endsWith('only this')`)
	assert(second, `for(let i=0;i<80&&!changed;i++)await new Promise(r=>setTimeout(r,25));return changed>0&&(await call('List')).installed[0].grants.length===1`)
	t.Log("default grant, revocation, registry reopen, explicit re-grant and cross-window events verified")
	assert(first, `const {project, identity, epoch, sdkFile} = await call('List');
    if (!sdkFile?.startsWith('work-plugin-') || !sdkFile.endsWith('.zip')) return false;
    const path = await call('CreatePlugin', {project, identity, epoch, id:'test-note', name:'测试便签'});
    const stage = await call('Inspect', {kind:'development', path:path+'/src'}, '', '');
    const {key, hash, tasks} = stage.release.manifest;
    if (key !== 'local.test-note' || tasks[0].slash !== 'test-note') return false;
    await call('Install', stage.id, true);
    const ref = {key, hash, project, identity, epoch};
    const page = await call('Asset', key, hash, 'panels', 'notes');
    const methods = await call('Methods', ref, 'panels', 'notes', 'sdk-note-instance');
    if (!page.includes('storage.set') || !methods.includes('storage.set')) return false;
    await call('FrameCall', ref, 'panels', 'sdk-note-instance', 'storage.set', JSON.stringify({key:'note',value:'保留这条便签'}));
    await call('DetachFrame', 'sdk-note-instance');
    await call('Methods', ref, 'panels', 'notes', 'sdk-reopened');
    const saved = JSON.parse(await call('FrameCall', ref, 'panels', 'sdk-reopened', 'storage.get', JSON.stringify({key:'note'})));
    await call('Manage', key, hash, 'uninstall');
    if (saved.value !== '保留这条便签' || (await call('List')).installed.some(i => i.current.manifest.key === key)) return false;
    try { await call('FrameCall', ref, 'panels', 'sdk-reopened', 'storage.get', JSON.stringify({key:'note'})); return false; } catch {}
    const next = await call('Inspect', {kind:'development', path:path+'/src'}, '', '');
    await call('Install', next.id, true);
    const listing = await call('List');
    const newRef = {key, hash:next.release.manifest.hash, project:listing.project, identity:listing.identity, epoch:listing.epoch};
    await call('Methods', newRef, 'panels', 'notes', 'sdk-reinstalled');
    const restored = JSON.parse(await call('FrameCall', newRef, 'panels', 'sdk-reinstalled', 'storage.get', JSON.stringify({key:'note'})));
    await call('Manage', key, newRef.hash, 'uninstall');
    return restored.value === saved.value;`)
	t.Log("SDK note survived uninstall and reinstall, and the uninstalled frame lost access")
	themePath := themeFixture(t)
	themeDir, _ := json.Marshal(themePath)
	request := eval(first, fmt.Sprintf(`const stage=await call('Inspect',{kind:'folder',path:%s},'','');window.theme=stage.release.manifest;window.token=stage.id;return stage.id`, themeDir))
	token, _ := json.Marshal(request)
	assert(second, fmt.Sprintf(`try{await call('Install',%s,true);return false}catch{return true}`, token))
	assert(first, `await call('Install',token,true);try{await call('Install',token,true);return false}catch{};const item=theme.items.find(x=>x.kind==='themes');await call('Select',theme.key,theme.hash,'themes',item.id);return !!JSON.parse(await call('Asset',theme.key,theme.hash,'themes',item.id)).tokens`)
	assert(second, `const s=await call('List');const m=s.installed.find(i=>i.current.manifest.key.endsWith('test-theme')).current.manifest;await call('Manage',m.key,m.hash,'uninstall');return !!s.selected.themes&&!(await call('List')).selected.themes`)
	t.Log("real theme install, wrong-window refusal, one-use approval, selection and uninstall verified")
	assert(first, `return await new Promise(resolve=>{const timer=setTimeout(()=>resolve(false),3000);const frame=document.createElement('iframe');frame.sandbox='allow-scripts';addEventListener('message',e=>{if(e.source!==frame.contentWindow)return;clearTimeout(timer);resolve(e.origin==='null'&&e.data===true)},{once:true});frame.srcdoc='<script>let denied=false;try{void parent.document.title}catch{denied=true}parent.postMessage(denied&&typeof window.mygo==="undefined","*")<\/script>';document.body.append(frame)})`)
	t.Log("opaque-origin iframe cannot see the renderer or its bindings")
	assert(first, `await call('CheckIsolation');return (await call('List')).isolationReady===true`)
	t.Log("native isolation gate passed through the real PluginService binding")
	if err := os.WriteFile(filepath.Join(nativePlugins.app.Projects.Current, "sample.draw"), []byte("opened in a private window"), 0600); err != nil {
		t.Fatal(err)
	}
	dir, _ := json.Marshal(drawingEditorFixture(t))
	assert(first, fmt.Sprintf(`const stage=await call('Inspect',{kind:'folder',path:%s},'','');
	  await call('Install',stage.id,true);
	  const {key,hash}=stage.release.manifest;
	  window.drawing={...task,key,hash};
	  window.openDrawing=async()=>{
	    const {id}=await call('Review',drawing,{kind:'open',path:'sample.draw',command:'canvas'});
	    await call('OpenIsolated',id);return id;
	  };
	  const id=await openDrawing();
	  try{await call('OpenIsolated',id);return false}catch{return true}`, dir))
	currentEditor := func() *pluginwindow.Editor {
		t.Helper()
		nativePlugins.mu.Lock()
		defer nativePlugins.mu.Unlock()
		if n := len(nativePlugins.isolation.editors); n != 1 {
			t.Fatalf("expected a single editor, got %d", n)
		}
		for e := range nativePlugins.isolation.editors {
			return e
		}
		return nil
	}
	editor := currentEditor()
	t.Cleanup(editor.Destroy)
	assert(editor.Window(), `const d=await work.document.get();return d.content.text==='opened in a private window'&&d.fileType==='draw'`)
	assert(editor.Window(), `if(!window.mygo?.call)return true;
	  try{await mygo.call('PluginService.List');return false}catch(e){return String(e).toLowerCase().includes('untrusted')}`)
	assert(first, `return !!(await openDrawing())`)
	if currentEditor() != editor {
		t.Fatal("opening the same file replaced the active document")
	}
	assert(first, `await call('Manage',drawing.key,drawing.hash,'disable');return true`)
	select {
	case <-editor.Closed():
	case <-time.After(10 * time.Second):
		t.Fatal("editor still open after disable")
	}
	assert(first, `await call('Manage',drawing.key,drawing.hash,'uninstall');return true`)
	t.Log("verified one-use document approval, isolated document, single-window reuse and release on disable")
	if runtime.GOOS != "windows" {
		pluginAgentFixture(t, nativePlugins.app)
		assert(first, `const req=await call('Review',task,{kind:'agent',agent:'pi',model:'demo/model',effort:'high',prompt:'Reviewed task',branch:''});
    if(req.operation.permission!=='full-access')return false;
    const output=mygo.channel();const turn=call('RunTask',req.id,'plugin-task-test',output);let result='';
    for await (const chunk of output) result+=chunk.delta||'';
    await turn;
    if(result!=='offline-completed')return false;
    try{await call('RunTask',req.id,'replay',mygo.channel());return false}catch{return true}`)
		t.Log("one-time task approval and native stream completed using offline Pi fixture")
	}
	assert(first, "await call('Manage',task.key,task.hash,'uninstall');return true")
}
