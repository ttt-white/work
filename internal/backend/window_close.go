package backend

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"runtime"

	"ttjl/work/resources"

	"github.com/egoist/mygo"
)

type WindowCloseSettings struct {
	Mode     string `json:"mode"`
	Revision int    `json:"revision"`
}

var WindowCloseChanged = mygo.NewEvent[WindowCloseSettings]("window-close-changed")

type windowCloseSettings struct {
	WindowCloseSettings
	path   string
	loaded bool
	tray   *mygo.Tray
}

func (s *AppService) loadWindowCloseSettings() {
	c := &s.windowClose
	if c.loaded {
		return
	}
	c.loaded = true
	c.Mode = "quit"
	if s.Projects != nil && s.Projects.File != "" {
		c.path = filepath.Join(filepath.Dir(s.Projects.File), "window-close.json")
		var saved WindowCloseSettings
		if data, err := os.ReadFile(c.path); err == nil && json.Unmarshal(data, &saved) == nil && validWindowCloseMode(saved.Mode) {
			c.Mode = saved.Mode
		}
	}
}

func validWindowCloseMode(mode string) bool { return mode == "quit" || mode == "background" }

func (s *AppService) GetWindowCloseSettings() WindowCloseSettings {
	var settings WindowCloseSettings
	mygo.RunOnMain(func() {
		s.loadWindowCloseSettings()
		settings = s.windowClose.WindowCloseSettings
	})
	return settings
}

func (s *AppService) SetWindowCloseMode(mode string) (WindowCloseSettings, error) {
	if !validWindowCloseMode(mode) {
		return WindowCloseSettings{}, errors.New("窗口关闭方式无效")
	}
	var settings WindowCloseSettings
	var err error
	mygo.RunOnMain(func() {
		s.loadWindowCloseSettings()
		c := &s.windowClose
		settings = c.WindowCloseSettings
		if c.path == "" {
			err = errors.New("无法保存窗口关闭设置")
			return
		}
		data, _ := json.Marshal(WindowCloseSettings{Mode: mode})
		if err = writeAppSettings(c.path, data); err != nil {
			err = errors.New("无法保存窗口关闭设置")
			return
		}
		c.Mode = mode
		c.Revision++
		settings = c.WindowCloseSettings
		_ = WindowCloseChanged.Broadcast(settings)
	})
	return settings, err
}

func (s *AppService) setupWindowClose() {
	s.loadWindowCloseSettings()
	s.editorClose.closeWindow = func(w *mygo.Window) {
		if s.windowClose.Mode == "background" {
			if runtime.GOOS != "darwin" && s.windowClose.tray == nil {
				w.Minimize()
			} else {
				w.Hide()
			}
		} else {
			mygo.App.Quit()
		}
	}
	s.editorClose.confirmQuit = func() bool {
		if !s.hasRunningWork() {
			return true
		}
		answer, err := mygo.Dialog.Message(mygo.MessageOptions{
			Type: mygo.MessageWarning, Title: "退出 " + appName,
			Message: "仍有任务正在执行，确定退出？",
			Detail:  "退出后，所有窗口中的聊天、终端、笔记本以及后台自动化和编排任务都会停止。",
			Buttons: []string{"取消", "停止任务并退出"}, DefaultButton: 0, CancelButton: 0, DestructiveButtons: []int{1},
		})
		return err == nil && answer.Button == 1
	}
	mygo.App.OnActivate(func(visible bool) {
		if !visible {
			s.showBackgroundWindows()
		}
	})
	if runtime.GOOS == "windows" || runtime.GOOS == "linux" {
		tray, err := mygo.NewTray(mygo.TrayOptions{ID: "work", Icon: resources.Icon, ToolTip: appName, Menu: mygo.NewMenu([]*mygo.MenuItem{
			{Label: "打开 " + appName, Click: func(*mygo.MenuItem, *mygo.Window) { s.showBackgroundWindows() }},
			mygo.Separator(),
			{Label: "退出 " + appName, Click: func(*mygo.MenuItem, *mygo.Window) { mygo.App.Quit() }},
		})})
		if err != nil {
			log.Print("无法创建 Work 托盘：", err)
		} else {
			s.windowClose.tray = tray
		}
	}
}

func (s *AppService) showBackgroundWindows() {
	for w := range s.editorClose.windows {
		if !w.IsDestroyed() {
			w.Show()
			if w.IsMinimized() {
				w.Restore()
			}
			w.Focus()
		}
	}
}

// Run off the UI thread: terminal process inspection can take time, and task
// owners may need the UI thread while holding their own locks.
func (s *AppService) hasRunningWork() bool {
	s.activity.mu.Lock()
	active := len(s.activity.turns) > 0
	s.activity.mu.Unlock()
	if active {
		return true
	}
	s.automations.mu.Lock()
	active = len(s.automations.live) > 0
	s.automations.mu.Unlock()
	if active {
		return true
	}
	s.orchestration.mu.Lock()
	for id, live := range s.orchestration.live {
		if run := s.orchestration.runs[id]; live != nil && !live.cancelled && run != nil && run.CompletedAt == 0 {
			active = true
			break
		}
	}
	s.orchestration.mu.Unlock()
	if active {
		return true
	}
	s.notebooks.Lock()
	for _, kernel := range s.notebooks.sessions {
		if kernel.busy.Load() {
			active = true
			break
		}
	}
	s.notebooks.Unlock()
	if active {
		return true
	}
	if s.Terminals != nil {
		windows := make(map[int][]string)
		s.Terminals.Mu.Lock()
		for id, session := range s.Terminals.Sessions {
			windows[session.WindowID] = append(windows[session.WindowID], id)
		}
		s.Terminals.Mu.Unlock()
		for window, ids := range windows {
			if s.terminalHasWork(context.Background(), window, ids) {
				return true
			}
		}
	}
	return false
}
