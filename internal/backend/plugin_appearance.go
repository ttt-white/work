package backend

import (
	"context"
	"errors"
	"slices"
	"strings"

	"ttjl/work/internal/plugins"
)

// A pack can change the application, terminal and file icons together. Undo
// uses the reverse choices and only succeeds while these slots are unchanged.
type PluginAppearanceChoice struct {
	Kind     string `json:"kind"`
	Expected string `json:"expected"`
	Target   string `json:"target"`
	Hash     string `json:"hash"`
}

func (s *PluginService) SelectAppearance(ctx context.Context, choices []PluginAppearanceChoice) ([]PluginAppearanceChoice, error) {
	if _, err := s.caller(ctx); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.openLocked(); err != nil {
		return nil, err
	}
	return s.selectAppearanceLocked(choices)
}
func (s *PluginService) selectAppearanceLocked(choices []PluginAppearanceChoice) ([]PluginAppearanceChoice, error) {
	if len(choices) < 1 || len(choices) > 3 {
		return nil, errors.New("请选择应用主题、终端配色或文件图标")
	}
	db := s.nextLocked()
	seen := map[string]bool{}
	verified := map[string]plugins.Manifest{}
	undo := make([]PluginAppearanceChoice, 0, len(choices))
	for _, choice := range choices {
		kind := choice.Kind
		if !slices.Contains([]string{"themes", "terminalThemes", "iconThemes"}, kind) || seen[kind] || choice.Expected != db.Selected[kind] {
			return nil, errPluginChanged
		}
		seen[kind] = true
		oldKey, _, _ := strings.Cut(choice.Expected, "/")
		previous := db.Installed[oldKey].Current.Manifest.Hash
		undo = append(undo, PluginAppearanceChoice{Kind: kind, Expected: choice.Target, Target: choice.Expected, Hash: previous})
		if choice.Target == "" {
			delete(db.Selected, kind)
			continue
		}
		key, id, ok := strings.Cut(choice.Target, "/")
		if !ok || id == "" {
			return nil, errPluginChanged
		}
		item, err := s.currentLocked(key, choice.Hash, true)
		if err != nil {
			return nil, err
		}
		if !item.featureEnabled(kind, id) {
			return nil, errPluginFeatureDisabled
		}
		m, ok := verified[key]
		if !ok {
			r, _, err := item.Current.Verify(s.versions)
			if err != nil {
				return nil, err
			}
			m = r.Manifest
			verified[key] = m
		}
		if _, err = m.Find(kind, id); err != nil {
			return nil, err
		}
		db.Selected[kind] = choice.Target
	}
	if err := s.commitLocked(db, "", "已调整插件外观", false); err != nil {
		return nil, err
	}
	return undo, nil
}

// Early versions installed icon packs without selecting one. Only repair a
// verifiable, unambiguous old installation. A manual reset must survive restarts.
func (db *pluginState) migrateIconChoice() bool {
	if db.IconChoiceInitialized {
		return false
	}
	db.IconChoiceInitialized = true
	if db.Selected["iconThemes"] != "" {
		return false
	}
	key, target := "", ""
	for id, item := range db.Installed {
		if !item.Enabled {
			continue
		}
		for _, c := range item.Current.Manifest.Items {
			if c.Kind != "iconThemes" || !item.featureEnabled(c.Kind, c.ID) {
				continue
			}
			if key != "" || item.Current.Manifest.Execution != "data" {
				return false
			}
			key, target = id, id+"/"+c.ID
		}
	}
	if key == "" {
		return false
	}
	installed := false
	for _, line := range db.Logs {
		if strings.HasPrefix(line.Message, "已调整外观 iconThemes") || line.Message == "已调整插件外观" {
			return false
		}
		if line.Key == key && strings.HasPrefix(line.Message, "已安装 ") {
			installed = true
		}
	}
	if !installed {
		return false
	}
	db.Selected["iconThemes"] = target
	db.log(key, "已应用文件图标主题")
	return true
}
