package backend

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"ttjl/work/internal/plugins"
)

func reactSource(t *testing.T, worker bool) plugins.Source {
	t.Helper()
	src := pluginFeatureSource(t)
	manifest := strings.NewReplacer("sandboxed-ui", "trusted-ui", "1.5.0", "1.6.0", `"entry":"page.html"`, `"entry":"page.mjs","frame":"react"`, `"defaultEnabled":false`, `"defaultEnabled":true`).Replace(featureManifest)
	if worker {
		manifest = strings.Replace(manifest, `"trusted-ui"`, `"trusted-worker","main":"worker.mjs"`, 1)
	}
	for name, body := range map[string]string{"work-plugin.json": manifest, "page.mjs": "export default function create() {}", "worker.mjs": "export function activate() {}"} {
		if err := os.WriteFile(filepath.Join(src.Path, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return src
}

func TestReactPanelTrust(t *testing.T) {
	s := pluginTestService(t)
	m := pluginInstallSource(t, s, reactSource(t, true)).Manifest
	ref := pluginTestRef(s, 1, m.Key)
	ctx := t.Context()
	if _, err := s.ReactPanel(ctx, ref, "leftSidebar", "build", "react-instance"); !errors.Is(err, errPluginDesktop) {
		t.Fatal("non-desktop access", err)
	}
	if err := s.TrustReact(ctx, "invalid"); !errors.Is(err, errPluginDesktop) {
		t.Fatal("non-desktop approval", err)
	}
	call := func(ref PluginRef, instance string) (ReactPanelModule, error) {
		return s.reactPanel(ctx, 1, ref, "leftSidebar", "build", instance)
	}
	op := PluginOperation{Kind: "react", Surface: "leftSidebar", Command: "build"}
	review := func() string {
		t.Helper()
		req, err := s.reviewLocked(1, ref, op)
		if err != nil || req.Operation.Surface != op.Surface || req.Operation.Command != op.Command {
			t.Fatal(req, err)
		}
		return req.ID
	}
	for _, invalid := range []PluginOperation{{Kind: "react", Surface: "panels", Command: "build"}, {Kind: "react", Surface: "leftSidebar", Command: "other"}, {Kind: "react", Surface: "customEditors", Command: "build"}} {
		if _, err := s.reviewLocked(1, ref, invalid); err == nil {
			t.Fatal("reviewed non-React view", invalid)
		}
	}
	worker, err := s.reviewLocked(1, ref, PluginOperation{Kind: "worker"})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.trustReactLocked(1, worker.ID); err == nil {
		t.Fatal("accepted Worker approval")
	}
	item := s.db.Installed[m.Key]
	if !item.trustsReact() {
		t.Fatal("React page was not trusted by default")
	}
	item.Trusted = true
	item.ReactTrustHash = ""
	s.db.Installed[m.Key] = item
	if _, err := call(ref, "react-instance"); err == nil {
		t.Fatal("Worker trust authorized React")
	}
	if _, err := s.methodsLocked(1, ref, "leftSidebar", "build", "react-instance"); err == nil {
		t.Fatal("React instance registered as iframe")
	}
	if _, err := s.methodsLocked(1, ref, "panels", "build", "iframe-instance"); err != nil {
		t.Fatal(err)
	}
	token := review()
	if err := s.trustReactLocked(2, token); err == nil {
		t.Fatal("wrong window")
	}
	if err := s.trustReactLocked(1, token); err != nil {
		t.Fatal(err)
	}
	if err := s.trustReactLocked(1, token); err == nil {
		t.Fatal("approval was reusable")
	}
	s.loaded = false
	if err := s.openLocked(); err != nil || !s.db.Installed[m.Key].trustsReact() {
		t.Fatal("trust was not saved", err)
	}
	stale := ref
	stale.Epoch = "changed"
	if _, err := call(stale, "react-instance"); err == nil {
		t.Fatal("stale project")
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := s.reactPanel(cancelled, 1, ref, "leftSidebar", "build", "react-instance"); err == nil {
		t.Fatal("cancelled load")
	}
	if _, err := s.reactPanel(ctx, 1, ref, "panels", "build", "react-instance"); err == nil {
		t.Fatal("iframe served as host code")
	}
	module, err := call(ref, "react-instance")
	if err != nil || module.Source != "export default function create() {}" || !slices.Contains(module.Methods, "storage.set") || !s.frames["react-instance"].react {
		t.Fatal(module, err)
	}
	if _, err := call(ref, "react-instance"); err == nil {
		t.Fatal("duplicate live instance")
	}
	if _, err := s.methodsLocked(1, ref, "leftSidebar", "build", "other-instance"); err == nil {
		t.Fatal("trusted page incorrectly registered as iframe")
	}
	token = review()
	if err := s.manageLocked(m.Key, m.Hash, "untrust-react"); err != nil {
		t.Fatal(err)
	}
	if _, err := call(ref, "react-instance"); err == nil {
		t.Fatal("loaded after revocation")
	}
	if err := s.trustReactLocked(1, token); err == nil {
		t.Fatal("pending approval restored revoked trust")
	}
	if !s.db.Installed[m.Key].Trusted || s.frames["iframe-instance"].key != m.Key || len(s.frames) != 1 {
		t.Fatal("revoked unrelated features", s.frames)
	}
	if _, err := s.host(ctx, s.scope(1), m.Key, m.Hash, "leftSidebar", "react-instance", "storage.get", []byte(`{"key":"note"}`), nil); err == nil {
		t.Fatal("detached instance retained host access")
	}
}

func TestReactTrustLifetime(t *testing.T) {
	s := pluginTestService(t)
	src := reactSource(t, false)
	m := pluginInstallSource(t, s, src).Manifest
	ref := pluginTestRef(s, 1, m.Key)
	op := PluginOperation{Kind: "react", Surface: "leftSidebar", Command: "build"}
	review := func() string {
		t.Helper()
		req, err := s.reviewLocked(1, ref, op)
		if err != nil {
			t.Fatal(err)
		}
		return req.ID
	}
	trust := func() {
		t.Helper()
		if err := s.trustReactLocked(1, review()); err != nil {
			t.Fatal(err)
		}
		if s.db.Installed[m.Key].Trusted {
			t.Fatal("React approval trusted Worker")
		}
	}
	token := review()
	if err := s.setFeatureEnabledLocked(m.Key, m.Hash, "leftSidebar", "build", false); err != nil {
		t.Fatal(err)
	}
	if err := s.trustReactLocked(1, token); err == nil {
		t.Fatal("disabled page retained review")
	}
	if _, err := s.reviewLocked(1, ref, op); !errors.Is(err, errPluginFeatureDisabled) {
		t.Fatal(err)
	}
	if err := s.setFeatureEnabledLocked(m.Key, m.Hash, "leftSidebar", "build", true); err != nil {
		t.Fatal(err)
	}
	trust()
	if err := s.manageLocked(m.Key, m.Hash, "disable"); err != nil {
		t.Fatal(err)
	}
	if err := s.manageLocked(m.Key, m.Hash, "enable"); err != nil || !s.db.Installed[m.Key].trustsReact() {
		t.Fatal("re-enable did not apply default trust", err)
	}
	trust()
	if err := os.WriteFile(filepath.Join(src.Path, "page.mjs"), []byte("export default function changed() {}"), 0600); err != nil {
		t.Fatal(err)
	}
	next, tree, err := plugins.Inspect(t.Context(), src, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.reloadLocked(s.db.Installed[m.Key], next, tree); err != nil || !s.db.Installed[m.Key].trustsReact() {
		t.Fatal("development reload did not apply default trust", err)
	}
	ref = pluginTestRef(s, 1, m.Key)
	trust()
	if err := s.manageLocked(m.Key, ref.Hash, "rollback"); err != nil || !s.db.Installed[m.Key].trustsReact() {
		t.Fatal("rollback did not apply default trust", err)
	}
	ref = pluginTestRef(s, 1, m.Key)
	trust()
	if err := os.WriteFile(filepath.Join(s.versions, ref.Hash, "page.mjs"), []byte("changed on disk"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.reactPanel(t.Context(), 1, ref, "leftSidebar", "build", "react-instance"); err == nil || len(s.frames) != 0 {
		t.Fatal("served unverified bytes", err)
	}
}
