package backend

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"ttjl/work/internal/plugins"
)

func drawingEditorFixture(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	manifest := `{"manifestVersion":0,"pluginApi":0,"id":"drawing","version":"1.0.0","execution":"sandboxed-ui","name":"Drawing","engines":{"work":">=0.1.0"},"contributes":{"customEditors":[{"id":"canvas","title":"Canvas","extensions":[".draw"],"entry":"index.html","frame":"isolated"}],"newFiles":[{"id":"drawing","title":"New","template":"empty.draw","extension":".draw"}]}}`
	for file, content := range map[string]string{"work-plugin.json": manifest, "index.html": "<!doctype html><h1>Editor</h1>", "empty.draw": "empty"} {
		if err := os.WriteFile(filepath.Join(dir, file), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestPluginIsolationGate(t *testing.T) {
	s := pluginTestService(t)
	source := plugins.Source{Kind: "folder", Path: drawingEditorFixture(t)}
	r, tree, err := plugins.Inspect(t.Context(), source, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !needsIsolation(r.Manifest) || !slices.Contains(r.Manifest.Problems, plugins.IsolationRequired) {
		t.Fatal(r.Manifest)
	}
	if _, err = tree.Asset(r.Manifest.Items[0]); err == nil {
		t.Fatal("isolated entry escaped into the workbench")
	}
	review, err := s.stageLocked(1, r, tree)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.installLocked(1, review.ID, true); err == nil {
		t.Fatal("installed before native verification")
	}
	s.isolation.ready = true
	pluginInstallSource(t, s, source)
	ref := pluginTestRef(s, 1, r.Manifest.Key)
	docPath := "sample.draw"
	take := func(op PluginOperation) pluginPending {
		t.Helper()
		req, err := s.reviewLocked(1, ref, op)
		if err != nil {
			t.Fatal(err)
		}
		result, err := s.takeLocked(1, req.ID, op.Kind)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	ctx := t.Context()
	create := take(PluginOperation{Kind: "create", Path: docPath, Command: "drawing"})
	if _, err := s.pluginDocument(ctx, create, false); err != nil {
		t.Fatal(err)
	}
	open := PluginOperation{Kind: "open", Path: docPath, Command: "canvas"}
	if _, err := s.pluginDocument(ctx, take(open), false); !errors.Is(err, errPluginChanged) {
		t.Fatal("incorrect surface", err)
	}
	signed := take(open)
	doc, err := s.pluginDocument(ctx, signed, true)
	if err != nil || doc.Data != "empty" {
		t.Fatal(doc, err)
	}
	signed.op.Kind = "save"
	signed.op.Data = "edited"
	signed.op.Version = doc.Version
	signed.expires = time.Now().Add(time.Minute)
	if _, err := s.pluginDocument(ctx, signed, false); !errors.Is(err, errPluginChanged) {
		t.Fatal("save from wrong surface", err)
	}
	if doc, err = s.pluginDocument(ctx, signed, true); err != nil || doc.Data != "edited" {
		t.Fatal(doc, err)
	}
	if err = os.WriteFile(filepath.Join(ref.Project, docPath), []byte("other"), 0600); err != nil {
		t.Fatal(err)
	}
	signed.op.Version = doc.Version
	if _, err = s.pluginDocument(ctx, signed, true); !errors.Is(err, errPluginConflict) {
		t.Fatal("external changes overwritten", err)
	}
	if err = s.manageLocked(ref.Key, ref.Hash, "disable"); err != nil {
		t.Fatal(err)
	}
	if _, err = s.pluginDocument(ctx, signed, true); !errors.Is(err, errPluginChanged) {
		t.Fatal("survives disable", err)
	}
	s.isolation.ready = false
	if err = s.manageLocked(ref.Key, ref.Hash, "enable"); err == nil {
		t.Fatal("no fresh verification")
	}
	s.isolation.ready = true
	if err = s.manageLocked(ref.Key, ref.Hash, "enable"); err != nil {
		t.Fatal(err)
	}
	// A fresh process must re-read its manifest and lose the runtime approval.
	s.loaded = false
	s.isolation.ready = false
	if err = s.openLocked(); err != nil {
		t.Fatal(err)
	}
	if _, err = s.currentLocked(ref.Key, ref.Hash, true); err == nil {
		t.Fatal("persistent native approval")
	}
	if _, err = s.List(ctx); !errors.Is(err, errPluginDesktop) {
		t.Fatal("non-desktop", err)
	}
	if _, err = s.Document(ctx, "", "open"); !errors.Is(err, errPluginDesktop) {
		t.Fatal("non-desktop", err)
	}
	if err = s.OpenIsolated(ctx, ""); !errors.Is(err, errPluginDesktop) {
		t.Fatal("non-desktop", err)
	}
}

func TestPluginWindowReservations(t *testing.T) {
	var gate pluginIsolation
	request := pluginPending{key: "drawing", scope: pluginScope{window: 1}, op: PluginOperation{Command: "canvas", Path: "test.draw"}}
	target := targetOf(request)
	work, start, err := gate.reserve(target)
	if err != nil || !start {
		t.Fatal(err)
	}
	for n := 2; n <= 8; n++ {
		request.scope.window = n
		if _, start, err := gate.reserve(targetOf(request)); err != nil || !start {
			t.Fatal(n, err)
		}
	}
	request.revision++
	if _, _, err := gate.reserve(targetOf(request)); err == nil {
		t.Fatal("exceeded editor limit while opening")
	}
	shared, start, err := gate.reserve(target)
	if start || err != nil || shared != work {
		t.Fatal("duplicate did not join the first load")
	}
	gate.finish(target, errPluginChanged)
	select {
	case <-shared.done:
		if !errors.Is(shared.err, errPluginChanged) {
			t.Fatal(shared.err)
		}
	default:
		t.Fatal("failed load did not release other callers")
	}
	if _, start, err := gate.reserve(targetOf(request)); err != nil || !start {
		t.Fatal("failed load held its slot")
	}
}

func TestPluginWindowCloseAfterApproval(t *testing.T) {
	s := pluginTestService(t)
	s.windows[9] = &mygo.Window{}
	ref := installTaskFixture(t, s, 9)
	req, err := s.reviewLocked(9, ref, PluginOperation{Kind: "agent", Agent: "codex", Model: "model", Prompt: "reviewed"})
	if err != nil {
		t.Fatal(err)
	}
	r, err := s.takeLocked(9, req.ID, "agent")
	if err != nil {
		t.Fatal(err)
	}
	s.closeWindow(9)
	if err = s.recheck(r); !errors.Is(err, errPluginChanged) {
		t.Fatal("in-flight approval survived a closed window", err)
	}
}

func TestPluginIsolationSnapshot(t *testing.T) {
	const origin = "https://example.org/demo/work-catalog.git"
	s := pluginTestService(t)
	root := drawingEditorFixture(t)
	r, _, err := plugins.Inspect(t.Context(), plugins.Source{Kind: "folder", Path: root}, nil)
	if err != nil {
		t.Fatal(err)
	}
	r.Source = plugins.Source{Kind: "catalog", Catalog: origin, URL: "https://example.org/local/drawing.git"}
	releases := []plugins.Release{r}
	s.db.Catalogs = []PluginCatalog{{URL: origin, Ref: "main", Releases: releases}}
	count := func(ready bool) (int, int) {
		s.isolation.ready = ready
		current := s.snapshotLocked(1)
		seen := map[string]bool{}
		enabled := 0
		for _, r := range current.Catalogs[0].Releases {
			if seen[r.Manifest.Key] {
				continue
			}
			seen[r.Manifest.Key] = true
			if len(r.Manifest.Problems) == 0 {
				enabled++
			}
			if r.Manifest.RequiresIsolation && slices.Contains(r.Manifest.Problems, plugins.IsolationRequired) == ready {
				t.Fatal(r.Manifest.Key, ready)
			}
		}
		return enabled, len(seen)
	}
	before, n := count(false)
	after, _ := count(true)
	reset, _ := count(false)
	if before != reset || before != 0 || after != 1 || n != 1 {
		t.Fatal(before, after, reset, n)
	}
	t.Logf("compatible packages: %d/%d before native verification, %d/%d after", before, n, after, n)
	// Verify each catalog pin against the actual checked-out bytes and run
	// the same staging, enable and cleanup paths as the desktop host.
	s.isolation.ready = true
	seen := map[string]bool{}
	for _, pin := range releases {
		key := pin.Manifest.Key
		if seen[key] {
			continue
		}
		seen[key] = true
		t.Run(key, func(t *testing.T) {
			tr, err := plugins.ReadTree(filepath.Join(root, pin.Source.Path), false)
			if err != nil {
				t.Fatal(err)
			}
			m, err := plugins.Parse(tr, pin.Source.Owner())
			if err != nil {
				t.Fatal(err)
			}
			if m.Hash != pin.Manifest.Hash || m.Key != key || m.Version != pin.Manifest.Version {
				t.Fatal("pin mismatch")
			}
			review, err := s.stageLocked(1, plugins.Release{Manifest: m, Source: pin.Source}, tr)
			if err != nil {
				t.Fatal(err)
			}
			err = s.installLocked(1, review.ID, true)
			if len(adaptIsolation(pin, true).Manifest.Problems) > 0 {
				if err == nil {
					t.Fatal("installed incompatible package")
				}
				t.Log("deferred", err)
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			for _, action := range []string{"disable", "enable", "uninstall"} {
				if err = s.manageLocked(key, m.Hash, action); err != nil {
					t.Fatal(action, err)
				}
			}
			if _, err = os.Stat(filepath.Join(s.versions, m.Hash)); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("version directory remains", err)
			}
		})
	}
}
