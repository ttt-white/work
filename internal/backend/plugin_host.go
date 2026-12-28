package backend

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

const (
	pluginStorageValueBytes = 256 << 10
	pluginStorageTotalBytes = 5 << 20
	pluginPanelTimeout      = 120 * time.Second
)

// Keep the capability table shared by host.has and dispatch. A method the host
// doesn't implement is unavailable even to a fully trusted Worker.
var pluginHostCapabilities = map[string]string{
	"worklog.month": worklogCapability, "worklog.day": worklogCapability, "worklog.edit": worklogCapability,
	"worklog.models": worklogCapability, "worklog.generate": worklogCapability, "worklog.openSource": worklogCapability, "worklog.export": worklogCapability,
	"workspace.readContext": "workspace:read", "workspace.list": "workspace:read", "project.list": "workspace:read",
	"agents.list": "agent:read", "storage.get": "storage:own", "storage.set": "storage:own", "storage.delete": "storage:own", "storage.keys": "storage:own",
	"settings.get": "settings:own", "settings.set": "settings:own", "notifications.show": "notifications:show",
	"plugin.request": "", "statusBar.update": "", "events.subscribe": "", "editor.readTypography": "",
	"commands.run": "workspace:write", "editor.open": "workspace:write", "agent.launch": "agent:launch", "terminal.create": "terminal:send",
	"automation.create": "automation:write", "automation.update": "automation:write", "automation.delete": "automation:write",
}

func workerAction(name string) bool {
	switch name {
	case "commands.run", "editor.open", "agent.launch", "terminal.create", "automation.create", "automation.update", "automation.delete":
		return true
	}
	return false
}
func availableMethods(surface string, i PluginInstall) []string {
	methods := []string{}
	for k, cap := range pluginHostCapabilities {
		if cap == worklogCapability && (!isPanelSurface(surface) || i.WorklogSince <= 0 || i.Current.Manifest.Execution != "sandboxed-ui") {
			continue
		}
		onlyWorker := k == "statusBar.update" || k == "workspace.list" || k == "project.list" || workerAction(k)
		if surface == "worker" && (k == "plugin.request" || k == "events.subscribe") || surface != "worker" && onlyWorker || k == "plugin.request" && i.Current.Manifest.Main == "" || cap != "" && !i.has(cap) {
			continue
		}
		methods = append(methods, k)
	}
	slices.Sort(methods)
	return methods
}
func pluginWorkspace(ctx context.Context, scope pluginScope) any {
	if scope.identity == "" {
		return nil
	}
	branch, _ := CurrentBranch(ctx, scope.path)
	return map[string]any{"workspaceId": scope.identity, "branch": branch, "displayName": filepath.Base(scope.path), "terminals": []any{}}
}
func (s *PluginService) FrameCall(ctx context.Context, ref PluginRef, surface, instance, method, raw string) (string, error) {
	window, err := s.caller(ctx)
	if err != nil {
		return "", err
	}
	if !isPanelSurface(surface) && surface != "customEditors" {
		return "", errPluginDesktop
	}
	s.mu.Lock()
	scope, _, err := s.resolveLocked(window, ref)
	s.mu.Unlock()
	if err != nil {
		return "", err
	}
	v, err := s.host(ctx, scope, ref.Key, ref.Hash, surface, instance, method, []byte(raw), nil)
	if err != nil {
		return "", err
	}
	b, err := json.Marshal(v)
	return string(b), err
}
func (s *PluginService) host(ctx context.Context, scope pluginScope, key, hash, surface, entry, method string, params json.RawMessage, caller *pluginWorker) (any, error) {
	var p struct {
		Key, Name, Title, Body, ID, WorkspaceID, Event string
		Value, Input                                   json.RawMessage
	}
	limit := 128 << 10
	if method == "plugin.request" || method == "storage.set" {
		limit = pluginStorageValueBytes + 1024 // key and envelope
	}
	if len(params) > limit || len(params) != 0 && json.Unmarshal(params, &p) != nil || len(p.Key) > 128 || strings.ContainsRune(p.Key, 0) {
		return nil, errors.New("插件接口或参数无效")
	}
	s.mu.Lock()
	i, err := s.currentLocked(key, hash, true)
	w := s.workers[key]
	if err != nil || s.scope(scope.window) != scope || caller != nil && (caller != w || w.ctx.Err() != nil) || ctx.Err() != nil {
		s.mu.Unlock()
		return nil, errPluginChanged
	}
	if !slices.Contains(availableMethods(surface, i), method) {
		s.mu.Unlock()
		return nil, errors.New("此插件接口不可用")
	}
	instance := entry
	if caller == nil {
		frame, ok := s.frames[entry]
		if !ok || frame.scope != scope || frame.surface != surface || frame.key != key || frame.hash != hash || frame.react && !i.trustsReact() {
			s.mu.Unlock()
			return nil, errPluginChanged
		}
		if method == "events.subscribe" {
			v, e := s.subscribeLocked(frame, i, entry, p.Event)
			s.mu.Unlock()
			return v, e
		}
		entry = frame.entry
	}
	cap := pluginHostCapabilities[method]
	if cap != "" && (!i.has(cap) || strings.HasSuffix(cap, ":read") && !i.granted(scope, cap)) {
		s.mu.Unlock()
		return nil, errors.New("插件未获得当前项目的权限 " + cap)
	}
	if p.WorkspaceID != "" && p.WorkspaceID != scope.identity {
		s.mu.Unlock()
		return nil, errPluginChanged
	}
	if method == "editor.readTypography" {
		v := s.typography[scope.window]
		s.mu.Unlock()
		if v == nil {
			return nil, errors.New("编辑器样式尚未就绪")
		}
		return v, nil
	}
	if method == "statusBar.update" && caller != nil {
		v, e := w.updateStatusLocked(params)
		s.mu.Unlock()
		return v, e
	}
	if workerAction(method) && caller != nil {
		s.mu.Unlock()
		return w.propose(workerPacket{Method: method, Params: params, Invocation: entry})
	}
	if strings.HasPrefix(method, "storage.") || strings.HasPrefix(method, "settings.") {
		v, e := s.dataLocked(i, method, p.Key, p.Value)
		s.mu.Unlock()
		return v, e
	}
	s.mu.Unlock()
	if cap == worklogCapability {
		return s.worklogCall(ctx, scope, key, hash, instance, method, params)
	}
	switch method {
	case "workspace.readContext":
		return pluginWorkspace(ctx, scope), nil
	case "workspace.list", "project.list":
		branch, _ := CurrentBranch(ctx, scope.path)
		kind := "folder"
		if branch != "" {
			kind = "git"
		}
		row := map[string]any{"id": scope.identity, "projectId": scope.identity, "name": filepath.Base(scope.path), "path": scope.path, "hostId": "local", "kind": kind}
		list := "projects"
		if method == "workspace.list" {
			list = "workspaces"
			row["branch"] = branch
			if kind == "git" {
				row["kind"] = "worktree"
			}
		}
		return map[string]any{list: []any{row}, "truncated": false}, nil
	case "agents.list":
		agents := []any{}
		a := &s.app.activity
		a.mu.Lock()
		for _, turn := range a.turns {
			if turn.windowID == scope.window && turn.workspace == scope.path {
				state := "working"
				if turn.approval != nil {
					state = "waiting"
				}
				agents = append(agents, map[string]any{"terminalId": nil, "title": nil, "agent": turn.agent, "state": state, "stateStartedAt": turn.Since})
			}
		}
		a.mu.Unlock()
		return map[string]any{"agents": agents}, nil
	case "plugin.request":
		if w == nil || w.scope != scope {
			return nil, errWorkerStopped
		}
		return w.call(ctx, "panel.request", map[string]any{"name": p.Name, "input": p.Input, "panel": workerPanel(entry, surface)}, pluginPanelTimeout)
	case "notifications.show":
		if p.Title == "" || len(p.Title) > 256 || len(p.Body) > 1024 || !mygo.NotificationsSupported() {
			return map[string]bool{"delivered": false}, nil
		}
		note := mygo.NewNotification(mygo.NotificationOptions{ID: "plugin-" + key, Title: i.Current.Manifest.Name + " · " + p.Title, Body: p.Body})
		e := note.ShowContext(ctx)
		return map[string]bool{"delivered": e == nil}, e
	}
	return nil, errors.New("不支持的接口")
}

// Workers historically receive the contribution kind in panel.surface.
// Keep it stable for existing handlers and report the actual view separately.
func workerPanel(id, surface string) map[string]string {
	view := "panel"
	switch surface {
	case "leftSidebar":
		surface, view = "panels", "page"
	case "customEditors":
		view = "editor"
	}
	return map[string]string{"id": id, "surface": surface, "view": view}
}

func (s *PluginService) dataLocked(i PluginInstall, method, name string, value json.RawMessage) (any, error) {
	m := i.Current.Manifest
	key := m.Key
	store := s.db.Private[key]
	invalid := errors.New("插件私有数据格式无效或已超出限额")
	if name == "" && method != "storage.keys" && method != "settings.get" {
		return nil, invalid
	}
	if strings.HasSuffix(method, ".set") && !json.Valid(value) {
		return nil, invalid
	}
	db := s.nextLocked()
	area, _, _ := strings.Cut(method, ".")
	switch method {
	case "storage.get":
		return map[string]json.RawMessage{"value": json.RawMessage(orNull(store[name]))}, nil
	case "storage.keys":
		names := slices.Sorted(maps.Keys(store))
		return map[string][]string{"keys": append([]string{}, names...)}, nil
	case "storage.set", "storage.delete":
		next := map[string]string{}
		maps.Copy(next, store)
		if method == "storage.set" {
			next[name] = string(value)
		} else {
			delete(next, name)
		}
		n := 0
		for k, v := range next {
			n += len(k) + len(v)
		}
		if len(value) > pluginStorageValueBytes || n > pluginStorageTotalBytes || len(next) > 1024 {
			return nil, invalid
		}
		db.Private[key] = next
	case "settings.get":
		settings := map[string]json.RawMessage{}
		for _, c := range m.Items {
			if c.Kind == "settings" {
				v, err := m.Setting(c.Key, i.Settings[c.Key])
				if err != nil {
					return nil, err
				}
				settings[c.Key] = json.RawMessage(v)
			}
		}
		return map[string]any{"settings": settings}, nil
	case "settings.set":
		if _, err := m.Setting(name, string(value)); err != nil {
			return nil, err
		}
		i.Settings = maps.Clone(i.Settings)
		i.Settings[name] = string(value)
		db.Installed[key] = i
	default:
		return nil, invalid
	}
	if err := s.persistLocked(db); err != nil {
		return nil, err
	}
	s.dataChangedLocked(key, area, name)
	return map[string]bool{"ok": true}, nil
}
func orNull(s string) string {
	if s == "" {
		return "null"
	}
	return s
}
func (s *PluginService) dataChangedLocked(key, area, name string) {
	if area == "settings" {
		s.notifyLocked()
	}
	for id, f := range s.frames {
		if f.key == key {
			s.sendFrameLocked(id, area+".changed", map[string]string{"key": name})
		}
	}
	if w := s.workers[key]; w != nil && s.scope(w.scope.window) == w.scope {
		_ = w.send(map[string]any{"id": 0, "method": "event.deliver", "params": map[string]any{"event": area + ".changed", "payload": map[string]string{"key": name}}})
	}
}
