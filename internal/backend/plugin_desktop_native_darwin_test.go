//go:build plugin_native

package backend

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"
	"time"

	"github.com/egoist/mygo"
	"ttjl/work/internal/desktoptest"
	"ttjl/work/internal/desktoptest/testdata/fixture"
)

// TestDesktopNativeBridge complements the browser test with real MyGo calls
// and a disposable project registry. The only plan is hardcoded below and
// the only eligible app has the random name of this test's child process.
func TestDesktopNativeBridge(t *testing.T) {
	dir := os.Getenv("WORK_DESKTOP_PLUGIN")
	if dir == "" || os.Getenv("WORK_DESKTOP_TEST_FIXTURE") != "1" {
		t.Skip("requires desktop plugin and macOS fixture opt-in")
	}
	dir, err := filepath.Abs(dir)
	if err != nil {
		t.Fatal(err)
	}
	status, err := nativePlugins.desktopTests.Call(t.Context(), desktoptest.Owner{Scope: "fixture", Frame: "status"}, "testing.desktop.status", []byte(`{"kind":"desktop"}`))
	if err != nil {
		t.Fatal(err)
	}
	if !status.(map[string]any)["authorized"].(bool) {
		t.Skip("requires existing Accessibility permission")
	}
	name, _ := fixture.Open(t, "../desktoptest/testdata/computer.swift")
	mygo.SetFrontend(fstest.MapFS{"index.html": {Data: []byte(`<!doctype html><meta charset="UTF-8"><title>Work fixture</title>`)}})
	w := mygo.NewWindow(mygo.WindowOptions{Hidden: true, Title: "Work desktop test", Page: mygo.PageOptions{Session: mygo.NewEphemeralSession(), BackgroundThrottling: mygo.ThrottlingOff}})
	defer w.Destroy()
	w.OnClosed(func() { nativePlugins.closeWindow(w.ID()) })
	ready := make(chan struct{}, 1)
	w.Page().OnDidFinishLoad(func() {
		select {
		case ready <- struct{}{}:
		default:
		}
	})
	ctx, cancel := context.WithTimeout(t.Context(), 32*time.Second)
	defer cancel()
	if err := w.Page().LoadURL("/"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-ready:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	args, _ := json.Marshal([]string{dir, name})
	result, err := w.Page().EvalContext(ctx, `(async ([dir,name])=>{
 const check=(condition,message)=>{if(!condition)throw Error(message)};
 const call=(method,...args)=>mygo.call('PluginService.'+method,...args);
 const stage=await call('Inspect',{kind:'folder',path:dir},'','');
 const {key,hash,execution,capabilities}=stage.release.manifest;
 check(key==='local.test-desktop'&&execution==='sandboxed-ui'&&capabilities.includes('testing:desktop'),'fixture package');
 await call('Install',stage.id,true);
 const {project,identity,epoch}=await call('List');
 const ref={key,hash,project,identity,epoch}, page='desktop-native-page', side='desktop-native-panel';
 const methods=await call('Methods',ref,'leftSidebar','desktop',page);
 const panel=await call('Methods',ref,'panels','desktop',side);
 check(methods.includes('testing.runs.start') && panel.filter(m=>m.startsWith('testing.')).sort().join(',')==='testing.runs.get,testing.runs.stop','surface methods');
 const host=async (method,params={},sidebar=false)=>JSON.parse(await call('FrameCall',ref,sidebar?'panels':'leftSidebar',sidebar?side:page,'testing.'+method,JSON.stringify({kind:'desktop',...params})));
 check(!(await host('desktop.status')).granted,'unexpected initial grant');
 await call('Grant',ref,'testing:desktop',project,true);
 check((await host('desktop.status')).granted,'missing project grant');
 const steps=[['fill','测试名称','样例'],['down','纵向滚动条'],['right','横向滚动条'],['press','提交测试'],['check','操作通过']].map(([action,name,value=''],i)=>({action,name,value,line:i+1}));
 const saved=await host('assets.save',{name:'五步验证',steps:steps.map(({action,name})=>({action,name}))});
 check(saved.revision===1&&!JSON.stringify(saved).includes('样例'),'saved input');
 const choose=async()=>{
   const picker=await host('desktop.select');
   const found=picker.choices.filter(c=>c.name===name);
   check(picker.review==='select'&&found.length===1,'missing dedicated window');
   const {sessionId,app}=JSON.parse(await call('ResolveDesktopReview',page,picker.ticket,found[0].id,true));
   check(app===name,'application mismatch');
   const view=await host('desktop.read',{sessionId,cursor:0});
   check(view.window==='工作台专用测试窗口'&&!view.truncated&&!/PRIVATE_CONTENT|DO_NOT_READ|NEVER_EXPOSE/.test(JSON.stringify(view)),'unsafe fixture');
   return sessionId;
 };
 const prepare=async requestId=>{
   const sessionId=await choose();
   const {previewId}=await host('runs.preview',{sessionId,planId:saved.id,version:saved.revision,steps});
   const review=await host('runs.start',{previewId,requestId});
   check(review.app===name&&review.review==='run'&&review.window==='工作台专用测试窗口'&&review.steps.length===5&&review.version===1&&!review.modified&&!JSON.stringify(review).includes('样例'),'review mismatch');
   return review.ticket;
 };
 const first=await prepare('native-cancel-01');
 let cancelled=false;try{await call('ResolveDesktopReview',page,first,'',false)}catch{cancelled=true}
 check(cancelled && !(await host('runs.get',{current:true},true)),'cancel started a run');
 const ticket=await prepare('native-approve-01');
 const {runId}=JSON.parse(await call('ResolveDesktopReview',page,ticket,'',true));
 let run;
 for(let i=0;i<120;i++){
  run=await host('runs.get',{runId},true);
  if(!['queued','running','stopping'].includes(run.status))break;
  await new Promise(resolve=>setTimeout(resolve,80));
 }
 check(run.status==='passed'&&run.rows.length===5&&run.rows.every(r=>r.status==='passed')&&!run.unsaved,'five-step run');
 const replay=await host('replay.list',{runId,rowId:runId});
 check(replay.total===5&&!/样例|工作台专用测试窗口|测试名称|提交测试/.test(JSON.stringify({run,replay})),'unsafe history');
 await call('HideDesktopFrame',page);
 check((await host('runs.get',{requestId:'native-approve-01'})).runId===runId,'read-only recovery');
 await call('Grant',ref,'testing:desktop',project,false);
 let denied=false;try{await host('reports.list')}catch{denied=true}check(denied,'history after revocation');
 await call('Manage',key,hash,'uninstall');
 return true;
})(`+string(args)+`)`)
	if err != nil || result != true {
		t.Fatalf("MyGo fixture failed: %v %v", result, err)
	}
	t.Log("MyGo folder install, project grant, cancel, five Accessibility actions, side panel, replay, revoke and uninstall passed")
}
