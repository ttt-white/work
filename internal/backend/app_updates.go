package backend

import (
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/updater"
	"ttjl/work/internal/appinfo"
)

// MyGo owns update scheduling, persistence, signature verification and restart.
// Only the local desktop window can change this machine's preferences.
var AppUpdateChanged = mygo.NewEvent[bool]("app-update-changed")

type AppUpdateState struct {
	Version            string `json:"version"`
	Enabled            bool   `json:"enabled"`
	AutomaticChecks    bool   `json:"automaticChecks"`
	AutomaticDownloads bool   `json:"automaticDownloads"`
	LastCheck          int64  `json:"lastCheck"`
	AvailableVersion   string `json:"availableVersion"`
}

func appVersion() string {
	if version := mygo.App.Version(); version != "" {
		return version
	}
	if appinfo.BuildVersion != "" {
		return appinfo.BuildVersion
	}
	return "dev"
}

func registerAppUpdates() {
	mygo.Use(updater.New(updater.Options{Language: "zh-Hans"}))
	updater.OnChange(func() { _ = AppUpdateChanged.Broadcast(true) })
}

func appUpdateMenuItem() *mygo.MenuItem {
	return &mygo.MenuItem{Label: "检查更新…", Click: func(*mygo.MenuItem, *mygo.Window) { updater.CheckForUpdates() }}
}

func (*AppService) AppUpdateStatus() AppUpdateState {
	status := AppUpdateState{Version: appVersion(), Enabled: mygo.Updater.Enabled()}
	if !status.Enabled {
		return status
	}
	if last := updater.LastCheck(); !last.IsZero() {
		status.LastCheck = last.UnixMilli()
	}
	status.AutomaticChecks = updater.AutomaticChecks()
	status.AutomaticDownloads = updater.AutomaticDownloads()
	status.AvailableVersion = updater.AvailableVersion()
	return status
}

func (*AppService) CheckForAppUpdates() { updater.CheckForUpdates() }

func (*AppService) SetAppUpdateChecks(enabled bool) error {
	if !mygo.Updater.Enabled() {
		return mygo.ErrUpdatesDisabled
	}
	updater.SetAutomaticChecks(enabled)
	return nil
}

func (*AppService) SetAppUpdateDownloads(enabled bool) error {
	if !mygo.Updater.Enabled() {
		return mygo.ErrUpdatesDisabled
	}
	updater.SetAutomaticDownloads(enabled)
	return nil
}
