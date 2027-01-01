package plugins

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestTaskDraft(t *testing.T) {
	files, err := StarterFiles("notes", "便签", "")
	if err != nil {
		t.Fatal(err)
	}
	tree := &Tree{Files: map[string][]byte{}}
	for path, data := range files {
		if name, ok := strings.CutPrefix(path, "src/"); ok {
			tree.Files[name] = data
		}
	}
	m, err := Parse(tree, "local")
	if err != nil {
		t.Fatal(err)
	}
	draft, err := m.Draft("summarize", "{{branch}}", "", "private", map[string]string{"instruction": `"测试"`})
	if err != nil || draft != "测试\n\n{{branch}}" {
		t.Fatal(draft, err)
	}
}

func TestWorkManifest(t *testing.T) {
	const work = `{"manifestVersion":0,"pluginApi":0,"id":"notes","name":"便签","version":"1.0.0","execution":"sandboxed-ui",
		"engines":{"work":">=0.1.0"},"capabilities":["storage:own","chat:read"],
		"contributes":{"panels":[{"id":"note","title":"速记","entry":"panel.html"}]},
		"leftSidebar":[{"panel":"note","title":"全部","entry":"page.html"}],
		"commands":[{"id":"save","title":"保存","messageAction":true,"template":"{{input}}"}],
		"automationActions":[{"id":"latest","title":"接收","handler":"storage.receive"}]}`
	const orca = `{"manifestVersion":2,"id":"notes","name":"便签","version":"1.0.0","execution":"sandboxed-ui",
		"engines":{"orca":">=1.4.245"},"capabilities":[{"kind":"storage:own"}],
		"contributes":{"panels":[{"id":"note","title":"速记","entry":"panel.html"}]}}`
	const extension = `{"manifestVersion":1,"capabilities":["chat:read"],
		"leftSidebar":[{"panel":"note","title":"全部","entry":"page.html"}],
		"commands":[{"id":"save","title":"保存","messageAction":true,"template":"{{input}}"}],
		"automationActions":[{"id":"latest","title":"接收","handler":"storage.receive"}]}`
	parse := func(files map[string]string) (Manifest, error) {
		tree := &Tree{Files: map[string][]byte{"panel.html": []byte("panel"), "page.html": []byte("page")}}
		for path, data := range files {
			tree.Files[path] = []byte(data)
		}
		return Parse(tree, "local")
	}
	m, err := parse(map[string]string{"work-plugin.json": work})
	if err != nil || len(m.Problems) != 0 || m.Engine != ">=0.1.0" || len(m.Tasks) != 1 || len(m.Items) != 2 || len(m.Capabilities) != 2 {
		t.Fatal(m, err)
	}
	for name, files := range map[string]map[string]string{
		"absent manifest version":    {"work-plugin.json": strings.Replace(work, `"manifestVersion":0,`, "", 1)},
		"absent API":                 {"work-plugin.json": strings.Replace(work, `"pluginApi":0,`, "", 1)},
		"null API":                   {"work-plugin.json": strings.Replace(work, `"pluginApi":0`, `"pluginApi":null`, 1)},
		"wrong API":                  {"work-plugin.json": strings.Replace(work, `"pluginApi":0`, `"pluginApi":1`, 1)},
		"wrong manifest version":     {"work-plugin.json": strings.Replace(work, `"manifestVersion":0`, `"manifestVersion":2`, 1)},
		"Orca only":                  {"orca-plugin.json": orca},
		"Orca and Work v1":           {"orca-plugin.json": orca, "work-plugin.json": extension},
		"Orca and Chat v1":           {"orca-plugin.json": orca, "chat-plugin.json": extension},
		"missing base":               {"work-plugin.json": extension},
		"two base manifests":         {"work-plugin.json": work, "orca-plugin.json": orca},
		"extra declaration":          {"work-plugin.json": work, "chat-plugin.json": extension},
		"two declarations":           {"work-plugin.json": extension, "chat-plugin.json": extension, "orca-plugin.json": orca},
		"old engine":                 {"work-plugin.json": strings.Replace(work, `"work"`, `"orca"`, 1)},
		"old permissions":            {"work-plugin.json": strings.Replace(work, `"storage:own"`, `{"kind":"storage:own"}`, 1)},
		"missing action permission":  {"work-plugin.json": strings.Replace(work, `"storage:own",`, "", 1)},
		"missing message permission": {"work-plugin.json": strings.Replace(work, `,"chat:read"`, "", 1)},
		"invalid menu":               {"work-plugin.json": strings.Replace(work, "page.html", "unknown.html", 1)},
		"unknown field":              {"work-plugin.json": strings.Replace(work, "leftSidebar", "leftSidebr", 1)},
		"trailing json":              {"work-plugin.json": work + "{}"},
	} {
		if _, err := parse(files); err == nil {
			t.Error("accepted", name)
		}
	}
	_, err = parse(map[string]string{"work-plugin.json": strings.Replace(work, ">=0.1.0", ">=99.0.0", 1)})
	if err != ErrUnsupportedManifest {
		t.Fatal("unsupported engine was not rejected", err)
	}
}

func TestFeatureDefaults(t *testing.T) {
	const work = `{"manifestVersion":0,"pluginApi":0,"id":"notes","name":"便签","version":"1.0.0","execution":"sandboxed-ui",
		"engines":{"work":">=0.1.0"},"capabilities":["storage:own"],
		"contributes":{"panels":[{"id":"note","title":"速记","entry":"panel.html","defaultEnabled":false}]},
		"leftSidebar":[{"panel":"note","title":"全部","defaultEnabled":true}],
		"commands":[{"id":"save","title":"保存","slash":"save","template":"{{input}}","defaultEnabled":false}],
		"automationActions":[{"id":"latest","title":"接收","handler":"storage.receive","defaultEnabled":false}]}`
	parse := func(body string) (Manifest, error) {
		return Parse(&Tree{Files: map[string][]byte{"work-plugin.json": []byte(body), "panel.html": []byte("panel")}}, "local")
	}
	m, err := parse(work)
	if err != nil || len(m.Problems) != 0 || !slices.Contains(m.Kinds, "leftSidebar") {
		t.Fatal(m, err)
	}
	panel := m.Items[0]
	if panel.LeftSidebarDefaultEnabled == nil || !*panel.LeftSidebarDefaultEnabled || panel.LeftSidebarEntry != "" {
		t.Fatal("shared page lost its independent default", panel)
	}
	for _, value := range []*bool{panel.DefaultEnabled, m.Tasks[0].DefaultEnabled, m.Items[1].DefaultEnabled} {
		if value == nil || *value {
			t.Fatal("lost explicit false")
		}
	}
	for _, invalid := range []string{`null`, `"false"`, `0`, `{}`} {
		for _, field := range []string{`"panel.html","defaultEnabled":false`, `"全部","defaultEnabled":true`, `"{{input}}","defaultEnabled":false`, `"storage.receive","defaultEnabled":false`} {
			prefix, _, _ := strings.Cut(field, ":")
			if _, err := parse(strings.Replace(work, field, prefix+":"+invalid, 1)); err == nil {
				t.Error("accepted", field, invalid)
			}
		}
	}
	for _, group := range []string{
		`"settings":[{"key":"flag","title":"开关","type":"boolean","default":true,"defaultEnabled":true}]`,
		`"commands":[{"id":"open","title":"打开","action":"sidebar.left.toggle"}],"keybindings":[{"key":"Mod+J","command":"open","defaultEnabled":false}]`,
	} {
		if _, err := parse(strings.Replace(work, `"panels":`, group+`,"panels":`, 1)); err == nil || !strings.Contains(err.Error(), "defaultEnabled") {
			t.Error("expected unsupported defaultEnabled error", err)
		}
	}
}

func TestOrcaPackagesRejected(t *testing.T) {
	for _, key := range []string{"stablyai.orca-github-vscode-theme", "stablyai.orca-vscode-default-themes"} {
		tree, err := ReadTree(filepath.Join("bundled", key), false)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := Parse(tree, ""); err != ErrUnsupportedManifest {
			t.Fatal(key, err)
		}
	}
}
func TestUnsafeTree(t *testing.T) {
	for _, v := range []string{".", "../escape", "NUL.txt", "dir/PRN", "foo:stream", `a\b`, "a.", "a/../c", "a\nname", "a/.git/HEAD"} {
		if safePath(v) {
			t.Error(v)
		}
	}
	dir := t.TempDir()
	if err := os.Symlink(t.TempDir(), filepath.Join(dir, "link")); err != nil {
		t.Skip(err)
	}
	if _, err := ReadTree(dir, false); err == nil {
		t.Fatal("link allowed")
	}
}
func TestWorkCatalogSnapshot(t *testing.T) {
	dir := os.Getenv("WORK_PLUGIN_FIXTURES")
	if dir == "" {
		t.Skip("set WORK_PLUGIN_FIXTURES to a Work plugin catalog checkout")
	}
	b, err := os.ReadFile(filepath.Join(dir, "work-catalog.json"))
	if err != nil {
		t.Fatal(err)
	}
	releases, err := ParseCatalog(b, "https://example.org/team/catalog.git", "main")
	if err != nil {
		t.Fatal(err)
	}
	t.Log(len(releases), "catalog releases")
	var index struct {
		Plugins []struct {
			ID       string
			Source   struct{ Path string }
			Releases []struct{ Version, ContentHash string }
		}
	}
	if err := json.Unmarshal(b, &index); err != nil {
		t.Fatal(err)
	}
	if len(releases) == 0 {
		t.Fatal("catalog cannot be empty")
	}
	// Optional local bridge to the WebKit editor suite. Include only
	// data returned by the validated host, never a path into a working tree.
	export := os.Getenv("WORK_PLUGIN_REPORT")
	packages := []Release{}
	assets := map[string]string{}
	root := t.TempDir()
	for _, p := range index.Plugins {
		t.Run(p.ID, func(t *testing.T) {
			if len(p.Releases) == 0 {
				t.Fatal("missing catalog release")
			}
			tr, err := ReadTree(filepath.Join(dir, p.Source.Path), false)
			if err != nil {
				t.Fatal(err)
			}
			m, err := Parse(tr, strings.SplitN(p.ID, ".", 2)[0])
			if err != nil {
				t.Fatal(err)
			}
			release := p.Releases[0]
			if m.Key != p.ID || m.Version != release.Version || tr.Hash != release.ContentHash {
				t.Errorf("HEAD differs from catalog pin %s %s %s", m.Key, m.Version, tr.Hash)
			}
			t.Log(m.Version, strings.Join(m.Kinds, ","), strings.Join(m.Problems, " / "))
			var pin *Release
			for _, r := range releases {
				if r.Manifest.Key == m.Key && r.Manifest.Version == m.Version {
					pin = &r
					break
				}
			}
			if pin == nil || pin.Manifest.Hash != m.Hash {
				t.Fatal("missing catalog release")
			}
			pkg := Release{m, pin.Source}
			packages = append(packages, pkg)
			if len(m.Problems) > 0 {
				return
			}
			if err = tr.Publish(root); err != nil {
				t.Fatal(err)
			}
			_, verified, err := pkg.Verify(root)
			if err != nil {
				t.Fatal(err)
			}
			checkAsset := func(kind string, c Contribution) {
				t.Helper()
				value, err := verified.Asset(c)
				if c.Frame == "react" {
					value, err = verified.ReactModule(m, kind, c.ID)
				}
				if err != nil || value == "" {
					t.Fatalf("asset %s %s: %v", kind, c.ID, err)
				}
				if export != "" {
					assets[m.Key+"/"+kind+"/"+c.ID] = value
				}
			}
			for _, c := range m.Items {
				switch c.Kind {
				case "themes", "terminalThemes", "syntaxes", "iconThemes", "fonts", "panels", "customEditors":
					checkAsset(c.Kind, c)
				}
				if c.Kind == "panels" && c.LeftSidebarTitle != "" {
					page, err := m.FindAsset("leftSidebar", c.ID)
					if err != nil {
						t.Fatal(err)
					}
					checkAsset("leftSidebar", page)
				}
			}
			if err = RemoveVersion(root, tr.Hash); err != nil {
				t.Fatal(err)
			}
		})
	}
	if export != "" && !t.Failed() {
		result, err := json.Marshal(map[string]any{"packages": packages, "assets": assets, "bundles": []Release{}, "catalog": releases, "documents": editorSamples(t)})
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(export, result, 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestTrayManifestRequiresApplicationWorkerCommands(t *testing.T) {
	const raw = `{"manifestVersion":0,"pluginApi":0,"id":"tray","name":"Tray","version":"1.0.0","execution":"trusted-worker","main":"worker.mjs","engines":{"work":">=0.1.0"},"service":{"scope":"application","protocol":0},"contributes":{"commands":[{"id":"listen.start","title":"Start"}],"trayItems":[{"id":"start","title":"Start","command":"listen.start","defaultEnabled":false}]}}`
	for _, tc := range []struct {
		name, raw string
		valid     bool
	}{
		{"valid", raw, true},
		{"ordinary worker", strings.Replace(raw, `"service":{"scope":"application","protocol":0},`, "", 1), false},
		{"missing command", strings.Replace(raw, `"command":"listen.start"`, `"command":"other.start"`, 1), false},
		{"host action", strings.Replace(raw, `"id":"listen.start","title":"Start"`, `"id":"listen.start","title":"Start","action":"view.tasks"`, 1), false},
		{"invalid default", strings.Replace(raw, `"defaultEnabled":false`, `"defaultEnabled":null`, 1), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, e := Parse(&Tree{Files: map[string][]byte{"work-plugin.json": []byte(tc.raw), "worker.mjs": []byte("export function activate(){}")}}, "local")
			if (e == nil) != tc.valid {
				t.Fatal(m, e)
			}
			if e == nil {
				c, _ := m.Find("trayItems", "start")
				if c.DefaultEnabled == nil || *c.DefaultEnabled {
					t.Fatal(c)
				}
			}
		})
	}
}
