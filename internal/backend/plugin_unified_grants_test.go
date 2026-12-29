package backend

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestPluginUnifiedGrantScopeAndLegacyConsent(t *testing.T) {
	s := pluginTestService(t)
	ref := installTaskFixture(t, s, 1)
	item := s.db.Installed[ref.Key]
	item.Grants = []PluginGrant{{ref.Project, ref.Identity, "chat:read"}}
	s.db.Installed[ref.Key] = item
	if item.granted(s.scope(1), "chat:read") {
		t.Fatal("legacy consent was silently expanded")
	}
	if err := s.grantLocked(1, ref, "chat:read", ref.Project, true); err == nil {
		t.Fatal("accepted an old per-project consent request")
	}
	if err := s.grantLocked(1, ref, "chat:read", "", true); err != nil {
		t.Fatal(err)
	}
	if grants := s.db.Installed[ref.Key].Grants; !slices.Equal(grants, []PluginGrant{{Capability: "chat:read"}}) {
		t.Fatal("legacy records were not replaced", grants)
	}
	p := s.app.Projects
	for _, path := range append(slices.Clone(p.Paths), t.TempDir()) {
		if !slices.Contains(p.Paths, path) {
			p.Paths = append(p.Paths, path)
		}
		p.Current = path
		p.bumpSelection(1)
		current := pluginTestRef(s, 1, ref.Key)
		if _, err := s.draftLocked(t.Context(), 1, current, "task", "selected", true); err != nil {
			t.Fatal("grant must cover existing and newly added Work projects", err)
		}
	}
	removed := p.Current
	p.Paths = slices.DeleteFunc(p.Paths, func(path string) bool { return path == removed })
	if s.db.Installed[ref.Key].granted(s.scope(1), "chat:read") {
		t.Fatal("removed project retained access")
	}
	p.Current = p.Paths[0]
	p.bumpSelection(1)
	ref = pluginTestRef(s, 1, ref.Key)
	s.loaded = false
	if err := s.openLocked(); err != nil || !s.db.Installed[ref.Key].authorized("chat:read") {
		t.Fatal("unified consent was not persisted", err)
	}
	if err := s.grantLocked(1, ref, "chat:read", "", false); err != nil {
		t.Fatal(err)
	}
	if s.db.Installed[ref.Key].authorized("chat:read") {
		t.Fatal("revocation did not cover all projects")
	}
}

func TestPluginProjectRootsRequireUnifiedConsentAndStayLive(t *testing.T) {
	s := pluginTestService(t)
	ref := installTaskFixture(t, s, 1)
	i := s.db.Installed[ref.Key]
	i.Trusted = true
	i.Current.Manifest.Execution = "trusted-worker"
	i.Current.Manifest.Capabilities = append(i.Current.Manifest.Capabilities, "workspace:read")
	s.db.Installed[ref.Key] = i
	w := &pluginWorker{owner: s, manifest: i.Current.Manifest, scope: s.scope(1), ctx: t.Context(), cancel: func() {}}
	s.workers[ref.Key] = w
	defer delete(s.workers, ref.Key)
	call := func() ([]pluginLinkedProject, error) {
		v, err := s.host(t.Context(), w.scope, ref.Key, ref.Hash, "worker", "", pluginProjectRoots, json.RawMessage(`{}`), w)
		if err != nil {
			return nil, err
		}
		return v.([]pluginLinkedProject), nil
	}
	if _, err := call(); err == nil {
		t.Fatal("read directories before consent")
	}
	if err := s.grantLocked(1, ref, "workspace:read", "", true); err != nil {
		t.Fatal(err)
	}
	roots, err := call()
	if err != nil || len(roots) != len(s.app.Projects.Paths) {
		t.Fatal(roots, err)
	}
	outside := t.TempDir()
	for _, row := range roots {
		if row.Path == outside {
			t.Fatal("returned unregistered directory")
		}
	}
	s.app.Projects.Paths = append(s.app.Projects.Paths, outside)
	roots, err = call()
	if err != nil || len(roots) != 3 {
		t.Fatal("new Work project not covered", roots, err)
	}
	s.app.Projects.Paths = s.app.Projects.Paths[:2]
	roots, err = call()
	if err != nil || len(roots) != 2 {
		t.Fatal("removed project still returned", roots, err)
	}
	alias := filepath.Join(t.TempDir(), "alias")
	if err := os.Symlink(outside, alias); err == nil {
		s.app.Projects.Paths = append(s.app.Projects.Paths, alias)
		roots, err = call()
		if err != nil {
			t.Fatal(err)
		}
		for _, root := range roots {
			if root.Path == alias {
				t.Fatal("returned unresolved symlink")
			}
		}
	}
	stopped := false
	w.cancel = func() { stopped = true }
	s.projectFilesRemoved()
	if !stopped || s.workers[ref.Key] != nil || !s.db.Installed[ref.Key].authorized("workspace:read") {
		t.Fatal("removal must stop directory consumers while retaining unified consent")
	}
}

func TestPluginFileConsumersStopAtProjectRemovalEntrypoints(t *testing.T) {
	for _, scenario := range []string{"recent", "workspace", "registration eviction"} {
		t.Run(scenario, func(t *testing.T) {
			s := pluginTestService(t)
			ref := installTaskFixture(t, s, 1)
			i := s.db.Installed[ref.Key]
			i.Trusted = true
			i.Current.Manifest.Execution = "trusted-worker"
			i.Current.Manifest.Capabilities = append(i.Current.Manifest.Capabilities, "workspace:read")
			i.Grants = []PluginGrant{{Capability: "workspace:read"}}
			s.db.Installed[ref.Key] = i
			stopped := false
			w := &pluginWorker{owner: s, manifest: i.Current.Manifest, scope: s.scope(1), ctx: t.Context(), cancel: func() { stopped = true }}
			s.workers[ref.Key] = w
			defer delete(s.workers, ref.Key)
			if _, err := s.host(t.Context(), w.scope, ref.Key, ref.Hash, "worker", "", pluginProjectRoots, json.RawMessage(`{}`), w); err != nil {
				t.Fatal(err)
			}
			p := s.app.Projects
			if err := s.app.RemoveRecentProject(p.Current); err == nil || stopped {
				t.Fatal("a rejected removal must not stop a file consumer", err)
			}
			removed := p.Paths[1]
			switch scenario {
			case "recent":
				if err := s.app.RemoveRecentProject(removed); err != nil {
					t.Fatal(err)
				}
			case "workspace":
				if _, err := s.app.RemoveWorkspaceProject(t.Context(), removed, []string{removed}); err != nil {
					t.Fatal(err)
				}
			case "registration eviction":
				for len(p.Paths) < MaxRecentProjects {
					p.Paths = append(p.Paths, t.TempDir())
				}
				removed = p.Paths[len(p.Paths)-1]
				if err := os.Mkdir(filepath.Join(p.Current, "child"), 0700); err != nil {
					t.Fatal(err)
				}
				review, err := s.app.ReviewWorkspaceFolder(t.Context(), p.Current, "child")
				if err != nil {
					t.Fatal(err)
				}
				if _, err = s.app.AddWorkspaceFolder(t.Context(), p.Current, review); err != nil {
					t.Fatal(err)
				}
			}
			if slices.Contains(p.Paths, removed) || !stopped || s.workers[ref.Key] != nil {
				t.Fatal("removed or evicted projects must retire directory consumers")
			}
			if !s.db.Installed[ref.Key].authorized("workspace:read") {
				t.Fatal("project removal must retain unified consent")
			}
		})
	}
}
