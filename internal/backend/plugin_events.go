package backend

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"ttjl/work/internal/plugins"
)

// A fresh port gets a new instance ID. Disposing the port also disposes its
// event subscriptions. No conversation, prompt or agent output is broadcast.
type pluginFrame struct {
	sessions                  *pluginSessionRefs
	modelSelection            *pluginModelSelection
	modelRun                  *pluginModelRun
	desktopEpoch              uint64
	desktopRevoked            *atomic.Bool
	react                     bool
	chatProvider              string
	workerContext             context.Context
	workerCancel              context.CancelFunc
	storageField              string
	storageWritable           bool
	key, hash, entry, surface string
	scope                     pluginScope
	events                    map[string]bool
}

func isPanelSurface(surface string) bool {
	return surface == "panels" || surface == "leftSidebar"
}

var pluginEventGrants = map[string]string{"workspace.changed": "workspace:read", "agent.status.changed": "agent:read", "editor.typography.changed": ""}

func (s *PluginService) invalidateFramesLocked(invalid func(pluginFrame) bool) {
	for instance, frame := range s.frames {
		if invalid(frame) {
			if frame.workerCancel != nil {
				frame.workerCancel()
			}
			s.closeModelLocked(instance)
			s.webDetachLocked(instance)
			s.invalidateDesktopLocked(instance, frame)
			delete(s.frames, instance)
		}
	}
}
func (s *PluginService) Methods(ctx context.Context, ref PluginRef, surface, entry, instance string) ([]string, error) {
	id, err := s.caller(ctx)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.methodsLocked(id, ref, surface, entry, instance)
}

func (s *PluginService) methodsLocked(id int, ref PluginRef, surface, entry, instance string) ([]string, error) {
	return s.registerFrameLocked(id, ref, surface, entry, instance, false)
}

func (s *PluginService) registerFrameLocked(id int, ref PluginRef, surface, entry, instance string, react bool) ([]string, error) {
	scope, i, err := s.resolveLocked(id, ref)
	if err != nil {
		return nil, err
	}
	if i.Current.Manifest.Execution == plugins.ExecutionTrustedNative || (!isPanelSurface(surface) && surface != "customEditors") || len(instance) < 12 || len(instance) > 128 || len(s.frames) >= 128 || s.frames[instance].key != "" {
		return nil, errPluginChanged
	}
	if !i.featureEnabled(surface, entry) {
		return nil, errPluginFeatureDisabled
	}
	c, err := i.Current.Manifest.FindAsset(surface, entry)
	if err != nil || c.Frame == "isolated" || (c.Frame == "react") != react || react && !i.trustsReact() {
		return nil, errPluginChanged
	}
	frame := pluginFrame{react: react, key: ref.Key, hash: ref.Hash, scope: scope, entry: entry, surface: surface}
	if c.Frame == "declarative" {
		frame.chatProvider = i.Current.Manifest.DeclarativeChat(c.Entry)
		if frame.chatProvider != "" {
			if !i.Trusted || !i.has("storage:own") || !i.has("agent:launch") {
				return nil, errPluginChanged
			}
			frame.workerContext, frame.workerCancel = context.WithCancel(s.ctx)
			s.frames[instance] = frame
			return []string{"chat.provider", "model.list", "model.begin", "model.generate"}, nil
		}
		frame.storageField, frame.storageWritable = i.Current.Manifest.DeclarativeStorage(c.Entry)
		if frame.storageField == "" || !i.has("storage:own") {
			return nil, errPluginChanged
		}
		s.frames[instance] = frame
		if !frame.storageWritable {
			return []string{"storage.get"}, nil
		}
		return []string{"storage.get", "storage.set"}, nil
	}
	frame.events = map[string]bool{}
	if i.Current.Manifest.Main != "" {
		frame.workerContext, frame.workerCancel = context.WithCancel(s.ctx)
	}
	if canListPluginSessions(i) {
		frame.sessions = &pluginSessionRefs{instance: instance}
	}
	s.frames[instance] = frame
	methods := slices.DeleteFunc(availableMethods(surface, i), func(name string) bool { return name == "chat.provider" })
	if react {
		if frame.sessions != nil {
			methods = append(methods, "work.openSession")
			slices.Sort(methods)
		}
		methods = slices.DeleteFunc(methods, func(name string) bool {
			return pluginModelMethod(name) && !frame.allowsModelMethod(name) || name == pluginProjectSelect || name == pluginDirectorySelect || name == pluginDirectoryRemove
		})
	}
	return methods, nil
}
func (s *PluginService) DetachFrame(ctx context.Context, instance string) error {
	id, err := s.caller(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.frames[instance].scope.window == id {
		if cancel := s.frames[instance].workerCancel; cancel != nil {
			cancel()
		}
		s.closeModelLocked(instance)
		s.webDetachLocked(instance)
		s.invalidateDesktopLocked(instance, s.frames[instance])
		delete(s.frames, instance)
	}
	return nil
}
func (s *PluginService) sendFrameLocked(instance, name string, payload any) {
	f, ok := s.frames[instance]
	if !ok {
		return
	}
	window := s.windows[f.scope.window]
	if window == nil || window.IsDestroyed() || s.scope(f.scope.window) != f.scope {
		return
	}
	i, ok := s.db.Installed[f.key]
	if !ok || !i.Enabled || i.Current.Manifest.Hash != f.hash || f.react && !i.trustsReact() {
		return
	}
	if cap, known := pluginEventGrants[name]; known && (!f.events[name] || cap != "" && !i.granted(f.scope, cap)) {
		return
	}
	b, err := json.Marshal(payload)
	if err != nil {
		return
	}
	_ = PluginSignaled.Emit(window, PluginSignal{Key: f.key, Hash: f.hash, Type: name, Data: string(b), Epoch: f.scope.epoch, Identity: f.scope.identity, Instance: instance})
}
func (s *PluginService) subscribeLocked(f pluginFrame, i PluginInstall, instance, event string) (any, error) {
	cap, ok := pluginEventGrants[event]
	if !ok || cap != "" && !i.granted(f.scope, cap) {
		return nil, errors.New("事件未获授权或暂不可用")
	}
	f.events[event] = true
	if event == "workspace.changed" {
		s.wg.Go(func() {
			payload := map[string]any{"context": pluginWorkspace(s.ctx, f.scope)}
			s.mu.Lock()
			defer s.mu.Unlock()
			s.sendFrameLocked(instance, event, payload)
		})
	} else if event == "editor.typography.changed" && s.typography[f.scope.window] != nil {
		s.sendFrameLocked(instance, event, s.typography[f.scope.window])
	}
	return map[string]bool{"ok": true}, nil
}
func (s *PluginService) deliverEvent(scope pluginScope, name string, payload any) {
	cap, known := pluginEventGrants[name]
	if !known {
		return
	}
	if name == "workspace.changed" {
		payload = map[string]any{"context": pluginWorkspace(s.ctx, scope)}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.scope(scope.window) != scope {
		return
	}
	for instance, f := range s.frames {
		if f.scope == scope && f.events[name] {
			s.sendFrameLocked(instance, name, payload)
		}
	}
	for key, w := range s.workers {
		i := s.db.Installed[key]
		if w.scope != scope || !i.featureEnabled("events", name) || cap != "" && !i.granted(scope, cap) {
			continue
		}
		if _, err := w.manifest.Find("events", name); err != nil {
			continue
		}
		s.wg.Go(func() {
			if s.scope(scope.window) != scope || w.ctx.Err() != nil {
				return
			}
			_, err := w.call(w.ctx, "event.deliver", map[string]any{"event": name, "payload": payload}, 3*time.Second)
			if err != nil {
				w.log(err.Error())
			}
		})
	}
}
func (s *PluginService) Event(ctx context.Context, identity, epoch, name, value string) error {
	id, err := s.caller(ctx)
	if err != nil {
		return err
	}
	if name != "workspace.changed" && name != "editor.typography.changed" || len(value) > 2048 || !json.Valid([]byte(value)) {
		return errors.New("不支持的插件事件")
	}
	s.mu.Lock()
	scope := s.scope(id)
	if scope.identity != identity || scope.epoch != epoch || s.closed {
		s.mu.Unlock()
		return errPluginChanged
	}
	if name == "editor.typography.changed" {
		s.typography[id] = json.RawMessage(value)
	}
	s.pruneScopeLocked(scope)
	interested := len(s.frames) > 0 || len(s.workers) > 0
	s.mu.Unlock()
	if interested {
		s.deliverEvent(scope, name, json.RawMessage(value))
	}
	return nil
}
func (a *AppService) pluginAgentChanged(turn *ActiveTurn, state string) {
	s := a.plugins
	if s == nil || turn.windowID <= 0 {
		return
	}
	s.mu.Lock()
	watching := !s.closed && (len(s.workers) > 0 || len(s.frames) > 0)
	s.mu.Unlock()
	if !watching {
		return
	}
	scope := s.scope(turn.windowID)
	if scope.path != turn.workspace || scope.identity == "" {
		return
	}
	s.deliverEvent(scope, "agent.status.changed", map[string]any{"workspaceId": scope.identity, "paneKey": turn.ID, "title": turn.agent, "state": state, "receivedAt": time.Now().UnixMilli()})
}

type PluginStatus struct {
	ID      string  `json:"id"`
	Text    *string `json:"text,omitempty"`
	Tooltip *string `json:"tooltip,omitempty"`
	Visible *bool   `json:"visible,omitempty"`
	Tone    string  `json:"tone,omitempty"`
	Icon    string  `json:"icon,omitempty"`
}

func (w *pluginWorker) updateStatusLocked(params json.RawMessage) (any, error) {
	var v PluginStatus
	if json.Unmarshal(params, &v) != nil || v.Text != nil && utf8.RuneCountInString(*v.Text) > 64 || v.Tooltip != nil && utf8.RuneCountInString(*v.Tooltip) > 256 || len(v.Icon) > 32 || !slices.Contains([]string{"", "neutral", "accent", "success", "warning", "danger"}, v.Tone) {
		return nil, errors.New("状态栏参数无效")
	}
	if _, err := w.manifest.Find("statusBarItems", v.ID); err != nil {
		return nil, err
	}
	n := slices.IndexFunc(w.status, func(item PluginStatus) bool { return item.ID == v.ID })
	if n < 0 {
		w.status = append(w.status, v)
	} else {
		item := &w.status[n]
		if v.Text != nil {
			item.Text = v.Text
		}
		if v.Tooltip != nil {
			item.Tooltip = v.Tooltip
		}
		if v.Visible != nil {
			item.Visible = v.Visible
		}
		if v.Tone != "" {
			item.Tone = v.Tone
		}
		if v.Icon != "" {
			item.Icon = v.Icon
		}
	}
	b, _ := json.Marshal(v)
	return map[string]bool{"ok": true}, w.signal("statusBar.update", b)
}
