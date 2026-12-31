package backend

import (
	"os"
	"path/filepath"
	"testing"

	"ttjl/work/internal/plugins"
)

func TestPluginIconChoicePersists(t *testing.T) {
	s := pluginTestService(t)
	folder := t.TempDir()
	for name, content := range map[string]string{
		"work-plugin.json": `{"manifestVersion":0,"pluginApi":0,"execution":"data","id":"minimal-icons","name":"Minimal Icons","version":"2.1.0","engines":{"work":">=0.1.0"},"contributes":{"iconThemes":[{"id":"minimal","title":"Minimal","path":"icons.json"}]},"capabilities":[]}`,
		"icons.json":       `{"schemaVersion":1,"icons":{"file":"file.svg"}}`,
		"file.svg":         `<svg xmlns="http://www.w3.org/2000/svg"><path stroke="currentColor"/></svg>`,
	} {
		if err := os.WriteFile(filepath.Join(folder, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	r := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: folder})
	key := r.Manifest.Key
	target := key + "/minimal"
	if _, err := s.selectAppearanceLocked([]PluginAppearanceChoice{{Kind: "iconThemes", Target: target, Hash: r.Manifest.Hash}}); err != nil {
		t.Fatal(err)
	}
	reload := func(expected string) {
		t.Helper()
		s.loaded = false
		if err := s.openLocked(); err != nil {
			t.Fatal(err)
		}
		if s.db.Selected["iconThemes"] != expected {
			t.Fatalf("expected %q, got %v", expected, s.db.Selected)
		}
	}
	reload(target)
	if _, err := s.selectAppearanceLocked([]PluginAppearanceChoice{{Kind: "iconThemes", Expected: target}}); err != nil {
		t.Fatal(err)
	}
	reload("")
}
