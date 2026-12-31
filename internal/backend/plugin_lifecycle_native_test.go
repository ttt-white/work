//go:build roadmap_native && !plugin_native

package backend

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

// Restrict the production renderer to a temporary registry and local tasks.
func lifecycleWindow(t *testing.T) (*mygo.Window, func(string)) {
	t.Helper()
	p := nativeRoadmap.plugins
	p.mu.Lock()
	err := p.openLocked()
	previous, changed := p.db.AutoCheck, p.changed
	p.db.AutoCheck = false
	p.changed = func() { _ = PluginsChanged.Broadcast(true) }
	p.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { p.mu.Lock(); p.db.AutoCheck, p.changed = previous, changed; p.mu.Unlock() })
	w, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool {
		switch c.Method {
		case "PluginService.List", "PluginService.Inspect", "PluginService.Install", "PluginService.Manage",
			"PluginService.Review", "PluginService.StartWorker", "PluginService.StopWorker", "PluginService.Methods",
			"PluginService.DetachFrame", "PluginService.FrameCall", "PluginService.PreviewPluginAutomation",
			"AppService.ListWorktrees", "AppService.ListAutomations", "AppService.AutomationMetrics", "AppService.PreviewAutomationSchedule",
			"AppService.SavePluginAutomation", "AppService.RunAutomation", "AppService.ReadAutomationRun", "AppService.DeleteAutomation":
			return true
		}
		return false
	})
	w.OnClosed(func() { p.closeWindow(w.ID()) })
	return w, run
}

func installLifecycleWorker(t *testing.T, run func(string), manifest, worker string) {
	t.Helper()
	dir := t.TempDir()
	for name, body := range map[string]string{"work-plugin.json": manifest, "worker.mjs": worker, "panel.html": "<p>Lifecycle probe</p>"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	path, _ := json.Marshal(dir)
	run(fmt.Sprintf(`const p=(name,...args)=>mygo.call('PluginService.'+name,...args);
    const stage=await p('Inspect',{kind:'folder',path:%s},'','');
    const {key,hash,problems}=stage.release.manifest;
    if(problems.length)throw Error(problems.join());
    await p('Install',stage.id,true);
    const state=await p('List');
    window.testRef={key,hash,project:state.project,identity:state.identity,epoch:state.epoch};
    if(!state.installed.find(x=>x.current.manifest.key===key)?.trusted)throw Error('missing default worker trust');`, path))
}

func TestWorkerNativeLifecycle(t *testing.T) {
	first, run := lifecycleWindow(t)
	installLifecycleWorker(t, run,
		`{"manifestVersion":0,"pluginApi":0,"id":"worker-probe","name":"Worker Probe","version":"1.0.0","engines":{"work":">=0.1.0"},"execution":"trusted-worker","main":"worker.mjs","service":{"scope":"application","protocol":0},"capabilities":["storage:own"],"contributes":{"panels":[{"id":"probe","title":"Probe","entry":"panel.html"}]}}`,
		`export function activate(work){
        work.service.status(()=>({active:0}));
        work.panels.handle('ping',(_,ctx)=>({window:ctx.panel.windowId,pid:process.pid}));
        work.panels.handle('crash',()=>process.exit(3));
        }`)
	const detail = `(await wait(()=>$('[data-app-rail-item="plugins"]'))).click();
    (await wait(()=>$('[data-plugin-key="local.worker-probe"] [data-plugin-row-name]'))).click();
    const button=name=>[...document.querySelectorAll('[data-plugin-details] button:not(:disabled)')].find(b=>b.textContent.trim()===name);
    await wait(()=>button('停止')&&$('[data-plugin-details]').innerText.includes('运行中'));`
	run(detail + `button('停止').click();
    (await wait(()=>button('启动 Worker'))).click();
    await wait(()=>button('停止')&&$('[data-plugin-details]').innerText.includes('运行中'));`)
	const register = `const p=(name,...args)=>mygo.call('PluginService.'+name,...args);
    const state=await p('List');const {key,hash}=state.installed.find(x=>x.current.manifest.key==='local.worker-probe').current.manifest;
    const ref={key,hash,project:state.project,identity:state.identity,epoch:state.epoch};
    window.testRef=ref;
    const frame='native-worker-'+String(Math.random());
    await p('Methods',ref,'panels','probe',frame);
    window.ping=async(name='ping')=>JSON.parse(await p('FrameCall',ref,'panels',frame,'plugin.request',JSON.stringify({name}))).output;
    const reply=await window.ping();`
	run(register + fmt.Sprintf(`if(reply.window!==%d||reply.pid<=0)throw Error(JSON.stringify(reply));window.workerPID=reply.pid;`, first.ID()))
	pid, err := first.Page().EvalContext(t.Context(), `String(window.workerPID)`)
	if err != nil {
		t.Fatal(err)
	}
	second, run2 := lifecycleWindow(t)
	run2(detail + register + fmt.Sprintf(`if(reply.window!==%d||String(reply.pid)!==%q)throw Error(JSON.stringify(reply));window.workerPID=reply.pid;`, second.ID(), pid))
	first.Destroy()
	run2(`if((await ping()).pid!==workerPID)throw Error('worker lost on first window close');
    const rejected=await ping('crash').then(()=>false,()=>true);
    if(!rejected)throw Error('missing crash error');
    const details=()=>$('[data-plugin-details]')?.innerText;
    await wait(()=>details()?.includes('自动重试'));
    await wait(()=>details()?.includes('运行中')&&!details().includes('自动重试'),12000);
    const fresh=await ping();
    if(fresh.pid===workerPID||fresh.pid<=0)throw Error('worker did not restart');
    await mygo.call('PluginService.Manage',testRef.key,testRef.hash,'uninstall');`)
}

func TestWorkerNativeAutomation(t *testing.T) {
	_, run := lifecycleWindow(t)
	installLifecycleWorker(t, run,
		`{"manifestVersion":0,"pluginApi":0,"id":"action-probe","name":"Probe","version":"1.0.0","engines":{"work":">=0.1.0"},"execution":"trusted-worker","main":"worker.mjs","capabilities":["automation:run","storage:own"],"automationActions":[{"id":"count","title":"Count","handler":"worker.run"},{"id":"save","title":"Save","handler":"worker.run"}]}`,
		`export function activate(work){
            if(!work.automations)return;
            for(const id of ['count','save'])work.automations.handle(id,async input=>{
              const write=id==='save';
              if(work.host.has('storage.compareAndSet')!==(write&&input.kind==='run'))throw Error('incorrect permissions');
              if(input.kind==='preview')return {plan:{title:id,impact:'notes',write,params:{folder:input.input.folder||'Inbox'}}};
              if(Object.keys(input).sort().join()!=='kind,plan,runId')throw Error('unexpected task data');
              if(write&&!await work.storage.compareAndSet('latest',null,input.runId))return {error:'already saved'};
              return {ok:true,message:id+' '+input.plan.params.folder};
            });
        }`)
	run(`(await wait(()=>$('[data-app-rail-item="automations"]'))).click();
    (await wait(()=>$('[aria-label="新建插件自动化"]:not(:disabled)'))).click();
    const fill=(field,value)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,value);field.dispatchEvent(new Event('input',{bubbles:true}));};
    fill(await wait(()=>$('[aria-label="自动化名称"]')),'定时检查');
    const summary=()=>$('[aria-label="插件动作详情"]')?.innerText;
    await wait(()=>summary()?.includes('folder = Inbox')&&summary().includes('只读'));
    fill(await wait(()=>[...document.querySelectorAll('label input:not(:disabled)')].find(f=>f.value==='Inbox')),'Archive');
    await wait(()=>summary()?.includes('folder = Archive'));
    (await wait(()=>[...document.querySelectorAll('button:not(:disabled)')].find(b=>b.innerText.trim()==='创建'))).click();
    await wait(()=>!$('[aria-label="自动化名称"]')&&document.body.innerText.includes('定时检查'));`)
	app := nativeRoadmap
	state, err := app.ListAutomations()
	if err != nil || len(state.Automations) != 1 {
		t.Fatal(err, state)
	}
	task := state.Automations[0]
	if task.Config.PluginAction != "local.action-probe/count" || !task.Config.Enabled || task.NextRunAt <= 0 {
		t.Fatal(task)
	}
	for range 2 {
		if err := TickAutomations(app, time.UnixMilli(task.NextRunAt)); err != nil {
			t.Fatal(err)
		}
	}
	app.automations.wg.Wait()
	run(`const list=await mygo.call('AppService.ListAutomations');
    const rows=list.runs.filter(r=>r.name==='定时检查');
    if(rows.length!==1||rows[0].trigger!=='scheduled'||rows[0].status!=='completed')throw Error(JSON.stringify(rows));
    const d=await mygo.call('AppService.ReadAutomationRun',rows[0].id);
    if(d.output!=='count Archive')throw Error(JSON.stringify(d));
    await mygo.call('AppService.DeleteAutomation',d.run.automationId,list.automations.find(t=>t.id===d.run.automationId).revision);`)
	// The agent is the isolated POSIX Pi fixture. The host, scheduler,
	// execution log and the Node process consuming the result are real.
	pluginAgentFixture(t, app)
	run(`const action=testRef.key+'/save';
    const preview=()=>mygo.call('PluginService.PreviewPluginAutomation',action,testRef.hash,'{}');
    const {token,plan}=await preview();
    if(!JSON.parse(plan).write)throw Error('expected write plan');
    const cfg={name:'归档回执',projectPath:testRef.project,workspacePath:testRef.project,workspaceMode:'existing',
      agent:'pi',model:'demo/model',surface:'chat',rule:'0 2 * * *',timezone:'UTC',enabled:false,
      pluginAction:action,pluginHash:testRef.hash,pluginPlan:plan,prompt:'simulate agent failure'};
    const save=write=>mygo.call('AppService.SavePluginAutomation','',0,cfg,token,true,write);
    if(!await save(false).then(()=>false,()=>true))throw Error('unconfirmed write');
    const task=await save(true);
    if(!await save(true).then(()=>false,()=>true))throw Error('accepted reused review');
    window.savedTask=task;window.previewAgain=preview;
    window.invoke=()=>mygo.call('AppService.RunAutomation',savedTask.id,savedTask.revision,'');
    window.failedRun=await invoke();`)
	app.automations.wg.Wait()
	run(`const d=await mygo.call('AppService.ReadAutomationRun',failedRun.id);
    if(d.run.status!=='dispatch_failed'||d.run.pluginResult||!d.run.error)throw Error(JSON.stringify(d));
    const {token,plan}=await previewAgain();
    const corrected={...savedTask.config,pluginPlan:plan,prompt:'Reviewed private task'};
    window.savedTask=await mygo.call('AppService.SavePluginAutomation',savedTask.id,savedTask.revision,corrected,token,true,true);
    window.firstRun=await invoke();`)
	app.automations.wg.Wait()
	run(`const d=await mygo.call('AppService.ReadAutomationRun',firstRun.id);
    if(d.run.status!=='completed'||d.output!=='offline-completed'||d.run.pluginResult!=='save Inbox')throw Error(JSON.stringify(d));
    (await wait(()=>$('[data-app-rail-item="plugins"]'))).click();
    await wait(()=>$('[data-plugins-page]'));
    (await wait(()=>$('[data-app-rail-item="automations"]'))).click();
    (await wait(()=>$('[data-automation-row="'+savedTask.id+'"]'))).click();
    (await wait(()=>$('[data-recent-run="'+firstRun.id+'"]'))).click();
    await wait(()=>document.body.innerText.includes('插件动作 · save Inbox')&&document.body.innerText.includes('offline-completed'));
    window.secondRun=await invoke();`)
	app.automations.wg.Wait()
	run(`const d=await mygo.call('AppService.ReadAutomationRun',secondRun.id);
    if(d.run.status!=='completed'||d.output!=='offline-completed'||!d.run.pluginResult?.includes('already saved'))throw Error(JSON.stringify(d));
    await mygo.call('AppService.DeleteAutomation',savedTask.id,savedTask.revision);
    await mygo.call('PluginService.Manage',testRef.key,testRef.hash,'uninstall');`)
}
