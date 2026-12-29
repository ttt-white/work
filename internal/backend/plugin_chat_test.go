package backend

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"ttjl/work/internal/plugins"
)

func TestPluginChatProviderIsolation(t *testing.T) {
	s := pluginTestService(t)
	ctx := t.Context()
	dir := t.TempDir()
	for name, value := range map[string]string{
		"work-plugin.json": `{"manifestVersion":2,"id":"chat-test","name":"聊天","version":"1.0.0","execution":"trusted-worker","main":"worker.mjs","engines":{"work":">=1.10.0"},"capabilities":["storage:own","agent:launch"],"contributes":{"panels":[{"id":"chat","title":"聊天","entry":"chat.json","frame":"declarative"}]},"leftSidebar":[{"panel":"chat","title":"聊天"}]}`,
		"chat.json":        `{"view":"chat","extends":"work.workspace.chat@1","provider":"knowledge","title":"知识库"}`,
		"worker.mjs":       `export function activate(work){work.panels.handle('work.chat.knowledge',async(input,{panel,signal})=>{if(input.op==='wait')await new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true})});return {state:{revision:JSON.stringify(panel)},result:{markdown:input.query||'ready'}};});}`,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir}).Manifest
	ref := pluginTestRef(s, 7, m.Key)
	scope := s.scope(7)
	if _, err := s.methodsLocked(7, ref, "panels", "chat", "untrusted-chat-instance"); err == nil {
		t.Fatal("untrusted chat registered")
	}
	review, err := s.reviewLocked(7, ref, PluginOperation{Kind: "worker"})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.startWorker(ctx, 7, ref, review.ID, nil); err != nil {
		t.Fatal(err)
	}
	for _, surface := range []string{"panels", "leftSidebar"} {
		instance := surface + "-chat-instance"
		methods, err := s.methodsLocked(7, ref, surface, "chat", instance)
		if err != nil || strings.Join(methods, ",") != "chat.provider,model.list,model.begin,model.generate" {
			t.Fatal(methods, err)
		}
		raw, err := s.host(ctx, scope, ref.Key, ref.Hash, surface, instance, "chat.provider", []byte(`{"name":"arbitrary.method","input":{"op":"state","query":"verified"}}`), nil)
		if err != nil {
			t.Fatal(err)
		}
		var reply struct {
			State  struct{ Revision string }
			Result struct{ Markdown string }
		}
		data, _ := json.Marshal(raw)
		if err = json.Unmarshal(data, &reply); err != nil || reply.Result.Markdown != "verified" || !strings.Contains(reply.State.Revision, instance) {
			t.Fatal(string(data), err)
		}
		wantView := "panel"
		if surface == "leftSidebar" {
			wantView = "page"
		}
		if !strings.Contains(reply.State.Revision, wantView) {
			t.Fatal("wrong surface", reply.State.Revision)
		}
		for _, method := range []string{"storage.get", "plugin.request", "commands.run"} {
			if _, err = s.host(ctx, scope, ref.Key, ref.Hash, surface, instance, method, []byte(`{"key":"private","name":"arbitrary.method"}`), nil); err == nil {
				t.Fatal("chat called", method)
			}
		}
	}
	done := make(chan error, 1)
	go func() {
		_, err := s.host(context.Background(), scope, ref.Key, ref.Hash, "panels", "panels-chat-instance", "chat.provider", []byte(`{"input":{"op":"wait"}}`), nil)
		done <- err
	}()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		w := s.workers[m.Key]
		w.mu.Lock()
		n := len(w.waiting)
		w.mu.Unlock()
		if n > 0 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	s.mu.Lock()
	s.invalidateFramesLocked(func(f pluginFrame) bool { return f.surface == "panels" })
	s.mu.Unlock()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("detached request completed")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("detached provider was not cancelled")
	}
}
