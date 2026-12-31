package backend

import (
	"bytes"
	"debug/macho"
	"encoding/base64"
	"encoding/binary"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/nativeview"
	"ttjl/work/internal/plugins"
)

// An inert Mach-O header is enough to exercise package and access checks.
// Launch and signature validation are exercised by TestPluginNativeView.
func nativePluginFixture(t *testing.T, content string) plugins.Source {
	t.Helper()
	root := t.TempDir()
	header := make([]byte, 32)
	binary.LittleEndian.PutUint32(header, macho.Magic64)
	binary.LittleEndian.PutUint32(header[4:], uint32(macho.CpuArm64))
	binary.LittleEndian.PutUint32(header[12:], uint32(macho.TypeExec))
	for path, data := range map[string]string{
		"work-plugin.json": `{"manifestVersion":0,"pluginApi":0,"engines":{"work":">=0.1.0"},"version":"0.1.0",
        "name":"Native Test","id":"native-test","execution":"trusted-native","capabilities":["native:view","workspace:read"],
        "contributes":{"panels":[{"id":"demo","title":"Demo","frame":"native","entry":"native.json","defaultEnabled":false}]},
        "leftSidebar":[{"panel":"demo","frame":"native","title":"Demo","defaultEnabled":true}]}`,
		"native.json":                 `{"protocolVersion":0,"platform":"darwin","arch":"arm64","executable":"runtime/darwin-arm64/Helper","resources":"resources"}`,
		"runtime/darwin-arm64/Helper": string(header),
		"resources/sample.txt":        content,
	} {
		name := filepath.Join(root, path)
		if err := os.MkdirAll(filepath.Dir(name), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(name, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return plugins.Source{Kind: "folder", Path: root}
}

func TestNativePluginIconBeforeOpen(t *testing.T) {
	s := pluginTestService(t)
	src := nativePluginFixture(t, "sample")
	manifest := filepath.Join(src.Path, "work-plugin.json")
	declaration, err := os.ReadFile(manifest)
	if err != nil {
		t.Fatal(err)
	}
	declaration = bytes.Replace(declaration, []byte(`"title":"Demo"`), []byte(`"title":"Demo","icon":"icon.png"`), 1)
	if err := os.WriteFile(manifest, declaration, 0600); err != nil {
		t.Fatal(err)
	}
	var data bytes.Buffer
	for _, dimensions := range []image.Point{{X: 32, Y: 16}, {X: 513, Y: 513}, {X: 32, Y: 32}} {
		data.Reset()
		if err := png.Encode(&data, image.NewRGBA(image.Rectangle{Max: dimensions})); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(src.Path, "icon.png"), data.Bytes(), 0600); err != nil {
			t.Fatal(err)
		}
		if dimensions.X != 32 || dimensions.Y != 32 {
			tree, err := plugins.ReadTree(src.Path, false)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := plugins.Parse(tree, ""); err == nil {
				t.Fatal("invalid icon accepted", dimensions)
			}
		}
	}
	m := pluginInstallSource(t, s, src).Manifest
	got, err := s.asset(m.Key, m.Hash, "panelIcon", "demo")
	if err != nil || got != "data:image/png;base64,"+base64.StdEncoding.EncodeToString(data.Bytes()) {
		t.Fatal("missing icon", err)
	}
	for _, id := range []string{"native.json", "../icon.png", "runtime/darwin-arm64/Helper"} {
		if _, err := s.asset(m.Key, m.Hash, "panelIcon", id); err == nil {
			t.Fatal("treated panel id as path", id)
		}
	}
	if _, err := s.asset(m.Key, strings.Repeat("0", 64), "panelIcon", "demo"); err == nil {
		t.Fatal("accepted stale digest")
	}
	if i := s.db.Installed[m.Key]; !i.authorized("workspace:read") || s.hasNativeSessions() {
		t.Fatal("artwork started native runtime")
	}
}

func TestNativePluginDirectAccess(t *testing.T) {
	s := pluginTestService(t)
	first := pluginInstallSource(t, s, nativePluginFixture(t, "original"))
	ref := pluginTestRef(s, 3, first.Manifest.Key)
	if i := s.db.Installed[ref.Key]; i.Trusted || i.trustsReact() || !i.authorized("workspace:read") || s.app.hasRunningWork() {
		t.Fatal("install started native code or inherited unrelated trust")
	}
	if _, _, err := s.nativeAccessLocked(3, ref, "demo"); err != nil {
		t.Fatal("page requires an execution grant", err)
	}
	if err := s.grantLocked(3, ref, plugins.CapabilityNativeView, true); err == nil {
		t.Fatal("native execution must not use the grant API")
	}
	if err := s.grantLocked(3, ref, plugins.CapabilityNativeView, false); err == nil {
		t.Fatal("native execution revocation must not use the grant API")
	}
	if err := s.grantLocked(3, ref, "workspace:read", false); err != nil {
		t.Fatal(err)
	}
	if _, i, err := s.nativeAccessLocked(3, ref, "demo"); err != nil || i.authorized("workspace:read") {
		t.Fatal("workspace refusal blocked native page access", err)
	}
	s.loaded = false
	if err := s.openLocked(); err != nil {
		t.Fatal(err)
	}
	if _, i, err := s.nativeAccessLocked(3, ref, "demo"); err != nil || i.authorized("workspace:read") {
		t.Fatal("direct page access or workspace refusal was not preserved on reload", err)
	}
	if _, err := s.methodsLocked(3, ref, "leftSidebar", "demo", "native-frame-test"); err == nil {
		t.Fatal("native page attached as web frame")
	}
	if _, err := s.asset(ref.Key, ref.Hash, "leftSidebar", "demo"); err == nil {
		t.Fatal("native page returned as web asset")
	}
	if err := s.setFeatureEnabledLocked(ref.Key, ref.Hash, "panels", "demo", true); err == nil {
		t.Fatal("native item enabled outside the full page")
	}
	if _, _, _, err := s.reserveNativeLocked(3, nil, ref, "demo", "page"); err != nil {
		t.Fatal(err)
	}
	if !s.app.hasRunningWork() {
		t.Fatal("starting session missing from quit confirmation")
	}
	if err := os.WriteFile(filepath.Join(first.Source.Path, "resources/sample.txt"), []byte("different resource, identical version"), 0600); err != nil {
		t.Fatal(err)
	}
	second := pluginInstallSource(t, s, first.Source)
	if s.db.Installed[ref.Key].authorized("workspace:read") {
		t.Fatal("update restored workspace access")
	}
	if first.Manifest.Hash == second.Manifest.Hash || s.hasNativeSessions() {
		t.Fatal("update inherited old process")
	}
	if _, _, err := s.nativeAccessLocked(3, ref, "demo"); err == nil {
		t.Fatal("stale package access accepted")
	}
	if err := s.manageLocked(ref.Key, second.Manifest.Hash, "rollback"); err != nil {
		t.Fatal(err)
	}
	v, i, _, err := s.reserveNativeLocked(3, nil, ref, "demo", "page")
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(first.Directory(s.versions), "resources/sample.txt"), []byte("mutated"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = s.launchNative(t.Context(), v, ref, i); err == nil || s.hasNativeSessions() {
		t.Fatal("modified package reached native launch")
	}
}

type testNativeSession struct {
	nativeview.Session
	closed chan struct{}
}

func (v testNativeSession) Close() error { close(v.closed); return nil }

func TestNativePluginLifecycle(t *testing.T) {
	s := pluginTestService(t)
	r := pluginInstallSource(t, s, nativePluginFixture(t, "fixture"))
	ref := pluginTestRef(s, 3, r.Manifest.Key)
	reserve := func(window int, ref PluginRef, instance string) *pluginNativeView {
		t.Helper()
		v, _, _, err := s.reserveNativeLocked(window, nil, ref, "demo", instance)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	first := reserve(3, ref, "main")
	second := reserve(4, ref, "main")
	if second == first || reserve(3, ref, "main") != first || reserve(3, ref, "other") == first {
		t.Fatal("wrong session reuse across windows or page instances")
	}
	s.closeWindow(4)
	if !second.retired.Load() || first.retired.Load() {
		t.Fatal("window close crossed scope")
	}
	p := s.app.Projects
	p.Current = p.Paths[1]
	p.bumpSelection(3)
	if _, _, _, err := s.reserveNativeLocked(3, nil, ref, "demo", "main"); err == nil {
		t.Fatal("stale epoch accepted")
	}
	if reserve(3, pluginTestRef(s, 3, ref.Key), "main") == first {
		t.Fatal("different project shared identical page")
	}
	p.Current = ref.Project
	p.bumpSelection(3)
	ref = pluginTestRef(s, 3, ref.Key)
	if reserve(3, ref, "main") != first {
		t.Fatal("returning to the project discarded its session")
	}
	closed := make(chan struct{})
	first.view = testNativeSession{closed: closed}
	first.directory = t.TempDir()
	s.nativeEvent(first, nativeview.Event{Kind: "crashed", Message: "child stopped"})
	if v := reserve(3, ref, "main"); v != first || v.reason == "" || v.view != nil {
		t.Fatal("cache remount would relaunch crashed process")
	}
	select {
	case <-closed:
	case <-time.After(3 * time.Second):
		t.Fatal("missing native session cleanup")
	}
	if err := s.setFeatureEnabledLocked(ref.Key, ref.Hash, "leftSidebar", "demo", false); err != nil || len(s.nativeViews) != 0 {
		t.Fatal("feature disable did not close all pages", err)
	}
	if _, _, err := s.nativeAccessLocked(3, ref, "demo"); err == nil {
		t.Fatal("disabled page opened")
	}
	if err := s.setFeatureEnabledLocked(ref.Key, ref.Hash, "leftSidebar", "demo", true); err != nil {
		t.Fatal(err)
	}
	reserve(3, ref, "main")
	if err := s.manageLocked(ref.Key, ref.Hash, "disable"); err != nil || len(s.nativeViews) != 0 {
		t.Fatal("disable did not stop runtime", err)
	}
	if _, _, err := s.nativeAccessLocked(3, ref, "demo"); err == nil {
		t.Fatal("disabled plugin opened")
	}
	if err := s.manageLocked(ref.Key, ref.Hash, "enable"); err != nil {
		t.Fatal(err)
	}
	if s.hasNativeSessions() {
		t.Fatal("enable auto-started native code")
	}
	reserve(3, ref, "main")
}
