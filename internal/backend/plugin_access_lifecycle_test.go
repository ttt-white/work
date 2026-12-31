package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"ttjl/work/internal/plugins"
)

func writeAccessPlugin(t *testing.T, dir, version string, service bool) {
	t.Helper()
	spec := ""
	if service {
		spec = `"service":{"scope":"application","protocol":0},`
	}
	for name, body := range map[string]string{
		"work-plugin.json": fmt.Sprintf(`{
			"manifestVersion":0,"pluginApi":0,"engines":{"work":">=0.1.0"},
			"id":"notes","name":"Notes","version":%q,%s
			"execution":"trusted-worker","main":"worker.mjs",
			"capabilities":["storage:own","settings:own","chat:read"],
			"settings":[{"key":"pinned","title":"Pinned","type":"boolean","default":false}],
			"contributes":{"panels":[{"id":"notes","title":"Notes","entry":"panel.html"},
				{"id":"board","title":"Board","entry":"board.mjs","frame":"react"}]}
		}`, version, spec),
		"panel.html": "<main>Notes</main>",
		"board.mjs":  "export default function create() {}",
		"worker.mjs": "export function activate() {}",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestPluginAccessReinstallKeepsPrivateDataForPublisherOnly(t *testing.T) {
	s := pluginTestService(t)
	dir := t.TempDir()
	writeAccessPlugin(t, dir, "1.0.0", false)
	// Use the same package bytes and ID for both repositories. Only the
	// resolved publisher differs; no network or user profile is involved.
	tree, err := plugins.ReadTree(dir, false)
	if err != nil {
		t.Fatal(err)
	}
	install := func(publisher string) PluginRef {
		t.Helper()
		source := plugins.Source{Kind: "git", URL: "https://example.org/" + publisher + "/notes.git"}
		m, err := plugins.Parse(tree, source.Owner())
		if err != nil {
			t.Fatal(err)
		}
		pluginInstallRelease(t, s, plugins.Release{Manifest: m, Source: source}, tree)
		ref := pluginTestRef(s, 7, m.Key)
		if _, err := s.methodsLocked(7, ref, "panels", "notes", "notes-frame-"+publisher); err != nil {
			t.Fatal(err)
		}
		return ref
	}
	call := func(ref PluginRef, publisher, method, params, want string) {
		t.Helper()
		v, err := s.host(t.Context(), s.scope(7), ref.Key, ref.Hash, "panels", "notes-frame-"+publisher, method, []byte(params), nil)
		if err != nil {
			t.Fatal(method, err)
		}
		if got, err := json.Marshal(v); err != nil || string(got) != want {
			t.Fatalf("%s %s: got %s (%v), want %s", ref.Key, method, got, err, want)
		}
	}
	first := install("alice")
	call(first, "alice", "storage.set", `{"key":"note","value":"keep"}`, `{"ok":true}`)
	call(first, "alice", "settings.set", `{"key":"pinned","value":true}`, `{"ok":true}`)
	call(first, "alice", "settings.get", `{}`, `{"settings":{"pinned":true}}`)
	if err := s.manageLocked(first.Key, first.Hash, "uninstall"); err != nil {
		t.Fatal(err)
	}
	s.loaded = false
	if err := s.openLocked(); err != nil {
		t.Fatal(err)
	}
	other := install("bob")
	call(other, "bob", "storage.get", `{"key":"note"}`, `{"value":null}`)
	call(other, "bob", "storage.set", `{"key":"note","value":"other"}`, `{"ok":true}`)
	second := install("alice")
	call(second, "alice", "storage.get", `{"key":"note"}`, `{"value":"keep"}`)
	call(second, "alice", "settings.get", `{}`, `{"settings":{"pinned":false}}`)
}

func TestPluginAccessRevocationsSurviveVersionAndEnableChanges(t *testing.T) {
	s := pluginTestService(t)
	src := plugins.Source{Kind: "development", Path: t.TempDir()}
	writeAccessPlugin(t, src.Path, "1.0.0", false)
	first := pluginInstallSource(t, s, src).Manifest
	before := s.db.Installed[first.Key]
	if !before.Trusted || !before.trustsReact() || !before.authorized("chat:read") {
		t.Fatal("fixture did not start with all three grants")
	}
	if err := s.grantLocked(7, pluginTestRef(s, 7, first.Key), "chat:read", false); err != nil {
		t.Fatal(err)
	}
	for _, action := range []string{"untrust-react", "untrust"} {
		if err := s.manageLocked(first.Key, first.Hash, action); err != nil {
			t.Fatal(err)
		}
	}
	check := func(stage, hash string) {
		t.Helper()
		s.mu.Lock()
		defer s.mu.Unlock()
		i := s.db.Installed[first.Key]
		if !i.Enabled || i.Current.Manifest.Hash != hash || i.Trusted || i.trustsReact() || i.authorized("chat:read") || s.workers[first.Key] != nil || s.starting[first.Key] != nil {
			t.Fatalf("%s: wrong release or revived permissions: version=%s worker=%v react=%v grants=%v", stage, i.Current.Manifest.Version, i.Trusted, i.trustsReact(), i.Grants)
		}
	}
	writeAccessPlugin(t, src.Path, "1.1.0", false)
	second := pluginInstallSource(t, s, src).Manifest
	check("update", second.Hash)
	if err := s.manageLocked(first.Key, second.Hash, "rollback"); err != nil {
		t.Fatal(err)
	}
	check("rollback", first.Hash)
	next, tree, err := plugins.Inspect(t.Context(), src, nil)
	if err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	err = s.reloadLocked(s.db.Installed[first.Key], next, tree)
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	check("development reload", second.Hash)
	for _, action := range []string{"disable", "enable"} {
		if err := s.manageLocked(first.Key, second.Hash, action); err != nil {
			t.Fatal(err)
		}
	}
	check("re-enable", second.Hash)
	s.loaded = false
	if err := s.openLocked(); err != nil {
		t.Fatal(err)
	}
	s.restoreWindowWorkers(s.scope(7), nil)
	check("reopen", second.Hash)
}

func TestPluginAccessRevokeWhileDrainIsWaiting(t *testing.T) {
	for _, action := range []string{"untrust-react", "untrust"} {
		t.Run(action, func(t *testing.T) {
			s := pluginTestService(t)
			src := plugins.Source{Kind: "folder", Path: t.TempDir()}
			writeAccessPlugin(t, src.Path, "1.0.0", true)
			first := pluginInstallSource(t, s, src).Manifest
			// Block only the service reply. Use the real installation, durable
			// transition and drain loop to exercise a stale status response.
			ctx, cancel := context.WithCancel(s.ctx)
			defer cancel()
			w := &pluginWorker{owner: s, manifest: first, ctx: ctx, cancel: cancel, application: true, outgoing: make(chan any, 2), waiting: map[int]chan workerPacket{}}
			s.workers[first.Key] = w
			writeAccessPlugin(t, src.Path, "1.1.0", false)
			second := pluginInstallSource(t, s, src).Manifest
			request := func(method string) chan workerPacket {
				t.Helper()
				select {
				case packet := <-w.outgoing:
					p := packet.(map[string]any)
					if p["method"] != method {
						t.Fatalf("expected %s, got %v", method, p["method"])
					}
					w.mu.Lock()
					defer w.mu.Unlock()
					return w.waiting[p["id"].(int)]
				case <-time.After(3 * time.Second):
					t.Fatalf("waiting for %s", method)
					return nil
				}
			}
			request("service.drain") <- workerPacket{Value: json.RawMessage(`{"draining":true}`)}
			status := request("service.status")
			s.mu.Lock()
			err := s.manageLocked(first.Key, first.Hash, action)
			s.mu.Unlock()
			if err != nil {
				t.Fatal(err)
			}
			status <- workerPacket{Value: json.RawMessage(`{"active":0}`)}
			select {
			case <-ctx.Done():
			case <-time.After(3 * time.Second):
				t.Fatal("old worker did not retire")
			}
			s.mu.Lock()
			defer s.mu.Unlock()
			item := s.db.Installed[first.Key]
			if item.Transition != nil || s.workers[first.Key] != nil || s.starting[first.Key] != nil {
				t.Fatal("unfinished transition or a worker was restarted")
			}
			if action == "untrust-react" {
				if item.Current.Manifest.Hash != second.Hash || item.trustsReact() || !item.Trusted {
					t.Fatal("late status undid the React revocation or blocked the update")
				}
			} else if item.Current.Manifest.Hash != first.Hash || item.Trusted {
				t.Fatal("revoking Worker trust did not cancel the pending update")
			}
		})
	}
}
