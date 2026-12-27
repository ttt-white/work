package backend

import (
	"context"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

// The same fixture runs inside a managed job and as an unrelated process in
// the same directory. Neither service accepts connections or needs a fixed port.
func TestWindowsListenerChild(t *testing.T) {
	target := os.Getenv("WORK_TEST_WINDOWS_LISTENER")
	if target == "" {
		return
	}
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	if err = os.WriteFile(target, []byte(fmt.Sprint(ln.Addr().(*net.TCPAddr).Port)), 0600); err != nil {
		t.Fatal(err)
	}
	time.Sleep(time.Minute)
}

func waitWindowsPort(t *testing.T, s *AppService, ctx context.Context, file string) WorkspacePort {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		data, _ := os.ReadFile(file)
		port, err := strconv.Atoi(string(data))
		if err == nil {
			rows, e := s.freshPorts(ctx)
			if e != nil {
				t.Fatal(e)
			}
			for _, row := range rows {
				if row.Port == port {
					return row
				}
			}
		}
		time.Sleep(40 * time.Millisecond)
	}
	t.Fatalf("listener not found: %s", file)
	return WorkspacePort{}
}

func TestWindowsPortOwnership(t *testing.T) {
	root := filepath.Join(t.TempDir(), "工作 空间 'a'")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{Projects: &ProjectStore{Paths: []string{root}}, Terminals: NewTerminalManager()}
	// Supply distinct window IDs without starting a desktop event loop.
	ctx := context.WithValue(t.Context(), remoteWindowKey{}, -2)
	external := filepath.Join(root, "external.port")
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestWindowsListenerChild$")
	cmd.Dir = root
	cmd.Env = append(os.Environ(), "WORK_TEST_WINDOWS_LISTENER="+external)
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	other := waitWindowsPort(t, svc, ctx, external)
	if other.CanStop || other.Workspace != "" || other.PID != cmd.Process.Pid {
		t.Fatalf("external process is managed: %+v", other)
	}
	forged := other
	forged.CanStop, forged.Workspace = true, root
	if err = svc.StopWorkspacePort(ctx, forged); err == nil {
		t.Fatal("accepted forged external service")
	}

	local := filepath.Join(root, "managed.port")
	t.Setenv("WORK_TEST_WINDOWS_LISTENER", local)
	args := "& " + ShellSingleQuote(exe) + " '-test.run=^TestWindowsListenerChild$'"
	session, err := svc.TerminalStart(ctx, TerminalStartRequest{WorkspacePath: root, Command: args})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.TerminalClose(ctx, session.ID)
	owned := waitWindowsPort(t, svc, ctx, local)
	if !owned.CanStop || owned.Workspace != root || owned.Identity == "" {
		t.Fatalf("missing terminal owner: %+v", owned)
	}
	remote := context.WithValue(ctx, remoteOwnerKey{}, &remoteWorkspace{})
	if got := windowsPortForWindow(t, svc, remote, owned); got.CanStop || svc.StopWorkspacePort(remote, owned) == nil {
		t.Fatal("remote port inventory granted a local stop action")
	}
	svc.Projects.Paths = []string{filepath.Dir(root)}
	if got := windowsPortForWindow(t, svc, ctx, owned); got.CanStop || got.Workspace != "" {
		t.Fatalf("removed workspace was attributed to its parent: %+v", got)
	}
	svc.Projects.Paths = []string{root}
	t.Setenv("MYGO_DEV_URL", "http://localhost:"+strconv.Itoa(owned.Port))
	if svc.StopWorkspacePort(ctx, owned) == nil {
		t.Fatal("allowed stopping the development server")
	}
	t.Setenv("MYGO_DEV_URL", "")
	otherWindow := context.WithValue(ctx, remoteWindowKey{}, -42)
	if svc.StopWorkspacePort(otherWindow, owned) == nil || svc.StopWorkspacePort(t.Context(), owned) == nil {
		t.Fatal("accepted foreign or missing window")
	}
	// Two windows can launch the same executable in the very same checkout.
	// Only the launch job, never the executable or location, distinguishes them.
	second := filepath.Join(root, "second.port")
	t.Setenv("WORK_TEST_WINDOWS_LISTENER", second)
	peer, err := svc.TerminalStart(otherWindow, TerminalStartRequest{WorkspacePath: root, Command: args})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.TerminalClose(otherWindow, peer.ID)
	peerPort := waitWindowsPort(t, svc, otherWindow, second)
	if !peerPort.CanStop || peerPort.Workspace != root || peerPort.PID == owned.PID || svc.StopWorkspacePort(ctx, peerPort) == nil {
		t.Fatalf("second window did not keep its own listener: %+v", peerPort)
	}
	if !svc.TerminalHasWork(ctx, []string{session.ID}) || svc.TerminalHasWork(ctx, []string{peer.ID}) {
		t.Fatal("terminal activity crossed window boundaries")
	}
	// Adopting a terminal transfers its UI, not permission to stop a service.
	setWindow := func(window int) {
		mgr := svc.Terminals
		mgr.Mu.Lock()
		defer mgr.Mu.Unlock()
		if p := mgr.Sessions[session.ID]; p != nil {
			p.WindowID = window
		}
	}
	func() {
		setWindow(workspaceWindowID(otherWindow))
		defer setWindow(workspaceWindowID(ctx))
		if got := windowsPortForWindow(t, svc, otherWindow, owned); got.CanStop || got.Workspace != "" || svc.StopWorkspacePort(otherWindow, owned) == nil {
			t.Fatalf("adoption changed the launch owner: %+v", got)
		}
	}()
	stale := owned
	stale.Identity += "1"
	if svc.StopWorkspacePort(ctx, stale) == nil {
		t.Fatal("accepted stale PID")
	}
	if err = svc.StopWorkspacePort(ctx, owned); err != nil {
		t.Fatal(err)
	}
	if _, err = CurrentPort(svc, ctx, owned); err == nil {
		t.Fatal("closed listener is still available")
	}
	if _, err = CurrentPort(svc, ctx, other); err != nil {
		t.Fatal("external listener was changed", err)
	}
	if _, err = CurrentPort(svc, otherWindow, peerPort); err != nil {
		t.Fatal("the other window's listener was changed", err)
	}
}

func TestWindowsProcessSampling(t *testing.T) {
	svc := &AppService{}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	// Exercise a live CPU time delta, including hosts with coarse timer ticks.
	done := make(chan struct{})
	go func() {
		defer close(done)
		for ctx.Err() == nil {
			runtime.Gosched()
		}
	}()
	defer func() { cancel(); <-done }()
	for {
		table, err := svc.desktopProcesses(ctx)
		if err != nil {
			t.Fatal(err)
		}
		usage := table[os.Getpid()].Usage
		if usage.CPU > 0 && usage.Memory > 0 {
			break
		}
	}
	cancel()
	if _, err := svc.desktopProcesses(ctx); err != context.Canceled {
		t.Fatalf("sample ignored cancellation: %v", err)
	}
}

func TestWindowsWorkerCancellation(t *testing.T) {
	root := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(root, "child.port")
	t.Setenv("WORK_TEST_WINDOWS_LISTENER", file)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	cmd := agentCommand(ctx, "cmd.exe", root, "/d", "/s", "/c", `"`+exe+`" -test.run=TestWindowsListenerChild`)
	if err = startWorkerCommand(cmd); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	service := &AppService{}
	child := waitWindowsPort(t, service, ctx, file)
	h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(child.PID))
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(h)
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("task did not exit")
	}
	if state, err := windows.WaitForSingleObject(h, 5000); err != nil || state != windows.WAIT_OBJECT_0 {
		t.Fatalf("child survived cancellation: %d %v", state, err)
	}
}

func TestWindowsLockedFileSave(t *testing.T) {
	root := t.TempDir()
	name := "中文 文档.txt"
	path := filepath.Join(root, name)
	if err := os.WriteFile(path, []byte("before"), 0600); err != nil {
		t.Fatal(err)
	}
	svc := &AppService{Projects: &ProjectStore{Paths: []string{root}, Current: root}}
	ctx := t.Context()
	file, err := windowsFileName(path)
	if err != nil {
		t.Fatal(err)
	}
	locked, err := windows.CreateFile(file, windows.GENERIC_READ, 0, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, saveErr := svc.SaveWorkspaceText(ctx, root, name, "before", "unexpected")
	windows.CloseHandle(locked)
	if data, err := os.ReadFile(path); saveErr == nil || err != nil || string(data) != "before" {
		t.Fatalf("exclusive handle did not protect the original: %q %v %v", data, saveErr, err)
	}
	version, err := svc.SaveWorkspaceText(ctx, root, name, "before", "保存后")
	if err != nil || version == "" {
		t.Fatalf("save after release failed: %q %v", version, err)
	}
	doc, err := svc.ReadEditorDocument(ctx, root, name, "")
	if err != nil || doc.Version != version || doc.Content != "保存后" {
		t.Fatalf("saved version did not match disk: %+v %v", doc, err)
	}
}

func TestWindowsJobWorkspaceIdentity(t *testing.T) {
	root := filepath.Join(t.TempDir(), "工作区")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	job, err := newProcessJob(root)
	if err != nil {
		t.Fatal(err)
	}
	defer job.close()
	if !job.ownsWorkspace(root) || job.ownsWorkspace(filepath.Dir(root)) || job.ownsWorkspace("") {
		t.Fatal("invalid workspace association")
	}
	if err := os.Rename(root, root+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	if job.ownsWorkspace(root) || (&processJob{}).ownsWorkspace(root) {
		t.Fatal("the new directory inherited the previous job")
	}
}

func TestWindowsWorkspacePaths(t *testing.T) {
	for _, bad := range []string{"con.txt", "nested/AUX", "x:stream", "file.", "file ", "control\t.txt", "sub/a\x1fb", "C:/absolute", ".git/config", "a/../b", "a/COM1.txt"} {
		if _, err := validateRelativeGitPath(bad); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
	for _, good := range []string{"中文 工作区/test.ts", "a/100%.txt", "a/file's name"} {
		if _, err := validateRelativeGitPath(good); err != nil {
			t.Errorf("rejected %s: %v", good, err)
		}
	}
	for input, want := range map[string]string{`C:\目录\f`: `\\?\C:\目录\f`, `\\server\share\f`: `\\?\UNC\server\share\f`} {
		path, err := windowsFileName(input)
		if err != nil || windows.UTF16PtrToString(path) != want {
			t.Errorf("path %s: %v", input, err)
		}
	}
	if !strings.Contains(ShellSingleQuote("a'b"), "''") {
		t.Fatal("PowerShell quoting")
	}
}

func TestWindowsTurnOwnership(t *testing.T) {
	root := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{Projects: &ProjectStore{Paths: []string{root}}}
	ctx, cancel := context.WithTimeout(context.WithValue(t.Context(), remoteWindowKey{}, -2), 25*time.Second)
	defer cancel()
	ctx, finish := TrackTurn(svc, ctx, TurnRequest{Path: root, Agent: "test"}, cancel)
	defer finish()
	turn := ctx.Value(TurnProcessKey{}).(*ActiveTurn)
	file := filepath.Join(root, "agent.port")
	t.Setenv("WORK_TEST_WINDOWS_LISTENER", file)
	cmd := agentCommand(ctx, "cmd.exe", root, "/d", "/s", "/c", "\""+exe+"\" -test.run=TestWindowsListenerChild")
	if err := startAgentProcess(cmd, turn); err != nil {
		t.Fatal(err)
	}
	turn.pid.Store(int64(cmd.Process.Pid))
	defer func() { cancel(); _ = cmd.Wait() }()
	row := waitWindowsPort(t, svc, ctx, file)
	if !row.CanStop || row.PID == cmd.Process.Pid || row.Workspace != root {
		t.Fatalf("agent child did not retain its owner: %+v", row)
	}
	if got := windowsPortForWindow(t, svc, ctx, row); got != row {
		t.Fatalf("cached local owner mismatch: %+v", got)
	}
	other := context.WithValue(ctx, remoteWindowKey{}, -7)
	if got := windowsPortForWindow(t, svc, other, row); got.CanStop || got.Workspace != "" {
		t.Fatalf("cached owner leaked across windows: %+v", got)
	}
	if err = svc.StopWorkspacePort(other, row); err == nil {
		t.Fatal("accepted a service from another window")
	}
	snapshot, err := svc.DesktopResources(ctx, true)
	if err != nil || len(snapshot.Sessions) != 1 || snapshot.Sessions[0].Metrics == nil || snapshot.Sessions[0].Metrics.Memory <= 0 {
		t.Fatalf("missing agent resources: %+v %v", snapshot, err)
	}
	for _, proc := range snapshot.App {
		if proc.PID == row.PID || proc.PID == cmd.Process.Pid {
			t.Fatal("agent or its child was also counted in the app")
		}
	}
	if err = svc.StopWorkspacePort(ctx, row); err != nil {
		t.Fatal(err)
	}
}

func windowsPortForWindow(t *testing.T, s *AppService, ctx context.Context, target WorkspacePort) WorkspacePort {
	t.Helper()
	rows, err := s.WorkspacePorts(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if row.PID == target.PID && row.Port == target.Port && row.Identity == target.Identity {
			return row
		}
	}
	t.Fatal("listener dropped from the same-user inventory")
	return WorkspacePort{}
}

func TestWindowsShellArguments(t *testing.T) {
	dir := t.TempDir()
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	file := "a & file.txt"
	if err := os.WriteFile(filepath.Join(dir, file), []byte("quoted path"), 0600); err != nil {
		t.Fatal(err)
	}
	check := automationCommand(ctx, dir, "type \""+file+"\"", 10)
	if check.ExitCode != 0 || check.Stdout != "quoted path" {
		t.Fatalf("cmd /s /c quoting failed: %+v", check)
	}
	for _, shell := range []string{"powershell.exe", "pwsh.exe"} {
		path, err := exec.LookPath(shell)
		if err != nil {
			if shell == "pwsh.exe" {
				continue // PowerShell 7 is optional.
			}
			t.Fatal(err)
		}
		value := "中文 a'b $HOME & \"literal\""
		body := "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; [Console]::Write(" + ShellSingleQuote(value) + ")"
		cmd := agentCommand(ctx, path, dir, interactiveShellArgs(path, body)...)
		var out strings.Builder
		cmd.Stdout = &out
		if err := runWorkerCommand(cmd); err != nil || !strings.HasSuffix(out.String(), value) {
			t.Fatalf("%s lost literal characters: %q (%v)", shell, out.String(), err)
		}
	}
}
