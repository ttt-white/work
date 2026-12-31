package backend

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/plugins"
)

// The real bootstrap, with local IPC events captured instead of opening native
// dialogs. No model invocation, terminal command or real schedule is run.
func TestPluginWorkerApprovals(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
	defer cancel()
	if _, err := pluginNode(ctx); err != nil {
		t.Skip(err)
	}
	s := pluginTestService(t)
	dir := t.TempDir()
	files := map[string]string{
		"work-plugin.json": `{"manifestVersion":0,"pluginApi":0,"id":"checks","version":"1.0.0","name":"Checks","engines":{"work":">=0.1.0"},"execution":"trusted-worker","main":"worker.mjs","capabilities":["storage:own","terminal:send","agent:read","workspace:read","workspace:write"],"contributes":{"commands":[{"id":"ask","title":"Ask"},{"id":"cancel","title":"Cancel"},{"id":"check","title":"Check"}],"events":[{"on":"agent.status.changed"}],"hooks":[{"event":"terminal.send","onError":"deny"}]}}`,
		"worker.mjs": `export async function activate(work) {
  if(work.host.has('agent.launch')||!work.host.has('commands.run'))throw Error('capabilities');
  const ask=()=>work.host.call('terminal.create',{command:'echo reviewed'});
  try {await ask();throw Error('background')}catch(e){if(e.message==='background')throw e}
  work.commands.register('ask',async()=>{
    const {terminalId}=await ask();if(terminalId!=='mock')throw Error('reply');
    if(await ask().then(()=>true,()=>false))throw Error('reused');
  });
  work.commands.register('cancel',()=>work.host.call('commands.run',{action:'sidebar.left.toggle'}));
  work.commands.register('check',()=>new Promise(()=>{}));
  work.events.on('agent.status.changed',status=>work.storage.set('state',status.state));
  work.hooks.on('terminal.send',(payload,next)=>payload.text==='echo reviewed'?next(payload):{deny:'wrong'});
 }`,
	}
	for n, v := range files {
		if err := os.WriteFile(filepath.Join(dir, n), []byte(v), 0600); err != nil {
			t.Fatal(err)
		}
	}
	release := pluginInstallSource(t, s, plugins.Source{Kind: "development", Path: dir})
	ref := pluginTestRef(s, 17, release.Manifest.Key)
	for _, cap := range []string{"workspace:read", "agent:read"} {
		if err := s.grantLocked(17, ref, cap, true); err != nil {
			t.Fatal(err)
		}
	}
	req, err := s.reviewLocked(17, ref, PluginOperation{Kind: "worker"})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.startWorker(ctx, 17, ref, req.ID, nil); err != nil {
		t.Fatal(err)
	}
	requests := make(chan PluginRequest, 4)
	s.mu.Lock()
	w := s.workers[ref.Key]
	w.emit = func(name string, data []byte) error {
		if name == "approval.requested" {
			var envelope struct{ Request PluginRequest }
			if err := json.Unmarshal(data, &envelope); err != nil {
				return err
			}
			requests <- envelope.Request
		}
		return nil
	}
	s.mu.Unlock()
	start := func(command string) (PluginRequest, chan error) {
		t.Helper()
		out := make(chan error, 1)
		go func() { out <- w.invoke(ctx, command) }()
		select {
		case req := <-requests:
			return req, out
		case err := <-out:
			t.Fatal("no review", err)
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
		return PluginRequest{}, nil
	}
	request, out := start("ask")
	if request.Operation.Command != "echo reviewed" {
		t.Fatal(request)
	}
	s.mu.Lock()
	_, wrong := s.takeLocked(18, request.ID, "terminal")
	r, err := s.takeLocked(17, request.ID, "terminal")
	_, repeat := s.takeLocked(17, request.ID, "terminal")
	s.mu.Unlock()
	if wrong == nil || err != nil || repeat == nil {
		t.Fatal(wrong, err, repeat)
	}
	if err := s.before(ctx, r, "terminal.send"); err != nil {
		t.Fatal("read loop blocked by host request", err)
	}
	r.complete(map[string]string{"terminalId": "mock"}, nil)
	if err := <-out; err != nil {
		t.Fatal(err)
	}
	request, out = start("cancel")
	if request.Operation.Kind != "action" {
		t.Fatal(request)
	}
	s.mu.Lock()
	s.retireLocked(request.ID)
	s.mu.Unlock()
	if err := <-out; err == nil || !strings.Contains(err.Error(), errPluginCancelled.Error()) {
		t.Fatal("cancellation", err)
	}
	s.deliverEvent(w.scope, "agent.status.changed", map[string]string{"state": "waiting"})
	for {
		s.mu.Lock()
		state := s.db.Private[ref.Key]["state"]
		s.mu.Unlock()
		if state == `"waiting"` {
			break
		}
		select {
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-time.After(5 * time.Millisecond):
		}
	}
	if _, err := w.call(ctx, "command.invoke", map[string]string{"commandId": "check"}, 60*time.Millisecond); err == nil {
		t.Fatal("timeout")
	}
	s.wg.Wait()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.flushLogsLocked()
	if len(s.workers) != 0 || len(s.pending) != 0 || !slices.ContainsFunc(s.db.Logs, func(l PluginLog) bool { return strings.Contains(l.Message, "超时") }) {
		t.Fatal("timeout cleanup")
	}
	data, err := os.ReadFile(filepath.Join(s.root, "registry.json"))
	if err != nil || !strings.Contains(string(data), "超时") {
		t.Fatal("logs not persisted", err)
	}
}
func TestPluginActionTarget(t *testing.T) {
	s := pluginTestService(t)
	scope := s.scope(1)
	for _, method := range []string{"terminal.create", "agent.launch", "editor.open", "automation.create"} {
		if _, err := s.workerOperation(scope, method, json.RawMessage(`{"workspaceId":"other"}`)); !errors.Is(err, errPluginChanged) {
			t.Fatal(method, err)
		}
	}
	ref := installTaskFixture(t, s, 1)
	cfg := AutomationConfig{Name: "demo", Prompt: " test ", Enabled: true, Agent: "codex", Surface: "chat", ProjectPath: scope.path, WorkspacePath: scope.path, WorkspaceMode: "existing", Rule: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0", Timezone: "UTC"}
	request, err := s.prepare(t.Context(), 1, ref, PluginOperation{Kind: "automation", Automation: &cfg}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if request.Operation.Automation.Prompt != "test" || request.Operation.Automation.PrecheckTimeoutSeconds != 60 {
		t.Fatal(request)
	}
	r, err := s.takeLocked(1, request.ID, "automation")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.manageLocked(ref.Key, ref.Hash, "disable"); err != nil {
		t.Fatal(err)
	}
	if err := s.manageLocked(ref.Key, ref.Hash, "enable"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.saveReviewed(t.Context(), r); !errors.Is(err, errPluginChanged) {
		t.Fatal("restored stale approval", err)
	}
}
