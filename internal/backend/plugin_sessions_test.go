package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/sqlite"
	"ttjl/work/internal/plugins"
)

func TestPluginSessionReferences(t *testing.T) {
	// Load the optional native cache from the regular profile before the
	// session fixture isolates the user's home directory.
	if err := sqlite.Load(); err != nil {
		t.Log("using uncached session scan:", err)
	}
	_, logs, _ := sessionIndexFixture(t, 0)
	s := pluginTestService(t)
	ctx := t.Context()
	dir := t.TempDir()
	for file, body := range map[string]string{
		"work-plugin.json": `{"manifestVersion":0,"pluginApi":0,"id":"session-test","name":"Sessions","version":"1.0.0",
			"engines":{"work":">=0.1.0"},"execution":"trusted-worker","main":"worker.mjs",
			"service":{"scope":"application","protocol":0},"capabilities":["chat:read"],
			"contributes":{"panels":[{"id":"history","title":"History","entry":"page.mjs","frame":"react"},
			{"id":"html","title":"HTML","entry":"panel.html"}]}}`,
		"page.mjs":   "export default function create() {}",
		"panel.html": "<main>History</main>",
		"worker.mjs": `export function activate(work) {
			work.panels.handle('history', () => work.host.call('execution.sessions'));
		}`,
	} {
		if err := os.WriteFile(filepath.Join(dir, file), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir}).Manifest
	const instance = "history-instance"
	ref := pluginTestRef(s, 7, m.Key)
	scope := s.scope(7)
	s.windows[7] = &mygo.Window{}
	page, err := s.reactPanel(ctx, 7, ref, "panels", "history", instance)
	if err != nil || !slices.Contains(page.Methods, "work.openSession") || slices.Contains(page.Methods, "work.resolveSession") {
		t.Fatal(page.Methods, err)
	}
	if _, err := s.reactPanel(ctx, 7, ref, "panels", "history", "other-instance"); err != nil {
		t.Fatal(err)
	}
	methods, err := s.methodsLocked(7, ref, "panels", "html", "iframe-instance")
	if err != nil || slices.Contains(methods, "work.openSession") || slices.Contains(methods, "work.resolveSession") {
		t.Fatal(methods, err)
	}
	if err := s.startWorker(ctx, 7, ref, "", nil); err != nil {
		t.Fatal(err)
	}
	write := func(name, id, project, reply string, at int64) string {
		t.Helper()
		path := filepath.Join(logs, name+".jsonl")
		body := fmt.Sprintf(`{"type":"session","id":%q,"cwd":%q}
{"type":"message","message":{"role":"user","content":"same title"}}
{"type":"message","message":{"role":"assistant","content":%q}}
`, id, project, reply)
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, time.Unix(at, 0), time.Unix(at, 0)); err != nil {
			t.Fatal(err)
		}
		return path
	}
	write("outside", "one", s.app.Projects.Paths[1], "private", 300)
	first := write("first", "one", scope.path, "first", 200)
	second := write("second", "two", scope.path, "second", 100)
	list := func() map[string]string {
		t.Helper()
		result, err := s.host(ctx, scope, m.Key, m.Hash, "panels", instance, "plugin.request", json.RawMessage(`{"name":"history"}`), nil)
		if err != nil {
			t.Fatal(err)
		}
		raw := result.(json.RawMessage)
		var reply struct {
			Output []struct{ ID, SessionRef, Title string }
		}
		if err := json.Unmarshal(raw, &reply); err != nil || strings.Contains(string(raw), "filePath") || strings.Contains(string(raw), ".jsonl") || strings.Contains(string(raw), "private") {
			t.Fatal(string(raw), err)
		}
		tokens := map[string]string{}
		for _, row := range reply.Output {
			if row.Title != "same title" || row.SessionRef == "" {
				t.Fatal(row)
			}
			tokens[row.ID] = row.SessionRef
		}
		return tokens
	}
	tokens := list()
	one, two := tokens["pi:one"], tokens["pi:two"]
	if len(tokens) != 2 || one == two || one == "" || two == "" || list()["pi:one"] != one {
		t.Fatal(tokens)
	}
	input := func(token string) string { return fmt.Sprintf(`{"sessionRef":%q}`, token) }
	for token, path := range map[string]string{one: first, two: second} {
		record, err := s.resolvePluginSession(ctx, scope, ref, instance, "panels", input(token))
		if err != nil || record.FilePath != path || record.ProjectPath != scope.path {
			t.Fatal(record, err)
		}
	}
	deny := func(ctx context.Context, scope pluginScope, instance, raw string) {
		t.Helper()
		if _, err := s.resolvePluginSession(ctx, scope, ref, instance, "panels", raw); err == nil || !strings.Contains(err.Error(), "刷新") {
			t.Fatal("expected a refreshable rejection", raw, err)
		}
	}
	deny(ctx, scope, instance, `{"record":{"id":"pi:one","filePath":"/tmp/old.jsonl"}}`)
	deny(ctx, scope, instance, input("pi:one"))
	deny(ctx, scope, "other-instance", input(one))
	deny(ctx, scope, "iframe-instance", input(one))
	deny(ctx, s.scope(8), instance, input(one))
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	deny(canceled, scope, instance, input(one))
	if err := os.Remove(first); err != nil {
		t.Fatal(err)
	}
	deny(ctx, scope, instance, input(one))
	write("first", "one", s.app.Projects.Paths[1], "moved", 200)
	deny(ctx, scope, instance, input(one))
	s.mu.Lock()
	s.frames[instance].sessions.expires = time.Time{}
	s.mu.Unlock()
	deny(ctx, scope, instance, input(two))
	fresh := list()["pi:two"]
	if fresh == "" || fresh == two {
		t.Fatal("refresh did not renew expired references")
	}
	s.mu.Lock()
	err = s.grantLocked(7, ref, "chat:read", false)
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	deny(ctx, scope, instance, input(fresh))
	s.mu.Lock()
	err = s.grantLocked(7, ref, "chat:read", true)
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	deny(ctx, scope, instance, input(fresh))
}
