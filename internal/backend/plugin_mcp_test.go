package backend

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/pluginmcp"
	"ttjl/work/internal/plugins"
)

func mcpPluginFixture(t *testing.T) (*PluginService, PluginRef) {
	t.Helper()
	s := pluginTestService(t)
	dir := t.TempDir()
	files := map[string]string{
		"work-plugin.json": `{"manifestVersion":0,"pluginApi":0,"id":"mcp-notes","name":"资料","version":"1.0.0","engines":{"work":">=0.1.0"},"execution":"trusted-worker","main":"worker.mjs","service":{"scope":"application","protocol":0},"capabilities":["storage:own"],"contributes":{"panels":[{"id":"notes","title":"资料","entry":"panel.html"}]},"mcpServers":[{"id":"docs","title":"知识库 MCP","panel":"notes","defaultEnabled":false,"tools":[{"name":"search","description":"搜索文档资料","inputSchema":{"type":"object","properties":{"query":{"type":"string"}}}}]}]}`,
		"panel.html":       "<main>notes</main>",
		"worker.mjs":       `export function activate(work){work.service.status(()=>({active:0}));work.panels.handle('work.mcp.docs.search',async input=>{if(input.wait)await new Promise(resolve=>setTimeout(resolve,200));return {query:input.query,dirs:await work.host.call('directory.list')};});}`,
	}
	for name, text := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0600); err != nil {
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
	return s, ref
}

func TestPluginDocumentDirectoriesIndependentOfProjects(t *testing.T) {
	s, ref := mcpPluginFixture(t)
	before := slices.Clone(s.app.Projects.Paths)
	paths := []string{t.TempDir(), t.TempDir()}
	s.mu.Lock()
	changed, err := s.addDirectoriesLocked(s.db.Installed[ref.Key], append(paths, paths[0]))
	rows := directoryRows(s.db.Installed[ref.Key])
	_, frameErr := s.methodsLocked(7, ref, "panels", "notes", "directory-test-panel")
	s.mu.Unlock()
	if err != nil || !changed || frameErr != nil || len(rows) != 2 || !rows[0].Available || !slices.Equal(before, s.app.Projects.Paths) {
		t.Fatal(rows, err, frameErr)
	}
	// No workspace:read capability or grant is present.
	w := s.workers[ref.Key]
	result, err := s.host(t.Context(), s.scope(7), ref.Key, ref.Hash, "worker", "", pluginDirectoryList, json.RawMessage("{}"), w)
	if err != nil || len(result.([]pluginDirectory)) != 2 {
		t.Fatal(result, err)
	}
	if _, err = s.host(t.Context(), s.scope(7), ref.Key, ref.Hash, "worker", "", pluginDirectorySelect, json.RawMessage("{}"), w); err == nil {
		t.Fatal("worker may not choose directories")
	}
	old := paths[1] + "-original"
	if err = os.Rename(paths[1], old); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(old) })
	if err = os.Mkdir(paths[1], 0700); err != nil {
		t.Fatal(err)
	}
	if directoryRows(s.db.Installed[ref.Key])[1].Available {
		t.Fatal("replacement inherited old selection")
	}
	raw, _ := json.Marshal(Frame{"id": rows[0].ID})
	if _, err = s.directoryCall(t.Context(), s.scope(7), ref, "panels", "foreign-panel", pluginDirectoryRemove, raw); err == nil {
		t.Fatal("foreign frame changed directories")
	}
	if _, err = s.host(t.Context(), s.scope(7), ref.Key, ref.Hash, "panels", "directory-test-panel", pluginDirectoryRemove, raw, nil); err != nil {
		t.Fatal(err)
	}
	if len(s.db.Installed[ref.Key].Directories) != 1 || s.workers[ref.Key] == w {
		t.Fatal("removal did not retire old worker")
	}
	s.mu.Lock()
	err = s.manageLocked(ref.Key, ref.Hash, "untrust")
	s.mu.Unlock()
	if err != nil || len(s.db.Installed[ref.Key].Directories) != 0 {
		t.Fatal("untrust retained directory grants", err)
	}
}

func TestPluginMCPOptInLiveRevocationAndTurnLifetime(t *testing.T) {
	s, ref := mcpPluginFixture(t)
	scope := s.scope(7)
	ctx, close, err := s.startMCP(t.Context(), scope, "work")
	if err != nil || turnPluginMCP(ctx).endpoint != "" {
		t.Fatal("MCP enabled by default", err)
	}
	close()
	s.mu.Lock()
	err = s.setFeatureEnabledLocked(ref.Key, ref.Hash, "mcpServers", "docs", true)
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	ctx, close, err = s.startMCP(t.Context(), scope, "work")
	if err != nil {
		t.Fatal(err)
	}
	defer close()
	connection := turnPluginMCP(ctx)
	rpc := func(body string) map[string]json.RawMessage {
		t.Helper()
		data, err := pluginmcp.Forward(t.Context(), connection.endpoint, connection.token, []byte(body))
		if err != nil {
			t.Fatal(err)
		}
		var out map[string]json.RawMessage
		if json.Unmarshal(data, &out) != nil {
			t.Fatal(string(data))
		}
		return out
	}
	if !strings.Contains(string(rpc(`{"id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}`)["result"]), "work-plugins") {
		t.Fatal("handshake")
	}
	var listing struct{ Tools []struct{ Name string } }
	if json.Unmarshal(rpc(`{"id":2,"method":"tools/list"}`)["result"], &listing) != nil || len(listing.Tools) != 1 {
		t.Fatal("tool catalog")
	}
	name := listing.Tools[0].Name
	call := func(wait bool) string {
		raw, _ := json.Marshal(Frame{"id": 3, "method": "tools/call", "params": Frame{"name": name, "arguments": Frame{"query": "业务规则", "wait": wait}}})
		return string(raw)
	}
	if !strings.Contains(string(rpc(call(false))["result"]), "业务规则") {
		t.Fatal("worker round trip")
	}
	request, _ := http.NewRequest(http.MethodPost, connection.endpoint, strings.NewReader(`{"id":1,"method":"tools/list"}`))
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusUnauthorized {
		t.Fatal("bridge lacks authorization")
	}
	done := make(chan json.RawMessage, 1)
	go func() {
		data, _ := pluginmcp.Forward(t.Context(), connection.endpoint, connection.token, []byte(call(true)))
		done <- data
	}()
	time.Sleep(60 * time.Millisecond)
	s.mu.Lock()
	err = s.setFeatureEnabledLocked(ref.Key, ref.Hash, "mcpServers", "docs", false)
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(<-done), `"isError":true`) {
		t.Fatal("in-flight result escaped feature revocation")
	}
	if strings.Contains(string(rpc(`{"id":4,"method":"tools/list"}`)["result"]), name) {
		t.Fatal("disabled tool remained visible")
	}
	close()
	if _, err = pluginmcp.Forward(context.Background(), connection.endpoint, connection.token, []byte(`{"id":5,"method":"ping"}`)); err == nil {
		t.Fatal("ended turn connection still works")
	}
}

func TestPluginMCPConcurrentColdStart(t *testing.T) {
	s, ref := mcpPluginFixture(t)
	s.mu.Lock()
	err := s.setFeatureEnabledLocked(ref.Key, ref.Hash, "mcpServers", "docs", true)
	s.stopLocked(ref.Key)
	tools := s.mcpToolsLocked()
	s.mu.Unlock()
	if err != nil || len(tools) != 1 {
		t.Fatal(err, tools)
	}
	results := make(chan error, 2)
	for range 2 {
		go func() {
			_, err := s.callMCPTool(t.Context(), s.scope(7), tools[0], json.RawMessage(`{"query":"cold"}`))
			results <- err
		}()
	}
	for range 2 {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
}
