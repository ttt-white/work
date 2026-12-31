package backend

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"golang.org/x/time/rate"
	"ttjl/work/internal/nativeview"
	"ttjl/work/internal/plugins"
)

// Geometry comes from the trusted workbench in CSS pixels. MyGo converts
// top-left window points to the platform's coordinate system.
type PluginNativeBounds struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

type PluginNativeRect struct {
	X          float64              `json:"x"`
	Y          float64              `json:"y"`
	Width      float64              `json:"width"`
	Height     float64              `json:"height"`
	Occlusions []PluginNativeBounds `json:"occlusions,omitempty"`
}

type PluginNativeSession struct {
	ID     string `json:"id"`
	Reason string `json:"reason,omitempty"`
}

// A page outlives React and any one navigation epoch. Keep a terminal state
// after an unexpected exit so remounting the page never reruns a command.
type pluginNativeView struct {
	id, key, hash, panel, instance string
	scope                          pluginScope
	window                         *mygo.Window
	ready                          chan struct{}
	view                           nativeview.Session
	pid                            int32 // Local process identity; never sent to the renderer.
	directory, reason              string
	visible                        bool
	revision                       atomic.Uint64
	retired                        atomic.Bool
	notifications                  *rate.Limiter
}

func (i PluginInstall) trustsNative() bool {
	m := i.Current.Manifest
	return m.Execution == plugins.ExecutionTrustedNative && i.NativeTrustHash != "" && i.NativeTrustHash == m.Hash && i.authorized(plugins.CapabilityNativeView)
}

func (i *PluginInstall) clearNativeTrust() {
	i.NativeTrustHash = ""
	if slices.Contains(i.Grants, PluginGrant{Capability: plugins.CapabilityNativeView}) {
		i.Grants = slices.DeleteFunc(slices.Clone(i.Grants), func(g PluginGrant) bool { return g.Capability == plugins.CapabilityNativeView })
	}
}

func (s *PluginService) hasNativeSessions() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, v := range s.nativeViews {
		if v.reason == "" {
			return true
		}
	}
	return false
}

func (s *PluginService) nativeRunningLocked(key string, scope pluginScope) bool {
	for _, v := range s.nativeViews {
		if v.key == key && v.scope == scope && v.view != nil {
			return true
		}
	}
	return false
}

func (s *PluginService) cleanNativeCacheLocked() {
	entries, _ := os.ReadDir(s.versions)
	for _, e := range entries {
		if e.IsDir() && strings.HasPrefix(e.Name(), ".native-") {
			_ = os.RemoveAll(filepath.Join(s.versions, e.Name()))
		}
	}
}

func (s *PluginService) releaseNativeLocked(v *pluginNativeView) {
	v.revision.Add(1)
	if v.view == nil {
		return
	}
	view, dir := v.view, v.directory
	v.visible, v.view, v.directory = false, nil, ""
	// Close may dispatch to AppKit, which itself calls closeWindow. Never
	// wait for the UI thread while holding the plugin registry lock.
	s.wg.Go(func() {
		_ = view.Close()
		_ = os.RemoveAll(dir)
	})
}

func (s *PluginService) stopNativeLocked(match func(*pluginNativeView) bool) {
	for id, v := range s.nativeViews {
		if match(v) {
			delete(s.nativeViews, id)
			v.retired.Store(true)
			if v.view != nil && !s.closed {
				// A permission may have been revoked in another window. The
				// originating page must not be left with a dead session handle.
				v.signal(v.scope, "closed", "原生插件会话已关闭")
			}
			s.releaseNativeLocked(v)
		}
	}
}

func (s *PluginService) hideNativeLocked(v *pluginNativeView) {
	revision := v.revision.Add(1)
	v.visible = false
	view := v.view
	if view == nil {
		return
	}
	s.wg.Go(func() {
		mygo.RunOnMain(func() {
			if v.revision.Load() == revision && !v.window.IsDestroyed() {
				view.Layout(v.window, ui.Rect{}, false, false)
			}
		})
	})
}

func (r PluginNativeRect) valid() bool {
	valid := func(x, y, w, h float64) bool {
		return x >= -32768 && x <= 32768 && y >= -32768 && y <= 32768 && w > 0 && w <= 32768 && h > 0 && h <= 32768
	}
	if !valid(r.X, r.Y, r.Width, r.Height) || len(r.Occlusions) > 128 {
		return false
	}
	for _, b := range r.Occlusions {
		if !valid(b.X, b.Y, b.Width, b.Height) {
			return false
		}
	}
	return true
}

func (r PluginNativeRect) points(zoom float64) (ui.Rect, []nativeview.Bounds) {
	if zoom <= 0 {
		zoom = 1
	}
	frame := ui.Rect{X: float32(r.X * zoom), Y: float32(r.Y * zoom), W: float32(r.Width * zoom), H: float32(r.Height * zoom)}
	holes := make([]nativeview.Bounds, len(r.Occlusions))
	for j, b := range r.Occlusions {
		holes[j] = nativeview.Bounds{X: b.X * zoom, Y: b.Y * zoom, Width: b.Width * zoom, Height: b.Height * zoom}
	}
	return frame, holes
}

func (s *PluginService) nativeAccessLocked(id int, ref PluginRef, panel string) (pluginScope, PluginInstall, error) {
	scope, i, err := s.resolveLocked(id, ref)
	if err != nil {
		return scope, i, err
	}
	c, err := i.Current.Manifest.FindAsset("leftSidebar", panel)
	if err != nil || c.Frame != plugins.FrameNative || !i.trustsNative() {
		return scope, i, errors.New("请先授权此版本的原生程序在本机运行")
	}
	if !i.featureEnabled("leftSidebar", panel) {
		return scope, i, errPluginFeatureDisabled
	}
	return scope, i, nil
}

func (s *PluginService) reserveNativeLocked(id int, window *mygo.Window, ref PluginRef, panel, instance string) (*pluginNativeView, PluginInstall, bool, error) {
	scope, i, err := s.nativeAccessLocked(id, ref, panel)
	if err != nil {
		return nil, i, false, err
	}
	if instance == "" || len(instance) > 256 || strings.ContainsRune(instance, 0) {
		return nil, i, false, errPluginChanged
	}
	for _, v := range s.nativeViews {
		if v.window == window && v.scope.window == id && v.scope.path == scope.path && v.scope.identity == scope.identity &&
			v.key == ref.Key && v.hash == ref.Hash && v.panel == panel && v.instance == instance {
			return v, i, false, nil
		}
	}
	if len(s.nativeViews) >= 16 {
		return nil, i, false, errors.New("请先关闭其他原生插件页面")
	}
	if s.nativeViews == nil {
		s.nativeViews = make(map[string]*pluginNativeView)
	}
	v := &pluginNativeView{id: rand.Text(), key: ref.Key, hash: ref.Hash, panel: panel, instance: instance,
		scope: scope, window: window, ready: make(chan struct{}), notifications: rate.NewLimiter(1, 4)}
	s.nativeViews[v.id] = v
	return v, i, true, nil
}

func (s *PluginService) NativeOpen(ctx context.Context, ref PluginRef, panel, instance string, rect PluginNativeRect) (PluginNativeSession, error) {
	id, err := s.caller(ctx)
	if err != nil {
		return PluginNativeSession{}, err
	}
	if runtime.GOOS != "darwin" || runtime.GOARCH != "arm64" {
		return PluginNativeSession{}, errors.New("原生插件目前仅支持 Apple 芯片的 Mac")
	}
	if !rect.valid() {
		return PluginNativeSession{}, errPluginChanged
	}
	s.mu.Lock()
	v, i, start, err := s.reserveNativeLocked(id, mygo.CallerWindow(ctx), ref, panel, instance)
	if start {
		s.wg.Add(1)
	}
	s.mu.Unlock()
	if err != nil {
		return PluginNativeSession{}, err
	}
	if start {
		defer s.wg.Done()
		if err = s.launchNative(ctx, v, ref, i); err != nil {
			return PluginNativeSession{}, err
		}
	} else {
		select {
		case <-v.ready:
		case <-ctx.Done():
			return PluginNativeSession{}, ctx.Err()
		case <-s.ctx.Done():
			return PluginNativeSession{}, errPluginDesktop
		}
	}
	s.mu.Lock()
	scope, _, err := s.nativeAccessLocked(id, ref, panel)
	if err != nil || s.nativeViews[v.id] != v {
		if start && v.revision.Load() == 0 {
			s.stopNativeLocked(func(p *pluginNativeView) bool { return p == v })
		}
		s.mu.Unlock()
		return PluginNativeSession{}, errPluginChanged
	}
	v.scope = scope
	result := PluginNativeSession{ID: v.id, Reason: v.reason}
	s.mu.Unlock()
	if result.Reason == "" {
		if err := s.NativeLayout(ctx, v.id, rect, true, true); err != nil {
			return PluginNativeSession{}, err
		}
	}
	return result, nil
}

// Only verified bytes enter the private executable directory. Neither the
// source folder nor the immutable version store ever acquires execute bits.
func (s *PluginService) launchNative(ctx context.Context, v *pluginNativeView, ref PluginRef, i PluginInstall) (err error) {
	var dir string
	var view nativeview.Session
	defer func() {
		if err != nil {
			s.mu.Lock()
			s.stopNativeLocked(func(p *pluginNativeView) bool { return p == v })
			s.mu.Unlock()
			if view != nil {
				_ = view.Close()
			}
			if dir != "" {
				_ = os.RemoveAll(dir)
			}
		}
		close(v.ready)
	}()
	release, t, err := i.Current.Verify(s.versions)
	if err != nil {
		return err
	}
	if release.Manifest.Execution != plugins.ExecutionTrustedNative {
		return errPluginChanged
	}
	spec, err := t.NativeManifest()
	if err != nil {
		return err
	}
	if spec.Platform != runtime.GOOS || spec.Arch != runtime.GOARCH {
		return errors.New("原生程序与当前平台不匹配")
	}
	dir, err = os.MkdirTemp(s.versions, ".native-"+v.hash+"-*")
	if err != nil {
		return err
	}
	exe, err := t.MaterializeNative(dir)
	if err != nil {
		return err
	}
	cwd, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	if i.granted(v.scope, "workspace:read") {
		cwd = v.scope.path
	}
	host, err := nativeview.NewViewHost()
	if err != nil {
		return err
	}
	s.mu.Lock()
	_, _, err = s.nativeAccessLocked(v.scope.window, ref, v.panel)
	s.mu.Unlock()
	if err != nil {
		return err
	}
	err = errPluginChanged
	mygo.RunOnMain(func() {
		if v.retired.Load() || v.window.IsDestroyed() || ctx.Err() != nil {
			return
		}
		// Start hidden; only the latest validated layout may request frames.
		view, err = host.Open(v.window, ui.Rect{}, exe, cwd, func(e nativeview.Event) {
			if e.Kind == "notification" && !v.notifications.Allow() {
				return
			}
			go func() { <-v.ready; s.nativeEvent(v, e) }()
		})
	})
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if v.retired.Load() || ctx.Err() != nil {
		return errPluginChanged
	}
	v.view, v.directory = view, dir
	s.notifyLocked()
	return nil
}

func (s *PluginService) NativeLayout(ctx context.Context, session string, rect PluginNativeRect, visible, focus bool) error {
	id, err := s.caller(ctx)
	if err != nil {
		return err
	}
	if visible && !rect.valid() {
		return errPluginChanged
	}
	s.mu.Lock()
	v := s.nativeViews[session]
	if v == nil || v.scope.window != id || v.window != mygo.CallerWindow(ctx) || v.view == nil || visible && v.scope != s.scope(id) {
		s.mu.Unlock()
		return errPluginChanged
	}
	if visible {
		for _, other := range s.nativeViews {
			if other != v && other.window == v.window && other.visible {
				s.hideNativeLocked(other)
			}
		}
	}
	revision, view := v.revision.Add(1), v.view
	v.visible = visible
	s.mu.Unlock()
	mygo.RunOnMain(func() {
		if v.revision.Load() != revision || v.window.IsDestroyed() {
			return
		}
		if !visible {
			view.Layout(v.window, ui.Rect{}, false, false)
			return
		}
		frame, holes := rect.points(v.window.Page().ZoomFactor())
		view.Layout(v.window, frame, true, focus)
		view.Occlude(holes)
	})
	return nil
}

// Explicit page close only. Page-cache eviction uses NativeLayout(false).
func (s *PluginService) NativeClose(ctx context.Context, session string) error {
	id, err := s.caller(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	v := s.nativeViews[session]
	if v == nil {
		return nil
	}
	if v.scope.window != id || v.window != mygo.CallerWindow(ctx) {
		return errPluginChanged
	}
	s.stopNativeLocked(func(p *pluginNativeView) bool { return p == v })
	s.notifyLocked()
	return nil
}

func (s *PluginService) nativeEvent(v *pluginNativeView, e nativeview.Event) {
	s.mu.Lock()
	if s.nativeViews[v.id] != v || s.closed || v.view == nil {
		s.mu.Unlock()
		return
	}
	scope := v.scope
	switch e.Kind {
	case "notification":
		i := s.db.Installed[v.key]
		s.mu.Unlock()
		var p struct{ Title, Body string }
		if i.trustsNative() && i.has("notifications:show") && len(e.Message) <= 32<<10 && json.Unmarshal([]byte(e.Message), &p) == nil {
			_, _ = showPluginNotification(s.ctx, i, workerText(p.Title, 253), workerText(p.Body, 1021))
		}
		return
	case "ended", "crashed", "closed":
		v.reason = "原生插件会话已结束"
		if e.Kind == "crashed" {
			v.reason = "原生插件意外退出"
			if e.Message != "" {
				v.reason = workerText(e.Message, 512)
			}
			s.logLocked(v.key, v.reason)
		}
		e.Message = v.reason
		s.releaseNativeLocked(v)
		s.notifyLocked()
	case "presented":
		v.pid = e.PID
	default:
		s.mu.Unlock()
		return
	}
	s.mu.Unlock()
	v.signal(scope, e.Kind, e.Message)
}

func (v *pluginNativeView) signal(scope pluginScope, kind, message string) {
	if v.window == nil || v.window.IsDestroyed() {
		return
	}
	data, _ := json.Marshal(map[string]string{"kind": kind, "id": v.id, "message": message})
	_ = PluginSignaled.Emit(v.window, PluginSignal{Key: v.key, Hash: v.hash, Type: "native", Data: string(data), Epoch: scope.epoch, Identity: scope.identity, Instance: v.instance})
}
