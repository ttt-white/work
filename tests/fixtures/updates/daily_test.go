//go:build updater_clock_test

// Loaded as an additional test (go test -overlay) in the pinned MyGo
// updater package. No installed dependency or production source is replaced.
package updater

import (
	"testing"
	"testing/synctest"
	"time"
)

func TestWorkDailyUpdateSchedule(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		// The upstream harness supplies an isolated state directory and a successful
		// empty feed. Keep the real scheduler, time.Now and time.AfterFunc.
		h := newHarness(t, Options{Language: "zh-Hans"})
		h.u.running = true
		h.u.schedule()
		advance := func(delta time.Duration, want int32) {
			t.Helper()
			time.Sleep(delta)
			synctest.Wait()
			if got := h.checks.Load(); got != want {
				t.Fatalf("%s: %d checks, want %d", time.Now(), got, want)
			}
		}
		advance(9*time.Second, 0)
		advance(time.Second, 1)
		first := h.u.state.LastCheck
		advance(24*time.Hour-time.Millisecond, 1)
		advance(time.Millisecond, 2)
		if elapsed := h.u.state.LastCheck.Sub(first); elapsed != 24*time.Hour {
			t.Fatal("daily interval", elapsed)
		}
		advance(24*time.Hour, 3)
		h.u.update(func(s *state) { v := false; s.AutomaticChecks = &v })
		h.u.schedule()
		advance(48*time.Hour, 3)
		t.Log("first check at 10s, subsequent checks at 24h and 48h, none for 48h after disabling")
	})
}
