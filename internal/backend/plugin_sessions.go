package backend

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"os"
	"time"
)

var errPluginSession = errors.New("会话已变更或引用已失效，请刷新会话列表后重试")

type pluginSessionFrameKey struct{}

// The frame owns only the most recent list, never transcript contents. Even
// reusing an instance name after detach creates a different owner.
type pluginSessionRefs struct {
	instance string
	revision uint64
	expires  time.Time
	targets  map[string]pluginSessionTarget
}

type pluginSessionTarget struct {
	id, agent, path string
	updatedAt       int64
}

func canListPluginSessions(i PluginInstall) bool {
	m := i.Current.Manifest
	return i.Trusted && m.Service != nil && m.Main != "" && i.has("chat:read")
}

func (s *PluginService) sessionFrameLocked(ctx context.Context, scope pluginScope, key, hash string, refs *pluginSessionRefs) bool {
	if refs == nil || ctx.Err() != nil || s.closed {
		return false
	}
	f := s.frames[refs.instance]
	if f.sessions != refs || f.key != key || f.hash != hash || f.scope != scope || s.scope(scope.window) != scope {
		return false
	}
	i, err := s.currentLocked(key, hash, true)
	return err == nil && canListPluginSessions(i) && i.granted(scope, "chat:read") && i.featureEnabled(f.surface, f.entry) && (!f.react || i.trustsReact())
}

func (s *PluginService) listPluginSessions(ctx context.Context, scope pluginScope, w *pluginWorker) ([]map[string]any, error) {
	window := executionWindow(ctx)
	if scope.window < 0 || window == nil {
		return nil, errPluginDesktop
	}
	refs, _ := ctx.Value(pluginSessionFrameKey{}).(*pluginSessionRefs)
	key, hash := w.manifest.Key, w.manifest.Hash
	valid := func() bool {
		return s.workers[key] == w && w.ctx.Err() == nil && s.windows[scope.window] == window && s.sessionFrameLocked(ctx, scope, key, hash, refs)
	}
	s.mu.Lock()
	active := valid()
	revision := s.revisions[key]
	s.mu.Unlock()
	if !active {
		return nil, errPluginChanged
	}
	records, err := s.app.scanProjectSessions(ctx, scope.path, 250, func(file *os.File, c SessionCandidate) (SessionRecord, bool) {
		return ParseSessionPreview(file, c)
	})
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !valid() || s.revisions[key] != revision {
		return nil, errPluginChanged
	}
	now := time.Now()
	previous := make(map[pluginSessionTarget]string, len(refs.targets))
	if refs.revision == revision && now.Before(refs.expires) {
		for token, target := range refs.targets {
			previous[target] = token
		}
	}
	refs.revision, refs.expires = revision, now.Add(15*time.Minute)
	refs.targets = make(map[string]pluginSessionTarget, len(records))
	out := make([]map[string]any, 0, len(records))
	for _, r := range records {
		messages := make([]SessionMessagePreview, 0, 4)
		for _, m := range r.Messages {
			if m.Role == "user" || m.Role == "assistant" {
				text := []rune(m.Text)
				m.Text = string(text[:min(len(text), 200)])
				messages = append(messages, m)
			}
		}
		if len(messages) == 0 {
			continue
		}
		target := pluginSessionTarget{r.ID, r.Agent, r.FilePath, r.UpdatedAt}
		token := previous[target]
		if token == "" {
			token = rand.Text()
		}
		refs.targets[token] = target
		out = append(out, map[string]any{
			"sessionRef": token, "id": r.ID, "agent": r.Agent, "title": workerText(r.Title, 160),
			"projectPath": r.ProjectPath, "messages": messages[max(0, len(messages)-4):],
		})
	}
	return out, nil
}

// Only the workbench resolves a reference to a record. Neither the public
// panel method list nor the Worker dispatcher exposes this private operation.
func (s *PluginService) resolvePluginSession(ctx context.Context, scope pluginScope, ref PluginRef, instance, surface, raw string) (SessionRecord, error) {
	var input map[string]string
	if len(raw) > 256 || json.Unmarshal([]byte(raw), &input) != nil || len(input) != 1 || input["sessionRef"] == "" {
		return SessionRecord{}, errPluginSession
	}
	token := input["sessionRef"]
	lookup := func() (pluginSessionTarget, bool) {
		s.mu.Lock()
		defer s.mu.Unlock()
		f := s.frames[instance]
		refs := f.sessions
		if !f.react || f.surface != surface || !isPanelSurface(surface) || !s.sessionFrameLocked(ctx, scope, ref.Key, ref.Hash, refs) || refs.revision != s.revisions[ref.Key] || !time.Now().Before(refs.expires) {
			return pluginSessionTarget{}, false
		}
		target, ok := refs.targets[token]
		return target, ok
	}
	target, ok := lookup()
	if !ok {
		return SessionRecord{}, errPluginSession
	}
	// Reopen only the host-selected file under an allowed session root. Never
	// fall back to another log by title or ID if the original disappeared.
	candidate := SessionCandidate{Agent: target.agent, Path: target.path}
	record, ok, _ := readSessionSummary(candidate, nil, func(file *os.File, c SessionCandidate) (SessionRecord, bool) {
		return ParseSessionPreview(file, c)
	})
	if !ok || record.ID != target.id || record.ProjectPath != scope.path || record.UpdatedAt != target.updatedAt {
		return SessionRecord{}, errPluginSession
	}
	if current, valid := lookup(); !valid || current != target {
		return SessionRecord{}, errPluginSession
	}
	return record, nil
}
