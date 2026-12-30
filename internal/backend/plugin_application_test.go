package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"ttjl/work/internal/plugins"
)

func TestLegacyExecutionDecoderPreservesApplicationPayload(t *testing.T) {
	raw := []byte(`{"bot":{"topicId":"thread"},"workers":[{"exchanges":[{"botQuestion":{"title":"question","fields":[{"id":"bot"}]}}]}],"config":{"payload":{"bot":{"value":1}}}}`)
	normalized, legacy, e := legacyExecutionJSON(raw)
	if e != nil || !legacy {
		t.Fatal(string(normalized), e)
	}
	var v map[string]any
	_ = json.Unmarshal(normalized, &v)
	if !strings.Contains(string(normalized), `"pluginKey":"legacy.messages"`) || v["config"].(map[string]any)["payload"].(map[string]any)["bot"] == nil {
		t.Fatal(string(normalized))
	}
}
func TestExecutionServiceRejectsUnverifiedAndOtherOwners(t *testing.T) {
	b := &ExecutionService{&AppService{}, "local.alpha"}
	for _, ctx := range []context.Context{t.Context(), context.WithValue(t.Context(), executionCallerKey{}, executionCaller{key: "local.other"})} {
		if _, e := b.ListReadyTasks(ctx, nil); e == nil {
			t.Fatal("unverified owner")
		}
		if e := b.ControlTask(ctx, ExecutionControl{Action: "allow"}); e == nil {
			t.Fatal("unverified approval")
		}
	}
}
func TestServiceMigrationBackupsArePublishedAsACompleteSet(t *testing.T) {
	s := pluginTestService(t)
	w := &pluginWorker{manifest: plugins.Manifest{Key: "local.messages", Service: &plugins.PluginServiceSpec{Scope: "application", Protocol: 1, Migrations: []string{"work.messages.v1"}}}}
	profile := filepath.Dir(s.app.Projects.File)
	if e := os.MkdirAll(filepath.Join(profile, "messages"), 0700); e != nil {
		t.Fatal(e)
	}
	old := filepath.Join(profile, "messages", "bots.db")
	_ = os.WriteFile(old, []byte("original"), 0600)
	dest := filepath.Join(s.root, "data", w.manifest.Key, "migration", "source")
	_ = os.MkdirAll(dest, 0700)
	_ = os.WriteFile(filepath.Join(dest, "bots.db-wal"), []byte("incomplete old attempt"), 0600)
	raw := json.RawMessage(`{"id":"work.messages.v1","phase":"prepare"}`)
	if _, e := s.exportLegacyService(t.Context(), w, raw); e != nil {
		t.Fatal(e)
	}
	if _, e := os.Stat(filepath.Join(dest, "bots.db-wal")); !os.IsNotExist(e) {
		t.Fatal("stale WAL survived", e)
	}
	_ = os.WriteFile(old, []byte("changed original"), 0600)
	if _, e := s.exportLegacyService(t.Context(), w, raw); e != nil {
		t.Fatal(e)
	}
	data, _ := os.ReadFile(filepath.Join(dest, "bots.db"))
	if string(data) != "original" {
		t.Fatal("immutable backup changed")
	}
	otherManifest := w.manifest
	otherManifest.Key = "other.messages"
	other := &pluginWorker{manifest: otherManifest}
	if _, e := s.exportLegacyService(t.Context(), other, raw); e == nil {
		t.Fatal("migration owner was replaced")
	}
}
func TestApplicationDrainFollowsReplacementProcess(t *testing.T) {
	s := pluginTestService(t)
	key := "local.messages"
	ctx, cancel := context.WithCancel(s.ctx)
	m := plugins.Manifest{Key: key, Hash: "hash", Service: &plugins.PluginServiceSpec{Scope: "application", Protocol: 1}}
	s.db.Installed[key] = PluginInstall{Current: plugins.Release{Manifest: m}, Enabled: true, Trusted: true}
	makeWorker := func() *pluginWorker {
		c, stop := context.WithCancel(s.ctx)
		t.Cleanup(stop)
		return &pluginWorker{owner: s, manifest: m, ctx: c, cancel: stop, application: true, outgoing: make(chan any, 16), waiting: map[int]chan workerPacket{}}
	}
	first := makeWorker()
	first.ctx = ctx
	first.cancel = cancel
	s.workers[key] = first
	s.app.orchestration.runs = map[string]*OrchestrationRun{"run": {Execution: &ExecutionRunSource{PluginKey: key}}}
	s.mu.Lock()
	e := s.beginDrainLocked(first, "disable", nil)
	s.mu.Unlock()
	if e != nil {
		t.Fatal(e)
	}
	data, _ := os.ReadFile(filepath.Join(s.root, "registry.json"))
	if !strings.Contains(string(data), `"action": "disable"`) && !strings.Contains(string(data), `"action":"disable"`) {
		t.Fatal("drain was not persisted", string(data))
	}
	second := makeWorker()
	second.draining = true
	s.mu.Lock()
	s.workers[key] = second
	s.mu.Unlock()
	cancel()
	go func() {
		for {
			select {
			case <-second.ctx.Done():
				return
			case v := <-second.outgoing:
				p := v.(map[string]any)
				id := p["id"].(int)
				second.mu.Lock()
				ch := second.waiting[id]
				second.mu.Unlock()
				if ch != nil {
					ch <- workerPacket{Value: json.RawMessage(`{"active":0}`)}
				}
			}
		}
	}()
	s.app.orchestration.mu.Lock()
	s.app.orchestration.runs["run"].CompletedAt = 1
	s.app.orchestration.mu.Unlock()
	until := time.Now().Add(4 * time.Second)
	for time.Now().Before(until) {
		s.mu.Lock()
		i := s.db.Installed[key]
		s.mu.Unlock()
		if !i.Enabled && i.Transition == nil {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("drain was stranded on the crashed process")
}

// Exercise the real bootstrap without a native window or a model.
func TestApplicationServiceSurvivesWindowsProjectsAndCrash(t *testing.T) {
	s := pluginTestService(t)
	s.wg.Go(s.watch)
	if _, e := pluginNode(t.Context()); e != nil {
		t.Fatal(e)
	}
	dir := t.TempDir()
	files := map[string]string{
		"work-plugin.json": `{"manifestVersion":2,"id":"service-test","name":"Service","version":"0.1.0","engines":{"work":">=1.11.0"},"execution":"trusted-worker","main":"worker.mjs","service":{"scope":"application","protocol":1},"capabilities":["storage:own"],"contributes":{"panels":[{"id":"service","title":"Service","entry":"panel.html"}]}}`,
		"panel.html":       "<p>service</p>",
		"worker.mjs": `export async function activate(work){
 let cancelled=0,draining=!!work.service.draining;
 work.service.onDrain(()=>{draining=true});work.service.status(()=>({active:0,draining}));
 work.panels.handle('echo',async(_,ctx)=>({window:ctx.panel.windowId,paths:await work.host.call('service.paths')}));
 work.panels.handle('wait',(_,ctx)=>new Promise((resolve,reject)=>{ctx.signal.addEventListener('abort',()=>{cancelled++;reject(Error('cancelled'))},{once:true})}));
 work.panels.handle('cancelled',()=>cancelled);work.panels.handle('crash',()=>process.exit(3));
 }`,
	}
	for name, body := range files {
		if e := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); e != nil {
			t.Fatal(e)
		}
	}
	m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir}).Manifest
	ref := pluginTestRef(s, 7, m.Key)
	review, e := s.reviewLocked(7, ref, PluginOperation{Kind: "worker"})
	if e != nil {
		t.Fatal(e)
	}
	if e = s.startWorker(t.Context(), 7, ref, review.ID, nil); e != nil {
		t.Fatal(e)
	}
	s.mu.Lock()
	w := s.workers[m.Key]
	s.mu.Unlock()
	call := func(ctx context.Context, window int, name string) (json.RawMessage, error) {
		return w.panelCall(ctx, s.scope(window), "panel.request", map[string]any{"name": name, "panel": workerPanel("service", "panels")})
	}
	for _, window := range []int{7, 8} {
		raw, e := call(t.Context(), window, "echo")
		if e != nil || !strings.Contains(string(raw), fmt.Sprintf(`"window":%d`, window)) {
			t.Fatal(string(raw), e)
		}
	}
	c, stop := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { _, e := call(c, 7, "wait"); done <- e }()
	deadline := time.Now().Add(time.Second)
	for {
		w.mu.Lock()
		n := len(w.connections)
		w.mu.Unlock()
		if n > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("request did not connect")
		}
		time.Sleep(time.Millisecond)
	}
	stop()
	if e := <-done; e == nil {
		t.Fatal("request was not cancelled")
	}
	s.closeWindow(7)
	s.app.Projects.Mu.Lock()
	s.app.Projects.Current = s.app.Projects.Paths[1]
	s.app.Projects.bumpSelection(8)
	s.app.Projects.Mu.Unlock()
	// Let the periodic scope sweep run after the startup window closes and
	// another window switches projects. The application service must survive.
	select {
	case <-time.After(3500 * time.Millisecond):
	case <-t.Context().Done():
		t.Fatal(t.Context().Err())
	}
	if raw, e := call(t.Context(), 8, "echo"); e != nil || !strings.Contains(string(raw), `"window":8`) {
		t.Fatal(string(raw), e)
	}
	if _, e := call(t.Context(), 8, "crash"); e == nil {
		t.Fatal("crash not observed")
	}
	deadline = time.Now().Add(8 * time.Second)
	restarted := false
	for time.Now().Before(deadline) {
		s.mu.Lock()
		replacement := s.workers[m.Key]
		s.mu.Unlock()
		if replacement != nil && replacement != w && replacement.ctx.Err() == nil {
			raw, e := replacement.call(t.Context(), "service.handshake", map[string]int{"protocol": 1}, time.Second)
			if e == nil && strings.Contains(string(raw), `"ready":true`) {
				w = replacement
				restarted = true
				break
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	if !restarted {
		t.Fatal("application service did not restart")
	}
	// An accepted execution prevents an update from revoking its old UI/API.
	s.app.orchestration.mu.Lock()
	s.app.orchestration.runs = map[string]*OrchestrationRun{"accepted": {ID: "accepted", Execution: &ExecutionRunSource{PluginKey: m.Key}}}
	s.app.orchestration.mu.Unlock()
	nextManifest := strings.Replace(files["work-plugin.json"], `"version":"0.1.0"`, `"version":"0.2.0"`, 1)
	if e = os.WriteFile(filepath.Join(dir, "work-plugin.json"), []byte(nextManifest), 0600); e != nil {
		t.Fatal(e)
	}
	pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir})
	s.mu.Lock()
	pending := s.db.Installed[m.Key]
	s.mu.Unlock()
	if pending.Current.Manifest.Version != "0.1.0" || pending.Transition == nil || pending.Transition.Action != "update" {
		t.Fatal("update revoked active work", pending)
	}
	s.app.orchestration.mu.Lock()
	s.app.orchestration.runs["accepted"].CompletedAt = 1
	s.app.orchestration.mu.Unlock()
	deadline = time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		s.mu.Lock()
		installed := s.db.Installed[m.Key]
		s.mu.Unlock()
		if installed.Current.Manifest.Version == "0.2.0" && installed.Transition == nil {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("update did not complete after the accepted run")
}

func TestMessagesPackageInstallIsIndependent(t *testing.T) {
	path := os.Getenv("WORK_MESSAGES_PACKAGE")
	if path == "" {
		t.Skip("set WORK_MESSAGES_PACKAGE to validate the external installation artifact")
	}
	s := pluginTestService(t)
	m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: path}).Manifest
	if m.Key != "local.work-messages" || m.Version != "0.1.0" || m.Service == nil || m.Service.Scope != "application" {
		t.Fatal(m)
	}
	ref := pluginTestRef(s, 8, m.Key)
	review, e := s.reviewLocked(8, ref, PluginOperation{Kind: "worker"})
	if e != nil {
		t.Fatal(e)
	}
	if e = s.startWorker(t.Context(), 8, ref, review.ID, nil); e != nil {
		t.Fatal(e)
	}
	s.mu.Lock()
	w := s.workers[m.Key]
	s.mu.Unlock()
	raw, e := w.panelCall(t.Context(), s.scope(8), "panel.request", map[string]any{"name": "messages.call", "input": map[string]any{"method": "ListConversations", "args": []string{""}}, "panel": workerPanel("messages", "panels")})
	if e != nil || !strings.Contains(string(raw), `"profiles"`) {
		t.Fatal(string(raw), e)
	}
	_, e = w.panelCall(t.Context(), s.scope(8), "panel.request", map[string]any{"name": "messages.call", "input": map[string]any{"method": "CreateBotCard", "args": []any{"dm_work", "reinstall-card", map[string]string{"kind": "follow", "title": "重装后保留"}}}, "panel": workerPanel("messages", "panels")})
	if e != nil {
		t.Fatal(e)
	}
	data := filepath.Join(s.root, "data", m.Key, "messages.db")
	if _, e = os.Stat(data); e != nil {
		t.Fatal(e)
	}
	s.closeWindow(8)
	if w.ctx.Err() != nil {
		t.Fatal("window stopped service")
	}
	s.mu.Lock()
	e = s.beginDrainLocked(w, "uninstall", nil)
	s.mu.Unlock()
	if e != nil {
		t.Fatal(e)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		s.mu.Lock()
		_, installed := s.db.Installed[m.Key]
		s.mu.Unlock()
		if !installed {
			if _, e = os.Stat(data); e != nil {
				t.Fatal("uninstall removed data", e)
			}
			pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: path})
			ref = pluginTestRef(s, 9, m.Key)
			review, e = s.reviewLocked(9, ref, PluginOperation{Kind: "worker"})
			if e != nil {
				t.Fatal(e)
			}
			if e = s.startWorker(t.Context(), 9, ref, review.ID, nil); e != nil {
				t.Fatal(e)
			}
			s.mu.Lock()
			replacement := s.workers[m.Key]
			s.mu.Unlock()
			raw, e = replacement.panelCall(t.Context(), s.scope(9), "panel.request", map[string]any{"name": "messages.call", "input": map[string]any{"method": "ReadTopic", "args": []any{"dm_work", 0}}, "panel": workerPanel("messages", "panels")})
			var result struct {
				Output struct {
					Value struct {
						Messages []struct {
							Seq  int64
							Body string
						}
					}
				}
			}
			decodeErr := json.Unmarshal(raw, &result)
			if e != nil || decodeErr != nil || len(result.Output.Value.Messages) != 1 || result.Output.Value.Messages[0].Seq != 1 || result.Output.Value.Messages[0].Body != "重装后保留" {
				t.Fatal("data was duplicated or lost", string(raw), e, decodeErr)
			}
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("uninstall did not drain")
}

func TestDrainBlocksBothManualAndBackgroundRetries(t *testing.T) {
	s := pluginTestService(t)
	w := &pluginWorker{owner: s, manifest: plugins.Manifest{Key: "local.messages"}, draining: true}
	ctx := context.WithValue(t.Context(), executionCallerKey{}, executionCaller{key: w.manifest.Key, window: 1})
	for _, method := range []string{"execution.retryReadonly", "execution.control"} {
		_, e := s.serviceCall(ctx, pluginScope{window: 1}, w, method, json.RawMessage(`{"action":"retry"}`))
		if e == nil || !strings.Contains(e.Error(), "停用") {
			t.Fatal(method, e)
		}
	}
}

func TestLegacyExecutionJSONPreservesOpaqueRecords(t *testing.T) {
	raw := []byte(`{"workers":[{"botFiles":[]}],"retired":[{"z":1,"a":2}],"config":{"payload":{"id":9007199254740993,"bot":{"z":1,"a":2}}}}`)
	normalized, _, e := legacyExecutionJSON(raw)
	if e != nil {
		t.Fatal(e)
	}
	if !strings.Contains(string(normalized), `"retired":[{"z":1,"a":2}]`) || !strings.Contains(string(normalized), `"id":9007199254740993`) {
		t.Fatal(string(normalized))
	}
	unchanged := []byte(`{ "z": 9007199254740993, "a": 2 }`)
	normalized, _, e = legacyExecutionJSON(unchanged)
	if e != nil || string(normalized) != string(unchanged) {
		t.Fatal(string(normalized), e)
	}
}
