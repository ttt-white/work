package backend

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"ttjl/work/internal/plugins"
)

func TestDesktopSandboxGrant(t *testing.T) {
	root := t.TempDir()
	for file, source := range map[string]string{"work-plugin.json": `{"manifestVersion":2,"id":"test-desktop","publisher":"local","name":"本机应用测试","version":"0.1.0","execution":"sandboxed-ui","engines":{"work":">=1.7.0"},"capabilities":["testing:desktop","chat:read"],"contributes":{"panels":[{"id":"desktop","title":"侧栏","entry":"panel.html","frame":"iframe"}]},"leftSidebar":[{"panel":"desktop","title":"整页","entry":"page.html"}]}`, "panel.html": "<body>panel</body>", "page.html": "<body>page</body>"} {
		if e := os.WriteFile(filepath.Join(root, file), []byte(source), 0600); e != nil {
			t.Fatal(e)
		}
	}
	s := pluginTestService(t)
	release := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: root})
	ref := pluginTestRef(s, 3, release.Manifest.Key)
	scope := s.scope(3)
	const frame = "desktop-page-instance"
	const panel = "desktop-panel-instance"
	methods, err := s.methodsLocked(3, ref, "leftSidebar", "desktop", frame)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(methods, "testing.desktop.select") || !slices.Contains(methods, "testing.runs.start") {
		t.Fatal(methods)
	}
	side, err := s.methodsLocked(3, ref, "panels", "desktop", panel)
	if err != nil {
		t.Fatal(err)
	}
	for _, method := range side {
		if strings.HasPrefix(method, "testing.") && method != "testing.runs.get" && method != "testing.runs.stop" {
			t.Fatal(method)
		}
	}
	if !slices.Contains(side, "testing.runs.get") || !slices.Contains(side, "testing.runs.stop") {
		t.Fatal(side)
	}
	for _, surface := range []string{"worker", "customEditors"} {
		for _, method := range availableMethods(surface, s.db.Installed[ref.Key]) {
			if strings.HasPrefix(method, "testing.") {
				t.Fatalf("%s exposed to %s", method, surface)
			}
		}
	}
	call := func(instance, surface, method, raw string) (any, error) {
		return s.host(t.Context(), scope, ref.Key, ref.Hash, surface, instance, "testing."+method, []byte(raw), nil)
	}
	const req = `{"kind":"desktop"}`
	if v, err := call(frame, "leftSidebar", "desktop.status", req); err != nil || v.(map[string]any)["granted"] != true {
		t.Fatal("desktop permission was not enabled by default", v, err)
	}
	for _, capability := range []string{desktopTestCapability, "chat:read"} {
		if err := s.grantLocked(3, ref, capability, "", false); err != nil {
			t.Fatal(err)
		}
	}
	if v, err := call(frame, "leftSidebar", "desktop.status", req); err != nil || v.(map[string]any)["granted"] != false {
		t.Fatal(v, err)
	}
	for _, method := range []string{"desktop.select", "desktop.read", "assets.list", "runs.start", "runs.get", "runs.stop", "reports.list"} {
		if _, err := call(frame, "leftSidebar", method, req); err == nil {
			t.Fatal("grant bypass: ", method)
		}
	}
	if err = s.grantLocked(3, ref, desktopTestCapability, "", true); err != nil {
		t.Fatal(err)
	}
	if _, err := call(frame, "leftSidebar", "drafts.importSelection", req); err == nil {
		t.Fatal("draft without chat grant")
	}
	if err = s.grantLocked(3, ref, "chat:read", "", true); err != nil {
		t.Fatal(err)
	}
	if value, err := call(frame, "leftSidebar", "drafts.importSelection", req); err != nil || value != true {
		t.Fatal("draft grant check", value, err)
	}
	if _, err := call(panel, "panels", "drafts.importSelection", req); err == nil {
		t.Fatal("panel requested selected text")
	}
	if err = s.grantLocked(3, ref, "chat:read", "", false); err != nil {
		t.Fatal(err)
	}
	if _, err := call(frame, "leftSidebar", "drafts.importSelection", req); err == nil {
		t.Fatal("draft after grant revoked")
	}
	if _, err := call(panel, "panels", "desktop.select", req); err == nil {
		t.Fatal("panel selected")
	}
	if _, err := call(panel, "leftSidebar", "desktop.select", req); err == nil {
		t.Fatal("impersonated page")
	}
	if _, err := call(frame, "leftSidebar", "desktop.resolve", req); err == nil {
		t.Fatal("self approval")
	}
	if _, err := call(frame, "leftSidebar", "assets.save", `{"kind":"desktop","name":"测试","steps":[{"action":"fill","name":"字段","value":"must not persist"}]}`); err == nil {
		t.Fatal("retained an input")
	}
	if _, err := call(frame, "leftSidebar", "assets.save", `{"kind":"desktop","name":"测试","steps":[{"action":"fill","name":"字段"}]}`); err != nil {
		t.Fatal(err)
	}
	value, err := call(frame, "leftSidebar", "assets.list", req)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(value)
	if !strings.Contains(string(b), "字段") {
		t.Fatal("plan not saved")
	}
	owner, err := s.desktopOwnerLocked(frame, s.frames[frame], s.db.Installed[ref.Key])
	if err != nil || !owner.Valid() {
		t.Fatal(err)
	}
	s.invalidateDesktopLocked(frame, s.frames[frame])
	if owner.Valid() {
		t.Fatal("cached page retained grant")
	}
	if err = s.grantLocked(3, ref, desktopTestCapability, "", false); err != nil {
		t.Fatal(err)
	}
	if _, err := call(frame, "leftSidebar", "assets.list", req); err == nil {
		t.Fatal("grant not revoked")
	}
}
func TestDesktopInstalledBundle(t *testing.T) {
	dir := os.Getenv("WORK_DESKTOP_PLUGIN")
	if dir == "" {
		t.Skip("set WORK_DESKTOP_PLUGIN to test the built iframe bundle")
	}
	for _, pair := range []struct {
		path string
		full bool
	}{{dir, true}, {filepath.Join(filepath.Dir(dir), "editor", "test-desktop"), false}} {
		s := pluginTestService(t)
		r := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: pair.path})
		m := r.Manifest
		if m.Execution != "sandboxed-ui" || len(m.Problems) != 0 || m.Main != "" || len(m.Tasks) != 1 || m.Tasks[0].Slash != "test-desktop" {
			t.Fatalf("unexpected package %s: %v", m.Key, m.Problems)
		}
		if slices.Contains(m.Capabilities, desktopTestCapability) != pair.full {
			t.Fatal("capability mismatch")
		}
		for _, surface := range []string{"panels", "leftSidebar"} {
			item, err := m.FindAsset(surface, "desktop")
			if err != nil || item.Frame != "iframe" {
				t.Fatal(item.Frame, err)
			}
			if _, err := s.methodsLocked(3, pluginTestRef(s, 3, m.Key), surface, "desktop", "desktop-instance-"+surface); err != nil {
				t.Fatal(err)
			}
		}
	}
}
