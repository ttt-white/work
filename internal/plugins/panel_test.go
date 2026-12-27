package plugins

import (
	"strings"
	"testing"
)

func TestLeftSidebarPanel(t *testing.T) {
	const base = `{"manifestVersion":2,"id":"tracker","name":"Tracker","version":"1.0.0","engines":{"work":">=1.4.0"},"execution":"sandboxed-ui","contributes":{"panels":[{"id":"board","title":"Board","entry":"index.html","leftSidebarTitle":"Ignored","leftSidebarEntry":"missing.html"},{"id":"detail","title":"Detail","entry":"index.html"}]}`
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
