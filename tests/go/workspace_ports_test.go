//go:build darwin || linux

package backend_test

import (
	"context"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

func TestWorkspaceListenerLifecycle(t *testing.T) {
	// Only a disposable process spawned by this test may ever receive a signal.
	if os.Getenv("WORK_PORT_CHILD") == "true" {
		term := make(chan os.Signal, 1)
		signal.Notify(term, syscall.SIGTERM)
		defer signal.Stop(term)
		l, err := net.Listen("tcp4", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer l.Close()
		if err := os.WriteFile("address", []byte(l.Addr().String()), 0600); err != nil {
			t.Fatal(err)
		}
		select {
		case <-term:
		case <-time.After(time.Minute):
			t.Fatal("no signal")
		}
		return
	}
	root := t.TempDir()
	child := filepath.Join(root, "nested", "source")
	if err := os.MkdirAll(child, 0700); err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), exe, "-test.run=^TestWorkspaceListenerLifecycle$")
	cmd.Dir = child
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.Env = append(os.Environ(), "WORK_PORT_CHILD=true")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait(); close(done) }()
	defer func() { _ = cmd.Process.Kill(); <-done }()
	var raw []byte
	for i := 0; i < 150 && len(raw) == 0; i++ {
		time.Sleep(20 * time.Millisecond)
		raw, _ = os.ReadFile(filepath.Join(child, "address"))
	}
	_, text, err := net.SplitHostPort(string(raw))
	if err != nil {
		t.Fatal(err)
	}
	num, _ := strconv.Atoi(text)
	p := &backend.ProjectStore{}
	svc := &backend.AppService{Projects: p}
	fetch := func() backend.WorkspacePort {
		t.Helper()
		rows, err := svc.WorkspacePorts(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range rows {
			if row.PID == cmd.Process.Pid && row.Port == num {
				return row
			}
		}
		t.Fatalf("missing test listener for PID %d", cmd.Process.Pid)
		return backend.WorkspacePort{}
	}
	ext := fetch()
	if ext.Workspace != "" || ext.CanStop || ext.Address != "localhost:"+text || svc.StopWorkspacePort(t.Context(), ext) == nil {
		t.Fatal("external listener must be read-only")
	}
	ext.CanStop = true
	ext.Workspace = root
	if svc.StopWorkspacePort(t.Context(), ext) == nil {
		t.Fatal("accepted fabricated workspace")
	}
	p.Paths = []string{root, filepath.Join(root, "nested")}
	row := fetch()
	if row.Workspace != p.Paths[1] || !row.CanStop || row.Identity == "" || row.Process == "" {
		t.Fatalf("wrong nested owner: %+v", row)
	}
	t.Setenv("MYGO_DEV_URL", "http://127.0.0.1:"+text)
	if fetch().CanStop || svc.StopWorkspacePort(t.Context(), row) == nil {
		t.Fatal("dev server must remain read-only")
	}
	t.Setenv("MYGO_DEV_URL", "")
	svc.Terminals = backend.NewTerminalManager()
	svc.Terminals.Sessions["other"] = &backend.PTYSession{Cmd: cmd, Workspace: child, WindowID: 98}
	if fetch().CanStop || svc.StopWorkspacePort(t.Context(), row) == nil {
		t.Fatal("possible to stop a terminal service from another window")
	}
	delete(svc.Terminals.Sessions, "other")
	stale := row
	stale.Identity += "0"
	if svc.StopWorkspacePort(t.Context(), stale) == nil {
		t.Fatal("accepted changed identity")
	}
	stale = row
	stale.Address = "other.invalid"
	if _, err := backend.CurrentPort(svc, t.Context(), stale); err == nil {
		t.Fatal("accepted forged URL")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if svc.StopWorkspacePort(ctx, row) == nil {
		t.Fatal("cancelled action proceeded")
	}
	if err := svc.StopWorkspacePort(t.Context(), row); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("test server did not stop")
	}
	if _, err := backend.CurrentPort(svc, t.Context(), row); err == nil {
		t.Fatal("listener still active")
	}
}
