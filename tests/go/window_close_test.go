package backend_test

import (
	"os"
	"path/filepath"
	"testing"

	"ttjl/work/internal/backend"

	"github.com/egoist/mygo/apptest"
)

func TestWindowCloseSettingsPersistAndRejectFailures(t *testing.T) {
	apptest.Reset()
	file := filepath.Join(t.TempDir(), "projects.json")
	app := &backend.AppService{Projects: &backend.ProjectStore{File: file}}
	if got := app.GetWindowCloseSettings(); got.Mode != "quit" {
		t.Fatalf("default = %+v", got)
	}
	for _, mode := range []string{"background", "quit"} {
		next, err := app.SetWindowCloseMode(mode)
		if err != nil || next.Mode != mode {
			t.Fatalf("save %s: %+v, %v", mode, next, err)
		}
		restarted := &backend.AppService{Projects: &backend.ProjectStore{File: file}}
		if got := restarted.GetWindowCloseSettings(); got.Mode != mode {
			t.Fatalf("restart = %+v", got)
		}
	}
	before := app.GetWindowCloseSettings()
	if _, err := app.SetWindowCloseMode("invalid"); err == nil {
		t.Fatal("accepted an invalid mode")
	}
	settingsPath := filepath.Join(filepath.Dir(file), "window-close.json")
	if err := os.Remove(settingsPath); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(settingsPath, 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := app.SetWindowCloseMode("background"); err == nil {
		t.Fatal("ignored a persistence failure")
	}
	if got := app.GetWindowCloseSettings(); got != before {
		t.Fatalf("failed save changed preferences: %+v", got)
	}
}
