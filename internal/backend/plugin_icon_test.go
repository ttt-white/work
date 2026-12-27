package backend

import (
	"os"
	"path/filepath"
	"testing"

	"ttjl/work/internal/plugins"
)

func TestPluginLegacyIconChoice(t *testing.T) {
	s := pluginTestService(t)
	folder := t.TempDir()
	for name, content := range map[string]string{
		"work-plugin.json": `{"manifestVersion":2,"execution":"data","id":"minimal-icons","name":"Minimal Icons","version":"2.1.0","engines":{"work":">=1.4.0"},"contributes":{"iconThemes":[{"id":"minimal","title":"Minimal","path":"icons.json"}]},"capabilities":[]}`,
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
	db := s.nextLocked()
	db.IconChoiceInitialized = false
	if err := s.persistLocked(db); err != nil {
		t.Fatal(err)
	}
	reload := func(expected string) {
		t.Helper()
		s.loaded = false
		if err := s.openLocked(); err != nil {
			t.Fatal(err)
		}
		if !s.db.IconChoiceInitialized || s.db.Selected["iconThemes"] != expected {
			t.Fatalf("expected %q, got %v", expected, s.db.Selected)
		}
	}
	reload(target)
	if _, err := s.selectAppearanceLocked([]PluginAppearanceChoice{{Kind: "iconThemes", Expected: target}}); err != nil {
		t.Fatal(err)
	}
	reload("")
	for _, tc := range []string{"manual-reset", "other-choice", "ambiguous", "disabled", "no-history", "already-migrated"} {
		t.Run(tc, func(t *testing.T) {
			old := s.nextLocked()
			old.IconChoiceInitialized = false
			old.Logs = []PluginLog{{Key: key, Message: "已安装 2.1.0"}}
			expected := ""
			switch tc {
			case "manual-reset":
				old.log(key, "已调整外观 iconThemes ")
			case "other-choice":
				expected = "another/choice"
				old.Selected["iconThemes"] = expected
			case "ambiguous":
				old.Installed["other.icons"] = old.Installed[key]
			case "disabled":
				item := old.Installed[key]
				item.Enabled = false
				old.Installed[key] = item
			case "no-history":
				old.Logs = nil
			case "already-migrated":
				old.IconChoiceInitialized = true
			}
			if old.migrateIconChoice() || old.Selected["iconThemes"] != expected {
				t.Fatalf("changed icon choice: %v", old.Selected)
			}
		})
	}
}
