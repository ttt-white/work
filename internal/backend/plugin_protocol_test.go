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

func TestPluginProtocolReleaseGates(t *testing.T) {
	s := pluginTestService(t)
	src := plugins.Source{Kind: "development", Path: t.TempDir()}
	writeAccessPlugin(t, src.Path, "0.1.0", true)
	release := pluginInstallSource(t, s, src)
	m := release.Manifest
	path := filepath.Join(src.Path, "work-plugin.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, service := range []string{`,"protocol":1`, `,"protocol":null`, `,"protocol":0,"migrations":["work.messages.v1"]`, ""} {
		invalid := strings.Replace(string(raw), `,"protocol":0`, service, 1)
		if err := os.WriteFile(path, []byte(invalid), 0600); err != nil {
			t.Fatal(err)
		}
		if _, _, err := plugins.Inspect(t.Context(), src, nil); err == nil {
			t.Fatalf("invalid application service accepted: %s", service)
		}
	}
	if err := os.WriteFile(path, []byte(strings.Replace(string(raw), `"pluginApi":0`, `"pluginApi":2`, 1)), 0600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := plugins.Inspect(t.Context(), src, nil); !errors.Is(err, plugins.ErrUnsupportedManifest) {
		t.Fatal("invalid package inspected", err)
	}
	tree, err := plugins.ReadTree(src.Path, true)
	if err != nil {
		t.Fatal(err)
	}
	invalid := release
	invalid.Manifest.Hash = tree.Hash
	invalid.Manifest.PluginAPI = 2
	item := s.db.Installed[m.Key]
	if _, err := s.stageLocked(7, invalid, tree); !errors.Is(err, plugins.ErrUnsupportedManifest) {
		t.Fatal("reviewed wrong protocol", err)
	}
	if err := s.reloadLocked(item, invalid, tree); !errors.Is(err, plugins.ErrUnsupportedManifest) {
		t.Fatal("reloaded wrong protocol", err)
	}
	// A cached summary can look compatible. Rollback and restart must verify the bytes.
	if err := tree.Publish(s.versions); err != nil {
		t.Fatal(err)
	}
	invalid.Manifest.PluginAPI = m.PluginAPI
	item.Previous = &invalid
	s.db.Installed[m.Key] = item
	if err := s.manageLocked(m.Key, m.Hash, "rollback"); !errors.Is(err, plugins.ErrUnsupportedManifest) {
		t.Fatal("rollback trusted cached metadata", err)
	}
	if s.db.Installed[m.Key].Current.Manifest.Hash != m.Hash {
		t.Fatal("failed rollback replaced current version")
	}
	item.Current = invalid
	item.Previous = nil
	db := s.nextLocked()
	db.Installed[m.Key] = item
	if err := s.persistLocked(db); err != nil {
		t.Fatal(err)
	}
	s.loaded = false
	if err := s.openLocked(); err != nil {
		t.Fatal(err)
	}
	item = s.db.Installed[m.Key]
	if item.Enabled || item.Trusted || item.trustsReact() || len(item.Current.Manifest.Problems) == 0 {
		t.Fatal("restored incompatible install")
	}
	if err := s.manageLocked(m.Key, tree.Hash, "enable"); !errors.Is(err, plugins.ErrUnsupportedManifest) {
		t.Fatal("enabled incompatible package", err)
	}
}

func TestPluginProtocolWorkerContract(t *testing.T) {
	s := pluginTestService(t)
	ref := installRecoveryWorker(t, s, "contract", `
  if (work.api.protocol!==0 || work.api.major!==0 || work.api.minor!==1 || work.api.patch!==0 || work.service.protocol!==0) throw Error('incorrect API');
  work.commands.register('run',async()=>{
   const api=work.host;
   const input={id:'write',method:'storage.set',params:{key:'note',value:'saved'}};
   const first=api.request(input);
   const duplicate=await api.request(input);
   const saved=await first;
   const read=await api.request({id:'write',method:'storage.get',params:{key:'note'}});
   const unavailable=await api.request({id:'x',method:'service.migrate'});
   const cancelled=await api.request(input,{signal:AbortSignal.abort()});
   return [saved.ok,read.result.value,duplicate.error.code,unavailable.error.code,api.describe('service.migrate').available,cancelled.error.code];
  });`)
	if err := s.startWorker(t.Context(), 7, ref, "", nil); err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	w := s.workers[ref.Key]
	s.mu.Unlock()
	raw, err := w.call(t.Context(), "command.invoke", map[string]string{"commandId": "run"}, 3*time.Second)
	if err != nil || string(raw) != `[true,"saved","DUPLICATE","UNAVAILABLE",false,"CANCELLED"]` {
		t.Fatal(string(raw), err)
	}
	for _, params := range []map[string]int{{}, {"protocol": 1}} {
		raw, err = w.call(t.Context(), "service.handshake", params, time.Second)
		var ready struct{ Ready *bool }
		if err != nil || json.Unmarshal(raw, &ready) != nil || ready.Ready == nil || *ready.Ready {
			t.Fatal("accepted invalid handshake", string(raw), err)
		}
	}
}

func TestPluginCatalogRespectsWorkspaceGrant(t *testing.T) {
	s := pluginTestService(t)
	src := plugins.Source{Kind: "folder", Path: t.TempDir()}
	writeAccessPlugin(t, src.Path, "0.1.0", true)
	path := filepath.Join(src.Path, "work-plugin.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(strings.Replace(string(raw), `"chat:read"`, `"agent:launch","workspace:read"`, 1)), 0600); err != nil {
		t.Fatal(err)
	}
	m := pluginInstallSource(t, s, src).Manifest
	item := s.db.Installed[m.Key]
	plain := item
	plain.Current.Manifest.Service = nil
	if slices.Contains(availableMethods("worker", plain), "execution.catalog") || !slices.Contains(availableMethods("worker", item), "execution.catalog") {
		t.Fatal("service methods must require an application service")
	}
	ctx := context.WithValue(t.Context(), executionCallerKey{}, executionCaller{key: m.Key, window: 7})
	w := &pluginWorker{owner: s, ctx: ctx, manifest: m, application: true}
	s.workers[m.Key] = w
	defer delete(s.workers, m.Key)
	for _, granted := range []bool{true, false} {
		if !granted {
			item.Grants = nil
			s.db.Installed[m.Key] = item
		}
		result, err := s.serviceCall(ctx, s.scope(7), w, "execution.catalog", nil)
		if err != nil {
			t.Fatal(err)
		}
		paths := result.(map[string]any)["projects"].([]string)
		if granted && !slices.Equal(paths, s.app.Projects.Paths) || !granted && len(paths) > 0 {
			t.Fatal("project disclosure does not match grant", paths)
		}
	}
}
