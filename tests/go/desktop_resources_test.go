package backend_test

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

func TestResourceAttribution(t *testing.T) {
	r := backend.ResourceSnapshot{Sessions: []backend.ResourceSession{{PID: 12}, {PID: 16}, {PID: 0}}}
	procs := map[int]backend.ObservedProcess{}
	for id, parent := range map[int]int{10: 1, 11: 10, 12: 10, 13: 12, 14: 13, 15: 1, 16: 12, 17: 16, 18: 1} {
		procs[id] = backend.ObservedProcess{Parent: parent, Usage: backend.ResourceMetrics{CPU: 1, Memory: 100}}
	}
	r.Attribute(procs, 10)
	if len(r.App) != 2 || r.Sessions[0].Metrics.Memory != 300 || r.Sessions[1].Metrics.CPU != 2 || r.Sessions[2].Metrics != nil {
		t.Fatalf("double-counted or missing: %+v", r)
	}
}
func TestResourceLifecycle(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" && runtime.GOOS != "windows" {
		t.Skip()
	}
	t.Setenv("SHELL", "/bin/sh")
	dir := t.TempDir()
	svc := &backend.AppService{Terminals: backend.NewTerminalManager()}
	ctx := t.Context()
	snap, err := svc.DesktopResources(ctx, true)
	if err != nil || len(snap.App) == 0 || snap.Capacity <= 0 || snap.Warning != "" {
		t.Fatalf("invalid app snapshot: %v %+v", err, snap)
	}
	command := "echo ready;read line"
	if runtime.GOOS == "windows" {
		command = "Write-Output ready; Read-Host"
	}
	cmd, err := svc.TerminalStart(ctx, backend.TerminalStartRequest{WorkspacePath: dir, Command: command})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.TerminalClose(ctx, cmd.ID)
	snap, err = svc.DesktopResources(ctx, true)
	if err != nil || len(snap.Sessions) != 1 {
		t.Fatal(err)
	}
	row := snap.Sessions[0]
	cwd, _ := filepath.EvalSymlinks(dir)
	if row.Work != "running" || row.Directory != cwd || row.Metrics == nil || row.PID == os.Getpid() || row.Metrics.Memory == 0 {
		t.Fatalf("bad PTY sample: %+v", row)
	}
	valid := backend.ResourceTarget{ID: row.ID, StartedAt: row.StartedAt}
	invalid := valid
	invalid.StartedAt--
	if svc.EndResourceSessions(ctx, []backend.ResourceTarget{invalid}) == nil || svc.EndResourceSessions(ctx, []backend.ResourceTarget{valid, {ID: "gone"}}) == nil {
		t.Fatal("accepted invalid selection")
	}
	only := valid
	only.OrphanOnly = true
	if svc.EndResourceSessions(ctx, []backend.ResourceTarget{only}) == nil {
		t.Fatal("new session classified as orphan")
	}
	w := &backend.PTYSession{ID: "other", WindowID: 99, StartedAt: 1, Done: make(chan struct{})}
	m := svc.Terminals
	m.Mu.Lock()
	m.Sessions[w.ID] = w
	m.Mu.Unlock()
	if svc.TerminalClose(ctx, w.ID) == nil || svc.EndResourceSessions(ctx, []backend.ResourceTarget{{ID: w.ID, StartedAt: 1}}) == nil {
		t.Fatal("accepted foreign session")
	}
	backend.ShutdownWindowSessions(svc, 99)
	ctx2, cancel := context.WithCancel(ctx)
	defer cancel()
	running, finish := backend.TrackTurn(svc, ctx2, backend.TurnRequest{Agent: "pi", Path: dir, TabID: "tab"}, cancel)
	defer finish()
	turn := running.Value(backend.TurnProcessKey{}).(*backend.ActiveTurn)
	snap, err = svc.DesktopResources(ctx, false)
	if err != nil || len(snap.Sessions) != 2 || len(snap.App) != 0 {
		t.Fatal("invalid inventory")
	}
	if err := svc.EndResourceSessions(ctx, []backend.ResourceTarget{valid, {ID: turn.ID, StartedAt: turn.Since}}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-running.Done():
		if !turn.Interrupted.Load() {
			t.Fatal("cancellation must not become a failed reply")
		}
	case <-time.After(time.Second):
		t.Fatal("did not cancel")
	}
	if svc.TerminalWrite(ctx, cmd.ID, "hello") == nil {
		t.Fatal("ended terminal remained writable")
	}
}
