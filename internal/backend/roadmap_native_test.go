//go:build roadmap_native && !plugin_native

package backend

import (
	"context"
	"github.com/egoist/mygo"
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"
	"time"
)

// An isolated WebView and service profile. No real agent, server or user data.
var nativeRoadmap *AppService

func TestMain(m *testing.M) {
	root, err := os.MkdirTemp("", "work-roadmap-")
	if err != nil {
		panic(err)
	}
	path := filepath.Join(root, "workspace")
	if err = os.Mkdir(path, 0700); err != nil {
		panic(err)
	}
	nativeRoadmap = &AppService{Projects: &ProjectStore{File: filepath.Join(root, "projects.json"), Paths: []string{path}, Current: path}, Models: &ModelCatalog{}, Commands: NewCommandCatalog(), Terminals: NewTerminalManager()}
	mygo.Bind(nativeRoadmap)
	mygo.Bind(NewExecutionService(nativeRoadmap))
	mygo.Bind(NewAcceptanceService(nativeRoadmap))
	mygo.SetFrontend(fstest.MapFS{"index.html": {Data: []byte(`<!doctype html><meta charset="UTF-8"><title>Local tests</title><script>window.call=(name,...args)=>mygo.call(name,...args)</script>`)}})
	mygo.App.OnWindowAllClosed(func() {})
	done := make(chan int, 1)
	mygo.App.WhenReady(func() { go func() { done <- m.Run(); mygo.App.Quit() }() })
	if err = mygo.App.Run(); err != nil {
		panic(err)
	}
	StopAutomations(nativeRoadmap)
	_ = os.RemoveAll(root)
	os.Exit(<-done)
}
func roadmapWebView(t *testing.T) func(string) any {
	t.Helper()
	_, eval := roadmapWindow(t)
	return eval
}
func roadmapWindow(t *testing.T) (*mygo.Window, func(string) any) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	t.Cleanup(cancel)
	w := mygo.NewWindow(mygo.WindowOptions{Hidden: true, Title: "Work integration", Page: mygo.PageOptions{Session: mygo.NewEphemeralSession(), BackgroundThrottling: mygo.ThrottlingOff}})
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
	return w, func(js string) any {
		t.Helper()
		v, err := w.Page().EvalContext(ctx, "(async()=>{"+js+"})()")
		if err != nil {
			t.Fatal(js, err)
		}
		return v
	}
}

// Exercise real native caller identities and window visibility without
// launching an agent. A second WebView must not consume an invisible offer.
func TestRoadmapNativeExecutionHandoff(t *testing.T) {
	s := nativeRoadmap
	original := s.Models.Models
	s.Models.Models = []Model{{Agent: "pi", Value: "demo/model", Default: true}}
	t.Cleanup(func() { s.Models.Models = original })
	owner, first := roadmapWindow(t)
	id := owner.ID()
	owner.OnClosed(func() { s.releaseExecutionWindow(id) })
	second := roadmapWebView(t)
	if got := first(`const w=await call('AppService.Workspace');
 const p=await call('ExecutionService.PreviewPlan',{workspacePath:w.path},'work',
   {goal:'跨窗口确认',steps:[{profileId:'work',prompt:'等待工作台'}]});
 const run=await call('ExecutionService.ConfirmPlan',p.topicId,p.revision);
 const [t]=await call('ExecutionService.ListReadyTasks',[]);
 if(!t?.owner || !t.ready || t.ref.runId!==run || !t.ref.dispatchId)return 'missing offer';
 if(await call('ExecutionService.ConfirmPaneReady',t.ref))return 'started while hidden';
 return true;`); got != true {
		t.Fatal(got)
	}
	if got := second(`const [t]=await call('ExecutionService.ListReadyTasks',[]);
 if(!t || t.owner || t.ready || t.unclaimed || t.status!=='queued')return 'wrong owner';
 const run=await call('ExecutionService.ConfirmPlan',t.topicId,1);
 if(run!==t.ref.runId)return 'duplicate run';
 window.originalRef=t.ref;
 try{await call('ExecutionService.ControlTask',{ref:t.ref,action:'claim'})}catch{return 'owned'}
 return 'stolen';`); got != "owned" {
		t.Fatal(got)
	}
	owner.Destroy()
	if got := second(`const list=()=>call('ExecutionService.ListReadyTasks',[]);
 const [before]=await list();
 if(!before.unclaimed || before.ready)return 'not released';
 await call('ExecutionService.ControlTask',{ref:originalRef,action:'claim'});
 const tasks=await list(), t=tasks[0];
 if(tasks.length!==1 || !t.owner || !t.ready || t.ref.dispatchId!==originalRef.dispatchId)return 'lost dispatch';
 await call('ExecutionService.ControlTask',{ref:originalRef,action:'stop'});
 return (await list()).length===0;`); got != true {
		t.Fatal(got)
	}
}

func TestRoadmapNativeAcceptance(t *testing.T) {
	s := nativeRoadmap
	ctx := t.Context()
	dir := s.Projects.Current
	if _, err := Git(ctx, dir, "init", "-b", "main"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ListOrchestrations(); err != nil {
		t.Fatal(err)
	}
	target, err := s.orchestrationTarget(ctx, OrchestrationRequest{ProjectPath: dir, WorkspacePath: dir})
	if err != nil {
		t.Fatal(err)
	}
	s.captureAcceptance(ctx, "run_webview", "d", workerEnvironment{target, "main"})
	if err := os.WriteFile(filepath.Join(dir, "test.txt"), []byte("example"), 0600); err != nil {
		t.Fatal(err)
	}
	s.finishAcceptance("run_webview", "d")
	r := &OrchestrationRun{ID: "run_webview", CreatedAt: 1, Depth: 1, CompletedAt: 2, Status: "completed", Config: OrchestrationRequest{ProjectPath: dir, WorkspacePath: dir, RequestID: "webview", Tasks: []WorkerTask{{Agent: "pi"}}}, Tasks: []OrchestrationTask{{ID: "t"}}, Workers: []OrchestrationWorker{{ID: "w", TaskID: "t", Status: "completed", DispatchID: "d", Branch: "main", Identity: target.identity, WorkspacePath: dir, CompletedAt: 2}}}
	o := &s.orchestration
	o.mu.Lock()
	o.runs[r.ID] = r
	err = o.save(r)
	o.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	eval := roadmapWebView(t)
	if got := eval(`const read=()=>call('AcceptanceService.Read','run_webview','d');const x=await read();
 if(!x.files.some(f=>f.path==='test.txt'))return 'diff';
 const target={runId:'run_webview',dispatchId:'d',revision:x.revision,version:x.version};
 await call('AcceptanceService.Start',target,['echo verified']);
 for(let i=0;i<30;i++){const y=await read();if(y.status==='running')continue;
 if(y.status!=='passed'||!y.attempts[0].checks[0].stdout.includes('verified'))return y.status;
 await call('AcceptanceService.Decide',{...target,revision:y.revision},'accepted','checked');return (await read()).status;}return 'timeout';`); got != "accepted" {
		t.Fatal(got)
	}
}
func TestRoadmapNativeGitHubWindow(t *testing.T) {
	primary := mygo.NewWindow(mygo.WindowOptions{Hidden: true})
	second := mygo.NewWindow(mygo.WindowOptions{Hidden: true})
	defer second.Destroy()
	other := mygo.NewWindow(mygo.WindowOptions{Hidden: true})
	defer other.Destroy()
	p := &ProjectStore{WindowPaths: map[int]string{second.ID(): "/a"}}
	primary.Destroy()
	if p.githubWindow(primary, "/b") != second {
		t.Fatal("did not select a surviving workbench")
	}
	second.Destroy()
	if p.githubWindow(primary, "/b") != nil {
		t.Fatal("routed to an unrelated window")
	}
}

func TestRoadmapNativeRecovery(t *testing.T) {
	dir := nativeRoadmap.Projects.Current
	if err := os.WriteFile(filepath.Join(dir, "recover.txt"), []byte("base"), 0600); err != nil {
		t.Fatal(err)
	}
	eval := roadmapWebView(t)
	if got := eval(`const w=await call('AppService.Workspace'), d=await call('AppService.ReadEditorDocument',w.path,'recover.txt','');
 const scope={workspace:{path:w.path,branch:w.branch,detached:!!w.detached},identity:d.identity};
 await call('AppService.RecoverEditorCopy',scope,'recovered.txt','copy');
 await call('AppService.SaveEditorText',scope,'recover.txt',d.content,'saved');
 return (await call('AppService.ReadRecoverySource',scope,'recover.txt')).content`); got != "saved" {
		t.Fatal(got)
	}
}

func TestRoadmapNativeMetrics(t *testing.T) {
	eval := roadmapWebView(t)
	if got := eval(`return Array.isArray(await call('AppService.AutomationMetrics',''))`); got != true {
		t.Fatal(got)
	}
}
func TestRoadmapNativeUsage(t *testing.T) {
	eval := roadmapWebView(t)
	if got := eval(`const l=await call('AppService.ReadUsage');await call('AppService.SetUsagePolicy',l.revision,'m',{input:1,output:2,cache:0.5},'test',4);return (await call('AppService.ReadUsage')).prices.m.input===1`); got != true {
		t.Fatal(got)
	}
}

func TestRoadmapNativePreflight(t *testing.T) {
	eval := roadmapWebView(t)
	if got := eval(`try{await call('AppService.PreflightWorktrees',[]);return false}catch(e){return String(e).includes('请先选择工作树')}`); got != true {
		t.Fatal(got)
	}
}

func TestRoadmapNativeReview(t *testing.T) {
	eval := roadmapWebView(t)
	if got := eval(`try{await call('AcceptanceService.CrossReview',{},[],{repairs:3});return false}catch(e){return String(e).includes('预算')}`); got != true {
		t.Fatal(got)
	}
}

func TestRoadmapNativeWorkflow(t *testing.T) {
	eval := roadmapWebView(t)
	if got := eval(`try{await call('AppService.SaveAutomation','',0,{workflow:JSON.stringify({version:1,tasks:[{agent:'pi',prompt:'x',surface:'chat',allowEdits:true}]}),surface:'chat',workspaceMode:'existing'});return false}catch(e){return String(e).includes('只读聊天步骤')}`); got != true {
		t.Fatal(got)
	}
}
