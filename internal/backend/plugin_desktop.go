package backend

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"sync/atomic"

	"ttjl/work/internal/desktoptest"
)

const desktopTestCapability = "testing:desktop"

// The Go workbench and iframe transport both limit the side panel to
// read-only progress and stopping a batch. There is no per-control RPC.
func desktopTestMethod(surface, method string) bool {
	switch method {
	case "testing.runs.get", "testing.runs.stop":
		return isPanelSurface(surface)
	case "testing.drafts.importSelection", "testing.desktop.status", "testing.desktop.select", "testing.desktop.read", "testing.desktop.close", "testing.desktop.retryRecord",
		"testing.assets.list", "testing.assets.save", "testing.assets.delete", "testing.runs.preview", "testing.runs.start", "testing.reports.list", "testing.replay.list":
		return surface == "leftSidebar"
	}
	return false
}
func (s *PluginService) desktopOwnerLocked(instance string, frame pluginFrame, i PluginInstall) (desktoptest.Owner, error) {
	scope := frame.scope
	if s.desktopTests == nil || scope.identity == "" || frame.react || frame.storageField != "" || !isPanelSurface(frame.surface) ||
		i.Current.Manifest.Execution != "sandboxed-ui" || !i.has(desktopTestCapability) || !i.featureEnabled(frame.surface, frame.entry) ||
		s.closed || s.scope(scope.window) != scope {
		return desktoptest.Owner{}, errPluginChanged
	}
	// Updating a package keeps its records but invalidates sessions. Moving to a
	// different installation source or project starts an independent library.
	src := i.Current.Source
	src.Commit = ""
	raw, _ := json.Marshal([]any{scope.identity, scope.path, frame.key, src})
	hash := sha256.Sum256(raw)
	revision := s.revisions[frame.key]
	if frame.desktopRevoked == nil {
		frame.desktopRevoked = new(atomic.Bool)
		s.frames[instance] = frame
	}
	owner := desktoptest.Owner{Scope: hex.EncodeToString(hash[:]), Frame: instance, Hash: frame.hash, Plugin: frame.key, Epoch: scope.epoch, Generation: frame.desktopEpoch, Granted: i.granted(scope, desktopTestCapability)}
	owner.Revoked = frame.desktopRevoked.Load
	owner.Valid = func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		f, ok := s.frames[instance]
		active, err := s.currentLocked(frame.key, frame.hash, true)
		return !s.closed && ok && err == nil && f.scope == scope && f.surface == frame.surface && f.key == frame.key && f.hash == frame.hash && f.entry == frame.entry &&
			f.desktopEpoch == frame.desktopEpoch && s.revisions[frame.key] == revision && s.scope(scope.window) == scope && active.featureEnabled(f.surface, f.entry) && active.granted(scope, desktopTestCapability)
	}
	owner.Changed = func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.closed {
			return
		}
		for id, f := range s.frames {
			if f.key == frame.key && f.hash == frame.hash && f.scope.path == scope.path && f.scope.identity == scope.identity && isPanelSurface(f.surface) && s.db.Installed[f.key].granted(f.scope, desktopTestCapability) {
				s.sendFrameLocked(id, "testing.runs.changed", struct{}{})
			}
		}
	}
	return owner, nil
}

// ResolveDesktopReview is only reachable from the trusted Work renderer. The
// frame bridge withholds the picker list and review ticket from the sandbox.
func (s *PluginService) ResolveDesktopReview(ctx context.Context, instance, ticket, choice string, approved bool) (string, error) {
	id, err := s.caller(ctx)
	if err != nil {
		return "", err
	}
	return s.resolveDesktopReview(id, instance, ticket, choice, approved)
}
func (s *PluginService) resolveDesktopReview(id int, instance, ticket, choice string, approved bool) (string, error) {
	s.mu.Lock()
	frame, ok := s.frames[instance]
	if !ok || frame.surface != "leftSidebar" || frame.scope.window != id || strings.TrimSpace(ticket) == "" || len(ticket) > 128 || len(choice) > 128 {
		s.mu.Unlock()
		return "", errPluginChanged
	}
	install, err := s.currentLocked(frame.key, frame.hash, true)
	if err != nil {
		s.mu.Unlock()
		return "", err
	}
	owner, err := s.desktopOwnerLocked(instance, frame, install)
	s.mu.Unlock()
	if err != nil {
		return "", err
	}
	result, err := s.desktopTests.Resolve(owner, ticket, choice, approved)
	if err != nil {
		return "", err
	}
	b, err := json.Marshal(result)
	return string(b), err
}

// Hiding a cached menu page invalidates in-flight requests even if the iframe
// stops responding. The instance survives solely so the draft can be edited.
func (s *PluginService) HideDesktopFrame(ctx context.Context, instance string) error {
	id, err := s.caller(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if f, ok := s.frames[instance]; ok && f.scope.window == id && f.surface == "leftSidebar" {
		s.invalidateDesktopLocked(instance, f)
		return nil
	}
	return errors.New("本机测试页面已关闭")
}
func (s *PluginService) invalidateDesktopLocked(instance string, f pluginFrame) {
	if s.desktopTests == nil {
		return
	}
	f.desktopEpoch++
	if f.desktopRevoked != nil {
		f.desktopRevoked.Store(true)
		f.desktopRevoked = nil
	}
	s.frames[instance] = f
	s.desktopTests.Detach(instance)
}
