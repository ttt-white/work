package plugins

import (
	"strings"
	"testing"
)

func TestBuildActionRequiresWorkerPermissionAndInterface(t *testing.T) {
	const manifest = `{"manifestVersion":0,"pluginApi":0,"id":"local-build","name":"Build","version":"1.0.0","engines":{"work":">=0.1.0"},"execution":"trusted-worker","main":"worker.mjs","capabilities":["storage:own","build:automation"],"automationActions":[{"id":"pipeline","title":"Build","handler":"build.pipeline"}]}`
	for name, text := range map[string]string{
		"valid":              manifest,
		"legacy":             strings.Replace(manifest, ">=0.1.0", ">=1.0.0", 1),
		"missing permission": strings.Replace(manifest, `,"build:automation"`, "", 1),
		"no storage":         strings.Replace(manifest, `"storage:own",`, "", 1),
		"sandbox":            strings.Replace(manifest, `"trusted-worker","main":"worker.mjs"`, `"sandboxed-ui"`, 1),
	} {
		t.Run(name, func(t *testing.T) {
			tree := &Tree{Files: map[string][]byte{"work-plugin.json": []byte(text), "worker.mjs": []byte("export function activate(){}")}}
			m, err := Parse(tree, "")
			if name == "valid" {
				if err != nil || len(m.Problems) > 0 {
					t.Fatal(err, m.Problems)
				}
			} else if err == nil {
				t.Fatal("invalid declaration accepted")
			}
		})
	}
}

func TestAutomationWorkerManifest(t *testing.T) {
	const valid = `{"manifestVersion":0,"pluginApi":0,"id":"daily","name":"Daily","version":"1.0.0","engines":{"work":">=0.1.0"},"execution":"trusted-worker","main":"worker.mjs","capabilities":["automation:run"],"automationActions":[{"id":"daily","title":"Daily","handler":"worker.run"}]}`
	for i, raw := range []string{valid, strings.Replace(valid, ">=0.1.0", ">=1.0.0", 1), strings.Replace(valid, "automation:run", "automation:write", 1), strings.Replace(valid, "worker.run", "worker.unknown", 1), strings.Replace(valid, `"trusted-worker","main":"worker.mjs"`, `"sandboxed-ui"`, 1)} {
		m, err := Parse(&Tree{Files: map[string][]byte{"work-plugin.json": []byte(raw), "worker.mjs": []byte("export function activate(){}")}}, "")
		if (err == nil && len(m.Problems) == 0) != (i == 0) {
			t.Fatal(i, err, m.Problems)
		}
	}
}
