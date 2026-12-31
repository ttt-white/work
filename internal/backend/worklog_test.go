package backend

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/plugins"
)

func journalFixture(t *testing.T, grant bool) (*PluginService, PluginRef) {
	t.Helper()
	s := pluginTestService(t)
	dir := t.TempDir()
	for name, value := range map[string]string{
		"work-plugin.json": `{"manifestVersion":0,"pluginApi":0,"id":"journal","name":"日历","version":"1.0.0","engines":{"work":">=0.1.0"},"execution":"sandboxed-ui","capabilities":["worklog:manage","storage:own"],"contributes":{"panels":[{"id":"calendar","title":"工作日历","entry":"panel.html","frame":"iframe","icon":"calendar"}]},"leftSidebar":[{"panel":"calendar","title":"工作日历"}],"automationActions":[{"id":"summarize","title":"汇总当天工作","handler":"worklog.summarize"},{"id":"receive","title":"收件箱","handler":"storage.receive"}]}`,
		"panel.html":       "<main>calendar</main>",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	r := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir})
	ref := pluginTestRef(s, 3, r.Manifest.Key)
	if s.db.Installed[ref.Key].WorklogSince == 0 {
		t.Fatal("worklog permission was not enabled by default")
	}
	if !grant {
		if err := s.grantLocked(3, ref, worklogCapability, false); err != nil {
			t.Fatal(err)
		}
	}
	return s, ref
}
func TestWorklogOptInAndLifetime(t *testing.T) {
	s, ref := journalFixture(t, false)
	j := &s.journal
	if slices.Contains(availableMethods("panels", s.db.Installed[ref.Key]), "worklog.day") {
		t.Fatal("access before consent")
	}
	start := time.Now().Add(-time.Hour).UnixMilli()
	entry := workEntry{Kind: "workbench", ID: "one", Title: "标题", At: start, Status: "running"}
	j.record(start, entry, workRoute{})
	if _, err := os.Stat(j.root); !os.IsNotExist(err) {
		t.Fatal("wrote a file before consent")
	}
	stale := ref
	stale.Epoch = "stale"
	if err := s.grantLocked(3, stale, worklogCapability, true); err == nil || s.db.Installed[ref.Key].WorklogSince != 0 {
		t.Fatal("stale project selection changed worklog consent")
	}
	if err := s.grantLocked(3, ref, worklogCapability, true); err != nil {
		t.Fatal(err)
	}
	for _, surface := range []string{"panels", "worker", "customEditors"} {
		if slices.Contains(availableMethods(surface, s.db.Installed[ref.Key]), "worklog.day") != (surface == "panels") {
			t.Fatal(surface)
		}
	}
	now := time.Now().UnixMilli()
	date := workDate(now)
	entry.At = now
	j.record(start, entry, workRoute{})
	if d, e := j.day(ref.Key, ref.Hash, date); e != nil || len(d.Entries) != 0 {
		t.Fatal("pre-consent work", e, d)
	}
	route := workRoute{Kind: "workbench", Tab: "private-tab", Path: "/private/project"}
	entry.Project = "A"
	j.record(now, entry, route)
	entry.Status = "completed"
	j.record(now, entry, route)
	entry.ID = "two"
	entry.Project = "New project"
	j.record(now, entry, route)
	d, err := j.day(ref.Key, ref.Hash, date)
	if err != nil || len(d.Entries) != 2 || d.Entries[0].Status != "completed" {
		t.Fatal(d, err)
	}
	data, _ := json.Marshal(d)
	if strings.Contains(string(data), "private") {
		t.Fatal("route leaked")
	}
	if got, err := j.source(ref.Key, ref.Hash, date, "one"); err != nil || got != route {
		t.Fatal(got, err)
	}
	if _, err = j.source(ref.Key, ref.Hash, date, "bad"); err == nil {
		t.Fatal("arbitrary source")
	}
	if _, err = j.day(ref.Key, ref.Hash, "../outside"); err == nil {
		t.Fatal("invalid date")
	}
	if _, err = j.day(ref.Key, "other", date); err == nil {
		t.Fatal("version not checked")
	}
	if err = s.grantLocked(3, ref, worklogCapability, false); err != nil {
		t.Fatal(err)
	}
	entry.ID = "after"
	j.record(now, entry, route)
	if _, err = j.day(ref.Key, ref.Hash, date); err == nil {
		t.Fatal("revoked")
	}
	original := s.db.Installed[ref.Key].Current.Source
	if err = s.manageLocked(ref.Key, ref.Hash, "uninstall"); err != nil {
		t.Fatal(err)
	}
	pluginInstallSource(t, s, original)
	if _, err = j.day(ref.Key, ref.Hash, date); err != nil {
		t.Fatal("reinstallation did not restore default worklog access", err)
	}
	if err = s.grantLocked(3, ref, worklogCapability, true); err != nil {
		t.Fatal(err)
	}
	if d, err = j.day(ref.Key, ref.Hash, date); err != nil || len(d.Entries) != 2 {
		t.Fatal("uninstall lost documents or recorded after revoke", d, err)
	}
}

func TestWorklogRestoreAndUpgrade(t *testing.T) {
	s, ref := journalFixture(t, true)
	date := workDate(time.Now().UnixMilli())
	notes := "重启后仍保留的手记"
	if _, err := s.journal.edit(ref.Key, ref.Hash, workEdit{Date: date, Notes: &notes}); err != nil {
		t.Fatal(err)
	}
	s.shutdown()
	resumed := NewPluginService(s.app)
	t.Cleanup(resumed.shutdown)
	if err := resumed.openLocked(); err != nil {
		t.Fatal(err)
	}
	if d, err := resumed.journal.day(ref.Key, ref.Hash, date); err != nil || d.Notes != notes {
		t.Fatal(d, err)
	}
	source := resumed.db.Installed[ref.Key].Current.Source
	if err := os.WriteFile(filepath.Join(source.Path, "panel.html"), []byte("<main>new version</main>"), 0600); err != nil {
		t.Fatal(err)
	}
	updated := pluginInstallSource(t, resumed, source)
	newRef := pluginTestRef(resumed, 3, updated.Manifest.Key)
	if newRef.Hash == ref.Hash {
		t.Fatal("unchanged update fixture")
	}
	if _, err := resumed.journal.day(newRef.Key, newRef.Hash, date); err != nil {
		t.Fatal("updated release did not receive default worklog access", err)
	}
	if err := resumed.grantLocked(3, newRef, worklogCapability, true); err != nil {
		t.Fatal(err)
	}
	if d, err := resumed.journal.day(newRef.Key, newRef.Hash, date); err != nil || d.Notes != notes {
		t.Fatal(d, err)
	}
	if _, _, err := resumed.automationAction(AutomationConfig{PluginAction: ref.Key + "/summarize", PluginHash: ref.Hash}); err == nil {
		t.Fatal("old automation binding survived a version change")
	}
}

func TestWorklogExcerptBoundary(t *testing.T) {
	for _, raw := range []string{
		"已完成\n```sh\nprintf SECRET\n```",
		"已完成\nfoo=SECRET\nlet bar = SECRET;",
		"已完成\n**终端输出**\nSECRET",
		"已完成\n## Command output:\nSECRET",
		"已完成\n<pre>\nSECRET\n</pre>",
		"已完成\n$ echo SECRET\nSECRET",
		"已完成\n`SECRET`\n    SECRET",
		"已完成\n\x1b[32mSECRET\x1b[0m",
		"已完成\n我先核对 SECRET\n正在执行 SECRET",
		"已完成\n令牌 token: SECRET\napi_key=SECRET",
		"已完成\n请参考 [文档](/private/SECRET.md)",
	} {
		got := workExcerpt(raw, 200)
		if !strings.Contains(got, "已完成") || strings.Contains(got, "SECRET") {
			t.Errorf("input %q became %q", raw, got)
		}
	}
}

func TestWorklogGenerationReview(t *testing.T) {
	s, ref := journalFixture(t, true)
	const instance = "calendar-frame"
	scope := s.scope(3)
	s.app.Models.Models = []Model{{Agent: "pi", Value: "test/model", Efforts: []string{"high"}}}
	f := pluginFrame{scope: scope, surface: "panels", key: ref.Key, hash: ref.Hash, entry: "calendar"}
	s.frames[instance] = f
	now := time.Now().UnixMilli()
	date := workDate(now)
	entry := workEntry{At: now, ID: "test", Kind: "workbench", Title: "日报测试", Status: "completed", Result: "完成复核"}
	s.journal.record(now, entry, workRoute{Path: "private"})
	notes, summary := "private notes", "private summary"
	if _, err := s.journal.edit(ref.Key, ref.Hash, workEdit{Date: date, Notes: &notes, Summary: &summary}); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	if _, err := s.GenerateWorklog(ctx, "unreviewed"); !errors.Is(err, errPluginDesktop) {
		t.Fatal("non-desktop confirmation", err)
	}
	if _, err := s.reviewLocked(3, ref, PluginOperation{Kind: worklogGenerate, Worklog: &WorklogReview{Date: date}}); err == nil {
		t.Fatal("caller supplied a review")
	}
	issue := func() string {
		t.Helper()
		params, _ := json.Marshal(map[string]string{"date": date, "agent": "pi", "model": "test/model", "effort": "high"})
		out, err := s.host(ctx, scope, ref.Key, ref.Hash, "panels", instance, worklogGenerate, params, nil)
		if err != nil {
			t.Fatal(err)
		}
		r := out.(PluginRequest)
		raw, _ := json.Marshal(r)
		if r.ID == "" || r.Operation.Kind != worklogGenerate || r.Operation.Worklog == nil || r.Operation.Worklog.Count != 1 || r.Operation.Worklog.Date != date || !r.Operation.Worklog.Edited || strings.Contains(string(raw), "private") {
			t.Fatal("incorrect review", string(raw))
		}
		r.Operation.Worklog.Date = "1999-01-01"
		return r.ID
	}
	calls := 0
	generate := func(ctx context.Context, agent, model, prompt string) (string, error) {
		calls++
		if ctx.Value(worklogEffort{}) != "high" {
			t.Fatal("missing selected effort")
		}
		if agent != "pi" || model != "test/model" || !strings.Contains(prompt, "复核") || strings.Contains(prompt, "private") {
			t.Fatal("wrong model or data")
		}
		return "新的日志", nil
	}
	deny := func(window int, id string) {
		t.Helper()
		if _, err := s.generateReviewedWorklog(ctx, window, id, generate); err == nil {
			t.Fatal("stale approval accepted")
		}
	}
	id := issue()
	s.retireLocked(id)
	deny(3, id)
	id = issue()
	delete(s.frames, instance)
	deny(3, id)
	s.frames[instance] = f
	id = issue()
	entry.Result = "完成最终复核"
	s.journal.record(now, entry, workRoute{})
	deny(3, id)
	id = issue()
	deny(4, id)
	if calls != 0 {
		t.Fatal("ran before confirmation")
	}
	d, err := s.generateReviewedWorklog(ctx, 3, id, generate)
	if err != nil || d.Preview != "新的日志" || d.Summary != summary || d.Notes != notes {
		t.Fatal(err, d)
	}
	deny(3, id)
	id = issue()
	if err := s.grantLocked(3, ref, worklogCapability, false); err != nil {
		t.Fatal(err)
	}
	deny(3, id)
	if calls != 1 {
		t.Fatal("expected exactly one confirmed call", calls)
	}
}

func TestWorklogConcurrentSuccessActions(t *testing.T) {
	s, ref := journalFixture(t, true)
	now := time.Now().UnixMilli()
	d := AutomationRunDetail{Run: AutomationRun{ID: "job", Status: "completed", StartedAt: now, CompletedAt: now, Name: "准备资料", Agent: "pi", Model: "first", Surface: "chat"}, Config: AutomationConfig{PluginAction: ref.Key + "/summarize", PluginHash: ref.Hash}}
	s.app.recordAutomation(d, "准备完毕")
	started, finish := make(chan struct{}), make(chan struct{})
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	gen := func(ctx context.Context, agent, model, prompt string) (string, error) {
		if model == "first" {
			close(started)
			select {
			case <-finish:
			case <-ctx.Done():
				return "", ctx.Err()
			}
		}
		return model, nil
	}
	done := make(chan error, 2)
	run := func(item AutomationRunDetail) { _, err := s.runSuccessAction(ctx, item, "", gen); done <- err }
	go run(d)
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	d.Run.ID, d.Run.Model = "job2", "second"
	s.app.recordAutomation(d, "第二份资料")
	go run(d)
	date := workDate(now)
	manual, notes := "用户写的总结", "随时添加的补充"
	if _, err := s.journal.edit(ref.Key, ref.Hash, workEdit{Date: date, Summary: &manual, Notes: &notes}); err != nil {
		t.Fatal(err)
	}
	close(finish)
	for range 2 {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	day, err := s.journal.day(ref.Key, ref.Hash, date)
	if err != nil || day.Summary != manual || day.Notes != notes || day.Preview != "second" || day.Revision != 3 || len(day.Entries) != 2 {
		t.Fatal(day, err)
	}
}
func TestWorklogEditsAndModelBoundary(t *testing.T) {
	s, ref := journalFixture(t, true)
	j := &s.journal
	now := time.Now().UnixMilli()
	date := workDate(now)
	notes := "手写机密"
	manual := "手动改过"
	edited := workEdit{Date: date, Notes: &notes, Summary: &manual}
	if _, err := j.edit(ref.Key, ref.Hash, edited); err != nil {
		t.Fatal(err)
	}
	if _, err := j.edit(ref.Key, ref.Hash, edited); !errors.Is(err, errWorklogChanged) {
		t.Fatal(err)
	}
	j.record(now, workEntry{Kind: "workbench", ID: "test", At: now, Project: "项目机密", Title: "更新日历", Status: "completed", Request: "查看今天\n~~~ts\n机密代码\n~~~", Result: "我先处理机密\n完成日历\n$ echo 机密"}, workRoute{Tab: "机密"})
	generator := func(_ context.Context, _, _, prompt string) (string, error) {
		if strings.Contains(prompt, "机密") || strings.Contains(prompt, manual) || !strings.Contains(prompt, "查看今天") || !strings.Contains(prompt, "完成日历") {
			t.Fatal(prompt)
		}
		return "新版", nil
	}
	d, err := j.generate(t.Context(), ref.Key, ref.Hash, date, "demo", "demo", generator)
	if err != nil || d.Notes != notes || d.Summary != manual || d.Preview != "新版" || !d.Edited {
		t.Fatal(err, d)
	}
	if md := workMarkdown(d); !strings.Contains(md, notes) || !strings.Contains(md, manual) || strings.Contains(md, "新版") {
		t.Fatal(md)
	}
	d, err = j.edit(ref.Key, ref.Hash, workEdit{Date: date, Revision: d.Revision, Decision: "accept"})
	if err != nil || d.Summary != "新版" || d.Edited || d.Notes != notes || d.Preview != "" {
		t.Fatal(err, d)
	}
	during := func(_ context.Context, _, _, _ string) (string, error) {
		_, e := j.edit(ref.Key, ref.Hash, workEdit{Date: date, Revision: d.Revision, Summary: &manual})
		return "并发新版", e
	}
	d, err = j.generate(t.Context(), ref.Key, ref.Hash, date, "demo", "demo", during)
	if err != nil || d.Preview != "并发新版" || d.Summary != manual {
		t.Fatal(err, d)
	}
	d, err = j.edit(ref.Key, ref.Hash, workEdit{Date: date, Revision: d.Revision, Decision: "dismiss"})
	if err != nil || d.Preview != "" || !d.Edited || d.Summary != manual {
		t.Fatal(err, d)
	}
	revoke := func(_ context.Context, _, _, _ string) (string, error) {
		return "不要保存", s.grantLocked(3, ref, worklogCapability, false)
	}
	if _, err = j.generate(t.Context(), ref.Key, ref.Hash, date, "demo", "demo", revoke); !errors.Is(err, errWorklogDenied) {
		t.Fatal(err)
	}
	stored, err := j.read(ref.Key, date)
	if err != nil || stored.Summary != manual || stored.Preview != "" {
		t.Fatal(stored, err)
	}
}
func TestWorklogActionAndOtherPluginInbox(t *testing.T) {
	s, ref := journalFixture(t, true)
	now := time.Now().UnixMilli()
	d := AutomationRunDetail{Run: AutomationRun{ID: "job", AutomationID: "parent", Name: "检查依赖", Status: "completed", ProjectPath: ref.Project, Surface: "terminal", Agent: "codex", Model: "resolved", StartedAt: now, CompletedAt: now}, Config: AutomationConfig{Prompt: "检查版本", PluginHash: ref.Hash, PluginAction: ref.Key + "/summarize"}, Output: "私有终端输出"}
	s.app.recordAutomation(d, "私有终端输出")
	calls := 0
	gen := func(_ context.Context, agent, model, prompt string) (string, error) {
		calls++
		if agent != "codex" || model != "resolved" || strings.Contains(prompt, "私有") || !strings.Contains(prompt, "检查依赖") {
			t.Fatal(agent, model, prompt)
		}
		return "检查完成", nil
	}
	if msg, err := s.runSuccessAction(t.Context(), d, "", gen); err != nil || !strings.Contains(msg, "已写入") {
		t.Fatal(msg, err)
	}
	for _, state := range []string{"dispatch_failed", "cancelled", "skipped_precheck"} {
		d.Run.Status = state
		if _, err := s.runSuccessAction(t.Context(), d, "", gen); err == nil {
			t.Fatal(state)
		}
	}
	d.Run.Status = "completed"
	d.Config.PluginHash = "stale"
	if _, err := s.runSuccessAction(t.Context(), d, "", gen); err == nil {
		t.Fatal("stale plugin")
	}
	d.Config.PluginHash = ref.Hash
	d.Config.PluginAction = ref.Key + "/receive"
	if _, err := s.runSuccessAction(t.Context(), d, "私有终端输出", gen); err != nil {
		t.Fatal(err)
	}
	receipt := s.db.Private[ref.Key]["automation.receive"]
	if calls != 1 || strings.Contains(receipt, "私有") || strings.Contains(receipt, "检查版本") || !strings.Contains(receipt, "检查依赖") {
		t.Fatal(calls, receipt)
	}
}
func offlineJournalAgent(t *testing.T, s *PluginService) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("POSIX fixture")
	}
	pluginAgentFixture(t, s.app)
	path := agentCommand(t.Context(), "pi", "", "--version").Path
	log := filepath.Join(t.TempDir(), "calls")
	t.Setenv("WORKLOG_TEST_CALLS", log)
	// Replace only the temporary mock created by pluginAgentFixture.
	script := `#!/bin/sh
set -eu
if [ "$1" = '--print' ]; then
  echo summary >> "$WORKLOG_TEST_CALLS"
  if [ "$WORKLOG_TEST_FAIL" = summary ]; then exit 4; fi
  case "$*" in *'--provider demo --model model'*) ;; *) exit 5;; esac
  body=$(cat)
  case "$body" in *private*) exit 6;; esac
  case "$body" in *final-only*) echo '日报已生成'; exit 0;; *) exit 7;; esac
fi
echo original >> "$WORKLOG_TEST_CALLS"
if [ "$WORKLOG_TEST_FAIL" = original ]; then exit 8; fi
IFS= read -r line
echo '{"type":"response","command":"set_model","success":true}'
IFS= read -r line
echo '{"type":"agent_start"}'
echo '{"type":"response","command":"prompt","success":true}'
echo '{"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","delta":"private-reasoning"}}'
echo '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"private-intermediate"}}'
echo '{"type":"message_end","message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"final-only"}]}}'
echo '{"type":"agent_end"}'
`
	if err := os.WriteFile(path, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	return log
}

func TestWorklogOfflineTurnAndFinalOnly(t *testing.T) {
	s, ref := journalFixture(t, true)
	t.Setenv("WORKLOG_TEST_FAIL", "")
	offlineJournalAgent(t, s)
	req := TurnRequest{Path: ref.Project, TabID: "tab", Agent: "pi", Model: "demo/model", DisplayPrompt: "更新计划", Prompt: "private-history"}
	if _, err := s.app.workbenchTurn(t.Context(), req, func(TurnUpdate) error { return nil }); err != nil {
		t.Fatal(err)
	}
	date := workDate(time.Now().UnixMilli())
	d, err := s.journal.day(ref.Key, ref.Hash, date)
	if err != nil || len(d.Entries) != 1 || d.Entries[0].Result != "final-only" || d.Entries[0].Request != "更新计划" {
		t.Fatal(err, d)
	}
	data, _ := json.Marshal(d)
	if strings.Contains(string(data), "private") {
		t.Fatal(string(data))
	}
	d, err = s.journal.generate(t.Context(), ref.Key, ref.Hash, date, req.Agent, req.Model, s.app.generateWorkText)
	if err != nil || d.Summary != "日报已生成" {
		t.Fatal(err, d)
	}
}

func TestWorklogAfterAutomation(t *testing.T) {
	for _, fail := range []string{"", "summary", "original"} {
		t.Run("fail_"+fail, func(t *testing.T) {
			s, ref := journalFixture(t, true)
			t.Setenv("WORKLOG_TEST_FAIL", fail)
			calls := offlineJournalAgent(t, s)
			// Only simulate a single live execution in this test profile. No scheduler.
			m := &s.app.automations
			if err := m.open(s.app.Projects.File); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { StopAutomations(s.app) })
			config := AutomationConfig{Agent: "pi", Surface: "chat", Name: "原任务", Prompt: "核对工作", ProjectPath: ref.Project, WorkspaceMode: "existing", WorkspacePath: ref.Project, PluginAction: ref.Key + "/summarize", PluginHash: ref.Hash}
			target, err := s.app.automationTarget(t.Context(), config)
			if err != nil {
				t.Fatal(err)
			}
			a := Automation{ID: "test", TargetIdentity: target.identity, Config: config, RunCount: 1}
			d := AutomationRunDetail{Config: config, Run: AutomationRun{ID: "run", AutomationID: a.ID, Status: "pending", Trigger: "manual", Number: 1, ProjectPath: ref.Project, Agent: config.Agent, Surface: config.Surface, Name: config.Name}}
			m.state.Runs = []AutomationRun{d.Run}
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			m.live[d.Run.ID] = &automationExecution{detail: d, cancel: cancel}
			s.app.executeAutomation(ctx, a, d)
			got, err := s.app.ReadAutomationRun(d.Run.ID)
			if err != nil || got.Config != config || got.Run.Model != "demo/model" {
				t.Fatal(got, err)
			}
			day, err := s.journal.day(ref.Key, ref.Hash, workDate(got.Run.CompletedAt))
			if err != nil || len(day.Entries) != 1 || day.Entries[0].Status != got.Run.Status {
				t.Fatal(day, err)
			}
			log, err := os.ReadFile(calls)
			if err != nil {
				t.Fatal(err)
			}
			if fail == "original" {
				if string(log) != "original\n" || got.Run.PluginResult != "" || got.Run.Status != "dispatch_failed" || day.Summary != "" {
					t.Fatal(got, day, string(log))
				}
				return
			}
			if got.Run.Status != "completed" || got.Run.Error != "" || got.Output != "private-intermediate" || day.Entries[0].Result != "final-only" || string(log) != "original\nsummary\n" {
				t.Fatal(got, day, string(log))
			}
			if fail == "summary" {
				if day.Summary != "" || !strings.Contains(got.Run.PluginResult, "未完成") {
					t.Fatal(got, day)
				}
			} else if day.Summary != "日报已生成" || !strings.Contains(got.Run.PluginResult, "已写入") {
				t.Fatal(got, day)
			}
		})
	}
}

func TestWorklogCrossMidnightAndDamagedDay(t *testing.T) {
	s, ref := journalFixture(t, true)
	j := &s.journal
	now := time.Now().Local().AddDate(0, 0, 1)
	start := time.Date(now.Year(), now.Month(), now.Day(), 23, 57, 0, 0, time.Local)
	end := start.Add(5 * time.Minute)
	e := workEntry{ID: "one", At: start.UnixMilli(), Kind: "workbench", Status: "running", Title: "查验"}
	route := workRoute{Kind: e.Kind, Tab: "tab"}
	j.record(start.UnixMilli(), e, route)
	e.At, e.Status, e.Result = end.UnixMilli(), "completed", "查验完毕"
	j.record(start.UnixMilli(), e, route)
	j.record(start.UnixMilli(), e, route)
	for key, want := range map[string]string{start.Format(time.DateOnly): "continued", end.Format(time.DateOnly): "completed"} {
		d, err := j.day(ref.Key, ref.Hash, key)
		if err != nil || len(d.Entries) != 1 || d.Entries[0].Status != want || (d.Entries[0].Result != "") != (want == "completed") {
			t.Fatal(key, d, err)
		}
	}
	key := end.Format(time.DateOnly)
	path, err := j.path(ref.Key, key)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path, []byte("{bad"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = j.edit(ref.Key, ref.Hash, workEdit{Date: key}); err == nil {
		t.Fatal("overwrote damaged file")
	}
	j.record(start.UnixMilli(), e, route)
	data, err := os.ReadFile(path)
	if err != nil || string(data) != "{bad" {
		t.Fatal(err)
	}
}

func TestWorklogBoardReportsAndReenable(t *testing.T) {
	s, ref := journalFixture(t, true)
	j := &s.journal
	start := time.Now().UnixMilli()
	r := &OrchestrationRun{ID: "plan", CreatedAt: start, Status: "running", Config: OrchestrationRequest{ProjectPath: ref.Project, Goal: "更新月历", Tasks: []WorkerTask{{Prompt: "private internals"}, {Title: "检查界面"}}}, Workers: []OrchestrationWorker{{ID: "a", TaskID: "one", DispatchID: "work", StartedAt: start, Status: "running"}, {ID: "b", TaskID: "two", StartedAt: start, Status: "running"}}}
	j.recordOrchestration(r)
	r.Status = "completed"
	r.CompletedAt = start + 2
	r.Summary = "private progress"
	r.journalSummary = "月历已更新"
	for i := range r.Workers {
		w := &r.Workers[i]
		w.Status = "completed"
		w.CompletedAt = start + 1
		w.Output = "private stream"
	}
	r.Workers[0].Outcome, r.Workers[0].StopReason = "succeeded", "worker_done"
	r.Messages = []WorkerMessage{{Type: "worker_done", Outcome: "succeeded", From: "dispatch:work", To: "run:plan", Body: "完成第一项"}}
	j.recordOrchestration(r)
	j.recordOrchestration(r)
	d, err := j.day(ref.Key, ref.Hash, workDate(start))
	data, _ := json.Marshal(d)
	if err != nil || len(d.Entries) != 3 || strings.Contains(string(data), "private") || strings.Contains(string(data), "running") || !strings.Contains(string(data), "月历已更新") || !strings.Contains(string(data), "完成第一项") {
		t.Fatal(err, d)
	}
	if err = s.manageLocked(ref.Key, ref.Hash, "disable"); err != nil {
		t.Fatal(err)
	}
	gap := time.Now().UnixMilli()
	r.Config.Tasks = append(r.Config.Tasks, WorkerTask{Title: "停用期间"})
	r.Workers = append(r.Workers, OrchestrationWorker{ID: "gap", Status: "running", StartedAt: gap})
	j.recordOrchestration(r)
	for time.Now().UnixMilli() <= gap {
		time.Sleep(time.Millisecond)
	}
	if err = s.manageLocked(ref.Key, ref.Hash, "enable"); err != nil {
		t.Fatal(err)
	}
	j.recordOrchestration(r)
	d, err = j.day(ref.Key, ref.Hash, workDate(gap))
	if err != nil || slices.ContainsFunc(d.Entries, func(e workEntry) bool { return e.Title == "停用期间" }) {
		t.Fatal(d, err)
	}
}
