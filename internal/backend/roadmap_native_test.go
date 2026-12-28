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
	return func(js string) any {
		t.Helper()
		v, err := w.Page().EvalContext(ctx, "(async()=>{"+js+"})()")
		if err != nil {
			t.Fatal(js, err)
		}
		return v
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
