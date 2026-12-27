package backend_test

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/apptest"

	"ttjl/work/internal/backend"
)

func TestMain(m *testing.M) {
	os.Exit(apptest.Run(m))
}

func TestOpenWindowKeepsProjectSelectionSeparate(t *testing.T) {
	apptest.Reset()
	app, first := repository(t)
	_, second := repository(t)
	third := t.TempDir()
	app.Projects.Paths = []string{first, second, third}
	app.Projects.File = filepath.Join(t.TempDir(), "projects.json")
	if err := app.Projects.SaveSelection(app.Projects.Paths, first); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	for _, query := range []string{"?project=" + url.QueryEscape(t.TempDir()), "//example.invalid"} {
		if err := app.OpenWindow(ctx, "Invalid", query); err == nil {
			t.Fatalf("accepted invalid window route %q", query)
		}
	}
	count := len(apptest.Windows())
	if err := app.OpenWindow(ctx, "Second", "?project="+url.QueryEscape(second)); err != nil {
		t.Fatal(err)
	}
	windows := apptest.Windows()
	if len(windows) != count+1 {
		t.Fatalf("wrong window count: %d", len(windows))
	}
	child := windows[len(windows)-1]
	t.Cleanup(child.Destroy)
	p := app.Projects
	p.Mu.Lock()
	selected := p.WindowPath(child.ID())
	p.Turns = map[string]int{first: 1, second: 1}
	changed := p.SelectPath(child.ID(), third)
	mainPath, childPath := p.WindowPath(0), p.WindowPath(child.ID())
	p.Mu.Unlock()
	if selected != second || changed != nil || mainPath != first || childPath != third {
		t.Fatalf("unexpected selection: initial=%q, change=%v, main=%q, child=%q", selected, changed, mainPath, childPath)
	}
	var saved backend.SavedProjects
	data, err := os.ReadFile(p.File)
	if err != nil || json.Unmarshal(data, &saved) != nil || saved.Current != first || !slices.Equal(saved.Paths, []string{first, second, third}) {
		t.Fatalf("secondary selection changed persisted project or order: %s (%v)", data, err)
	}
	if err := app.RemoveRecentProject(third); err == nil {
		t.Fatal("removed project still selected in secondary window")
	}
	child.Destroy()
	if err := app.RemoveRecentProject(third); err != nil {
		t.Fatalf("secondary window retained selection after closing: %v", err)
	}
}

func TestPreviewImageNativeActions(t *testing.T) {
	apptest.Reset()
	app := &backend.AppService{}
	png := makeTestPNG(t, 12, 8)
	dataURL := "data:image/png;base64," + base64.StdEncoding.EncodeToString(png)
	if err := app.CopyPreviewImage(dataURL); err != nil {
		t.Fatal(err)
	}
	if got := mygo.Clipboard.ReadImage(); !bytes.Equal(got, png) {
		t.Fatal("clipboard image does not match the preview")
	}
	apptest.AnswerSave("")
	if saved, err := app.SavePreviewImage(t.Context(), dataURL, "comparison.png"); err != nil || saved {
		t.Fatalf("cancel reported a save: %v, %v", saved, err)
	}
	destination := filepath.Join(t.TempDir(), "export.png")
	apptest.AnswerSave(destination)
	if saved, err := app.SavePreviewImage(t.Context(), dataURL, "../comparison.png"); err != nil || !saved {
		t.Fatalf("save failed: %v, %v", saved, err)
	}
	if got, err := os.ReadFile(destination); err != nil || !bytes.Equal(got, png) {
		t.Fatalf("saved image data does not match: %v", err)
	}
	dialogs := apptest.Dialogs()
	if len(dialogs) != 2 || dialogs[1].Save == nil || dialogs[1].Save.DefaultPath != "comparison.png" {
		t.Fatalf("unexpected save dialogs: %+v", dialogs)
	}
}

func TestTranscriptImageNativeRevealUsesAuthorizedSource(t *testing.T) {
	apptest.Reset()
	repo := t.TempDir()
	target := filepath.Join(repo, "original picture.png")
	if err := os.WriteFile(target, makeTestPNG(t, 12, 8), 0o600); err != nil {
		t.Fatal(err)
	}
	app := &backend.AppService{Projects: &backend.ProjectStore{Paths: []string{repo}}}
	if err := app.OpenTranscriptImage(t.Context(), repo, "original%20picture.png", true); err != nil {
		t.Fatal(err)
	}
	if err := app.OpenTranscriptImage(t.Context(), repo, "original%20picture.png", false); err != nil {
		t.Fatal(err)
	}
	if err := app.OpenTranscriptImage(t.Context(), repo, "file://another-host/original.png", true); err == nil {
		t.Fatal("unexpected remote image reveal")
	}
	canonical, err := filepath.EvalSymlinks(target)
	if err != nil {
		t.Fatal(err)
	}
	if paths := apptest.Revealed(); len(paths) != 1 || paths[0] != canonical {
		t.Fatalf("unexpected reveal paths: %v", paths)
	}
}

func TestWindowCloseProtectsEditedWindow(t *testing.T) {
	apptest.Reset()
	app, root := repository(t)
	open := func() *mygo.Window {
		t.Helper()
		if err := app.OpenWindow(t.Context(), "Editor", "?project="+url.QueryEscape(root)); err != nil {
			t.Fatal(err)
		}
		windows := apptest.Windows()
		w := windows[len(windows)-1]
		t.Cleanup(w.Destroy)
		return w
	}
	clean := open()
	clean.Close()
	if !clean.IsDestroyed() {
		t.Fatal("clean window was blocked")
	}
	edited := open()
	edited.SetDocumentEdited(true)
	edited.Close()
	edited.Close()
	if edited.IsDestroyed() || !edited.IsDocumentEdited() {
		t.Fatal("a repeated close bypassed the editor prompt")
	}
	if err := app.ResolveEditorClose(t.Context(), 1, true); err == nil || edited.IsDestroyed() {
		t.Fatal("a response without the owning window was accepted")
	}
	edited.Destroy()
	other := open()
	other.Close()
	if !other.IsDestroyed() {
		t.Fatal("a destroyed window left a stale prompt")
	}
}
