//go:build roadmap_native && !plugin_native

package backend

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

// Check only this test's assertions. Do not change system power settings.
func TestRoadmapNativePower(t *testing.T) {
	eval := roadmapWebView(t)
	s := nativeRoadmap
	orig := s.awake
	a := NewAwakeController(filepath.Join(t.TempDir(), "projects.json"))
	mygo.RunOnMain(func() { s.awake = a })
	defer mygo.RunOnMain(func() { a.Stop(); s.awake = orig })
	check := func(active, display bool) {
		t.Helper()
		var sys, scr bool
		for until := time.Now().Add(3 * time.Second); time.Now().Before(until); {
			raw, err := exec.CommandContext(t.Context(), "/usr/bin/pmset", "-g", "assertions").Output()
			if err != nil {
				t.Fatal(err)
			}
			sys, scr = false, false
			for line := range strings.SplitSeq(string(raw), "\n") {
				if strings.Contains(line, fmt.Sprintf("pid %d(", os.Getpid())) {
					t.Log(line)
					sys = sys || strings.Contains(line, "PreventUserIdleSystemSleep")
					scr = scr || strings.Contains(line, "PreventUserIdleDisplaySleep")
				}
			}
			if sys == active && scr == display {
				return
			}
			time.Sleep(50 * time.Millisecond)
		}
		t.Fatalf("OS assertions: system=%v screen=%v, want %v/%v", sys, scr, active, display)
	}
	if eval("return (await call('AppService.SetAwakeMode','on',false)).active") != true {
		t.Fatal("inactive")
	}
	check(true, false)
	if eval("return (await call('AppService.SetAwakeMode','on',true)).screen") != true {
		t.Fatal("no screen hold")
	}
	check(true, true)
	eval("await call('AppService.SetAwakeMode','auto',true);return true")
	check(false, false)
	s.agentRunning(1)
	check(true, true)
	s.agentRunning(-1)
	check(false, false)
	if eval("return (await call('AppService.SetAwakeMode','off',false)).active") != false {
		t.Fatal("did not release")
	}
	check(false, false)
}
