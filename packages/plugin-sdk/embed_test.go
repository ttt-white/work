package pluginsdk_test

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"ttjl/work/internal/plugins"
	"ttjl/work/internal/plugins/protocol"
	"ttjl/work/packages/plugin-sdk"
)

func unpack(t *testing.T) string {
	t.Helper()
	name, data, err := pluginsdk.Archive()
	if err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	var paths []string
	for _, f := range z.File {
		if !f.Mode().IsRegular() || !strings.HasPrefix(f.Name, "work-plugin/") {
			t.Fatal("unexpected archive entry", f.Name)
		}
		paths = append(paths, strings.TrimPrefix(f.Name, "work-plugin/"))
	}
	want := []string{
		"native/Wire.swift", "native/include/transport.h", "native/transport.c", "native/sdk.ts", "native/build.mjs",
		".agents/skills/work-plugin-ui/SKILL.md", ".agents/skills/work-plugin-ui/agents/openai.yaml",
		"work-ui.json", "check-work-ui.mjs", "ui/work-ui.css", "ui/work-ui-interactions.css",
		"AGENTS.md", "README.md", "LICENSE", "build.mjs", "check-ui.mjs", "components.json", "package.json", "pnpm-lock.yaml", "styles.mjs", "tsconfig.json", "ui-build.json",
		"src/panel.css", "src/panel.html", "src/panel.js", "src/sdk.ts", "src/work-plugin.json",
		"src/note.json", "src/page.html", "src/page.js", "src/page.css", "src/notebook.react.mjs", "ui/page.tsx", "ui/notebook.react.tsx", "ui/use-note.ts",
		"src/GEIST-LICENSE.txt", "src/SHADCN-LICENSE.md", "src/THIRD-PARTY.md",
		"tests/ui.test.mjs", "ui/panel.tsx", "ui/env.d.ts", "ui/theme.css", "ui/lib/class-names.ts", "ui/components/ui/use-ime-text-field.ts", "ui/components/ui/action-popover-anchor.ts", "ui/components/ui/class-names.ts", "ui/components/ui/floating-layer.ts",
		"examples/mcp/README.md", "examples/mcp/work-plugin.json", "examples/mcp/notes.json", "examples/mcp/worker.mjs", "tests/mcp.test.mjs",
	}
	for _, name := range strings.Fields("action-popover alert badge button-base button card checkbox dialog dropdown-menu empty field input label page-state popover scroll-area select separator sheet skeleton spinner switch textarea tooltip-base tooltip work-model-picker") {
		want = append(want, "ui/components/ui/"+name+".tsx")
	}
	slices.Sort(want)
	slices.Sort(paths)
	if !slices.Equal(paths, want) {
		t.Fatal("unexpected files", paths)
	}
	tmp := t.TempDir()
	if err := os.CopyFS(tmp, z); err != nil {
		t.Fatal(err)
	}
	kit := filepath.Join(tmp, "work-plugin")
	var pkg, source struct{ Name, Version string }
	meta, err := os.ReadFile("package.json")
	if err != nil || json.Unmarshal(meta, &source) != nil || source.Version == "" {
		t.Fatal("invalid source package.json", err)
	}
	meta, err = os.ReadFile(filepath.Join(kit, "package.json"))
	if err != nil || json.Unmarshal(meta, &pkg) != nil || pkg != source || name != pkg.Name+"-"+pkg.Version+".zip" {
		t.Fatal("archive name should track package.json", name, err)
	}
	return kit
}

func TestPluginSDKMCPExample(t *testing.T) {
	kit := unpack(t)
	release, _, err := plugins.Inspect(t.Context(), plugins.Source{Kind: "folder", Path: filepath.Join(kit, "examples", "mcp")}, nil)
	if err != nil || release.Manifest.Version != protocol.Engine() || len(release.Manifest.Problems) > 0 {
		t.Fatal(release.Manifest, err)
	}
	server, err := release.Manifest.Find("mcpServers", "notes")
	if err != nil || server.DefaultEnabled == nil || *server.DefaultEnabled || len(server.MCPTools) != 1 {
		t.Fatal(server, err)
	}
}

func TestPluginSDKArchive(t *testing.T) {
	kit := unpack(t)
	a, first, err := pluginsdk.Archive()
	if err != nil {
		t.Fatal(err)
	}
	b, second, err := pluginsdk.Archive()
	if err != nil || a != b || !bytes.Equal(first, second) {
		t.Fatal("archive is not reproducible", err)
	}
	release, _, err := plugins.Inspect(t.Context(), plugins.Source{Kind: "development", Path: filepath.Join(kit, "src")}, nil)
	if err != nil || release.Manifest.Version != protocol.Engine() || len(release.Manifest.Problems) > 0 || release.Manifest.Key != "local.quick-note" {
		t.Fatal(release.Manifest, err)
	}
	tree, err := plugins.ReadTree(kit, false)
	if err != nil {
		t.Fatal(err)
	}
	files, err := plugins.StarterFiles("quick-note", "随手记", "")
	if err != nil || len(files) != len(tree.Files) {
		t.Fatal("different source trees", err)
	}
	for path, data := range files {
		if !bytes.Equal(data, tree.Files[path]) {
			t.Fatal("download and workspace sources differ", path)
		}
	}
}

func TestPluginSDKStandaloneBuild(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("requires Node.js")
	}
	kit := unpack(t)
	project := filepath.Join(t.TempDir(), "我的 项目")
	if err := os.Mkdir(project, 0755); err != nil {
		t.Fatal(err)
	}
	build := func(success bool, args ...string) {
		t.Helper()
		cmd := exec.CommandContext(t.Context(), node, append([]string{filepath.Join(kit, "build.mjs")}, args...)...)
		cmd.Dir = project
		if out, err := cmd.CombinedOutput(); (err == nil) != success {
			t.Fatalf("build %v: %v %s", args, err, out)
		}
	}
	write := func(path, content string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(kit, "src", path), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(".env", "not part of the plugin")
	write("notes.txt", "这是我的插件")
	build(true)
	build(true, "--project", project)
	build(true, "--project", project) // Repeating the command is a no-op until someone edits either copy.
	dir := filepath.Join(project, "plugins", "quick-note")
	for _, path := range []string{filepath.Join(kit, "dist", "quick-note"), filepath.Join(dir, "src")} {
		r, tree, err := plugins.Inspect(t.Context(), plugins.Source{Kind: "folder", Path: path}, nil)
		if err != nil || len(r.Manifest.Problems) > 0 || tree.Files[".env"] != nil || tree.Files[".agents/skills/work-plugin-ui/SKILL.md"] != nil || !bytes.Contains(tree.Files["notes.txt"], []byte("这是我的插件")) {
			t.Fatal("invalid generated folder", path, err)
		}
	}
	for _, path := range []string{".agents/skills/work-plugin-ui/SKILL.md", ".agents/skills/work-plugin-ui/agents/openai.yaml", "ui/panel.tsx", "ui/components/ui/sheet.tsx", "src/panel.js", "src/page.js", "ui/page.tsx"} {
		data, err := os.ReadFile(filepath.Join(dir, path))
		want, readErr := os.ReadFile(filepath.Join(kit, path))
		if err != nil || readErr != nil || !bytes.Equal(data, want) {
			t.Fatal("missing developer file", path, err, readErr)
		}
	}
	write("notes.txt", "a different revision")
	build(false, "--project", project)
	if data, err := os.ReadFile(filepath.Join(dir, "src", "notes.txt")); err != nil || !bytes.Contains(data, []byte("这是我的插件")) {
		t.Fatal("overwritten project output", err)
	}
	build(true)
	if data, err := os.ReadFile(filepath.Join(kit, "dist", "quick-note", "notes.txt")); err != nil || string(data) != "a different revision" {
		t.Fatal("local rebuild failed", err)
	}
	write("panel.js", "window.alert('manual edit')")
	build(false) // No build dependencies in this temporary, extracted ZIP.
	if data, err := os.ReadFile(filepath.Join(kit, "dist", "quick-note", "panel.js")); err != nil || !bytes.Contains(data, []byte("storage.set")) {
		t.Fatal("published an unverified edit to compiled JS", err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "src", "panel.js"))
	if err != nil {
		t.Fatal(err)
	}
	write("panel.js", string(data))
	write("work-plugin.json", `{"manifestVersion":0,"pluginApi":0,"engines":{"work":">=0.1.0"},"id":"../outside","name":"bad"}`)
	build(false, "--project", project)
	if _, err := os.Stat(filepath.Join(project, "outside")); !os.IsNotExist(err) {
		t.Fatal("invalid plugin ID escaped output directory")
	}
}
