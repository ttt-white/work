package backend

import (
	"context"
	"errors"
	"log"
	"net/url"
	"runtime"
	"slices"
	"sync"

	"ttjl/work/internal/appinfo"

	"github.com/egoist/mygo"
	_ "github.com/egoist/mygo/locales/zh-Hans"
)

// AppService is callable from the frontend: `mygo generate` turns its methods
// into typed TypeScript functions in src/mygo.ts.
type AppService struct {
	desktopChats      remoteWorkspace
	mobile            mobileGrants
	ledger            usageStore
	usage             usageStatsState
	previews          previewTransfers
	portSamples       portSampler
	boardReads        sharedReads[string, WorkspaceBoard]
	githubReads       sharedReads[string, githubPage]
	groupReads        sharedReads[string, map[string]string]
	remote            *RemoteService
	plugins           *PluginService
	cliUpdate         sync.Mutex
	cliInstall        agentCLIInstaller
	History           gitHistoryCache
	Projects          *ProjectStore
	Models            *ModelCatalog
	Commands          *commandCatalog
	Terminals         *terminalManager
	notebooks         notebookPool
	explorer          explorerAccess
	automations       automationManager
	orchestration     orchestrationStore
	activity          desktopActivity
	editorClose       editorCloseState
	windowClose       windowCloseSettings
	awake             *awakeController
	DictationMu       sync.Mutex
	DictationSessions map[string]*DictationSessionState
}

// AppInfo describes the application.
type AppInfo struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

// Info returns the application's name and version.
func (*AppService) Info() AppInfo {
	return AppInfo{Name: appName, Version: appVersion()}
}

func BuildWindowURL(query string) string {
	if query == "" {
		return "/"
	}
	if query[0] == '?' {
		return "/" + query
	}
	if query[0] == '/' || query[0] == '#' {
		return query
	}
	return "/?" + query
}

// Use the same 36pt header for the main window and detached workspaces.
// An inset toolbar would center the macOS sharing button in a taller row.
func newAppWindow(options mygo.WindowOptions) *mygo.Window {
	options.TitleBarStyle = mygo.TitleBarHidden
	options.TitleBarHeight = 36
	options.TrafficLightPosition = &mygo.Point{X: 16, Y: 12}
	// WebView2 also enables browser shortcuts when the inspector is enabled.
	options.Page.DevTools = mygo.DevToolsDisabled
	w := mygo.NewWindow(options)
	w.Page().OnContextMenu(filterWebViewMenu)
	return w
}

const (
	appName = appinfo.Name
	appSlug = appinfo.Slug
)

func macApplicationMenu() *mygo.Menu {
	closeWindow := &mygo.MenuItem{Role: mygo.RoleClose}
	menu := mygo.NewMenu([]*mygo.MenuItem{
		{Role: mygo.RoleAppMenu, Submenu: []*mygo.MenuItem{
			{Role: mygo.RoleAbout, Label: "关于 " + appName},
			appUpdateMenuItem(),
			mygo.Separator(),
			{Role: mygo.RoleServices},
			mygo.Separator(),
			{Role: mygo.RoleHide, Label: "隐藏 " + appName},
			{Role: mygo.RoleHideOthers},
			{Role: mygo.RoleUnhide},
			mygo.Separator(),
			{Role: mygo.RoleQuit, Label: "退出 " + appName},
		}},
		{Role: mygo.RoleFileMenu, Submenu: []*mygo.MenuItem{closeWindow}},
		{Role: mygo.RoleEditMenu},
		// Keep fullscreen without the default reload, inspector and page zoom commands.
		{Role: mygo.RoleViewMenu, Submenu: []*mygo.MenuItem{{Role: mygo.RoleToggleFullScreen}}},
		{Role: mygo.RoleWindowMenu},
	})
	// NewMenu assigns Cmd+W to RoleClose. The workbench uses it to close a tab.
	closeWindow.SetAccelerator("")
	return menu
}

// The renderer owns app menus. Keep the system's text editing commands
// without exposing WebView navigation or developer tools in any window.
func filterWebViewMenu(event *mygo.ContextMenuEvent) {
	if !event.Editable {
		event.PreventDefault()
		return
	}
	event.Menu.Remove(mygo.ContextMenuBack, mygo.ContextMenuForward, mygo.ContextMenuReload, mygo.ContextMenuStop, mygo.ContextMenuInspect)
}

// OpenWindow opens a secondary desktop window at the given local route/query.
// A project route starts on that registered project. Other windows (including
// transferred panes) inherit the caller's selection without changing it.
func (s *AppService) OpenWindow(ctx context.Context, title string, query string) error {
	windowURL := BuildWindowURL(query)
	route, err := url.Parse(windowURL)
	if err != nil || route.IsAbs() || route.Host != "" {
		return errors.New("窗口地址无效")
	}
	windowTitle := title
	if windowTitle == "" {
		windowTitle = appName
	}
	requested := route.Query().Get("project")
	p := s.Projects
	p.Mu.Lock()
	path := requested
	if path == "" {
		path = p.activePath(ctx)
	}
	valid := path == "" || slices.Contains(p.Paths, path) && ValidDirectory(path)
	p.Mu.Unlock()
	if !valid {
		return errors.New("窗口的项目目录不可用，请重新选择项目")
	}

	err = errors.New("无法打开新窗口")
	mygo.RunOnMain(func() {
		if cause := ctx.Err(); cause != nil {
			err = cause
			return
		}
		w := newAppWindow(mygo.WindowOptions{
			Title:  windowTitle,
			Width:  1120,
			Height: 760,
			Hidden: true,
		})
		if w.IsDestroyed() {
			return
		}
		id := w.ID()
		p.Mu.Lock()
		if path != "" && (!slices.Contains(p.Paths, path) || !ValidDirectory(path)) {
			p.Mu.Unlock()
			err = errors.New("窗口的项目目录不可用，请重新选择项目")
			w.Destroy()
			return
		}
		if p.WindowPaths == nil {
			p.WindowPaths = make(map[int]string)
		}
		p.WindowPaths[id] = path
		p.Mu.Unlock()
		s.editorClose.watch(w)
		s.watchExplorer(w)
		w.OnClosed(func() {
			s.releaseExecutionWindow(id)
			if s.plugins != nil {
				s.plugins.closeWindow(id)
			}
			p.Mu.Lock()
			delete(p.WindowPaths, id)
			delete(p.selectionRevision, id)
			p.Mu.Unlock()
			CancelWindowDictation(s, id)
			ShutdownWindowSessions(s, id)
		})
		// Register the window before loading its WebView so even the first
		// startup request sees the correct selection.
		if err = w.Page().LoadURL(windowURL); err != nil {
			w.Destroy()
			return
		}
		w.Show()
	})
	return err
}

func NewAppService() *AppService {
	return &AppService{
		Projects:  NewProjectStore(),
		Models:    &ModelCatalog{},
		Commands:  NewCommandCatalog(),
		Terminals: NewTerminalManager(),
	}
}

func Run(service *AppService) {
	var stopScheduler, stopWorkers, stopGitHub func()
	mygo.App.SetLanguages("zh-Hans")
	registerAppUpdates()
	mygo.App.WhenReady(func() {
		if runtime.GOOS == "darwin" {
			mygo.App.SetMenu(macApplicationMenu())
		}
		service.awake = NewAwakeController(service.Projects.File)
		service.awake.Reconcile()
		go service.awake.detectLid()
		if service.remote != nil {
			go service.remote.restore()
		}
		if service.plugins != nil {
			service.plugins.start()
		}
		// Flush standalone plugin editors before asking workbench renderers to quit.
		service.setupWindowClose()
		mygo.App.OnBeforeQuit(service.editorClose.beforeQuit)
		stopWorkers = startOrchestrationService(service)
		stopScheduler = startAutomationScheduler(service)
		mygo.App.OnWillQuit(func(*mygo.QuitEvent) { service.awake.Stop() })
		mygo.App.OnQuitCanceled(func() { service.awake.stopped = false; service.awake.Reconcile() })
		w := newAppWindow(mygo.WindowOptions{
			Title:  appName,
			Width:  1280,
			Height: 800,
			// Opens where the user left it last time.
			StateKey: "main",
			// Use the configured dev server or the packaged UI.
			URL: "/",
		})
		windowID := w.ID()
		stopGitHub = service.Projects.startGitHub(w, service.readGitHubProject)
		service.editorClose.watch(w)
		service.watchExplorer(w)
		w.OnClosed(func() {
			service.releaseExecutionWindow(windowID)
			if service.plugins != nil {
				service.plugins.closeWindow(windowID)
			}
			CancelWindowDictation(service, windowID)
			ShutdownWindowSessions(service, windowID)
		})
	})
	if err := mygo.App.Run(); err != nil {
		log.Print(err)
	}
	if stopGitHub != nil {
		stopGitHub()
	}
	service.stopUsageScan()
	if service.plugins != nil {
		service.plugins.shutdown()
	}
	if service.remote != nil {
		service.remote.shutdown()
	}
	if stopWorkers != nil {
		stopWorkers()
	}
	if stopScheduler != nil {
		stopScheduler()
	}
	service.notebooks.closeWindow(-1)
	if err := StopAllDictation(service); err != nil {
		log.Print(err)
	}
}
