package backend

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestMetricsBeyondDetailLimit(t *testing.T) {
	now := time.Now().UnixMilli()
	list := AutomationList{Automations: []Automation{{ID: "a"}}}
	var rows []AutomationMetric
	for i := 167; i >= 0; i-- {
		at := now - int64(i)*3600000 - 2000
		list.Runs = append([]AutomationRun{{ID: fmt.Sprint(i), AutomationID: "a", CreatedAt: at, Status: "completed", StartedAt: at, CompletedAt: at + 1000}}, list.Runs...)
		list.prune("a", false)
		rows = mergeMetrics(rows, list, now)
	}
	rows = mergeMetrics(rows, list, now)
	if len(rows) != 168 || len(list.Runs) != 100 || rows[0].Duration != 1000 {
		t.Fatal(len(rows), len(list.Runs))
	}
	m := automationManager{path: filepath.Join(t.TempDir(), "auto.json"), metrics: rows}
	if err := m.persist(list); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(m.path)
	var snapshot automationSnapshot
	if err != nil || json.Unmarshal(data, &snapshot) != nil || len(snapshot.Metrics) != 168 {
		t.Fatal(err)
	}
	if len(mergeMetrics(rows, list, now+33*86400000)) != 0 {
		t.Fatal("retention")
	}
}
func TestMetricsRetryPolicy(t *testing.T) {
	c := AutomationConfig{Enabled: true, Surface: "chat", WorkspaceMode: "existing"}
	r := AutomationRun{Trigger: "scheduled", Status: "dispatch_failed"}
	if retryAllowed(c, r) {
		t.Fatal("default retry")
	}
	c.Retries = 2
	if !retryAllowed(c, r) {
		t.Fatal("explicit retry")
	}
	r.Retry = 2
	if retryAllowed(c, r) {
		t.Fatal("over budget")
	}
	r.Retry = 1
	c.PluginAction = "action"
	if retryAllowed(c, r) {
		t.Fatal("plugin")
	}
	c.PluginAction = ""
	c.Precheck = "example"
	if retryAllowed(c, r) {
		t.Fatal("command")
	}
}
