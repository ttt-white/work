//go:build roadmap_native && !plugin_native

package backend

import (
	"path/filepath"
	"testing"

	"github.com/ebitengine/purego/objc"
	"github.com/egoist/mygo"
)

// Send the Dock's reopen callback to this process's AppKit delegate. No global
// mouse events, other applications, or user documents are involved.
func TestDockNativeReopen(t *testing.T) {
	s := &AppService{Projects: &ProjectStore{File: filepath.Join(t.TempDir(), "projects.json")}}
	if _, err := s.SetWindowCloseMode("background"); err != nil {
		t.Fatal(err)
	}
	w, eval := roadmapWindow(t)
	other, _ := roadmapWindow(t)
	mygo.RunOnMain(func() { s.setupWindowClose(); s.editorClose.watch(w) })
	w.Show()
	eval(`const draft=document.createElement('textarea');document.body.append(draft); draft.value='unsaved text'`)
	w.SetDocumentEdited(true)
	if !w.IsVisible() {
		t.Fatal("workbench was never shown")
	}
	w.Close()
	if w.IsDestroyed() || w.IsVisible() || !w.IsDocumentEdited() {
		t.Fatal("background close lost the workbench or its draft")
	}
	reopen := func(visible bool) {
		t.Helper()
		var handled bool
		mygo.RunOnMain(func() {
			app := objc.ID(objc.GetClass("NSApplication")).Send(objc.RegisterName("sharedApplication"))
			delegate := app.Send(objc.RegisterName("delegate"))
			handled = objc.Send[bool](delegate, objc.RegisterName("applicationShouldHandleReopen:hasVisibleWindows:"), app, visible)
		})
		if !handled {
			t.Fatal("AppKit delegate rejected reopen")
		}
	}
	other.Show()
	reopen(true)
	if w.IsVisible() || !other.IsVisible() {
		t.Fatal("reactivation exposed a hidden window while another was visible")
	}
	other.Hide()
	reopen(false)
	if !w.IsVisible() || w.IsDestroyed() || other.IsVisible() {
		t.Fatal("reopen did not restore the workbench exclusively")
	}
	if !w.IsDocumentEdited() || eval(`return document.querySelector('textarea')?.value`) != "unsaved text" {
		t.Fatal("draft not preserved across Dock activation")
	}
}
