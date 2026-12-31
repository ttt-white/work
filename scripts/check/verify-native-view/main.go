//go:build darwin && arm64

// Opt-in GPU integration check. Run with a local WORK_NATIVE_PROBE helper:
// go run ./scripts/check/verify-native-view [-manual] /path/to/helper
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"golang.org/x/sys/unix"

	"ttjl/work/internal/nativeview"
	_ "ttjl/work/internal/noninteractive"
)

func main() {
	manual := flag.Bool("manual", false, "inspect the view interactively until the window closes")
	flag.Parse()
	if flag.NArg() != 1 {
		fmt.Fprintln(os.Stderr, "usage: verify-native-view [-manual] /path/to/local/probe")
		os.Exit(2)
	}
	executable, err := filepath.Abs(flag.Arg(0))
	if err == nil {
		err = run(executable, *manual)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(executable string, manual bool) error {
	dir, err := os.MkdirTemp("", "work-native-view-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var done atomic.Bool
	result := make(chan error, 1)
	mygo.App.OnWindowAllClosed(func() {})
	mygo.App.OnBeforeQuit(func(e *mygo.QuitEvent) {
		if !done.Load() {
			e.PreventDefault()
			cancel()
		}
	})
	mygo.App.WhenReady(func() {
		go func() {
			result <- verify(ctx, executable, dir, manual)
			done.Store(true)
			mygo.App.Quit()
		}()
	})
	if err := mygo.App.Run(); err != nil {
		return err
	}
	select {
	case err := <-result:
		return err
	default:
		return errors.New("MyGo stopped before the native view check finished")
	}
}

func verify(parent context.Context, executable, dir string, manual bool) error {
	ctx, cancel := context.WithTimeout(parent, 45*time.Second)
	defer cancel()
	host, err := nativeview.NewViewHost()
	if err != nil {
		return fmt.Errorf("load Nativeview (run mygo native check first): %w", err)
	}
	w := mygo.NewWindow(mygo.WindowOptions{
		Title: "Work · Native View", Width: 800, Height: 520, UseContentSize: true, Hidden: true,
		Page: mygo.PageOptions{Untrusted: true, Session: mygo.NewEphemeralSession(), DevTools: mygo.DevToolsDisabled},
	})
	if w.IsDestroyed() {
		return errors.New("WebView unavailable")
	}
	defer w.Destroy()
	w.OnClosed(cancel)
	loaded := make(chan struct{})
	w.Page().OnDidFinishLoad(sync.OnceFunc(func() { close(loaded) }))
	w.Page().LoadHTML(
		"<!doctype html><meta charset=utf-8><title>Work · Native View</title><div id=host>Work · Native View</div>", "")
	select {
	case <-ctx.Done():
		return fmt.Errorf("WebView startup: %w", ctx.Err())
	case <-loaded:
	}
	w.Show()
	w.Focus()
	events := make(chan nativeview.Event, 16)
	initial := ui.Rect{X: 16, Y: 40, W: 768, H: 464}
	view, err := host.Open(w, initial, executable, dir, func(event nativeview.Event) {
		select {
		case events <- event:
		default:
			cancel() // Never block the AppKit thread on a test assertion.
		}
	})
	if err != nil {
		return fmt.Errorf("open native view: %w", err)
	}
	defer view.Close()
	await := func(kind string, pid int32, rect ui.Rect) (int32, error) {
		select {
		case <-ctx.Done():
			return 0, fmt.Errorf("waiting for %s: %w", kind, ctx.Err())
		case e := <-events:
			if e.Kind != kind || e.PID <= 1 || (pid != 0 && e.PID != pid) {
				return 0, fmt.Errorf("expected %s from helper, got %+v", kind, e)
			}
			if kind == "presented" {
				scale := float32(e.Width) / rect.W
				if (scale != 1 && scale != 2) || float32(e.Height) != rect.H*scale {
					return 0, fmt.Errorf("unexpected pixels %dx%d for %+v", e.Width, e.Height, rect)
				}
				fmt.Printf("Metal presented: pid=%d pixels=%dx%d scale=%.0f\n", e.PID, e.Width, e.Height, scale)
			}
			return e.PID, nil
		}
	}
	pid, err := await("presented", 0, initial)
	if err != nil {
		return err
	}
	started, err := childIdentity(pid)
	if err != nil {
		return err
	}
	view.Layout(w, initial, true, true)
	if manual {
		fmt.Println("Manual mode: close the window to finish")
		for {
			select {
			case <-parent.Done():
				return nil
			case e := <-events:
				switch e.Kind {
				case "closed", "ended":
					return nil
				case "crashed":
					return fmt.Errorf("helper crashed: %s", e.Message)
				}
			}
		}
	}
	// Do not write outside the scratch directory, even if a shell changes cwd.
	quoted := "'" + strings.ReplaceAll(dir, "'", "'\\''") + "'"
	view.InsertText("test . -ef " + quoted + " && printf 'work-p0-ok' > .work-native-proof; printf 'p0:%s\\n' terminal\r")
	tick := time.NewTicker(50 * time.Millisecond)
	defer tick.Stop()
	var shellOK, frameOK bool
	for !shellOK || !frameOK {
		select {
		case <-ctx.Done():
			return fmt.Errorf("PTY input proof: shell=%t frame=%t: %w", shellOK, frameOK, ctx.Err())
		case e := <-events:
			return fmt.Errorf("unexpected event before PTY proof: %+v", e)
		case <-tick.C:
		}
		shell, _ := os.ReadFile(filepath.Join(dir, ".work-native-proof"))
		frame, _ := os.ReadFile(filepath.Join(dir, ".work-frame-proof"))
		shellOK = string(shell) == "work-p0-ok"
		frameOK = string(frame) == "p0:terminal"
	}
	fmt.Println("AppKit text input reached the shell and the response reached the terminal viewport")
	resized := ui.Rect{X: 24, Y: 52, W: 640, H: 360}
	view.Layout(w, resized, true, true)
	if _, err := await("presented", pid, resized); err != nil {
		return fmt.Errorf("resize: %w", err)
	}
	view.Layout(w, resized, false, false)
	if err := checkPage(ctx, w); err != nil {
		return err
	}
	view.Layout(w, resized, true, true)
	if _, err := await("presented", pid, resized); err != nil {
		return fmt.Errorf("resume: %w", err)
	}
	if now, err := childIdentity(pid); err != nil || now != started {
		return fmt.Errorf("refusing to signal changed helper pid=%d", pid)
	}
	if err := unix.Kill(int(pid), unix.SIGKILL); err != nil {
		return err
	}
	if _, err := await("crashed", pid, ui.Rect{}); err != nil {
		return err
	}
	if err := checkPage(ctx, w); err != nil {
		return err
	}
	fmt.Println("Resize, hide/show and crash isolation passed; WebView still responsive")
	return nil
}

func childIdentity(pid int32) (int64, error) {
	info, err := unix.SysctlKinfoProc("kern.proc.pid", int(pid))
	if err != nil || info.Proc.P_pid != pid || int(info.Eproc.Ppid) != os.Getpid() || int(info.Eproc.Ucred.Uid) != os.Getuid() {
		return 0, fmt.Errorf("pid=%d is not the probe's child", pid)
	}
	return info.Proc.P_starttime.Nano(), nil
}

func checkPage(ctx context.Context, w *mygo.Window) error {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	ok, err := w.Page().EvalContext(ctx, "document.getElementById('host')?.textContent === 'Work · Native View'")
	if err != nil || ok != true {
		return fmt.Errorf("WebView did not respond as expected: %v (%v)", ok, err)
	}
	return nil
}
