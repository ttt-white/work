package backend

import (
	"context"
	"errors"
	"maps"
	"strings"

	"ttjl/work/internal/plugins"
)

var errPluginFeatureDisabled = errors.New("该功能已关闭，请在插件详情中启用")

// A menu page and its sidebar panel share a contribution ID, but are independent
// features. Settings have their own editor and shortcuts follow their command.
func featureDefaults(m plugins.Manifest) map[string]bool {
	features := make(map[string]bool)
	add := func(kind, id string, enabled *bool) {
		features[kind+"/"+id] = enabled == nil || *enabled
	}
	for _, task := range m.Tasks {
		add("chat", task.ID, task.DefaultEnabled)
	}
	for _, item := range m.Items {
		if item.Kind == "settings" || item.Kind == "keybindings" {
			continue
		}
		add(item.Kind, item.ID, item.DefaultEnabled)
		if item.Kind == "panels" && item.LeftSidebarTitle != "" {
			add("leftSidebar", item.ID, item.LeftSidebarDefaultEnabled)
		}
	}
	return features
}

// Keep the user's choices for surviving entries, including an explicit opt-in
// to a feature that was originally off. Only new entries take package defaults.
func disabledFeatures(m plugins.Manifest, previous PluginInstall) map[string]bool {
	old := featureDefaults(previous.Current.Manifest)
	disabled := make(map[string]bool)
	for name, enabled := range featureDefaults(m) {
		if _, exists := old[name]; exists {
			enabled = !previous.DisabledFeatures[name]
		}
		if !enabled {
			disabled[name] = true
		}
	}
	return disabled
}

func (i PluginInstall) featureEnabled(kind, id string) bool {
	return !i.DisabledFeatures[kind+"/"+id]
}

func (s *PluginService) SetFeatureEnabled(ctx context.Context, key, hash, kind, id string, enabled bool) error {
	if _, err := s.caller(ctx); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.setFeatureEnabledLocked(key, hash, kind, id, enabled)
}

func (s *PluginService) setFeatureEnabledLocked(key, hash, kind, id string, enabled bool) error {
	i, err := s.currentLocked(key, hash, true)
	if err != nil {
		return err
	}
	name := kind + "/" + id
	if i.Current.Manifest.Execution == plugins.ExecutionTrustedNative && kind == "panels" {
		return errors.New("原生视图仅支持左侧菜单独立页面")
	}
	if _, ok := featureDefaults(i.Current.Manifest)[name]; !ok || strings.Contains(kind, "/") {
		return errors.New("插件功能不存在")
	}
	if i.featureEnabled(kind, id) == enabled {
		return nil
	}
	db := s.nextLocked()
	i.DisabledFeatures = maps.Clone(i.DisabledFeatures)
	message := "已启用功能 "
	if enabled {
		delete(i.DisabledFeatures, name)
	} else {
		if i.DisabledFeatures == nil {
			i.DisabledFeatures = make(map[string]bool)
		}
		i.DisabledFeatures[name] = true
		message = "已关闭功能 "
		if db.Selected[kind] == key+"/"+id {
			delete(db.Selected, kind)
		}
	}
	db.Installed[key] = i
	if err := s.commitLocked(db, key, message+name, false); err != nil {
		return err
	}
	// Retire just this entry after the write succeeds. Other frames may have
	// unsaved changes and still need their shared Worker and project grants.
	if !enabled {
		if kind == "leftSidebar" {
			s.stopNativeLocked(func(v *pluginNativeView) bool { return v.key == key && v.panel == id })
		}
		// A rapid off/on must not revive an in-flight file read.
		if kind == "mcpServers" || kind == "previewProviders" {
			s.revisions[key]++
		}
		if kind == "automationActions" {
			s.revokeActionsLocked(key, id)
		}
		s.invalidateFramesLocked(func(f pluginFrame) bool {
			return f.key == key && f.surface == kind && f.entry == id
		})
		for token, request := range s.pending {
			if request.key == key && request.op.featureKind() == kind && request.op.Command == id {
				s.retireLocked(token)
			}
		}
		if kind == "customEditors" {
			s.stopEditorsLocked(func(r pluginPending) bool { return r.key == key && r.op.Command == id })
		}
	}
	return nil
}

func (op PluginOperation) featureKind() string {
	switch op.Kind {
	case "react":
		return op.Surface
	case "agent", "automation":
		return "chat"
	case "command":
		return "commands"
	case "open", "save":
		return "customEditors"
	case "create":
		return "newFiles"
	}
	return ""
}
