package desktoptest

import (
	"os"
	"strings"
	"testing"

	"ttjl/work/internal/desktoptest/testdata/fixture"
)

// Only the disposable Swift app created in this test is eligible for selection.
func startComputerFixture(t *testing.T) computerChoice {
	t.Helper()
	if os.Getenv("WORK_DESKTOP_TEST_FIXTURE") != "1" {
		t.Skip("opt-in macOS window")
	}
	a, err := macAccess()
	if err != nil {
		t.Fatal(err)
	}
	if !a.trusted() {
		t.Skip("requires existing accessibility permission")
	}
	// Pin this exact subprocess. The command-line test has no AppKit main
	// loop to refresh NSWorkspace between repeated runs. The separate
	// workbench integration test covers the application picker.
	name, pid := fixture.Open(t, "testdata/computer.swift")
	c, ok := a.choice(pid, name)
	if !ok {
		t.Fatal("fixture process is unavailable")
	}
	return c
}

func TestDesktopApplicationFixture(t *testing.T) {
	app := startComputerFixture(t)
	m := New(t.TempDir(), nil)
	defer m.Close()
	o := testOwner()
	m.choices = func() ([]computerChoice, error) {
		return []computerChoice{app}, nil
	}
	session := selectFixture(t, m, o)
	view := must(t, m, o, "desktop.read", object{"sessionId": session}).(ComputerView)
	if view.Window != "工作台专用测试窗口" || len(view.Controls) == 0 || view.Truncated {
		t.Fatalf("incomplete fixture, %d controls, truncated=%t", len(view.Controls), view.Truncated)
	}
	for _, c := range view.Controls {
		for _, bad := range []string{"PRIVATE_CONTENT", "NEVER_EXPOSE", "DO_NOT_READ", view.Window} {
			if strings.Contains(c.Name, bad) {
				t.Fatal("sensitive control exposed")
			}
		}
	}
	ticket, _ := stage(t, m, o, session, sample)
	r := done(t, m, o, accept(t, m, o, ticket))
	if r.Status != "passed" || r.Total != 5 {
		t.Fatalf("five actions: %+v", r)
	}
	t.Logf("fixture %d controls, five steps passed, %d ms", len(view.Controls), r.Duration)
	session = observe(t, m, o)
	pv := must(t, m, o, "runs.preview", object{"sessionId": session, "steps": []Step{{"press", "切换窗口", "", 1}, {"press", "提交测试", "", 2}, {"check", "操作通过", "", 3}}}).(object)
	req := must(t, m, o, "runs.start", object{"previewId": pv["previewId"], "requestId": "switch_window_2"}).(object)
	r = done(t, m, o, accept(t, m, o, req["ticket"].(string)))
	if r.Status != "failed" || r.Rows[0].Status != "passed" || r.Rows[1].Category != "changed" || r.Rows[2].Status != "skipped" {
		t.Fatalf("followed changed window: %+v", r)
	}
	t.Log("window switched, remaining write blocked, final check skipped")
}
