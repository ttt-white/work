package backend

import (
	"context"
	"testing"
)

func TestAwakeLidFollowsSharedAssertion(t *testing.T) {
	a := NewAwakeController("")
	a.Acquire = func(string, bool) func() { return func() {} }
	a.Mode = "on"
	if a.setLid(true) == nil {
		t.Fatal("unsupported machines cannot start a session")
	}
	a.runLid = func(context.Context, <-chan bool, func(bool)) error { panic("unexpected authorization") }
	a.Mode = "off"
	if a.setLid(true) == nil {
		t.Fatal("mode off cannot start a session")
	}
	a.Mode = "auto"
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	changes := make(chan bool, 1)
	a.lid = &lidSession{changes: changes, cancel: cancel}
	check := func(agents int, want bool) {
		t.Helper()
		a.Agents = agents
		a.Reconcile()
		if a.Status().Active != want || (!a.lid.closing && a.lid.target != want) {
			t.Fatal(a.Status())
		}
	}
	check(1, true)
	if !a.Status().LidPending || a.Status().LidActive || len(changes) != 1 || !<-changes {
		t.Fatal("must wait for confirmation")
	}
	check(2, true)
	a.Screen = true
	check(1, true)
	if len(changes) != 0 {
		t.Fatal("overlaps and screen changes must not restart the session")
	}
	check(0, false)
	check(1, true)
	check(0, false)
	if len(changes) != 1 || <-changes {
		t.Fatal("expected only the final idle state")
	}
	a.Mode = "on"
	check(0, true)
	a.Mode = "off"
	check(0, false)
	a.Stop()
	if ctx.Err() == nil || a.Status().LidEnabled {
		t.Fatal("session did not close")
	}
}
