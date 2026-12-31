//go:build roadmap_native && !plugin_native

package backend

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"ttjl/work/internal/plugins"
)

// A real, local build target. Nothing from the submitted request is ever
// executed. A read-only inspection must see the artifact without rebuilding it.
func TestPipelineNativeBuildAndInspect(t *testing.T) {
	if _, err := pluginNode(t.Context()); err != nil {
		t.Skip(err)
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "main.go"), []byte("package main\nfunc main(){}\n"), 0600); err != nil {
		t.Fatal(err)
	}
	var built, read atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/jobs/demo" {
			http.NotFound(w, r)
			return
		}
		switch r.Method {
		case http.MethodPost:
			cmd := exec.CommandContext(r.Context(), "go", "build", "-buildvcs=false", "-o", "result", "main.go")
			cmd.Dir = dir
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Errorf("build: %v %s", err, out)
				w.WriteHeader(500)
				return
			}
			fmt.Fprintf(w, "built #%d", built.Add(1))
		case http.MethodGet:
			if st, err := os.Stat(filepath.Join(dir, "result")); err != nil || st.Size() == 0 {
				http.NotFound(w, r)
				return
			}
			read.Add(1)
			fmt.Fprintf(w, "verified #%d", built.Load())
		default:
			w.WriteHeader(405)
		}
	}))
	defer server.Close()
	src := t.TempDir()
	manifest := `{"manifestVersion":0,"pluginApi":0,"id":"pipeline-native","name":"Local Pipeline","version":"1.0.0","engines":{"work":">=0.1.0"},"execution":"trusted-worker","main":"worker.mjs","capabilities":["storage:own","build:automation"],"automationActions":[{"id":"pipeline","title":"Build","handler":"build.pipeline"}]}`
	worker := fmt.Sprintf(`export function activate(work){work.builds?.handle('pipeline',async input=>{
  if(input.kind==='presets')return {presets:[{id:'demo',name:'Local demo'}]};
  if(input.kind==='preview')return {plan:{mode:input.input.mode,draft:{target:{kind:'project',key:'demo'},values:{}},params:{},job:'demo',title:'Local demo',source:'local',impact:'local only',deploy:false,fingerprint:'a'.repeat(64)}};
  const inspect=input.plan.mode==='inspect';
  if(work.host.has('storage.compareAndSet')===inspect||input.plan.job!=='demo'||!input.runId)return {error:'invalid execution scope'};
  const r=await fetch(%q,{method:inspect?'GET':'POST'});return {ok:r.ok,message:await r.text()};
 });}`, server.URL+"/jobs/demo")
	for name, data := range map[string]string{"work-plugin.json": manifest, "worker.mjs": worker} {
		if err := os.WriteFile(filepath.Join(src, name), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	s := nativeRoadmap.plugins
	s.mu.Lock()
	err := s.openLocked()
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: src}).Manifest
	defer func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.stopLocked(m.Key)
		if err := s.manageLocked(m.Key, m.Hash, "uninstall"); err != nil {
			t.Error(err)
		}
	}()
	eval := roadmapWebView(t)
	c := exampleBuildConfig()
	c.PluginAction = m.Key + "/pipeline"
	c.PluginHash = m.Hash
	c.ProjectPath = nativeRoadmap.Projects.Current
	c.WorkspacePath = c.ProjectPath
	c.Enabled = true
	c.Timezone = "UTC"
	c.Rule = "0 2 * * *"
	c.BuildPlan = ""
	cfg, err := json.Marshal(c)
	if err != nil {
		t.Fatal(err)
	}
	eval(`window.cfg=` + string(cfg) + `;
 const rows=await call('PluginService.ListBuildPresets',cfg.pluginAction,cfg.pluginHash);
 if(rows.length!==1||rows[0].id!=='demo'||rows[0].name!=='Local demo')throw Error('presets');return true`)
	for _, mode := range []string{"build", "inspect"} {
		due := eval(`const preview=await call('PluginService.PreviewAutomationBuild',cfg.pluginAction,cfg.pluginHash,JSON.stringify({mode:'` + mode + `'}));
   const save=confirmed=>call('AppService.SaveBuildAutomation','',0,{...cfg,buildPlan:preview.plan},preview.token,confirmed,false);
   const refused=async fn=>{try{await fn()}catch{return}throw Error('unreviewed or reused approval')};
   await refused(()=>save(false));window.saved=await save(true);await refused(()=>save(true));return String(saved.nextRunAt)`)
		var at int64
		if _, err := fmt.Sscan(fmt.Sprint(due), &at); err != nil || at <= 0 {
			t.Fatal(due, err)
		}
		for range 2 {
			if err := TickAutomations(nativeRoadmap, time.UnixMilli(at)); err != nil {
				t.Fatal(err)
			}
		}
		nativeRoadmap.automations.wg.Wait()
		got := eval(`const runs=(await call('AppService.ListAutomations')).runs.filter(r=>r.automationId===saved.id);
    if(runs.length!==1||runs[0].trigger!=='scheduled') throw Error('occurrence count');
    const d=await call('AppService.ReadAutomationRun',runs[0].id);
    await call('AppService.DeleteAutomation',saved.id,saved.revision);
    return d.run.status==='completed'?d.output:d.run`)
		if mode == "build" && got != "built #1" || mode == "inspect" && got != "verified #1" {
			t.Fatal(mode, got)
		}
		t.Log(mode, got)
	}
	if built.Load() != 1 || read.Load() != 1 {
		t.Fatal("unexpected pipeline request count")
	}
	t.Run("after_success", func(t *testing.T) {
		catalog := nativeRoadmap.Models
		catalog.mu.Lock()
		original := catalog.Models
		catalog.Models = []Model{{Agent: "claude", Value: "default", Default: true}}
		catalog.mu.Unlock()
		t.Cleanup(func() { catalog.mu.Lock(); defer catalog.mu.Unlock(); catalog.Models = original })
		nativeOfflineCLI(t, "claude", `
import sys, json
prompt = sys.stdin.readline()
if 'test-failure' in prompt: sys.exit(2)
assert 'test-success' in prompt
print(json.dumps(dict(type='result',subtype='success',result='completed fixture')))
`)
		for _, prompt := range []string{"test-failure", "test-success"} {
			eval(`const p=await call('PluginService.PreviewAutomationBuild',cfg.pluginAction,cfg.pluginHash,'{"mode":"build"}');
     const config={...cfg,enabled:false,buildPlan:p.plan,surface:'chat',agent:'claude',prompt:'` + prompt + `'};
     window.saved=await call('AppService.SaveBuildAutomation','',0,config,p.token,true,false);
     window.started=await call('AppService.RunAutomation',saved.id,saved.revision,'');return true`)
			nativeRoadmap.automations.wg.Wait()
			got := eval(`const d=await call('AppService.ReadAutomationRun',started.id);
    await call('AppService.DeleteAutomation',saved.id,saved.revision);
    return d.run.status==='completed'?d.run.pluginResult:d.run.status`)
			if prompt == "test-failure" && (built.Load() != 1 || got != "dispatch_failed") || prompt == "test-success" && (built.Load() != 2 || got != "built #2") {
				t.Fatal(prompt, got, built.Load())
			}
			t.Log(prompt, got)
		}
	})
}
