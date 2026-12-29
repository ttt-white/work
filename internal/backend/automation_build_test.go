package backend

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
	"ttjl/work/internal/plugins"
)

func exampleBuildConfig() AutomationConfig {
	return AutomationConfig{Agent: buildSurface, Surface: buildSurface, Name: "测试构建", ProjectPath: "/sample", WorkspacePath: "/sample", WorkspaceMode: "existing", PrecheckTimeoutSeconds: 60, PluginAction: "local.example/pipeline", PluginHash: strings.Repeat("8", 64), BuildPlan: `{"mode":"build","draft":{"target":{"kind":"project","key":"demo"},"values":{"deploy":true}},"params":{"deploy":true},"job":"project_demo_main","title":"Demo","source":"Codex","impact":"自动部署","deploy":true,"fingerprint":"` + strings.Repeat("9", 64) + `"}`}
}

func TestBuildPlanIsRestrictedToReviewedAutomations(t *testing.T) {
	c := exampleBuildConfig()
	if err := normalizeAutomation(&c); err != nil {
		t.Fatal(err)
	}
	app := NewAppService()
	if _, err := app.SaveAutomation(t.Context(), "", 0, c); !errors.Is(err, errBuildReview) {
		t.Fatal("regular save accepted build", err)
	}
	if _, err := app.SaveBuildAutomation(t.Context(), "", 0, c, "", true, true); !errors.Is(err, errPluginDesktop) {
		t.Fatal("non-local caller accepted", err)
	}
	for name, mutate := range map[string]func(*AutomationConfig){
		"shell": func(c *AutomationConfig) { c.Precheck = "echo command" }, "retry": func(c *AutomationConfig) { c.Retries = 1 },
		"inject prompt": func(c *AutomationConfig) { c.Prompt = "another action" }, "workflow": func(c *AutomationConfig) { c.Workflow = "{}" },
		"missing plan": func(c *AutomationConfig) { c.BuildPlan = "" }, "model": func(c *AutomationConfig) { c.Model = "demo" },
		"no hash": func(c *AutomationConfig) { c.PluginHash = "" }, "bad id": func(c *AutomationConfig) { c.PluginAction = "" },
		"project": func(c *AutomationConfig) { c.WorkspacePath = "/different" }, "setup": func(c *AutomationConfig) { c.SetupHash = "bad" },
		"type":                 func(c *AutomationConfig) { c.BuildPlan = strings.Replace(c.BuildPlan, "build", "unknown", 1) },
		"read-only deployment": func(c *AutomationConfig) { c.BuildPlan = strings.Replace(c.BuildPlan, "build", "inspect", 1) },
		"extra field":          func(c *AutomationConfig) { c.BuildPlan = strings.Replace(c.BuildPlan, "{", `{"command":"run",`, 1) },
		"invalid deploy": func(c *AutomationConfig) {
			c.BuildPlan = strings.ReplaceAll(c.BuildPlan, `"deploy":true`, `"deploy":null`)
		},
		"oversize": func(c *AutomationConfig) { c.BuildPlan += strings.Repeat(" ", 65536) },
	} {
		t.Run(name, func(t *testing.T) {
			next := c
			mutate(&next)
			if normalizeAutomation(&next) == nil {
				t.Fatal("invalid config accepted")
			}
		})
	}
	if retryAllowed(c, AutomationRun{Status: "dispatch_failed", Trigger: "scheduled"}) {
		t.Fatal("must never retry a build")
	}
}

func TestBuildReviewIsScopedExpiringAndSingleUse(t *testing.T) {
	c := exampleBuildConfig()
	s := &PluginService{actionReviews: map[string]actionReview{}}
	seed := func(shift time.Duration) {
		s.actionReviews["preview"] = actionReview{window: 1, action: c.PluginAction, hash: c.PluginHash, plan: c.BuildPlan, expires: time.Now().Add(shift)}
	}
	seed(time.Minute)
	changed := c
	changed.BuildPlan = strings.ReplaceAll(c.BuildPlan, "true", "false")
	if s.takeActionReview(2, c, "preview", true, true) == nil || s.takeActionReview(1, c, "preview", true, false) == nil || s.takeActionReview(1, c, "preview", false, true) == nil || s.takeActionReview(1, changed, "preview", true, false) == nil {
		t.Fatal("grant escaped scope")
	}
	if err := s.takeActionReview(1, c, "preview", true, true); err != nil {
		t.Fatal(err)
	}
	if s.takeActionReview(1, c, "preview", true, true) == nil {
		t.Fatal("review reused")
	}
	seed(-time.Second)
	if s.takeActionReview(1, c, "preview", true, true) == nil {
		t.Fatal("expired review accepted")
	}
	seed(time.Minute)
	s.revokeActionsLocked("local.example", "pipeline")
	if s.takeActionReview(1, c, "preview", true, true) == nil {
		t.Fatal("revoked review accepted")
	}
}

func TestBuildWorkerIsolationAndRevocation(t *testing.T) {
	s := pluginTestService(t)
	c := exampleBuildConfig()
	m := plugins.Manifest{Key: "local.example", Hash: c.PluginHash, Execution: "trusted-worker", Main: "worker.mjs", Capabilities: []string{"storage:own", "build:automation"}, Items: []plugins.Contribution{{ID: "pipeline", Kind: "automationActions", Action: buildHandler}}}
	item := PluginInstall{Enabled: true, Trusted: true, Current: plugins.Release{Manifest: m}}
	s.db.Installed[m.Key] = item
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	w := &pluginWorker{manifest: m, backgroundAction: "pipeline", actionHandler: buildHandler, ctx: ctx, cancel: cancel}
	s.backgroundWorkers = map[*pluginWorker]bool{w: false}
	call := func(method, raw string) (any, error) {
		return s.host(ctx, pluginScope{}, m.Key, m.Hash, "worker", "", method, json.RawMessage(raw), w)
	}
	if _, _, err := s.automationAction(c); err != nil {
		t.Fatal(err)
	}
	if _, err := call("storage.get", `{"key":"history"}`); err != nil {
		t.Fatal(err)
	}
	for _, method := range []string{"workspace.readContext", "automation.create", "storage.set", "storage.delete", "plugin.request", "storage.compareAndSet"} {
		if _, err := call(method, `{"key":"history","expected":null,"value":1}`); err == nil {
			t.Fatal("read-only worker accepted", method)
		}
	}
	s.backgroundWorkers[w] = true
	for n := range 2 {
		out, err := call("storage.compareAndSet", `{"key":"history","expected":null,"value":1}`)
		if err != nil || out.(map[string]bool)["ok"] != (n == 0) {
			t.Fatal("write conflict", out, err)
		}
	}
	if _, err := call("storage.set", `{"key":"history","value":2}`); err == nil {
		t.Fatal("bypassed conditional write")
	}
	s.mu.Lock()
	err := s.setFeatureEnabledLocked(m.Key, m.Hash, "automationActions", "pipeline", false)
	s.mu.Unlock()
	if err != nil || ctx.Err() == nil {
		t.Fatal("revocation did not stop worker", err)
	}
	if _, _, err := s.automationAction(c); err == nil {
		t.Fatal("disabled action accepted")
	}
	if _, err := call("storage.get", `{"key":"history"}`); err == nil {
		t.Fatal("revoked storage access")
	}
}

func TestBuildSuccessActionFailurePreservesOriginal(t *testing.T) {
	s := pluginTestService(t)
	m := &s.app.automations
	if err := m.open(s.app.Projects.File); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { StopAutomations(s.app) })
	c := exampleBuildConfig()
	c.Surface = "chat"
	c.Agent = "pi"
	c.Prompt = "original"
	c.Enabled = true
	run := AutomationRun{ID: "run", AutomationID: "task", Trigger: "scheduled", Status: "completed", CompletedAt: time.Now().UnixMilli(), PluginResult: pluginActionRunning}
	d := AutomationRunDetail{Config: c, Run: run, Output: "unchanged"}
	m.state.Automations = []Automation{{ID: "task", Config: c}}
	m.state.Runs = []AutomationRun{run}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	m.live[run.ID] = &automationExecution{detail: d, cancel: cancel}
	if err := m.checkpoint(d); err != nil || !m.busy("task") {
		t.Fatal(err, "missing in-flight post-action")
	}
	s.app.finishPluginAction(ctx, d, "unshared answer")
	saved, err := s.app.ReadAutomationRun(run.ID)
	if err != nil || saved.Run.Status != "completed" || saved.Output != "unchanged" || !strings.Contains(saved.Run.PluginResult, "未完成") || m.busy("task") {
		t.Fatal(saved, err)
	}
}
