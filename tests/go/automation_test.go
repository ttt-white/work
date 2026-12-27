package backend_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
	"ttjl/work/internal/backend"
)

func automationFixture(t *testing.T) (*backend.AppService, backend.AutomationConfig, string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("POSIX fixture")
	}
	s, root, _ := namingFixture(t)
	bin := t.TempDir()
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("TEST_AUTOMATION", bin)
	s.Models.Models = []backend.Model{{Agent: "pi", Value: "demo/model", Efforts: []string{"high"}, Default: true}}
	s.Terminals = backend.NewTerminalManager()
	writePickerFixture(t, filepath.Join(bin, "pi"), `#!/bin/sh
set -eu
printf '%s\n' "$@" >> "$TEST_AUTOMATION/args"
case "$*" in
 *--mode*rpc*) ;;
 *) printf '\033[?2004hReady> '; while IFS= read -r line; do printf '%s\n' "$line" >> "$TEST_AUTOMATION/terminal"; done; exit 0;;
esac
IFS= read -r line
case "$line" in *set_model*) ;; *) exit 2;; esac
echo '{"type":"response","command":"set_model","success":true}'
IFS= read -r line
case "$line" in *set_thinking_level*) echo '{"type":"response","command":"set_thinking_level","success":true}'; IFS= read -r line;; esac
pwd >> "$TEST_AUTOMATION/dirs"
printf '%s\n' "$line" >> "$TEST_AUTOMATION/prompts"
case "$line" in *wait-for-cancel*) exec sleep 30;; esac
echo '{"type":"agent_start"}'
echo '{"type":"response","command":"prompt","success":true}'
echo '{"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","delta":"内部过程"}}'
echo '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"已检查"}}'
echo '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"，状态正常"}}'
echo '{"type":"agent_end"}'
`)
	t.Cleanup(func() { backend.StopAutomations(s) })
	return s, backend.AutomationConfig{Name: "每日检查", Prompt: "查看当前更改", ProjectPath: root, WorkspaceMode: "existing", WorkspacePath: root, Agent: "pi", Surface: "chat", Model: "demo/model", Rule: "* * * * *", Timezone: "UTC", Enabled: true, MissedRunGraceMinutes: 720, PrecheckTimeoutSeconds: 60}, bin
}
func saveAutomation(t *testing.T, s *backend.AppService, c backend.AutomationConfig) backend.Automation {
	t.Helper()
	a, err := s.SaveAutomation(t.Context(), "", 0, c)
	if err != nil {
		t.Fatal(err)
	}
	return a
}
func waitAutomation(t *testing.T, s *backend.AppService, id string) backend.AutomationRunDetail {
	t.Helper()
	deadline := time.Now().Add(12 * time.Second)
	for time.Now().Before(deadline) {
		d, err := s.ReadAutomationRun(id)
		if err != nil {
			t.Fatal(err)
		}
		if d.Run.CompletedAt != 0 {
			return d
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatal("run did not finish")
	return backend.AutomationRunDetail{}
}
func runAutomation(t *testing.T, s *backend.AppService, a backend.Automation, source string) backend.AutomationRunDetail {
	t.Helper()
	r, err := s.RunAutomation(a.ID, a.Revision, source)
	if err != nil {
		t.Fatal(err)
	}
	return waitAutomation(t, s, r.ID)
}
func history(t *testing.T, s *backend.AppService) backend.AutomationList {
	t.Helper()
	list, err := s.ListAutomations()
	if err != nil {
		t.Fatal(err)
	}
	return list
}
func TestAutomationLifecycle(t *testing.T) {
	s, c, bin := automationFixture(t)
	ctx := t.Context()
	c.ReuseSession = true
	c.Precheck = "exit 11"
	a := saveAutomation(t, s, c)
	list := history(t, s)
	list.Automations[0].Config.Name = "invalid snapshot"
	if history(t, s).Automations[0].Config.Name != c.Name {
		t.Fatal("aliased state")
	}
	a, err := s.SetAutomationEnabled(a.ID, a.Revision, false)
	if err != nil || a.Config.Enabled {
		t.Fatal(a, err)
	}
	if _, err = s.SaveAutomation(ctx, a.ID, 1, c); err == nil {
		t.Fatal("accepted stale edit")
	}
	if err = s.DeleteAutomation(a.ID, 1); err == nil {
		t.Fatal("accepted stale delete")
	}
	if err = backend.TickAutomations(s, time.Now().Add(time.Hour)); err != nil || len(history(t, s).Runs) > 0 {
		t.Fatal(err)
	}
	other := t.TempDir()
	s.Projects.Current = other
	s.Projects.Paths = append(s.Projects.Paths, other)
	d := runAutomation(t, s, a, "")
	if d.Run.Status != "completed" || d.Output != "已检查，状态正常" || d.Precheck != nil || d.Run.Number != 1 || d.Run.WorkspacePath != c.ProjectPath || s.Projects.Current != other {
		t.Fatal(d)
	}
	if _, err = backend.RunTurn(s, ctx, backend.TurnRequest{Path: c.ProjectPath, Agent: c.Agent, Model: c.Model, Prompt: "test", Branch: "main"}, func(string) error { return nil }, nil); err == nil {
		t.Fatal("interactive turn targeted another project")
	}
	r := runAutomation(t, s, a, d.Run.ID)
	if r.Run.ReusedFrom != d.Run.ID || r.Run.ScheduledFor != d.Run.ScheduledFor || r.Run.RerunOf != d.Run.ID || r.Run.Number != 2 {
		t.Fatal(r)
	}
	prompts, _ := os.ReadFile(filepath.Join(bin, "prompts"))
	args, _ := os.ReadFile(filepath.Join(bin, "args"))
	if !strings.Contains(string(prompts), "本次重跑") || !strings.Contains(string(prompts), d.Output) || strings.Contains(string(args), c.Prompt) || strings.Contains(string(args), "edit,write") {
		t.Fatalf("%s %s", prompts, args)
	}
	second := &backend.AppService{Projects: s.Projects, Models: s.Models}
	defer backend.StopAutomations(second)
	if _, err = second.ListAutomations(); err == nil {
		t.Fatal("acquired same profile twice")
	}
	backend.StopAutomations(s)
	list = history(t, second)
	if len(list.Runs) != 2 || list.Runs[0].ID != r.Run.ID {
		t.Fatal(list)
	}
	if detail, err := second.ReadAutomationRun(r.Run.ID); err != nil || detail.Output != r.Output {
		t.Fatal(detail, err)
	}
	if err = second.DeleteAutomation(a.ID, a.Revision); err != nil || len(history(t, second).Runs) != 0 {
		t.Fatal(err)
	}
	if _, err = second.ReadAutomationRun(d.Run.ID); err == nil {
		t.Fatal("deleted task retained history")
	}
	if _, err = os.Stat(filepath.Join(filepath.Dir(s.Projects.File), "automation-runs", d.Run.ID+".json")); !os.IsNotExist(err) {
		t.Fatal(err)
	}
}

func TestAutomationPrecheckAndCatchup(t *testing.T) {
	s, c, bin := automationFixture(t)
	c.Precheck = "printf '跳过本次' >&2; exit 7"
	a := saveAutomation(t, s, c)
	due := time.UnixMilli(a.NextRunAt).Add(48 * time.Hour)
	for range 3 {
		if err := backend.TickAutomations(s, due); err != nil {
			t.Fatal(err)
		}
	}
	list := history(t, s)
	if len(list.Runs) != 1 || list.Runs[0].ScheduledFor != due.UnixMilli() || list.Automations[0].NextRunAt != due.Add(time.Minute).UnixMilli() {
		t.Fatal(list)
	}
	d := waitAutomation(t, s, list.Runs[0].ID)
	if d.Run.Status != "skipped_precheck" || d.Precheck == nil || d.Precheck.ExitCode != 7 || d.Precheck.Stderr != "跳过本次" {
		t.Fatal(d)
	}
	if _, err := os.Stat(filepath.Join(bin, "args")); !os.IsNotExist(err) {
		t.Fatal("launched agent after failed check")
	}
	c.Precheck = "printf '可以运行'"
	a, err := s.SaveAutomation(t.Context(), a.ID, a.Revision, c)
	if err != nil {
		t.Fatal(err)
	}
	if err = backend.TickAutomations(s, time.UnixMilli(a.NextRunAt)); err != nil {
		t.Fatal(err)
	}
	d = waitAutomation(t, s, history(t, s).Runs[0].ID)
	if d.Run.Status != "completed" || d.Precheck == nil || d.Precheck.Stdout != "可以运行" {
		t.Fatal(d)
	}
	c.Precheck = "sleep 15"
	c.PrecheckTimeoutSeconds = 1
	a, err = s.SaveAutomation(t.Context(), a.ID, a.Revision, c)
	if err != nil {
		t.Fatal(err)
	}
	if err = backend.TickAutomations(s, time.UnixMilli(a.NextRunAt)); err != nil {
		t.Fatal(err)
	}
	d = waitAutomation(t, s, history(t, s).Runs[0].ID)
	if d.Run.Status != "skipped_precheck" || d.Precheck == nil || !d.Precheck.TimedOut {
		t.Fatal(d)
	}
}

func TestAutomationMissedAndRetention(t *testing.T) {
	s, c, _ := automationFixture(t)
	c.MissedRunGraceMinutes = 0
	c.Rule = "0 1 * * *"
	c.Precheck = "exit 4"
	a := saveAutomation(t, s, c)
	if err := backend.TickAutomations(s, time.UnixMilli(a.NextRunAt).Add(10*time.Minute)); err != nil {
		t.Fatal(err)
	}
	list := history(t, s)
	if len(list.Runs) != 1 || list.Runs[0].Status != "skipped_missed" {
		t.Fatal(list)
	}
	c.Rule = "* * * * *"
	a, err := s.SaveAutomation(t.Context(), a.ID, a.Revision, c)
	if err != nil {
		t.Fatal(err)
	}
	for n := range 14 {
		if err := backend.TickAutomations(s, time.UnixMilli(a.NextRunAt).Add(time.Duration(n)*time.Minute)); err != nil {
			t.Fatal(err)
		}
		waitAutomation(t, s, history(t, s).Runs[0].ID)
	}
	list = history(t, s)
	if len(list.Runs) != 11 || list.Runs[0].Number != 15 || list.Runs[10].Status != "skipped_missed" {
		t.Fatal(list)
	}
}

func TestAutomationCancellation(t *testing.T) {
	s, c, bin := automationFixture(t)
	c.Prompt = "wait-for-cancel"
	a := saveAutomation(t, s, c)
	run, err := s.RunAutomation(a.ID, a.Revision, "")
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err = os.Stat(filepath.Join(bin, "prompts")); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("agent never started")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, err = s.RunAutomation(a.ID, a.Revision, ""); err == nil {
		t.Fatal("created duplicate run")
	}
	if err = s.DeleteAutomation(a.ID, a.Revision); err == nil {
		t.Fatal("removed active run")
	}
	if err = s.CancelAutomationRun(run.ID); err != nil {
		t.Fatal(err)
	}
	if d := waitAutomation(t, s, run.ID); d.Run.Status != "cancelled" {
		t.Fatal(d)
	}
	if err = s.CancelAutomationRun(run.ID); err == nil {
		t.Fatal("duplicate cancellation")
	}
}
func TestAutomationTargetsAndValidation(t *testing.T) {
	s, c, _ := automationFixture(t)
	other := t.TempDir()
	for _, change := range []func(*backend.AutomationConfig){func(p *backend.AutomationConfig) { p.WorkspacePath = other }, func(p *backend.AutomationConfig) { p.ProjectPath = other }, func(p *backend.AutomationConfig) { p.Agent = "shell" }, func(p *backend.AutomationConfig) { p.Model = "not-here" }, func(p *backend.AutomationConfig) { p.Fast = true }, func(p *backend.AutomationConfig) { p.Prompt = " " }, func(p *backend.AutomationConfig) { p.Rule = "2 0 30 FEB *" }, func(p *backend.AutomationConfig) { p.Precheck = "echo hello"; p.PrecheckTimeoutSeconds = 601 }, func(p *backend.AutomationConfig) {
		p.WorkspaceMode = "new_per_run"
		p.BaseBranch = "main"
		p.ReuseSession = true
	}} {
		in := c
		change(&in)
		if _, err := s.SaveAutomation(t.Context(), "", 0, in); err == nil {
			t.Errorf("accepted invalid config: %+v", in)
		}
	}
	a := saveAutomation(t, s, c)
	s.Projects.Paths = nil
	d := runAutomation(t, s, a, "")
	if d.Run.Status != "skipped_unavailable" {
		t.Fatal(d)
	}
	s.Projects.Paths = []string{other}
	c.ProjectPath = other
	c.WorkspacePath = other
	c.Model = ""
	a = saveAutomation(t, s, c)
	d = runAutomation(t, s, a, "")
	if d.Run.Status != "completed" || d.Run.Model != "demo/model" {
		t.Fatal(d)
	}
	if _, err := s.RunAutomation(a.ID, a.Revision, "../no"); err == nil {
		t.Fatal("accepted invalid rerun")
	}
	if err := os.Rename(other, other+"-old"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(other + "-old") })
	if err := os.Mkdir(other, 0700); err != nil {
		t.Fatal(err)
	}
	if d = runAutomation(t, s, a, ""); d.Run.Status != "skipped_unavailable" {
		t.Fatal(d)
	}
}
func TestAutomationNewWorkspaceAndSetup(t *testing.T) {
	s, c, _ := automationFixture(t)
	ctx := t.Context()
	root := c.ProjectPath
	commit := func(script string) {
		t.Helper()
		explorerFixture(t, root, "orca.yaml", "scripts:\n  setup: "+script+"\n")
		if _, err := backend.Git(ctx, root, "add", "orca.yaml"); err != nil {
			t.Fatal(err)
		}
		if _, err := backend.Git(ctx, root, "-c", "user.name=fixture", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "setup"); err != nil {
			t.Fatal(err)
		}
	}
	commit("echo approved > marker")
	c.WorkspaceMode = "new_per_run"
	c.BaseBranch = "refs/heads/main"
	setup, err := s.PreviewAutomationSetup(ctx, root, c.BaseBranch)
	if err != nil || setup.Hash == "" {
		t.Fatal(setup, err)
	}
	c.SetupHash = setup.Hash
	a := saveAutomation(t, s, c)
	d := runAutomation(t, s, a, "")
	if d.Run.Status != "completed" || d.Run.WorkspacePath == root || d.Run.WorktreeID == "" || d.Setup == nil || d.Setup.ExitCode != 0 || s.Projects.Current != root {
		t.Fatal(d)
	}
	if marker, err := os.ReadFile(filepath.Join(d.Run.WorkspacePath, "marker")); err != nil || string(marker) != "approved\n" {
		t.Fatal(string(marker), err)
	}
	commit("echo unapproved > marker")
	if _, err = s.SaveAutomation(ctx, a.ID, a.Revision, c); err == nil {
		t.Fatal("saved a stale setup approval")
	}
	next := runAutomation(t, s, a, "")
	if next.Run.Status != "completed" || next.Run.WorktreeID == d.Run.WorktreeID || next.Setup != nil || next.Warning == "" {
		t.Fatal(next)
	}
	if _, err = os.Stat(filepath.Join(next.Run.WorkspacePath, "marker")); !os.IsNotExist(err) {
		t.Fatal("modified setup was executed")
	}
	if err = s.DeleteAutomation(a.ID, a.Revision); err != nil || !backend.ValidDirectory(d.Run.WorkspacePath) {
		t.Fatal("deleted a worktree with its automation", err)
	}
}
func TestAutomationDamagedFile(t *testing.T) {
	s, _, _ := automationFixture(t)
	file := filepath.Join(filepath.Dir(s.Projects.File), "automations.json")
	if err := os.WriteFile(file, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ListAutomations(); err == nil {
		t.Fatal("invalid state accepted")
	}
	raw, _ := os.ReadFile(file)
	if string(raw) != "{" {
		t.Fatal("overwrote damaged file")
	}
}
func TestAutomationTerminalDelivery(t *testing.T) {
	s, c, bin := automationFixture(t)
	ctx := t.Context()
	c.Surface = "terminal"
	c.ReuseSession = true
	c.Prompt = "测试\u001b[201~\r\n安全交接"
	a := saveAutomation(t, s, c)
	var prev string
	for n := range 2 {
		r, err := s.RunAutomation(a.ID, a.Revision, "")
		if err != nil {
			t.Fatal(err)
		}
		job := backend.AutomationTerminalJob{}
		deadline := time.Now().Add(4 * time.Second)
		for time.Now().Before(deadline) {
			job = s.ClaimAutomationTerminal(ctx)
			if job.RunID != "" {
				break
			}
			time.Sleep(15 * time.Millisecond)
		}
		if job.RunID != r.ID || strings.Contains(job.Prompt, "\u001b") || s.ClaimAutomationTerminal(ctx).RunID != "" {
			t.Fatal(job)
		}
		if job.Reused != (n > 0) {
			t.Fatal("wrong reuse state")
		}
		for _, a := range []string{"submit", "completed"} {
			if err := s.AdvanceAutomationTerminal(ctx, r.ID, job.DeliveryID, a, ""); err == nil {
				t.Fatal("accepted out-of-order step", a)
			}
		}
		deliverTerminalJob(t, s, job)
		if err := s.AdvanceAutomationTerminal(ctx, r.ID, job.DeliveryID, "completed", "完成"); err != nil {
			t.Fatal(err)
		}
		d := waitAutomation(t, s, r.ID)
		if d.Run.ReusedFrom != prev || d.TerminalID == "" || d.Output != "完成" {
			t.Fatal(d)
		}
		prev = r.ID
		if n == 1 {
			term, err := s.AdoptAutomationTerminal(ctx, r.ID)
			if err != nil || term.ID != d.TerminalID {
				t.Fatal(err, term)
			}
			defer s.TerminalClose(ctx, term.ID)
			if _, err = s.AdoptAutomationTerminal(ctx, r.ID); err == nil {
				t.Fatal("terminal adopted twice")
			}
		}
	}
	content, _ := os.ReadFile(filepath.Join(bin, "args"))
	if strings.Contains(string(content), "安全交接") {
		t.Fatal("exposed prompt in args")
	}
}

func TestAutomationRestartDoesNotRepeat(t *testing.T) {
	s, c, _ := automationFixture(t)
	a := saveAutomation(t, s, c)
	r := runAutomation(t, s, a, "")
	backend.StopAutomations(s)
	file := filepath.Join(filepath.Dir(s.Projects.File), "automations.json")
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var data struct {
		Version int                     `json:"version"`
		Items   []backend.Automation    `json:"automations"`
		Runs    []backend.AutomationRun `json:"runs"`
	}
	if err = json.Unmarshal(raw, &data); err != nil {
		t.Fatal(err)
	}
	data.Runs[0].Status = "dispatched"
	data.Runs[0].CompletedAt = 0
	raw, _ = json.Marshal(data)
	if err = os.WriteFile(file, raw, 0600); err != nil {
		t.Fatal(err)
	}
	next := &backend.AppService{Projects: s.Projects, Models: s.Models}
	defer backend.StopAutomations(next)
	l := history(t, next)
	if len(l.Runs) != 1 || l.Runs[0].ID != r.Run.ID || l.Runs[0].Status != "dispatch_failed" || !slices.ContainsFunc(l.Automations, func(item backend.Automation) bool { return item.ID == a.ID }) {
		t.Fatal(l)
	}
}
