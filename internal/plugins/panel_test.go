package plugins

import (
	"strings"
	"testing"
)

func TestLeftSidebarPanel(t *testing.T) {
	const base = `{"manifestVersion":0,"pluginApi":0,"id":"tracker","name":"Tracker","version":"1.0.0","engines":{"work":">=0.1.0"},"execution":"sandboxed-ui","contributes":{"panels":[{"id":"board","title":"Board","entry":"index.html","leftSidebarTitle":"Ignored","leftSidebarEntry":"missing.html"},{"id":"detail","title":"Detail","entry":"index.html"}]}`
	tree := Tree{Files: map[string][]byte{"index.html": []byte("<main></main>")}}
	setSidebar := func(entries string) {
		tree.Files["work-plugin.json"] = []byte(base + `,"leftSidebar":` + entries + `}`)
	}
	tree.Files["work-plugin.json"] = []byte(base + "}")
	check := func(title string) {
		t.Helper()
		m, err := Parse(&tree, "")
		if err != nil || len(m.Problems) != 0 || len(m.Items) != 2 || len(m.Capabilities) != 0 || m.Items[0].Title != "Board" || m.Items[0].LeftSidebarTitle != title || m.Items[0].LeftSidebarEntry != "" || m.Items[1].LeftSidebarTitle != "" {
			t.Fatalf("panel titles or permissions changed: %v %+v", err, m)
		}
	}
	check("")
	setSidebar(`[{"panel":"board","title":" Tapd "}]`)
	check("Tapd")
	shared, _ := Parse(&tree, "")
	link, err := shared.FindAsset("leftSidebar", "board")
	if err != nil || link.Entry != "index.html" {
		t.Fatal("default must reuse the panel", link, err)
	}
	if _, err := shared.FindAsset("leftSidebar", "detail"); err == nil {
		t.Fatal("undeclared page exposed")
	}
	tree.Files["full/page.html"] = []byte(`<script src="./page.js"></script>`)
	tree.Files["full/page.js"] = []byte("window.view='page'")
	tree.Files["broken.html"] = []byte{0xff}
	setSidebar(`[{"panel":"board","title":"Page","entry":"full/page.html"}]`)
	split, err := Parse(&tree, "")
	if err != nil || len(split.Items) != 2 || len(split.Capabilities) != 0 {
		t.Fatal(split, err)
	}
	for surface, expected := range map[string]string{"leftSidebar": "window.view='page'", "panels": "<main></main>"} {
		item, err := split.FindAsset(surface, "board")
		if err != nil || item.Kind != "panels" || item.ID != "board" {
			t.Fatal(item, err)
		}
		body, err := tree.Asset(item)
		if err != nil || !strings.Contains(body, expected) {
			t.Fatalf("%s: %s %v", surface, body, err)
		}
	}
	for _, entries := range []string{
		`[{"panel":"board","title":"Test","entry":null}]`,
		`[{"panel":"board","title":"Test","entry":42}]`,
		`[{"panel":"board","title":"Test","entry":""}]`,
		`[{"panel":"board","title":"Test","entry":"broken.html"}]`,
		`[{"panel":"board","title":"Test","entry":"full/page.js"}]`,
		`[{"panel":"board","title":"Test","entry":"http://host/page.html"}]`,
		`[{"panel":"board","title":"Test","entry":"../index.html"}]`,
		`[{"panel":"board","title":"Test","entry":"/index.html"}]`,
		`[{"panel":"board","title":"Test","entry":"full/../index.html"}]`,
		`[{"panel":"missing","title":"Test"}]`,
		`[{"panel":"board","title":" "}]`,
		`[{"panel":"board","title":"Bad\nname"}]`,
		`[{"panel":"board","title":"A"},{"panel":"board","title":"B"}]`,
		`[{"panel":"board","title":"Test","entry":"missing.html"}]`,
	} {
		setSidebar(entries)
		if _, err := Parse(&tree, ""); err == nil {
			t.Errorf("accepted invalid left sidebar declaration %s", entries)
		}
	}
}

func TestPanelFiles(t *testing.T) {
	const entry = "panel/index.html"
	const original = "<!-- <script src='x.js'></script> --><script>let x = 'a & b'</script><textarea><link rel=stylesheet href=x></textarea>"
	tree := Tree{Files: map[string][]byte{
		entry:           []byte(original),
		"panel/ui.css":  []byte("body{color:var(--work-foreground)}"),
		"panel/app.js":  []byte("import {title} from '../lib/model.mjs';document.title=title"),
		"lib/model.mjs": []byte("export const title = '来自插件</script>界面'"),
	}}
	if out, err := tree.panelHTML(entry); err != nil || out != original {
		t.Fatal(out, err)
	}
	tree.Files[entry] = []byte(original + "<link href='./ui.css' rel='stylesheet'><main></main><script type=module src='app.js'>ignored</script>")
	out, err := tree.panelHTML(entry)
	if err != nil || !strings.HasPrefix(out, original) || !strings.Contains(out, "<style>body{color:") || !strings.Contains(out, "document.title") || strings.Contains(out, "ignored") || strings.Count(out, "</script>") != 3 {
		t.Fatal(out, err)
	}
	for _, name := range []string{"https://example.org/x.js", "//example.org/x.js", "file:///tmp/app.js", "../../app.js", "%2e%2e/%2e%2e/app.js", "/app.js", "missing.js"} {
		tree.Files[entry] = []byte("<script type=module src='" + name + "'></script>")
		if _, err := tree.panelHTML(entry); err == nil {
			t.Errorf("loaded %q", name)
		}
	}
	tree.Files[entry] = []byte("<script type=module src='./app.js'></script>")
	for _, ref := range []string{"node:fs", "no-module", "./absent.js", "../../app.js", "https://example.org/lib.mjs"} {
		tree.Files["panel/app.js"] = []byte("import '" + ref + "'")
		if _, err := tree.panelHTML(entry); err == nil {
			t.Errorf("imported %q", ref)
		}
	}
}

func TestReactPanelEntries(t *testing.T) {
	const mixed = `{"manifestVersion":0,"pluginApi":0,"id":"notes","name":"Notes","version":"1.0.0","execution":"trusted-ui","engines":{"work":">=0.1.0"},"contributes":{"panels":[{"id":"note","title":"Note","frame":"iframe","entry":"panel.html"}]},"leftSidebar":[{"panel":"note","title":"Notes","frame":"react","entry":"page.mjs"}]}`
	tree := Tree{Hash: "snapshot", Files: map[string][]byte{"panel.html": []byte("<main>panel</main>"), "page.mjs": []byte("export default function create(){}"), "second.js": []byte("export default function other(){}")}}
	parse := func(text string) (Manifest, error) {
		tree.Files["work-plugin.json"] = []byte(text)
		return Parse(&tree, "")
	}
	panelReact := strings.Replace(mixed, `"frame":"iframe","entry":"panel.html"`, `"frame":"react","entry":"second.js"`, 1)
	for _, tc := range []struct{ manifest, right, left string }{
		{mixed, "panel.html", "page.mjs"},
		{panelReact, "second.js", "page.mjs"},
		{strings.Replace(panelReact, `,"frame":"react","entry":"page.mjs"`, "", 1), "second.js", "second.js"},
		{strings.Replace(panelReact, `"frame":"react","entry":"page.mjs"`, `"frame":"iframe","entry":"panel.html"`, 1), "second.js", "panel.html"},
	} {
		m, err := parse(tc.manifest)
		if err != nil || len(m.Problems) > 0 {
			t.Fatalf("%s: %v %v", tc.manifest, err, m.Problems)
		}
		for surface, entry := range map[string]string{"panels": tc.right, "leftSidebar": tc.left} {
			c, err := m.FindAsset(surface, "note")
			if err != nil || c.Entry != entry {
				t.Fatal(surface, c, err)
			}
			html, htmlErr := tree.Asset(c)
			js, jsErr := tree.ReactModule(m, surface, "note")
			if entry == "panel.html" {
				if htmlErr != nil || html == "" || jsErr == nil || js != "" {
					t.Fatal("expected iframe", htmlErr, jsErr)
				}
			} else if c.Frame != "react" || htmlErr == nil || html != "" || jsErr != nil || js != string(tree.Files[entry]) {
				t.Fatal("expected React only", c, htmlErr, jsErr)
			}
		}
		m.Hash = "different"
		if _, err := tree.ReactModule(m, "leftSidebar", "note"); err == nil {
			t.Fatal("stale snapshot accepted")
		}
	}
	for _, invalid := range []string{
		strings.Replace(mixed, "trusted-ui", "sandboxed-ui", 1),
		strings.Replace(mixed, "trusted-ui", "trusted-worker", 1),
		strings.Replace(mixed, "page.mjs", "panel.html", 1),
		strings.Replace(mixed, "page.mjs", "missing.mjs", 1),
		strings.Replace(mixed, "page.mjs", "../page.mjs", 1),
		strings.Replace(mixed, "page.mjs", "https://example.org/page.mjs", 1),
		strings.Replace(mixed, `"react"`, `"unknown"`, 1),
		strings.Replace(mixed, `"iframe"`, `"react"`, 1),
		strings.Replace(mixed, `"panels"`, `"customEditors"`, 1),
		strings.Replace(mixed, `"contributes"`, `"capabilities":["worklog:manage"],"contributes"`, 1),
	} {
		if _, err := parse(invalid); err == nil {
			t.Fatalf("invalid React manifest accepted: %s", invalid)
		}
	}
}

func TestDeclarativePanelEntries(t *testing.T) {
	const base = `{"manifestVersion":0,"pluginApi":0,"id":"notes","name":"Notes","version":"1.0.0","execution":"declarative","engines":{"work":">=0.1.0"},"capabilities":["storage:own"],"contributes":{"panels":[{"id":"notes","title":"Note","frame":"declarative","entry":"view.json"}]},"leftSidebar":[{"panel":"notes","title":"Notes"}]}`
	const note = `{"view":"note","title":"便签","field":"note"}`
	tree := Tree{Hash: "checked", Files: map[string][]byte{"panel.html": []byte("hello")}}
	parse := func(manifest, view string) (Manifest, error) {
		tree.Files["view.json"] = []byte(view)
		tree.Files["work-plugin.json"] = []byte(manifest)
		return Parse(&tree, "")
	}
	for _, view := range []string{note, `{"view":"list","title":"清单","field":"todos","placeholder":"新增"}`, `{"view":"form","title":"设置","field":"prefs","fields":[{"id":"active","label":"启用","type":"switch"}]}`, `{"view":"dashboard","title":"摘要","field":"stats","fields":[{"id":"open","label":"未完成"}]}`} {
		m, err := parse(base, view)
		if err != nil || len(m.Problems) > 0 {
			t.Fatal(err, m.Problems)
		}
		for _, surface := range []string{"leftSidebar", "panels"} {
			c, err := m.FindAsset(surface, "notes")
			if err != nil || c.Frame != "declarative" {
				t.Fatal(c, err)
			}
			body, err := tree.Asset(c)
			if err != nil || body != view {
				t.Fatal(body, err)
			}
			if _, err := tree.ReactModule(m, surface, "notes"); err == nil {
				t.Fatal("data treated as module")
			}
		}
	}
	for _, bad := range []string{`{}`, note + note, strings.Replace(note, "note", "unknown", 1), strings.Replace(note, `"note"}`, `"constructor"}`, 1), strings.Replace(note, `"field"`, `"onClick":"go","field"`, 1), `{"view":"form","field":"x","title":"X","fields":[]}`, `{"view":"dashboard","field":"x","title":"X","fields":[{"id":"a","label":"A","type":"script"}]}`, `{"view":"form","field":"x","title":"X","fields":[{"id":"a","label":"A","type":"text"},{"id":"a","label":"B","type":"switch"}]}`, strings.Repeat(" ", 32<<10) + note} {
		if _, err := parse(base, bad); err == nil {
			t.Fatalf("accepted invalid view %.100s", bad)
		}
	}
	for _, bad := range []string{strings.Replace(base, ">=0.1.0", ">=1.0.0", 1), strings.Replace(base, "storage:own", "settings:own", 1), strings.Replace(base, "view.json", "../view.json", 1), strings.Replace(base, "view.json", "panel.html", 1), strings.Replace(base, `"frame":"declarative","entry":"view.json"`, `"frame":"iframe","entry":"panel.html"`, 1), strings.Replace(base, `"panel":"notes"`, `"panel":"notes","frame":"iframe","entry":"panel.html"`, 1), strings.Replace(base, `"execution":"declarative"`, `"execution":"data"`, 1)} {
		if _, err := parse(bad, note); err == nil {
			t.Fatalf("accepted invalid manifest %s", bad)
		}
	}
}
