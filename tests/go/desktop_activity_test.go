package backend_test

import (
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"testing"

	"ttjl/work/internal/backend"
)

func TestAwakeController(t *testing.T) {
	config := filepath.Join(t.TempDir(), "projects.json")
	a := backend.NewAwakeController(config)
	var calls []string
	a.Acquire = func(_ string, screen bool) func() {
		s := strconv.FormatBool(screen)
		calls = append(calls, "+"+s)
		return func() { calls = append(calls, "-"+s) }
	}
	update := func(mode string, screen bool) {
		t.Helper()
		if err := a.Update(mode, screen); err != nil {
			t.Fatal(err)
		}
	}
	update("auto", false)
	if a.Status().Active {
		t.Fatal("idle should not hold")
	}
	a.Agents = 1
	a.Reconcile()
	a.Agents = 2
	a.Reconcile()
	a.Agents = 1
	a.Reconcile()
	if !a.Status().Active || len(calls) != 1 {
		t.Fatal("overlapping agents should use one assertion")
	}
	update("auto", true)
	a.Agents = 0
	a.Reconcile()
	if a.Status().Active {
		t.Fatal("stale hold")
	}
	update("on", false)
	update("off", true)
	if !reflect.DeepEqual(calls, []string{"+false", "+true", "-false", "-true", "+false", "-false"}) {
		t.Fatal(calls)
	}
	loaded := backend.NewAwakeController(config)
	if !loaded.Screen || loaded.Mode != "off" || loaded.Status().Active {
		t.Fatal(loaded.Status())
	}
	update("on", true)
	before := a.Status()
	if a.Update("unknown", false) == nil || a.Status() != before {
		t.Fatal("invalid mode")
	}
	if err := os.WriteFile(config, []byte("x"), 0600); err != nil {
		t.Fatal(err)
	}
	a.Path = filepath.Join(config, "invalid")
	if a.Update("off", false) == nil || a.Status() != before {
		t.Fatal("failed persistence changed assertion")
	}
	a.Stop()
	a.Stop()
	if a.Status().Active || len(calls) != 8 {
		t.Fatal(calls)
	}
}
