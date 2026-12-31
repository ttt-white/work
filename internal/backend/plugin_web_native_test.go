//go:build plugin_native

package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/egoist/mygo"
	"ttjl/work/internal/plugins/protocol"
)

// Opt-in, against the pinned sidecar and already installed browsers. Never
// download tools, load a user's plugin, open a real project or address an
// external model. All test data belongs to the disposable project in TestMain.
// Capture briefly opens a fresh Chromium window on a loopback-only page.
func TestPluginNativeWebRuntime(t *testing.T) {
	archive := os.Getenv("WORK_PLUGIN_WEB_ARCHIVE")
	if archive == "" {
		t.Skip("set WORK_PLUGIN_WEB_ARCHIVE to the pinned Work testing ZIP")
	}
	if !webRelease.available() {
		t.Fatal("no web runtime for", webTarget())
	}
	data, err := os.ReadFile(archive)
	if err != nil {
		t.Fatal(err)
	}
	if int64(len(data)) != webRelease.Size || webDigest(data) != webRelease.SHA {
		t.Fatal("wrong testing runtime archive")
	}
	target := nativePlugins.webTests.offlineFiles(webRelease)[0]
	if err = os.MkdirAll(filepath.Dir(target), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(target, data, 0600); err != nil {
		t.Fatal(err)
	}
	makePlugin := func(kind string) string {
		t.Helper()
		dir := t.TempDir()
		manifest := fmt.Sprintf(`{"manifestVersion":%d,"pluginApi":%d,"engines":{"work":">=%s"},
            "name":"Native %s","id":"native-%s","version":"1.0.0","execution":"sandboxed-ui",
            "capabilities":["testing:%s"],"contributes":{"panels":[{"id":"tests","title":"Tests","entry":"index.html","frame":"iframe"}]},
            "leftSidebar":[{"panel":"tests","title":"Tests"}]}`, protocol.Number(), protocol.Number(), protocol.Engine(), kind, kind, kind)
		for name, body := range map[string]string{"work-plugin.json": manifest, "index.html": "<!doctype html><p>Work test</p>"} {
			if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
				t.Fatal(err)
			}
		}
		return dir
	}
	scrolled := make(chan struct{}, 1)
	var visits atomic.Int32
	var trialRequests atomic.Int32
	page := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		switch r.URL.Path {
		case "/v1/chat/completions":
			trialRequests.Add(1)
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			fmt.Fprint(w, `{"error":{"message":"Local fixture refused the task","type":"invalid_request_error"}}`)
		case "/record":
			fmt.Fprint(w, `<!doctype html><title>Work recorder fixture</title><style>body{height:5000px}</style><main>Recorder</main><script>
            window.addEventListener('scroll',()=>setTimeout(()=>fetch('/scrolled'),300),{once:true});
            setTimeout(()=>window.scrollTo(0,650),180)</script>`)
		case "/scrolled":
			select {
			case scrolled <- struct{}{}:
			default:
			}
		case "/":
			visits.Add(1)
			fmt.Fprint(w, `<!doctype html><title>Work test</title><main>Ready</main><button onclick="document.querySelector('main').textContent='Finished'">Continue</button>`)
		default:
			w.WriteHeader(http.StatusNoContent)
		}
	}))
	defer page.Close()
	mygo.SetFrontend(fstest.MapFS{"index.html": {Data: []byte(`<!doctype html><meta charset="utf-8"><title>Work web runtime</title><main>Native web test</main>`)}})
	window := mygo.NewWindow(mygo.WindowOptions{Title: "Work web runtime", Hidden: true, Page: mygo.PageOptions{Session: mygo.NewEphemeralSession(), BackgroundThrottling: mygo.ThrottlingOff}})
	window.OnClosed(func() { nativePlugins.closeWindow(window.ID()) })
	defer window.Destroy()
	ctx, cancel := context.WithTimeout(t.Context(), 150*time.Second)
	defer cancel()
	ready := make(chan struct{}, 1)
	window.Page().OnDidFinishLoad(func() {
		select {
		case ready <- struct{}{}:
		default:
		}
	})
	if err = window.Page().LoadURL("/"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-ready:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	eval := func(script string) {
		t.Helper()
		value, err := window.Page().EvalContext(ctx, "(async()=>{"+script+"})()")
		if err != nil {
			t.Fatal(err)
		}
		t.Log(value)
	}
	setup, _ := json.Marshal(map[string]string{"web": makePlugin("web"), "trial": makePlugin("trial"), "url": page.URL})
	eval("const source=" + string(setup) + `;
    window.check=(pass,message)=>{if(!pass) throw Error(message)};
    window.denied=async (fn, pattern)=>{try{await fn()}catch(e){check(pattern.test(String(e)),String(e));return} throw Error('Expected rejection: '+pattern)};
    window.call=(method,...args)=>mygo.call('PluginService.'+method,...args);
    window.url=source.url;
    window.delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    window.install=async kind=>{
        const stage=await call('Inspect',{kind:'folder',path:source[kind]},'','');
        const {key,hash}=stage.release.manifest;
        await call('Install',stage.id,true);
        const {project,identity,epoch}=await call('List');
        const ref={key,hash,project,identity,epoch};
        const bind=async (tag,area='leftSidebar')=>{
            const instance='native-'+kind+'-page-'+tag;
            const methods=await call('Methods',ref,area,'tests',instance);
            const frame=async(method,params={})=>JSON.parse(await call('FrameCall',ref,area,instance,method,JSON.stringify(params)));
            const raw=(method,params)=>frame('testing.'+method,params);
            const resolve=({webTicket},allow,fields)=>frame('work.reviewWebTest',{ticket:webTicket,allow,private:fields});
            const host=async(method,params)=>{
                const value=await raw(method,params);
                if(!value?.webTicket) return value;
                check(!value.review.form,'unexpected private form');
                return resolve(value,true);
            };
            const list=()=>host('assets.list');
            const asset=async(method,params)=>host('assets.'+method,{revision:(await list()).revision,...params});
            return {ref,instance,methods,raw,resolve,host,list,asset};
        };
        return {bind,...await bind('main'),side:await bind('side','panels')};
    };
    window.web=await install('web');
    window.trial=await install('trial');
    check(web.methods.includes('testing.capture.start')&&!web.side.methods.includes('testing.capture.start'),'web page access');
    check(!trial.methods.includes('testing.capture.start')&&trial.side.methods.includes('testing.trial.status'),'trial surface');
    await denied(()=>trial.side.list(),/不可用|权限/);
    const runtime=await web.host('runtime.status');
    check(runtime.tools && runtime.browsers?.chromium && runtime.browsers?.['chromium-headless-shell'],'preinstall Node, Playwright, Chromium and headless shell');
    check(runtime.components.some(c=>c.id==='midscene' && c.status==='ready'),'preinstall the pinned Midscene runtime');
    check((await web.host('runtime.ensure',{component:'tools'})).tools,'runtime tool status');
    const job=await web.host('runtime.progress');
    check(job.status===''&&!job.id,'unexpected installation');
    await denied(()=>web.host('runtime.cancel',{id:'unknown-installation'}),/未找到|过期/);
    const status=await trial.side.host('trial.status');
    check(status.granted&&status.supported,'trial status');
    const first=await web.list();
    check(!('flowSites' in first)&&first.cases.length===0,'host library trimming');
    const small=await trial.list();
    check(Object.keys(small).sort().join(',')==='cases,providers,revision,selected','trial fields');
    return 'Verified both native surfaces, bundle provisioning, installed runtime, progress and stale cancellation';`)
	eval(`
    const input={name:'Local page',url,mode:'script',projectID:'default',steps:'Press Continue',expected:'Finished',
        script:"await page.getByRole('button',{name:'Continue'}).click(); await expect(page.locator('main')).toHaveText('Finished')"};
    const trialCase=await trial.asset('save',{case:input});
    const trialPreview=await trial.host('runs.preview',{request:{trial:{url:trialCase.url,steps:trialCase.steps,expected:trialCase.expected},browser:'headless',workers:1}});
    check(trialPreview.total===1 && trialPreview.plan.cases[0].url===url && trialPreview.plan.modelIssue,'trial preview without a model');
    window.trialCase=trialCase;
    check((await trial.host('reports.list')).total===0,'new trial project must have no reports');
    const stale=(await web.list()).revision;
    const item=await web.asset('save',{case:input});
    const {id}=item;
    await denied(()=>web.host('assets.group',{revision:stale,project:{name:'Old'}}),/刷新|更改/);
    const login=()=>web.list().then(({revision})=>web.raw('assets.login',{id,revision}));
    const rejected=await login();
    check(rejected.review.form==='login'&&rejected.review.detail.includes(url),'login form did not identify test site');
    await denied(()=>web.resolve(rejected,false),/取消/);
    await denied(()=>web.resolve(rejected,true,{}),/变化|失效|更改|更新/);
    const invalid=await login();
    await denied(()=>web.resolve(invalid,true,{username:'work-fixture-only'}),/账号|密码/);
    await denied(()=>web.resolve(invalid,true,{}),/变化|失效|更改|更新/);
    const approved=await login();
    const fields={username:'fixture@example.invalid',password:'not-an-account'};
    const saved=await web.resolve(approved,true,fields);
    check(saved.id===id && saved.hasLogin,'login not saved');
    await denied(()=>web.resolve(approved,true,fields),/变化|失效|更改|更新/);
    const listing=await web.list();
    check(listing.cases[0].hasLogin && !Object.values(fields).some(text=>JSON.stringify([saved,listing]).includes(text)), 'login details must remain private');
    const removal=await web.asset('login',{id,action:'delete'});
    check(removal.id===id && !removal.hasLogin && !(await web.list()).cases[0].hasLogin,'login change did not reach runner');
    const group=await web.asset('group',{project:{name:'Native automation'}});
    await web.asset('move',{id:group.id,ids:[id]});
    check((await web.host('assets.versions',{id})).length>0,'missing case history');
    const dataset=await web.asset('dataset',{dataset:{name:'Sample data',data:'[{"name":"Ada"}]'}});
    const shared=await web.asset('shared',{shared:{name:'Completed',kind:'script',body:input.script}});
    const environment=await web.asset('environment',{environment:{name:'Development',mappings:[{from:'http://localhost',to:url}]}});
    const suite=await web.asset('suite',{suite:{name:'Review',caseIDs:[id],browser:'headless',workers:1,checks:{evidence:true,visual:{pixels:0}}}});
    const settings={workers:(await web.list()).limit,monthlyTokens:11,video:'off'};
    await web.asset('settings',{settings});
    const second=await web.bind('second');
    const other=await second.list();
    check(other.datasets[0].id===dataset.id && other.sharedSteps[0].id===shared.id && other.environments[0].id===environment.id,'shared resources');
    check(other.suites[0].id===suite.id && other.monthlyTokens===11 && other.cases[0].projectID===group.id,'suite, project and settings');
    const backup={format:'midscene-workbench-assets/1',projects:[{id:'default',name:'Example'}],cases:[item],settings};
    const copy=await web.asset('import',{text:JSON.stringify(backup),ids:[id]});
    const imported=(await web.list()).cases.find(row=>row.id!==id);
    check(copy.cases===1 && !!imported,'import did not create independent copy');
    await web.asset('delete',{id:imported.id,kind:'case'});
    check((await web.list()).cases.length===1,'delete failed');
    await call('DetachFrame',second.instance);
    await denied(()=>second.list(),/变化|更新|更改|失效/);
    window.request={suiteID:suite.id};
    return 'Verified trial preview, assets, revisions, groups, suite, move, independent import/delete, configuration readback, one-use login save, redaction and removal, and detached frame';`)
	eval(`
    window.execute=async requestId=>{
        const preview=await web.host('runs.preview',{request});
        check(preview.total===1&&preview.plan.visual&&preview.script,'wrong preview');
        const args={requestId,previewId:preview.previewId};
        const {runId}=await web.host('runs.start',args);
        check((await web.host('runs.start',args)).runId===runId,'duplicate start');
        for(let tick=0;tick<300;tick++){
            const run=await web.host('runs.get',{runId});
            if(!['running','queued','pending','starting'].includes(run.status)){
                check(run.rows.length===1,'missing execution row');
                return {runId,rowId:run.rows[0].rowId,run};
            }
            await delay(150);
        }
        throw Error('local fixture timed out');
    };
    window.first=await execute('work-native-visual-first');
    const {runId,rowId,run}=first;
    const visual=run.rows[0].visual;
    check(visual?.state==='pending' && visual.currentHash,'first visual: '+JSON.stringify(run));
    const index=await web.host('replay.list',{runId,rowId,size:1});
    check(index.screenshot && index.total>=2 && index.items.length===1,'replay: '+JSON.stringify(index));
    const page2=await web.host('replay.list',{runId,rowId,size:1,cursor:1});
    check(page2.items[0].seq===2,'replay page');
    const image=await web.host('replay.image',{runId,rowId,kind:'screenshot'});
    check(image.startsWith('data:image/png;base64,'),'missing screenshot');
    await denied(()=>web.host('replay.image',{runId,rowId:'bad-row',kind:'screenshot'}),/执行行|无效/);
    await denied(()=>trial.host('replay.list',{runId,rowId}),/未找到|无效/);
    const approval={runId,rowId,key:visual.currentHash};
    const ticket=await web.raw('visual.approve',approval);
    await denied(()=>web.resolve(ticket,false),/取消/);
    await denied(()=>web.resolve(ticket,true),/变化|更新|更改|失效/);
    check(await web.host('visual.approve',approval),'baseline approval');
    return 'Verified native Chromium run, idempotency, paginated replay, screenshot, isolation and visual baseline approval';`)
	eval(`
    const {runId,rowId,run}=await execute('work-native-visual-second');
    check(run.status==='passed' && run.rows[0].visual?.state==='passed','visual comparison: '+JSON.stringify(run));
    check((await web.host('visual.image',{runId,rowId,kind:'base'})).startsWith('data:image/png;base64,'),'missing baseline');
    const reports=await web.side.host('reports.list',{size:1});
    check(reports.total===2 && reports.items.length===1 && reports.items[0].runId===runId,'reports list');
    check(Array.isArray(await web.host('reports.diagnose',{runId,baseId:first.runId})),'report diagnosis');
    const quality=await web.host('reports.quality');
    check(quality.summary.passed>0 && quality.total>=1,'quality results');
    await denied(()=>web.host('reports.diagnose',{runId,baseId:runId}),/基准/);
    return 'Compared second run with baseline and verified report list, diagnosis and quality';`)
	if visits.Load() != 2 {
		t.Fatal("unexpected test executions:", visits.Load())
	}
	eval(`
    const model=await trial.raw('models.select',{revision:(await trial.list()).revision});
    check(model.review.form==='model','model review missing');
    await trial.resolve(model,true,{protocol:'openai-chat',family:'gpt-5',baseURL:url+'/v1',key:'not-a-real-key',name:'local-test'});
    const launch=async requestId=>{
        const next=await trial.host('runs.preview',{request:{trial:{url,steps:trialCase.steps,expected:trialCase.expected},browser:'headless',workers:1}});
        check(!next.plan.modelIssue,'local fixture not selected');
        return trial.host('runs.start',{previewId:next.previewId,requestId});
    };
    const wait=async runId=>{
        for(let tick=0;tick<300;tick++){
            const run=await trial.side.host('runs.get',{runId});
            if(!['running','queued','pending','starting','stopping'].includes(run.status))return run;
            await delay(150);
        }
        throw Error('local trial timed out');
    };
    const {runId}=await launch('work-native-trial-local');
    const run=await wait(runId);
    check(run.status==='failed' && run.rows.length===1,'expected local model rejection');
    const rowId=run.rows[0].rowId;
    const replay=await trial.host('replay.list',{runId,rowId});
    check(replay.total>0 && replay.items.length && replay.screenshot,'trial failure replay unavailable');
    const image=await trial.host('replay.image',{runId,rowId,kind:'screenshot'});
    check(image.startsWith('data:image/png;base64,'),'trial failure screenshot unavailable');
    const reports=await trial.host('reports.list');
    check(reports.total===1 && reports.items[0].runId===runId,'trial report unavailable');
    const second=await launch('work-native-trial-stop');
    await trial.side.host('runs.stop',second);
    const stopped=await wait(second.runId);
    check(stopped.status==='canceled','trial stop: '+stopped.status);
    return 'Verified trial launch, sidebar status, report, replay and screenshot after local refusal, and sidebar stop';`)
	if trialRequests.Load() == 0 {
		t.Fatal("trial never contacted the loopback fixture")
	}
	eval(`
    window.record=()=>web.host('capture.start',{origin:url+'/record'});
    window.capture=await record();
    check((await web.host('jobs.get',capture)).status==='running','capture job not running');
    return 'Capture active';`)
	select {
	case <-scrolled:
	case <-time.After(16 * time.Second):
		eval(`return await web.host('jobs.get',capture)`)
		t.Fatal("recording page did not scroll")
	}
	eval(`
    let job=await web.host('capture.finish',capture);
    for(let n=0;n<300&&job.status==='running';n++){
        await delay(100);
        job=await web.host('jobs.get',capture);
    }
    check(job.status==='done' && job.result.includes('scrollTo') && job.result.includes('650'),'recorded script: '+JSON.stringify(job));
    await denied(()=>web.host('jobs.get',capture),/无效|失效/);
    return 'Collected the recording with scrollTo(0, 650); rejected expired job';`)
	eval(`
    const canceled=await record();
    check((await web.host('jobs.cancel',canceled)).status==='cancelled','cancel failed');
    await denied(()=>web.host('capture.finish',canceled),/无效|失效/);
    return 'Cancelled the second recording; rejected finish after cancellation';`)
	eval(`
    await call('Grant',web.ref,'testing:web',false);
    await denied(()=>web.list(),/授权|更新|变化|失效/);
    for(const {ref} of [web,trial]) await call('Manage',ref.key,ref.hash,'uninstall');
    return 'Revoked web access, rejected stale frame and removed both test plugins';`)
}
