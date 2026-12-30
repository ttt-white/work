//go:build window_close_native && !plugin_native && !roadmap_native

// Run with: go test -tags window_close_native ./internal/backend -run TestWindowCloseNative
package backend

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/apptest"
)

func TestMain(m *testing.M) { os.Exit(apptest.Run(m)) }

func closeTestApp(t *testing.T) (*AppService, *mygo.Window) {
	t.Helper()
	apptest.Reset()
	s := &AppService{Projects: &ProjectStore{File: filepath.Join(t.TempDir(), "projects.json")}}
	w := mygo.NewWindow(mygo.WindowOptions{Title: "Close test"})
	mygo.RunOnMain(func() { s.setupWindowClose(); s.editorClose.watch(w) })
	t.Cleanup(w.Destroy)
	return s, w
}

func waitWindowClose(t *testing.T, done func() bool) {
	t.Helper()
	until := time.Now().Add(5 * time.Second)
	for time.Now().Before(until) {
		var ready bool
		mygo.RunOnMain(func() { ready = done() })
		if ready {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("window close did not settle")
}

func TestWindowCloseNativeBackgroundKeepsDraftsAndTasks(t *testing.T) {
	s, w := closeTestApp(t)
	if _, err := s.SetWindowCloseMode("background"); err != nil {
		t.Fatal(err)
	}
	w.SetDocumentEdited(true)
	s.activity.turns = map[string]*ActiveTurn{"task": {windowID: w.ID()}}
	w.Close()
	if w.IsDestroyed() || !w.IsDocumentEdited() || w.IsVisible() {
		t.Fatal("background close lost the window or its draft")
	}
	if !s.hasRunningWork() || len(apptest.Dialogs()) != 0 {
		t.Fatal("background close interrupted work or asked to quit")
	}
	mygo.RunOnMain(s.showBackgroundWindows)
	if !w.IsVisible() || w.IsDestroyed() {
		t.Fatal("could not reopen the background window")
	}
}

func TestWindowCloseNativeQuitCancelThenConfirm(t *testing.T) {
	s, w := closeTestApp(t)
	s.activity.turns = map[string]*ActiveTurn{"task": {windowID: w.ID()}}
	// Observe permission to quit while retaining the fake event loop for later tests.
	allowed := 0
	off := mygo.App.OnBeforeQuit(s.editorClose.beforeQuit)
	t.Cleanup(off)
	stop := mygo.App.OnBeforeQuit(func(e *mygo.QuitEvent) {
		if !e.DefaultPrevented() {
			allowed++
		}
		e.PreventDefault()
	})
	t.Cleanup(stop)
	apptest.AnswerMessage(mygo.MessageResult{Button: 0})
	w.Close()
	waitWindowClose(t, func() bool { return len(apptest.Dialogs()) == 1 && !s.editorClose.checkingQuit })
	if w.IsDestroyed() || !s.hasRunningWork() {
		t.Fatal("canceling quit stopped work")
	}
	mygo.RunOnMain(func() {
		if allowed != 0 {
			t.Error("cancel allowed quit")
		}
	})
	prompt := apptest.Dialogs()[0].Message
	if prompt.DefaultButton != 0 || prompt.CancelButton != 0 || len(prompt.Buttons) != 2 {
		t.Fatalf("unsafe confirmation defaults: %+v", prompt)
	}
	apptest.AnswerMessage(mygo.MessageResult{Button: 1})
	w.Close()
	waitWindowClose(t, func() bool { return allowed == 1 })
	if len(apptest.Dialogs()) != 2 {
		t.Fatal("retry did not ask for confirmation again")
	}
}

func TestWindowCloseNativeIdleQuitsWithoutPrompt(t *testing.T) {
	s, w := closeTestApp(t)
	allowed := 0
	off := mygo.App.OnBeforeQuit(s.editorClose.beforeQuit)
	t.Cleanup(off)
	stop := mygo.App.OnBeforeQuit(func(e *mygo.QuitEvent) {
		if !e.DefaultPrevented() {
			allowed++
		}
		e.PreventDefault()
	})
	t.Cleanup(stop)
	w.Close()
	waitWindowClose(t, func() bool { return allowed == 1 })
	if len(apptest.Dialogs()) != 0 {
		t.Fatal("idle quit showed a task warning")
	}
}

func TestWindowCloseNativeSessionEndingSkipsPrompts(t *testing.T) {
	s, _ := closeTestApp(t)
	s.activity.turns = map[string]*ActiveTurn{"task": {}}
	event := &mygo.QuitEvent{SessionEnding: true}
	mygo.RunOnMain(func() { s.editorClose.beforeQuit(event) })
	if event.DefaultPrevented() || len(apptest.Dialogs()) > 0 {
		t.Fatal("session ending tried to ask for confirmation")
	}
}

func TestWindowCloseNativeRepeatedQuitChecksOnce(t *testing.T) {
	s, w := closeTestApp(t)
	checks := 0
	release := make(chan bool, 1)
	mygo.RunOnMain(func() {
		s.editorClose.confirmQuit = func() bool {
			mygo.RunOnMain(func() { checks++ })
			return <-release
		}
	})
	off := mygo.App.OnBeforeQuit(s.editorClose.beforeQuit)
	t.Cleanup(off)
	w.Close()
	waitWindowClose(t, func() bool { return checks == 1 })
	w.Close()
	mygo.App.Quit()
	mygo.RunOnMain(func() {
		if checks != 1 {
			t.Error("repeated quit started overlapping checks")
		}
	})
	release <- false
	waitWindowClose(t, func() bool { return !s.editorClose.checkingQuit })
	if w.IsDestroyed() {
		t.Fatal("canceling the shared check closed the window")
	}
}

func TestWindowCloseNativeReopenOnlyRestoresWorkbenches(t *testing.T) {
	s, w := closeTestApp(t)
	other := mygo.NewWindow(mygo.WindowOptions{Title: "Unrelated hidden view", Hidden: true})
	t.Cleanup(other.Destroy)
	w.Hide()
	mygo.RunOnMain(s.showBackgroundWindows)
	if !w.IsVisible() || other.IsVisible() {
		t.Fatal("reopen showed unrelated windows")
	}
}
