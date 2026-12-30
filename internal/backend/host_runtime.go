package backend

import (
	"context"
	"errors"
	"log"
	"os"
	"path/filepath"
	"sync"

	"ttjl/work/internal/hostcontrol"
	"ttjl/work/internal/remote"
)

// hostRuntime owns all configuration mutations. No window, WebView, App.Run,
// plugin updater, desktop wake controller or GUI-thread call is started here.
type hostRuntime struct {
	mu   sync.Mutex
	app  *AppService
	node *remote.Node
	path string
}

func newHostRuntime(profile string) (*hostRuntime, error) {
	s := &AppService{Projects: newProjectStore(profile, false), Models: &ModelCatalog{}, Commands: NewCommandCatalog(), Terminals: NewTerminalManager()}
	h := &hostRuntime{app: s, path: filepath.Join(profile, "remote.v2.json")}
	if _, err := os.Stat(h.path); err == nil {
		if _, err = h.load(); err != nil {
			return nil, err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	return h, nil
}
func (h *hostRuntime) load() (*remote.Node, error) {
	if h.node == nil {
		n, err := remote.New(&remoteStore{path: h.path}, newRemoteRouter(h.app))
		if err != nil {
			return nil, err
		}
		h.node = n
	}
	return h.node, nil
}
func (h *hostRuntime) handle(ctx context.Context, c hostcontrol.Command) (hostcontrol.Result, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := hostcontrol.Result{Running: true, Version: appVersion(), Configured: h.node != nil}
	switch c.Operation {
	case "status", "stop":
	case "configure", "authorize", "revoke":
		if ctx.Err() != nil {
			return r, ctx.Err()
		}
		if c.Operation != "configure" && h.node == nil {
			return r, errors.New("请先运行 work host setup 或 work host configure")
		}
		n, err := h.load()
		if err != nil {
			return r, err
		}
		switch c.Operation {
		case "configure":
			err = n.Configure(c.Settings, c.Token)
		case "authorize":
			r.Grant, err = n.Grant(c.Link)
		case "revoke":
			err = n.Revoke(c.ID)
		}
		if err != nil {
			return r, err
		}
	default:
		return r, errors.New("不支持的主机管理操作")
	}
	if h.node != nil {
		status := h.node.Status()
		r.Status = &status
		r.Configured = true
	}
	r.Autostart, _ = hostcontrol.AutostartStatus()
	if c.Operation == "status" {
		for _, name := range []string{"git", "pi", "claude", "codex", "gemini", "antigravity"} {
			cmd := agentCommand(ctx, name, "")
			r.Diagnostics = append(r.Diagnostics, hostcontrol.Diagnostic{Name: name, Available: cmd.Path != "" && cmd.Err == nil})
		}
	}
	return r, nil
}
func (h *hostRuntime) close() {
	if h.node != nil {
		h.node.Close()
	}
	h.app.stopUsageScan()
	h.app.notebooks.closeWindow(-1)
}

// RunHost starts an independent profile after the caller acquires its lifetime
// lock. A status query on a fresh host never creates a remote identity.
func RunHost(ctx context.Context, profile string) error {
	ln, err := hostcontrol.Listen()
	if err != nil {
		return err
	}
	defer ln.Close()
	defer log.Print("Work Host 已停止；活动终端与 AI 任务已结束")
	h, err := newHostRuntime(profile)
	if err != nil {
		return err
	}
	defer h.close()
	stopWorkers := startOrchestrationService(h.app)
	defer stopWorkers()
	stopScheduler := startAutomationScheduler(h.app)
	defer stopScheduler()
	// Stop accepting remote work before draining schedulers and IPC workers.
	defer func() {
		if h.node != nil {
			h.node.Close()
		}
	}()
	log.Print("Work Host 已启动，版本 ", appVersion())
	return hostcontrol.Serve(ctx, ln, h.handle)
}
