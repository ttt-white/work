package backend

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/plugins"
)

func TestAutomationWorkerPlans(t *testing.T) {
	c := exampleBuildConfig()
	c.BuildPlan = ""
	c.Surface = "plugin"
	c.Agent = "plugin"
	c.PluginPlan = `{"title":"Check","impact":"Read only","write":false,"params":{"system":"CPS","all":true}}`
	if err := normalizeAutomation(&c); err != nil {
		t.Fatal(err)
	}
	if _, err := NewAppService().SaveAutomation(t.Context(), "", 0, c); err == nil {
		t.Fatal("unreviewed action")
	}
	for _, edit := range []func(*AutomationConfig){
		func(x *AutomationConfig) { x.PluginPlan = "" }, func(x *AutomationConfig) { x.BuildPlan = exampleBuildConfig().BuildPlan },
		func(x *AutomationConfig) { x.PluginPlan = strings.Replace(x.PluginPlan, "true", "{}", 1) },
		func(x *AutomationConfig) { x.PluginPlan = strings.Replace(x.PluginPlan, "false", "null", 1) },
		func(x *AutomationConfig) { x.PluginPlan = strings.Replace(x.PluginPlan, "system", "__proto__", 1) },
		func(x *AutomationConfig) { x.Surface = "build"; x.Agent = "build" },
		func(x *AutomationConfig) { x.Retries = 1 }, func(x *AutomationConfig) { x.Prompt = "unrelated" },
	} {
		x := c
		edit(&x)
		if normalizeAutomation(&x) == nil {
			t.Fatalf("invalid config accepted %#v", x)
		}
	}
}

func TestAutomationWorkerRoundTrip(t *testing.T) {
	dir := t.TempDir()
	files := map[string]string{
		"work-plugin.json": `{"manifestVersion":2,"id":"notes","name":"Notes","version":"1.0.0","engines":{"work":">=1.9.0"},"execution":"trusted-worker","main":"worker.mjs","capabilities":["automation:run","storage:own"],"automationActions":[{"id":"count","title":"Count","handler":"worker.run"},{"id":"save","title":"Save","handler":"worker.run"}]}`,
		"worker.mjs": `export function activate(work){
 for(const id of ['save','count'])work.automations.handle(id,async input=>{
 const write=id==='save';
 const canWrite=work.host.has('storage.compareAndSet');
 if(work.builds||work.host.has('storage.set')||work.host.has('workspace.readContext')||canWrite!==(input.kind==='run'&&write))return {error:'incorrect capabilities'};
 if(input.kind==='preview')return {plan:{title:id,impact:'notes',write,params:{folder:'Inbox'}}};
 if(Object.keys(input).sort().join()!=='kind,plan,runId')return {error:'unexpected task data'};
 if(write&&!await work.storage.compareAndSet('latest',null,input.runId))return {error:'already saved'};
 return {ok:true,message:id+' '+input.plan.params.folder};
 });
 }`,
	}
	for k, v := range files {
		if err := os.WriteFile(filepath.Join(dir, k), []byte(v), 0600); err != nil {
			t.Fatal(err)
		}
	}
	s := pluginTestService(t)
	m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir}).Manifest
	key := m.Key
	if _, err := s.reviewAction(t.Context(), 1, workerHandler, key+"/save", m.Hash, "{}"); err == nil {
		t.Fatal("untrusted")
	}
	s.mu.Lock()
	i := s.db.Installed[key]
	i.Trusted = true
	s.db.Installed[key] = i
	s.mu.Unlock()
	c := exampleBuildConfig()
	c.BuildPlan = ""
	c.Surface = pluginSurface
	c.Agent = pluginSurface
	c.PluginAction = key + "/count"
	c.PluginHash = m.Hash
	c.ProjectPath = s.app.Projects.Current
	c.WorkspacePath = c.ProjectPath
	c.Enabled = true
	c.Rule = "0 2 * * *"
	c.Timezone = "UTC"
	if _, err := s.previewBuild(t.Context(), 1, c.PluginAction, m.Hash, "{}"); err == nil {
		t.Fatal("wrong handler")
	}
	r, err := s.reviewAction(t.Context(), 1, workerHandler, c.PluginAction, m.Hash, "{}")
	if err != nil {
		t.Fatal(err)
	}
	c.PluginPlan = r.Plan
	if err = normalizeAutomation(&c); err != nil {
		t.Fatal(err)
	}
	if err = s.takeActionReview(1, c, r.Token, true, false); err != nil {
		t.Fatal(err)
	}
	identity, err := automationIdentity(c.ProjectPath, c.ProjectPath)
	if err != nil {
		t.Fatal(err)
	}
	a := &s.app.automations
	if err = a.open(s.app.Projects.File); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { StopAutomations(s.app) })
	now := time.Date(2026, 12, 29, 2, 0, 0, 0, time.UTC)
	a.state.Automations = []Automation{{ID: "demo", Revision: 1, Config: c, NextRunAt: now.UnixMilli(), TargetIdentity: identity}}
	for range 2 {
		if err = TickAutomations(s.app, now); err != nil {
			t.Fatal(err)
		}
	}
	a.wg.Wait()
	if len(a.state.Runs) != 1 {
		t.Fatal(a.state.Runs)
	}
	d, err := s.app.ReadAutomationRun(a.state.Runs[0].ID)
	if err != nil || d.Run.Status != "completed" || d.Output != "count Inbox" || d.Run.Tokens != 0 {
		t.Fatal(err, d)
	}
	d.Config.PluginAction = key + "/save"
	d.Config.Surface = "chat"
	d.Config.Agent = "pi"
	d.Config.Prompt = "not shared"
	r, err = s.reviewAction(t.Context(), 1, workerHandler, d.Config.PluginAction, m.Hash, "{}")
	if err != nil {
		t.Fatal(err)
	}
	d.Config.PluginPlan = r.Plan
	if s.takeActionReview(1, d.Config, r.Token, true, false) == nil {
		t.Fatal("missing write confirmation")
	}
	if err = s.takeActionReview(1, d.Config, r.Token, true, true); err != nil {
		t.Fatal(err)
	}
	if s.takeActionReview(1, d.Config, r.Token, true, true) == nil {
		t.Fatal("reused grant")
	}
	drift := d
	drift.Config.PluginPlan = strings.Replace(r.Plan, "Inbox", "Outbox", 1)
	if _, err = s.runSuccessAction(t.Context(), drift, "private", nil); err == nil {
		t.Fatal("drift")
	}
	if msg, err := s.runSuccessAction(t.Context(), d, "private", nil); err != nil || msg != "save Inbox" {
		t.Fatal(msg, err)
	}
	if _, err = s.runSuccessAction(t.Context(), d, "private", nil); err == nil {
		t.Fatal("duplicate")
	}
}
