package backend

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"path/filepath"
	"reflect"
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
	"execution.verification.read": "agent:launch", "execution.verification.decide": "agent:launch", "execution.verification.retry": "agent:launch",
	"service.presentation": "storage:own", "execution.sessions": "chat:read", "service.paths": "storage:own", "service.badge": "storage:own", "service.subscribe": "storage:own", "execution.delivery": "agent:launch",
	"execution.changes": "agent:launch", "execution.catalog": "agent:launch", "execution.scope": "agent:launch", "execution.resolve": "agent:launch", "execution.prepare": "agent:launch", "execution.start": "agent:launch", "execution.generate": "agent:launch", "execution.tasks": "agent:launch", "execution.topicTasks": "agent:launch", "execution.history": "agent:launch", "execution.ready": "agent:launch", "execution.feed": "agent:launch", "execution.control": "agent:launch", "execution.snapshots": "agent:launch", "execution.snapshot": "agent:launch", "execution.retryCandidates": "agent:launch", "execution.retryReadonly": "agent:launch", "plugins.queries": "agent:launch", "plugins.query": "agent:launch",

	pluginModelList: "agent:launch", pluginModelBegin: "agent:launch", pluginModelGenerate: "agent:launch",
	"worklog.month": worklogCapability, "worklog.day": worklogCapability, "worklog.edit": worklogCapability,
	"worklog.models": worklogCapability, "worklog.generate": worklogCapability, "worklog.openSource": worklogCapability, "worklog.export": worklogCapability,
	"workspace.readContext": "workspace:read", "workspace.list": "workspace:read", "project.list": "workspace:read",
	"storage.compareAndSet": "storage:own",
	"agents.list":           "agent:read", "storage.get": "storage:own", "storage.set": "storage:own", "storage.delete": "storage:own", "storage.keys": "storage:own",
	"settings.get": "settings:own", "settings.set": "settings:own", "notifications.show": "notifications:show",
	"chat.provider": "", "plugin.request": "", "statusBar.update": "", "tray.update": "", "events.subscribe": "", "editor.readTypography": "",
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
	methods := webMethodsFor(surface, i)
	if i.has(desktopTestCapability) && i.Current.Manifest.Execution == "sandboxed-ui" {
		for _, method := range []string{"testing.drafts.importSelection", "testing.desktop.status", "testing.desktop.select", "testing.desktop.read", "testing.desktop.close", "testing.desktop.retryRecord", "testing.assets.list", "testing.assets.save", "testing.assets.delete", "testing.runs.preview", "testing.runs.start", "testing.runs.get", "testing.runs.stop", "testing.reports.list", "testing.replay.list"} {
			if desktopTestMethod(surface, method) && (method != "testing.drafts.importSelection" || i.has("chat:read")) {
				methods = append(methods, method)
			}
		}
	}
	if i.Trusted && i.Current.Manifest.Execution == "trusted-worker" && i.has("workspace:read") {
		if isPanelSurface(surface) {
			methods = append(methods, pluginProjectSelect)
		}
		if surface == "worker" {
			methods = append(methods, pluginProjectLinked, pluginProjectRoots)
		}
	}
	if canReadDirectories(i) {
		if isPanelSurface(surface) {
			methods = append(methods, pluginDirectorySelect, pluginDirectoryRemove, pluginDirectoryList)
		}
		if surface == "worker" {
			methods = append(methods, pluginDirectoryList)
		}
	}
	for k, cap := range pluginHostCapabilities {
		if (k == "tray.update" || strings.HasPrefix(k, "service.") || strings.HasPrefix(k, "execution.") || strings.HasPrefix(k, "plugins.")) && i.Current.Manifest.Service == nil {
			continue
		}
		if k == "execution.sessions" && !canListPluginSessions(i) {
			continue
		}
		if pluginModelMethod(k) && (!isPanelSurface(surface) || !i.Trusted || i.Current.Manifest.Execution != "trusted-worker" || k == pluginModelBegin && !i.has("storage:own")) {
			continue
		}
		if cap == worklogCapability && (!isPanelSurface(surface) || i.WorklogSince <= 0 || i.Current.Manifest.Execution != "sandboxed-ui") {
			continue
		}
		onlyWorker := strings.HasPrefix(k, "service.") || strings.HasPrefix(k, "execution.") || strings.HasPrefix(k, "plugins.") || k == "storage.compareAndSet" || k == "statusBar.update" || k == "tray.update" || k == "workspace.list" || k == "project.list" || workerAction(k)
		if k == "chat.provider" && (!isPanelSurface(surface) || !i.Trusted || i.Current.Manifest.Execution != "trusted-worker") || surface == "worker" && (k == "plugin.request" || k == "events.subscribe") || surface != "worker" && onlyWorker || k == "plugin.request" && i.Current.Manifest.Main == "" || cap != "" && !i.has(cap) {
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
	if method == "work.projectLinks" {
		return s.projectLinks(window, ref, surface, instance, raw)
	}
	s.mu.Lock()
	scope, _, err := s.resolveLocked(window, ref)
	s.mu.Unlock()
	if err != nil {
		return "", err
	}
	var v any
	if method == "work.reviewWebTest" {
		v, err = s.resolveWebReview(ctx, scope, ref, instance, surface, raw)
	} else if method == "work.resolveSession" {
		v, err = s.resolvePluginSession(ctx, scope, ref, instance, surface, raw)
	} else {
		v, err = s.host(ctx, scope, ref.Key, ref.Hash, surface, instance, method, []byte(raw), nil)
	}
	if err != nil {
		return "", err
	}
	b, err := json.Marshal(v)
	return string(b), err
}
func (s *PluginService) host(ctx context.Context, scope pluginScope, key, hash, surface, entry, method string, params json.RawMessage, caller *pluginWorker) (any, error) {
	var p struct {
		Key, Name, Title, Body, ID, WorkspaceID, Event string
		Value, Input, Expected                         json.RawMessage
	}
	limit := 128 << 10
	if method == "testing.assets.import" {
		limit = 16 << 20
	} else if strings.HasPrefix(method, "testing.assets.") {
		limit = 2 << 20
	}
	if method == "plugin.request" || method == "storage.set" {
		limit = pluginStorageValueBytes + 1024 // key and envelope
	}
	if method == "storage.compareAndSet" {
		limit = 2*pluginStorageValueBytes + 1024
	}
	if len(params) > limit || len(params) != 0 && json.Unmarshal(params, &p) != nil || len(p.Key) > 128 || strings.ContainsRune(p.Key, 0) {
		return nil, errors.New("插件接口或参数无效")
	}
	s.mu.Lock()
	i, err := s.currentLocked(key, hash, true)
	if caller != nil && caller.backgroundAction != "" {
		defer s.mu.Unlock()
		writable, active := s.backgroundWorkers[caller]
		if err != nil || !active || ctx.Err() != nil || caller.ctx.Err() != nil || !validBackgroundAction(i, caller.backgroundAction, caller.actionHandler) || !i.has("storage:own") {
			return nil, errPluginChanged
		}
		// The automation process has no window and no access to the active workspace.
		if method == pluginProjectRoots && canLinkProjects(i) {
			caller.projectFiles = true
			return s.linkedProjectsLocked(i, false), nil
		}
		if method == pluginDirectoryList && canReadDirectories(i) {
			return directoryRows(i), nil
		}
		if method == "storage.get" {
			return s.dataLocked(i, method, p.Key, nil)
		}
		if writable && method == "storage.compareAndSet" {
			return s.compareStorageLocked(i, p.Key, p.Expected, p.Value)
		}
		return nil, errors.New("后台插件动作不能调用此接口")
	}
	w := s.workers[key]
	if err != nil || caller != nil && (caller != w || w.ctx.Err() != nil || !i.Trusted) || ctx.Err() != nil {
		s.mu.Unlock()
		return nil, errPluginChanged
	}
	if token, _ := ctx.Value(pluginConnectionKey{}).(string); caller != nil && token != "" {
		if !caller.validConnectionLocked(token) {
			s.mu.Unlock()
			return nil, errPluginChanged
		}
	} else if (caller == nil || !caller.application || scope.window != -1) && s.scope(scope.window) != scope {
		s.mu.Unlock()
		return nil, errPluginChanged
	}
	if !slices.Contains(availableMethods(surface, i), method) {
		s.mu.Unlock()
		return nil, errors.New("此插件接口不可用")
	}
	instance := entry
	provider := ""
	var connection pluginConnection
	if caller == nil {
		frame, ok := s.frames[entry]
		if !ok || frame.scope != scope || frame.surface != surface || frame.key != key || frame.hash != hash || frame.react && !i.trustsReact() {
			s.mu.Unlock()
			return nil, errPluginChanged
		}
		provider = frame.chatProvider
		if method == "plugin.request" && frame.sessions != nil {
			// panelCall keeps this context on the host side of the Worker connection.
			ctx = context.WithValue(ctx, pluginSessionFrameKey{}, frame.sessions)
		}
		if method == "plugin.request" || method == "chat.provider" {
			connection = s.panelConnectionLocked(ctx, key, scope)
			connection.instance, connection.lifetime = instance, frame.workerContext
		}
		if method == "chat.provider" && provider == "" || provider != "" && method != "chat.provider" && !pluginModelMethod(method) {
			s.mu.Unlock()
			return nil, errors.New("声明式聊天只能访问绑定的 provider 和宿主模型")
		}
		if frame.storageField != "" && (p.Key != frame.storageField || method != "storage.get" && !(method == "storage.set" && frame.storageWritable)) {
			s.mu.Unlock()
			return nil, errors.New("声明式界面仅可按声明读写指定的存储键")
		}
		if method == "events.subscribe" {
			v, e := s.subscribeLocked(frame, i, entry, p.Event)
			s.mu.Unlock()
			return v, e
		}
		if (i.has(trialCapability) || i.has(webTestingCapability)) && slices.Contains(webMethodsFor(surface, i), method) {
			if method == "testing.trial.status" {
				defer s.mu.Unlock()
				return map[string]bool{"granted": i.granted(scope, trialCapability), "supported": s.webTests != nil && webRelease.available()}, nil
			}
			owner, e := s.webOwnerLocked(instance, frame, i)
			if e != nil {
				s.mu.Unlock()
				return nil, e
			}
			if method == "testing.drafts.importSelection" {
				s.mu.Unlock()
				if !i.granted(scope, "chat:read") {
					return nil, errors.New("请先统一授权读取选中文字")
				}
				return true, nil
			}
			s.webOwners[instance] = owner
			s.webProjects[owner.scope] = owner
			s.mu.Unlock()
			return s.webDispatch(ctx, owner, webEnvelope{Scope: owner.scope, Frame: instance, Method: method, Params: slices.Clone(params)})
		}
		if desktopTestMethod(surface, method) && i.has(desktopTestCapability) {
			owner, e := s.desktopOwnerLocked(instance, frame, i)
			if method == "testing.drafts.importSelection" {
				// This is just a live grant check. The renderer holds one explicitly
				// selected reply fragment and passes no conversation data to Go.
				defer s.mu.Unlock()
				if e != nil || !owner.Granted || !i.granted(scope, "chat:read") {
					return nil, errors.New("请先统一授权选中文字和本机测试权限")
				}
				return true, nil
			}
			s.mu.Unlock()
			if e != nil {
				return nil, e
			}
			return s.desktopTests.Call(ctx, owner, method, params)
		}
		entry = frame.entry
	}
	if method == pluginProjectLinked || method == pluginProjectRoots {
		defer s.mu.Unlock()
		if caller == nil || !caller.application && caller.scope != scope || !canLinkProjects(i) {
			return nil, errPluginChanged
		}
		caller.projectFiles = true
		return s.linkedProjectsLocked(i, method == pluginProjectLinked), nil
	}
	if method == pluginDirectoryList {
		defer s.mu.Unlock()
		return directoryRows(i), nil
	}
	if method == pluginDirectorySelect || method == pluginDirectoryRemove {
		s.mu.Unlock()
		return s.directoryCall(ctx, scope, PluginRef{key, hash, scope.path, scope.identity, scope.epoch}, surface, instance, method, params)
	}
	cap := pluginHostCapabilities[method]
	if cap != "" && (!i.has(cap) || strings.HasSuffix(cap, ":read") && !i.granted(scope, cap)) {
		s.mu.Unlock()
		return nil, errors.New("插件未获得全部 Work 项目的统一授权 " + cap)
	}
	if p.WorkspaceID != "" && p.WorkspaceID != scope.identity {
		s.mu.Unlock()
		return nil, errPluginChanged
	}
	if pluginModelMethod(method) {
		defer s.mu.Unlock()
		return s.modelRequestLocked(instance, method, params)
	}
	if method == "editor.readTypography" {
		v := s.typography[scope.window]
		s.mu.Unlock()
		if v == nil {
			return nil, errors.New("编辑器样式尚未就绪")
		}
		return v, nil
	}
	if method == "tray.update" && caller != nil {
		v, e := w.updateTrayLocked(params)
		s.mu.Unlock()
		return v, e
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
	if method == "storage.compareAndSet" {
		defer s.mu.Unlock()
		return s.compareStorageLocked(i, p.Key, p.Expected, p.Value)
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
	if strings.HasPrefix(method, "execution.") || strings.HasPrefix(method, "service.") || strings.HasPrefix(method, "plugins.") {
		if caller == nil || !caller.application {
			return nil, errors.New("此接口需要应用级插件服务")
		}
		return s.serviceCall(ctx, scope, caller, method, params)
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
	case "chat.provider":
		if provider == "" || w == nil || !w.application && w.scope != scope {
			return nil, errWorkerStopped
		}
		origin := workerPanel(entry, surface)
		origin["instance"] = instance
		raw, err := w.callFromPanel(connection, "panel.request", map[string]any{"name": "work.chat." + provider, "input": p.Input, "panel": origin})
		if err != nil {
			return nil, err
		}
		var reply struct{ Output json.RawMessage }
		if len(raw) > 256<<10 || json.Unmarshal(raw, &reply) != nil || len(reply.Output) == 0 || string(reply.Output) == "null" {
			return nil, errors.New("聊天 provider 返回无效数据")
		}
		return reply.Output, nil
	case "plugin.request":
		if w == nil || !w.application && w.scope != scope {
			return nil, errWorkerStopped
		}
		return w.callFromPanel(connection, "panel.request", map[string]any{"name": p.Name, "input": p.Input, "panel": workerPanel(entry, surface)})
	case "notifications.show":
		delivered, err := showPluginNotification(ctx, i, p.Title, p.Body)
		return map[string]bool{"delivered": delivered}, err
	}
	return nil, errors.New("不支持的接口")
}

func showPluginNotification(ctx context.Context, i PluginInstall, title, body string) (bool, error) {
	if len(title) > 256 || len(body) > 1024 || strings.TrimSpace(title) == "" ||
		strings.ContainsRune(title, 0) || strings.ContainsRune(body, 0) || !mygo.NotificationsSupported() {
		return false, nil
	}
	m := i.Current.Manifest
	note := mygo.NewNotification(mygo.NotificationOptions{ID: "plugin-" + m.Key, Title: m.Name + " · " + title, Body: body})
	err := note.ShowContext(ctx)
	return err == nil, err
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
	var db pluginState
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
		db = s.nextLocked()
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
		db = s.nextLocked()
		db.Installed[key] = i
	default:
		return nil, invalid
	}
	if err := s.persistLocked(db); err != nil {
		return nil, err
	}
	if area == "storage" && store[name] != db.Private[key][name] {
		s.modelChangedLocked(key, name)
	}
	s.dataChangedLocked(key, area, name)
	return map[string]bool{"ok": true}, nil
}

// Compare and commit under the plugin registry lock so a simultaneous panel
// edit and a background run cannot overwrite each other's library changes.
func (s *PluginService) compareStorageLocked(i PluginInstall, name string, expected, value json.RawMessage) (any, error) {
	if !i.has("storage:own") || name == "" || len(expected) > pluginStorageValueBytes || !json.Valid(expected) {
		return nil, errPluginChanged
	}
	current := orNull(s.db.Private[i.Current.Manifest.Key][name])
	if current != string(expected) {
		var a, b any
		if json.Unmarshal([]byte(current), &a) != nil || json.Unmarshal(expected, &b) != nil || !reflect.DeepEqual(a, b) {
			return map[string]bool{"ok": false}, nil
		}
	}
	return s.dataLocked(i, "storage.set", name, value)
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
