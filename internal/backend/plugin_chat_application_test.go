package backend

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"ttjl/work/internal/plugins"
)

func TestApplicationChatProviderUsesLiveWindowConnections(t *testing.T) {
	s := pluginTestService(t)
	dir := t.TempDir()
	files := map[string]string{
		"work-plugin.json": "{\"manifestVersion\": 0, \"pluginApi\": 0, \"id\": \"application-chat\", \"name\": \"应用聊天\", \"version\": \"1.0.0\", \"engines\": {\"work\": \">=0.1.0\"}, \"execution\": \"trusted-worker\", \"main\": \"worker.mjs\", \"service\": {\"scope\": \"application\", \"protocol\": 0}, \"capabilities\": [\"storage:own\", \"workspace:read\", \"agent:launch\"], \"contributes\": {\"panels\": [{\"id\": \"chat\", \"title\": \"聊天\", \"entry\": \"chat.json\", \"frame\": \"declarative\"}]}}",
		"chat.json":        "{\"view\": \"chat\", \"extends\": \"work.workspace.chat@0\", \"provider\": \"test\", \"title\": \"聊天\"}",
		"worker.mjs":       "export function activate(work){\n work.service.status(()=>({active:0}));\n work.panels.handle('work.chat.test',async(input,{panel,signal})=>{\n  if(input.op==='crash')process.exit(3);if(input.op==='wait')await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));\n  return {state:{revision:JSON.stringify({panel,workspace:await work.host.call('workspace.readContext'),roots:await work.host.call('project.roots'),linked:await work.host.call('project.linked')})}};\n });\n} ",
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir}).Manifest
	ref := pluginTestRef(s, 7, m.Key)
	review, err := s.reviewLocked(7, ref, PluginOperation{Kind: "worker"})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.startWorker(t.Context(), 7, ref, review.ID, nil); err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	err = s.grantLocked(7, ref, "workspace:read", true)
	w := s.workers[m.Key]
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	register := func(window int, instance string) pluginScope {
		t.Helper()
		s.mu.Lock()
		defer s.mu.Unlock()
		if _, err := s.methodsLocked(window, pluginTestRef(s, window, m.Key), "panels", "chat", instance); err != nil {
			t.Fatal(err)
		}
		return s.scope(window)
	}
	call := func(ctx context.Context, scope pluginScope, instance, op string) (any, error) {
		raw, _ := json.Marshal(map[string]any{"input": map[string]any{"op": op}})
		return s.host(ctx, scope, m.Key, m.Hash, "panels", instance, "chat.provider", raw, nil)
	}
	check := func(window int, instance string) {
		t.Helper()
		scope := register(window, instance)
		if _, err := s.host(t.Context(), scope, m.Key, m.Hash, "panels", instance, pluginModelList, []byte("{}"), nil); err != nil {
			t.Fatalf("%s: application service cannot list models in the live window: %v", instance, err)
		}
		value, err := call(t.Context(), scope, instance, "state")
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(value)
		var reply struct{ State struct{ Revision string } }
		if err = json.Unmarshal(raw, &reply); err != nil {
			t.Fatal(err)
		}
		var origin struct {
			Panel struct {
				WindowID int
				Instance string
			}
			Workspace struct{ WorkspaceID string }
			Roots     []pluginLinkedProject
		}
		if err = json.Unmarshal([]byte(reply.State.Revision), &origin); err != nil {
			t.Fatal(err)
		}
		if origin.Panel.WindowID != window || origin.Panel.Instance != instance || origin.Workspace.WorkspaceID != scope.identity || len(origin.Roots) != len(s.app.Projects.Paths) {
			t.Fatal("provider lost its live connection", reply.State.Revision)
		}
	}
	check(7, "application-chat-seven")
	check(8, "application-chat-eight")
	// Application background reads use the current global grant, without a panel token.
	readBackground := func() {
		t.Helper()
		for _, method := range []string{pluginProjectRoots, pluginProjectLinked} {
			if _, err = w.hostCall(workerPacket{ID: 9001, Method: method, Params: json.RawMessage("{}")}); err != nil {
				t.Fatal(method, err)
			}
		}
	}
	readBackground()

	// Detaching one frame cancels only that request, while another window remains usable.
	scope := register(7, "application-chat-waiting")
	done := make(chan error, 1)
	go func() { _, err := call(t.Context(), scope, "application-chat-waiting", "wait"); done <- err }()
	deadline := time.Now().Add(2 * time.Second)
	for {
		w.mu.Lock()
		waiting := len(w.connections)
		w.mu.Unlock()
		if waiting > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("provider request did not connect")
		}
		time.Sleep(time.Millisecond)
	}
	s.mu.Lock()
	s.invalidateFramesLocked(func(f pluginFrame) bool { return f.scope.window == 7 })
	s.mu.Unlock()
	select {
	case err = <-done:
		if err == nil {
			t.Fatal("detached request succeeded")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("detached provider was not cancelled")
	}
	s.closeWindow(7)
	s.app.Projects.Mu.Lock()
	s.app.Projects.Current = s.app.Projects.Paths[1]
	s.app.Projects.bumpSelection(8)
	s.app.Projects.Mu.Unlock()
	check(8, "application-chat-new-project")
	readBackground()
	if w.ctx.Err() != nil {
		t.Fatal("closing the startup window stopped the application service")
	}
	if _, err = call(t.Context(), s.scope(8), "application-chat-new-project", "crash"); err == nil {
		t.Fatal("worker crash was not observed")
	}
	deadline = time.Now().Add(8 * time.Second)
	restarted := false
	for time.Now().Before(deadline) {
		s.mu.Lock()
		replacement := s.workers[m.Key]
		s.mu.Unlock()
		if replacement != nil && replacement != w && replacement.ctx.Err() == nil {
			if raw, e := replacement.call(t.Context(), "service.handshake", map[string]int{"protocol": 0}, time.Second); e == nil && string(raw) == "{\"protocol\":0,\"ready\":true}" {
				w, restarted = replacement, true
				break
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	if !restarted {
		t.Fatal("application service did not restart")
	}
	check(8, "application-chat-after-restart")

	// The live worker identity never bypasses permission revocation or project removal.
	s.mu.Lock()
	err = s.grantLocked(8, pluginTestRef(s, 8, m.Key), "workspace:read", false)
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if _, err = w.hostCall(workerPacket{ID: 9002, Method: pluginProjectRoots, Params: json.RawMessage("{}")}); err == nil {
		t.Fatal("revoked directory grant remained usable")
	}
}

func TestApplicationDirectoryConsumersStopAfterProjectRemoval(t *testing.T) {
	s := pluginTestService(t)
	ref := installTaskFixture(t, s, 7)
	item := s.db.Installed[ref.Key]
	item.Trusted = true
	item.Current.Manifest.Execution = "trusted-worker"
	item.Current.Manifest.Capabilities = append(item.Current.Manifest.Capabilities, "workspace:read")
	item.Grants = []PluginGrant{{Capability: "workspace:read"}}
	s.db.Installed[ref.Key] = item
	ctx, cancel := context.WithCancel(t.Context())
	w := &pluginWorker{application: true, owner: s, manifest: item.Current.Manifest, scope: s.scope(7), ctx: ctx, cancel: cancel}
	s.workers[ref.Key] = w
	if _, err := w.hostCall(workerPacket{ID: 1, Method: pluginProjectRoots, Params: json.RawMessage("{}")}); err != nil {
		t.Fatal(err)
	}
	s.app.Projects.Paths = s.app.Projects.Paths[:1]
	s.projectFilesRemoved()
	if w.ctx.Err() == nil || s.workers[ref.Key] != nil || !s.db.Installed[ref.Key].authorized("workspace:read") {
		t.Fatal("project removal must stop the directory consumer while preserving the unified grant")
	}
}
