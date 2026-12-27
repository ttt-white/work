package backend_test

import (
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

func TestTerminalSplitInheritsOnlyItsOwnWorkspaceCwd(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" && runtime.GOOS != "windows" {
		t.Skip("requires local PTY")
	}
	if runtime.GOOS == "darwin" {
		if _, err := os.Stat("/usr/sbin/lsof"); err != nil {
			t.Skip("lsof is not installed")
		}
	}
	root := t.TempDir()
	nested := filepath.Join(root, "nested")
	if err := os.Mkdir(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	app := &backend.AppService{Terminals: backend.NewTerminalManager()}
	start := func(req backend.TerminalStartRequest) *backend.PTYSession {
		t.Helper()
		res, err := app.TerminalStart(t.Context(), req)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = app.TerminalClose(t.Context(), res.ID) })
		app.Terminals.Mu.Lock()
		session := app.Terminals.Sessions[res.ID]
		app.Terminals.Mu.Unlock()
		return session
	}
	leave := start(backend.TerminalStartRequest{WorkspacePath: t.TempDir()})
	if inherited := app.Terminals.InheritedCWD(t.Context(), leave.ID, root); inherited != root {
		t.Fatalf("foreign workspace inherited %q instead of %q", inherited, root)
	}
	command := "cd nested && echo CWD_READY && read line"
	if runtime.GOOS == "windows" {
		command = ""
	}
	origin := start(backend.TerminalStartRequest{WorkspacePath: root, Command: command})
	if runtime.GOOS == "windows" {
		if err := app.TerminalWrite(t.Context(), origin.ID, "cd nested\recho CWD_READY\r"); err != nil {
			t.Fatal(err)
		}
	}
	deadline := time.Now().Add(12 * time.Second)
	for {
		origin.Mu.Lock()
		ready := bytes.Contains(origin.ScrollbackLocked(), []byte("CWD_READY"))
		origin.Mu.Unlock()
		if ready && (runtime.GOOS != "windows" || samePathForTerminalTest(app.Terminals.InheritedCWD(t.Context(), origin.ID, root), nested)) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("source did not change directory")
		}
		time.Sleep(10 * time.Millisecond)
	}
	child := start(backend.TerminalStartRequest{WorkspacePath: root, InheritCwdFrom: origin.ID})
	if inherited := child.Cmd.Dir; !samePathForTerminalTest(inherited, nested) {
		t.Fatalf("did not inherit live shell CWD: %q", inherited)
	}
	origin.Mu.Lock()
	closed := origin.Closed
	origin.Mu.Unlock()
	if closed || origin.Cmd.Process.Pid == child.Cmd.Process.Pid {
		t.Fatal("split did not preserve the original shell alongside the new child")
	}
	if inherited := app.Terminals.InheritedCWD(t.Context(), "unknown-pty", root); inherited != root {
		t.Fatalf("unknown PTY inherited %q instead of %q", inherited, root)
	}
}

func samePathForTerminalTest(a, b string) bool {
	realA, errA := filepath.EvalSymlinks(a)
	realB, errB := filepath.EvalSymlinks(b)
	return errA == nil && errB == nil && realA == realB
}

func TestTerminalHasWork(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("requires a POSIX PTY and local process inspection")
	}
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("SHELL", "/bin/sh")
	app := &backend.AppService{Terminals: backend.NewTerminalManager()}
	start := func(command string) string {
		t.Helper()
		pty, err := app.TerminalStart(t.Context(), backend.TerminalStartRequest{WorkspacePath: dir, Command: command})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = app.TerminalClose(t.Context(), pty.ID) })
		return pty.ID
	}
	id := start("")
	write := func(s string) {
		t.Helper()
		if err := app.TerminalWrite(t.Context(), id, s); err != nil {
			t.Fatal(err)
		}
	}
	await := func(what string, check func() bool) {
		t.Helper()
		for until := time.Now().Add(5 * time.Second); time.Now().Before(until); time.Sleep(30 * time.Millisecond) {
			if check() {
				return
			}
		}
		app.Terminals.Mu.Lock()
		sess := app.Terminals.Sessions[id]
		app.Terminals.Mu.Unlock()
		if sess != nil {
			sess.Mu.Lock()
			t.Logf("terminal: %q", sess.ScrollbackLocked())
			sess.Mu.Unlock()
		}
		t.Fatalf("timed out waiting for %s", what)
	}
	busy := func() bool { return app.TerminalHasWork(t.Context(), []string{"stale", id}) }
	idle := func() bool { return !busy() }
	write("echo ready > ready\r")
	await("shell startup", func() bool { _, err := os.Stat(filepath.Join(dir, "ready")); return err == nil })
	await("idle shell", idle)
	write("sleep 15\r")
	await("foreground command", busy)
	write("\x03")
	await("interrupted foreground command", idle)
	write("sleep 15 & echo $! > job\r")
	await("background job", func() bool { _, err := os.Stat(filepath.Join(dir, "job")); return err == nil && busy() })
	write("kill $! ; wait\r")
	await("finished background job", idle)
	custom := start("read line")
	if !app.TerminalHasWork(t.Context(), []string{id, custom}) || busy() {
		t.Fatal("a running custom command should protect only the selected terminal")
	}
	app.Terminals.Mu.Lock()
	app.Terminals.Sessions[custom].WindowID++
	app.Terminals.Mu.Unlock()
	foreign := app.TerminalHasWork(t.Context(), []string{custom})
	app.Terminals.Mu.Lock()
	app.Terminals.Sessions[custom].WindowID--
	app.Terminals.Mu.Unlock()
	if foreign {
		t.Fatal("foreign window affected the close decision")
	}
	if err := app.TerminalClose(t.Context(), custom); err != nil {
		t.Fatal(err)
	}
	if app.TerminalHasWork(t.Context(), []string{custom}) {
		t.Fatal("closed terminal still reported work")
	}
}

func TestTerminalExplorerInitialDirectory(t *testing.T) {
	app, root := repository(t)
	file := explorerFixture(t, root, "src/含 空格/foo.ts", "ok")
	explorerFixture(t, root, "foo.ts", "root")
	invalid := []string{"../outside", ".git", "src/../src", "foo.ts"}
	if err := os.Symlink(filepath.Dir(file), filepath.Join(root, "alias")); err == nil {
		invalid = append(invalid, "alias")
	} else if runtime.GOOS != "windows" {
		t.Fatal(err)
	}
	start := func(dir string) (backend.TerminalStartResult, error) {
		return app.TerminalStart(t.Context(), backend.TerminalStartRequest{WorkspacePath: root, InitialDirectory: dir})
	}
	for _, name := range invalid {
		if p, err := start(name); err == nil {
			_ = app.TerminalClose(t.Context(), p.ID)
			t.Fatal(name)
		}
	}
	p, err := start("src/含 空格")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.TerminalClose(t.Context(), p.ID) })
	app.Terminals.Mu.Lock()
	session := app.Terminals.Sessions[p.ID]
	app.Terminals.Mu.Unlock()
	if session == nil || session.Workspace != root || !samePathForTerminalTest(session.Cmd.Dir, filepath.Dir(file)) {
		t.Fatal("wrong terminal location")
	}
	if runtime.GOOS == "darwin" || runtime.GOOS == "linux" || runtime.GOOS == "windows" {
		results, err := app.ResolveTerminalFiles(t.Context(), fileScope(root), p.ID, []backend.TerminalFileCandidate{{Path: "foo.ts"}, {Path: "foo.ts", RepoRoot: true}})
		if err != nil || len(results) != 2 || results[0].Target.Path != "src/含 空格/foo.ts" || results[1].Target.Path != "foo.ts" {
			t.Fatal(results, err)
		}
	}
}
