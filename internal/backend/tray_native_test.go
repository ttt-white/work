//go:build roadmap_native && tray_native && !plugin_native && !windows && !mygo_noinspector

package backend

import (
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
	_ "github.com/egoist/mygo/plugins/automation"
)

// Use an explicit private socket in a disposable directory. On macOS run
// the shared tray path using an AppKit status item, not the Dock callback.
func TestTrayNativeRestore(t *testing.T) {
	path := os.Getenv("MYGO_AUTOMATION")
	if !filepath.IsAbs(path) {
		t.Skip("requires private MYGO_AUTOMATION socket")
	}
	s := &AppService{Projects: &ProjectStore{File: filepath.Join(t.TempDir(), "projects.json")}}
	host, worker := trayFixture(t)
	s.plugins, host.app = host, s
	host.trayDirty = make(chan struct{}, 1)
	host.wg.Go(host.watchTray)
	host.refreshTrayLocked()
	if _, err := s.SetWindowCloseMode("background"); err != nil {
		t.Fatal(err)
	}
	w, eval := roadmapWindow(t)
	platform := runtime.GOOS
	mygo.RunOnMain(func() { s.setupWindowCloseFor(platform); s.editorClose.watch(w) })
	tray := s.windowClose.tray
	if tray == nil {
		t.Fatal("could not install native status item")
	}
	destroyTray := func() {
		mygo.RunOnMain(func() {
			if s.windowClose.tray != nil {
				tray.Destroy()
				s.windowClose.tray = nil
			}
		})
	}
	t.Cleanup(destroyTray)
	conn, err := net.DialTimeout("unix", path, 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
	enc, dec := json.NewEncoder(conn), json.NewDecoder(conn)
	call := func(method string, params Frame) string {
		t.Helper()
		if err := enc.Encode(Frame{"id": 1, "method": method, "params": params}); err != nil {
			t.Fatal(err)
		}
		var reply struct{ Result, Error json.RawMessage }
		if err := dec.Decode(&reply); err != nil || len(reply.Error) > 0 {
			t.Fatal(err, string(reply.Error))
		}
		return string(reply.Result)
	}
	menu := call("trayMenu", Frame{"id": "work"})
	label := "打开 " + appName
	if !strings.Contains(menu, label) || !strings.Contains(menu, "退出 "+appName) {
		t.Fatal(menu)
	}
	if !strings.Contains(menu, "监听插件") || !strings.Contains(menu, "启动监听") {
		t.Fatal("plugin submenu missing", menu)
	}
	host.mu.Lock()
	_, err = worker.updateTrayLocked(json.RawMessage(`{"id":"start","title":"监听中","enabled":false,"checked":true}`))
	host.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	untilMenu := time.Now().Add(3 * time.Second)
	for {
		menu = call("trayMenu", Frame{"id": "work"})
		if strings.Contains(menu, "监听中") {
			break
		}
		if time.Now().After(untilMenu) {
			t.Fatal("native menu did not update", menu)
		}
		time.Sleep(20 * time.Millisecond)
	}
	var nativeMenu struct {
		Items []struct {
			Label   string
			Submenu []struct {
				Label            string
				Enabled, Checked bool
			}
		}
	}
	if err := json.Unmarshal([]byte(menu), &nativeMenu); err != nil {
		t.Fatal(err)
	}
	verified := false
	for _, group := range nativeMenu.Items {
		for _, entry := range group.Submenu {
			if entry.Label == "监听中" {
				verified = !entry.Enabled && entry.Checked
			}
		}
	}
	if !verified {
		t.Fatal("native menu lost disabled or checked state", menu)
	}
	w.Show()
	w.Focus()
	focusedTrayWindow := func(w *mygo.Window) bool {
		until := time.Now().Add(2 * time.Second)
		for !w.IsFocused() && time.Now().Before(until) {
			time.Sleep(50 * time.Millisecond)
		}
		return w.IsFocused()
	}
	initialFocus := focusedTrayWindow(w)
	eval(`const d=document.createElement('textarea');document.body.append(d);d.value='tray-draft'`)
	w.SetDocumentEdited(true)
	w.Close()
	if w.IsDestroyed() || w.IsVisible() {
		t.Fatal("background close")
	}
	// In a dedicated Linux desktop a panel driver can click the actual
	// StatusNotifierItem. Do not substitute the inspector if that fails.
	if runtime.GOOS == "linux" && os.Getenv("WORK_TRAY_PANEL_TEST") == "1" {
		if !initialFocus {
			t.Fatal("panel test needs a window manager that grants foreground focus")
		}
		t.Log("waiting for panel click:", label)
		until := time.Now().Add(15 * time.Second)
		for !w.IsVisible() && time.Now().Before(until) {
			time.Sleep(40 * time.Millisecond)
		}
		if !w.IsVisible() {
			t.Fatal("panel did not restore the hidden workbench")
		}
	} else {
		call("trayInvoke", Frame{"id": "work", "action": "menu", "path": []string{label}})
	}
	if !focusedTrayWindow(w) && initialFocus {
		t.Fatal("tray did not focus restored workbench")
	}
	if !w.IsFocused() {
		t.Log("no foreground focus before or after tray invocation in this desktop session")
	}
	if !w.IsVisible() || !w.IsDocumentEdited() || eval(`return document.querySelector('textarea')?.value`) != "tray-draft" {
		t.Fatal("restore lost draft")
	}
	// When quit is waiting on a draft, reopening a second workbench must
	// not leave it in front of the unanswered confirmation. Exercise both
	// orders, since the window registry is a map.
	other, otherEval := roadmapWindow(t)
	mygo.RunOnMain(func() { s.editorClose.watch(other) })
	otherEval(`const d=document.createElement('textarea');document.body.append(d);d.value='other-draft'`)
	other.SetDocumentEdited(true)
	for _, pending := range []*mygo.Window{w, other} {
		w.Hide()
		other.Hide()
		mygo.RunOnMain(func() { s.editorClose.ask(pending, true) })
		if initialFocus && !focusedTrayWindow(pending) {
			t.Fatal("confirmation did not take focus")
		}
		call("trayInvoke", Frame{"id": "work", "action": "menu", "path": []string{label}})
		if !w.IsVisible() || !other.IsVisible() {
			t.Fatal("workbench missing after reopening")
		}
		if initialFocus && !focusedTrayWindow(pending) {
			t.Fatal("another workbench covered the pending quit confirmation")
		}
		mygo.RunOnMain(func() { s.editorClose.pending = nil; s.editorClose.cancel() })
	}
	if otherEval(`return document.querySelector('textarea')?.value`) != "other-draft" {
		t.Fatal("second draft changed")
	}
	if initialFocus {
		t.Log("foreground focus and pending confirmation verified on both workbenches")
	}
	other.Destroy()
	destroyTray()
	w.Close()
	until := time.Now().Add(3 * time.Second)
	for platform != "darwin" && !w.IsMinimized() && time.Now().Before(until) {
		time.Sleep(50 * time.Millisecond)
	}
	if w.IsDestroyed() || platform == "darwin" && w.IsVisible() || platform != "darwin" && !w.IsMinimized() {
		t.Fatal("missing tray changed background close behavior")
	}
	w.Restore()
	if !w.IsDocumentEdited() || eval(`return document.querySelector('textarea')?.value`) != "tray-draft" {
		t.Fatal("fallback lost draft")
	}
}
