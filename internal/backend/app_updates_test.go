package backend

import (
	"errors"
	"testing"

	"github.com/egoist/mygo"
)

func TestAppUpdatesStayOnDesktop(t *testing.T) {
	app := new(AppService)
	router := newRemoteRouter(app)
	for _, method := range []string{"appUpdateStatus", "checkForAppUpdates", "setAppUpdateChecks", "setAppUpdateDownloads"} {
		if _, ok := router.methods[method]; ok {
			t.Errorf("%s exposed to remote hosts", method)
		}
	}
	item := appUpdateMenuItem()
	if item.Label != "检查更新…" || item.Click == nil {
		t.Error("missing update command")
	}
	// Unpackaged builds have neither an update feed nor updater preferences.
	if mygo.Updater.Enabled() {
		t.Skip("packaged build")
	}
	status := app.AppUpdateStatus()
	if status.Version == "" || status.Version != app.Info().Version || status.Enabled || status.AutomaticChecks || status.AutomaticDownloads || status.LastCheck != 0 {
		t.Fatalf("unexpected unpackaged state: %+v", status)
	}
	for _, err := range []error{app.SetAppUpdateChecks(true), app.SetAppUpdateDownloads(true)} {
		if !errors.Is(err, mygo.ErrUpdatesDisabled) {
			t.Fatalf("disabled updates returned %v", err)
		}
	}
}
