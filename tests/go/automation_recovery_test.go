package backend_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"ttjl/work/internal/backend"
)

type automationDisk struct {
	Version int                     `json:"version"`
	Items   []backend.Automation    `json:"automations"`
	Runs    []backend.AutomationRun `json:"runs"`
}

func saveDisk(t *testing.T, path string, data any) {
	t.Helper()
	raw, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
}
func TestAutomationRecovery(t *testing.T) {
	for _, scenario := range []string{"pending", "stale", "expired", "paused", "manual", "cancel", "already dispatched", "legacy run", "legacy config", "legacy botSource"} {
		t.Run(scenario, func(t *testing.T) {
			s, c, bin := automationFixture(t)
			c.Rule = "0 12 * * *"
			c.MissedRunGraceMinutes = 60
			a := saveAutomation(t, s, c)
			due := a.NextRunAt
			a.NextRunAt += 24 * time.Hour.Milliseconds()
			a.LastRunAt = due
			a.RunCount = 1
			backend.StopAutomations(s)
			now := time.UnixMilli(due).Add(5 * time.Minute)
			r := backend.AutomationRun{ID: "pending-run", AutomationID: a.ID, Name: c.Name, Agent: c.Agent, Model: c.Model, ProjectPath: c.ProjectPath, WorkspacePath: c.WorkspacePath, Surface: c.Surface, Number: 1, ScheduledFor: due, CreatedAt: due, Status: "pending", Trigger: "scheduled"}
			switch scenario {
			case "manual":
				r.Trigger = "manual"
			case "expired":
				now = now.Add(2 * time.Hour)
			case "paused":
				a.Config.Enabled = false
			case "stale":
				a.Config.Prompt = "newer instructions"
			}
			dir := filepath.Dir(s.Projects.File)
			saveDisk(t, filepath.Join(dir, "automations.json"), automationDisk{Version: 1, Items: []backend.Automation{a}, Runs: []backend.AutomationRun{r}})
			if err := os.MkdirAll(filepath.Join(dir, "automation-runs"), 0700); err != nil {
				t.Fatal(err)
			}
			if scenario == "already dispatched" {
				r.Status = "dispatching"
			}
			detailFile := filepath.Join(dir, "automation-runs", r.ID+".json")
			detail := map[string]any{"run": r, "config": c}
			field, legacy := strings.CutPrefix(scenario, "legacy ")
			if field == "botSource" {
				detail[field] = map[string]string{"topicId": "old"}
			} else if legacy {
				b, err := json.Marshal(detail[field])
				if err != nil {
					t.Fatal(err)
				}
				var row map[string]json.RawMessage
				if err := json.Unmarshal(b, &row); err != nil {
					t.Fatal(err)
				}
				row["botId"] = json.RawMessage(`"retired-target"`)
				detail[field] = row
			}
			saveDisk(t, detailFile, detail)
			next := &backend.AppService{Projects: s.Projects, Models: s.Models}
			defer backend.StopAutomations(next)
			if scenario == "cancel" {
				history(t, next)
				if err := next.CancelAutomationRun(r.ID); err != nil {
					t.Fatal(err)
				}
			}
			for range 3 {
				if err := backend.TickAutomations(next, now); err != nil {
					t.Fatal(err)
				}
			}
			if legacy {
				list := history(t, next)
				if len(list.Runs) != 1 || list.Runs[0].Status != "dispatch_failed" {
					t.Fatal(list)
				}
				if _, err := next.ReadAutomationRun(r.ID); err == nil {
					t.Fatal("exposed a retired run")
				}
				if _, err := os.Stat(filepath.Join(bin, "prompts")); !os.IsNotExist(err) {
					t.Fatal("replayed a retired run", err)
				}
				return
			}
			d := waitAutomation(t, next, r.ID)
			list := history(t, next)
			if len(list.Runs) != 1 || d.Run.Number != 1 || list.Automations[0].NextRunAt != a.NextRunAt {
				t.Fatal(list)
			}
			prompts, _ := os.ReadFile(filepath.Join(bin, "prompts"))
			if scenario == "pending" {
				if d.Run.Status != "completed" || strings.Count(string(prompts), c.Prompt) != 1 {
					t.Fatal(d, string(prompts))
				}
			} else if len(prompts) != 0 || scenario == "cancel" && d.Run.Status != "cancelled" || scenario != "cancel" && d.Run.Status != "dispatch_failed" {
				t.Fatal(d, string(prompts))
			}
		})
	}
}
func TestAutomationConfigurationReplacement(t *testing.T) {
	s, c, _ := automationFixture(t)
	a := saveAutomation(t, s, c)
	file := filepath.Join(filepath.Dir(s.Projects.File), "automations.json")
	raw := []byte(`{"version":22,"automations":[],"runs":[]}`)
	if err := os.WriteFile(file, raw, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetAutomationEnabled(a.ID, a.Revision, false); err == nil {
		t.Fatal("external change overwritten")
	}
	if _, err := s.RunAutomation(a.ID, a.Revision, ""); err == nil {
		t.Fatal("started with obsolete configuration")
	}
	saved, err := os.ReadFile(file)
	if err != nil || string(saved) != string(raw) {
		t.Fatal(err, string(saved))
	}
	backend.StopAutomations(s)
	for _, snapshot := range []automationDisk{
		{Version: 1, Items: []backend.Automation{a, a}, Runs: []backend.AutomationRun{}},
		{Version: 1, Items: []backend.Automation{a}, Runs: []backend.AutomationRun{{ID: "orphan", AutomationID: "missing", Number: 1, Trigger: "manual", Status: "pending", ScheduledFor: 17}}},
		{Version: 1, Items: []backend.Automation{{ID: "id", Revision: 1}}, Runs: []backend.AutomationRun{}},
	} {
		saveDisk(t, file, snapshot)
		other := &backend.AppService{Projects: s.Projects, Models: s.Models}
		_, err = other.ListAutomations()
		backend.StopAutomations(other)
		if err == nil {
			t.Fatal("invalid automation data accepted")
		}
	}
}

// A legacy target can have a valid registered project and the same CLI as a
// normal task. Neither a pending occurrence nor its next tick may run there.
func TestAutomationRetiresLegacyTargets(t *testing.T) {
	for _, field := range []string{"botId", "bot", "botSource", "executionSource"} {
		t.Run(field, func(t *testing.T) { testRetiredAutomation(t, field) })
	}
}

func testRetiredAutomation(t *testing.T, field string) {
	s, c, bin := automationFixture(t)
	live := saveAutomation(t, s, c)
	other := saveAutomation(t, s, c)
	backend.StopAutomations(s)
	dir := filepath.Dir(s.Projects.File)
	file := filepath.Join(dir, "automations.json")
	due := other.NextRunAt
	other.NextRunAt += time.Minute.Milliseconds()
	other.LastRunAt, other.RunCount = due, 1
	pending := backend.AutomationRun{ID: "legacy-run", AutomationID: other.ID, Number: 1, Status: "pending", Trigger: "scheduled", ScheduledFor: due, CreatedAt: due, Name: c.Name, ProjectPath: c.ProjectPath, WorkspacePath: c.WorkspacePath, Agent: c.Agent, Model: c.Model, Surface: c.Surface}
	if err := os.MkdirAll(filepath.Join(dir, "automation-runs"), 0700); err != nil {
		t.Fatal(err)
	}
	runFile := filepath.Join(dir, "automation-runs", pending.ID+".json")
	saveDisk(t, runFile, backend.AutomationRunDetail{Run: pending, Config: c, Output: "原记录"})
	old, err := json.Marshal(other)
	if err != nil {
		t.Fatal(err)
	}
	var retiredTask map[string]json.RawMessage
	if err := json.Unmarshal(old, &retiredTask); err != nil {
		t.Fatal(err)
	}
	if field == "botId" {
		retiredTask["config"], err = json.Marshal(struct {
			backend.AutomationConfig
			Target string `json:"botId"`
			Extra  string `json:"legacySetting"`
		}{c, "retired-target", "保留此值"})
		if err != nil {
			t.Fatal(err)
		}
	} else {
		retiredTask[field] = json.RawMessage(`{"pluginKey":"local.test","topicId":"old","opaque":9007199254740993}`)
	}
	tasks := []any{live, retiredTask}
	saveDisk(t, file, map[string]any{"version": 1, "automations": tasks, "runs": []any{pending, map[string]any{"id": "legacy-orphan", "botId": "old-target", "automationId": "gone"}}})
	original, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	next := &backend.AppService{Projects: s.Projects, Models: s.Models}
	defer backend.StopAutomations(next)
	list := history(t, next)
	if len(list.Automations) != 1 || list.Automations[0].ID != live.ID || len(list.Runs) != 0 {
		t.Fatal(list)
	}
	if _, err = next.ReadAutomationRun(pending.ID); err == nil {
		t.Fatal("retired detail exposed")
	}
	if _, err = next.RunAutomation(other.ID, other.Revision, ""); err == nil {
		t.Fatal("retired task accepted")
	}
	if data, err := os.ReadFile(file); err != nil || string(data) != string(original) {
		t.Fatalf("read changed snapshot: %v", err)
	}
	if _, err = next.SetAutomationEnabled(live.ID, live.Revision, false); err != nil {
		t.Fatal(err)
	}
	for _, at := range []int64{due, other.NextRunAt} {
		if err = backend.TickAutomations(next, time.UnixMilli(at)); err != nil {
			t.Fatal(err)
		}
	}
	backend.StopAutomations(next)
	if _, err = os.Stat(filepath.Join(bin, "prompts")); !os.IsNotExist(err) {
		t.Fatal("retired job ran", err)
	}
	after := &backend.AppService{Projects: s.Projects, Models: s.Models}
	defer backend.StopAutomations(after)
	list = history(t, after)
	if len(list.Automations) != 1 || list.Automations[0].Config.Enabled || len(list.Runs) != 0 {
		t.Fatal(list)
	}
	if _, err = after.SetAutomationEnabled(live.ID, list.Automations[0].Revision, true); err != nil {
		t.Fatal(err)
	}
	var disk struct {
		Retired []json.RawMessage `json:"retired"`
	}
	raw, err := os.ReadFile(file)
	if err != nil || json.Unmarshal(raw, &disk) != nil || len(disk.Retired) != 3 {
		t.Fatal(err, string(raw))
	}
	want, err := json.Marshal(tasks[1])
	if err != nil || string(disk.Retired[0]) != string(want) {
		t.Fatalf("archived task changed: %v\n%s\nwant %s", err, disk.Retired[0], want)
	}
	if !strings.Contains(string(disk.Retired[1]), pending.ID) || !strings.Contains(string(disk.Retired[2]), "legacy-orphan") {
		t.Fatal("archive lost a run")
	}
	if data, err := os.ReadFile(runFile); err != nil || !strings.Contains(string(data), "原记录") {
		t.Fatal("prior output lost", err)
	}
	if result := runAutomation(t, after, history(t, after).Automations[0], ""); result.Run.Status != "completed" {
		t.Fatal(result)
	}
}
