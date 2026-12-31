package plugins

import (
	"strings"
	"testing"
)

func TestAutomationActionDeclarations(t *testing.T) {
	const manifest = `{"manifestVersion":0,"pluginApi":0,"id":"actions","name":"Actions","version":"1.0.0","engines":{"work":">=0.1.0"},"execution":"sandboxed-ui","capabilities":["storage:own"],"contributes":{"panels":[{"id":"example","title":"Demo","entry":"panel.html","frame":"iframe"}]},"automationActions":[`
	const receive = `{"id":"receipt","title":"保存结果","handler":"storage.receive"}`
	for name, actions := range map[string]string{
		"valid":              receive,
		"unknown":            strings.Replace(receive, "storage.receive", "unknown", 1),
		"missing capability": strings.Replace(receive, "storage.receive", "worklog.summarize", 1),
		"duplicate":          receive + "," + receive,
		"invalid id":         strings.Replace(receive, "receipt", "invalid/id", 1),
	} {
		t.Run(name, func(t *testing.T) {
			tree := &Tree{Files: map[string][]byte{"work-plugin.json": []byte(manifest + actions + "]}"), "panel.html": []byte("<main></main>")}}
			m, err := Parse(tree, "")
			if name != "valid" {
				if err == nil {
					t.Fatal("invalid action accepted", actions)
				}
				return
			}
			if err != nil || len(m.Problems) > 0 {
				t.Fatal(m.Problems, err)
			}
			c, err := m.Find("automationActions", "receipt")
			if err != nil || c.Action != "storage.receive" {
				t.Fatal(c, err)
			}
		})
	}
}
