package backend_test

import (
	"strings"
	"testing"
	"ttjl/work/internal/backend"
)

func TestWorkflowRuns(t *testing.T) {
	s, c, bin := automationFixture(t)
	workerResponseFixture(t, bin)
	defer backend.StopOrchestrations(s)
	c.Enabled = false
	c.Workflow = `{"version":1,"tasks":[{"agent":"pi","surface":"chat","prompt":"检查"},{"agent":"pi","surface":"chat","prompt":"失败反馈","when":"failure","dependsOn":[0]},{"agent":"pi","surface":"chat","prompt":"总结","when":"always","dependsOn":[0,1]}]}`
	a := saveAutomation(t, s, c)
	for range 2 {
		d := runAutomation(t, s, a, "")
		if d.Run.Status != "completed" {
			t.Fatal(d.Run)
		}
	}
	list, e := s.ListOrchestrations()
	if e != nil || len(list) != 2 || list[0].ID == list[1].ID {
		t.Fatal(e, list)
	}
	for _, row := range list {
		r, e := s.ReadOrchestration(row.ID)
		if e != nil || r.Workers[1].Status != "skipped" || r.Workers[2].Status != "completed" {
			t.Fatal(e, r)
		}
	}
	c.Workflow = strings.Replace(c.Workflow, `"prompt":"检查"`, `"prompt":"检查","allowEdits":true`, 1)
	if _, e = s.SaveAutomation(t.Context(), a.ID, a.Revision, c); e == nil {
		t.Fatal("inherited edit permission")
	}
}

func TestWorkflowFailureBranch(t *testing.T) {
	s, c, bin := automationFixture(t)
	workerResponseFixture(t, bin)
	defer backend.StopOrchestrations(s)
	c.Enabled = false
	c.Workflow = `{"version":1,"tasks":[{"agent":"pi","surface":"chat","prompt":"模拟业务失败"},{"agent":"pi","surface":"chat","prompt":"记录原因","when":"failure","dependsOn":[0]},{"agent":"pi","surface":"chat","prompt":"下一步","dependsOn":[0]}]}`
	a := saveAutomation(t, s, c)
	d := runAutomation(t, s, a, "")
	if d.Run.Status == "completed" {
		t.Fatal(d)
	}
	list, e := s.ListOrchestrations()
	if e != nil || len(list) != 1 {
		t.Fatal(e, list)
	}
	r, e := s.ReadOrchestration(list[0].ID)
	if e != nil || r.Status != "failed" || r.Workers[1].Status != "completed" || r.Workers[2].Status != "skipped" {
		t.Fatal(e, r)
	}
	c.Workflow = strings.Replace(c.Workflow, `"dependsOn":[0]`, `"dependsOn":[]`, 1)
	if _, e = s.SaveAutomation(t.Context(), a.ID, a.Revision, c); e == nil {
		t.Fatal("failure step requires a dependency")
	}
}
