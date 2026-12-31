//go:build roadmap_native && !plugin_native && !windows

package backend

import (
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"net/http"
	"net/http/cgi"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"ttjl/work/internal/plugins"
	"ttjl/work/internal/plugins/protocol"
)

// Real Git smart HTTPS, with trust scoped to this loopback URL and child
// process. No URL rewriting, local-path transport or disabled verification.
func TestPluginNativeCatalogGit(t *testing.T) {
	bin, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	t.Setenv("NO_PROXY", "127.0.0.1")
	t.Setenv("no_proxy", "127.0.0.1")
	gitEnv := []string{"GIT_CONFIG_GLOBAL=" + os.DevNull, "GIT_CONFIG_NOSYSTEM=1", "GIT_TERMINAL_PROMPT=0"}
	git := func(dir string, args ...string) string {
		t.Helper()
		cmd := exec.CommandContext(t.Context(), bin, args...)
		cmd.Dir = dir
		cmd.Env = append(gitEnv, "PATH="+os.Getenv("PATH"))
		output, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %s: %s (%v)", args[0], output, err)
		}
		return strings.TrimSpace(string(output))
	}
	publish := func(dir, name string) string {
		t.Helper()
		git(dir, "init", "--quiet", "-b", "main", "--template=")
		git(dir, "add", ".")
		git(dir, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "-m", name)
		git(dir, "clone", "--quiet", "--bare", "--template=", ".", filepath.Join(root, "demo", name+".git"))
		return git(dir, "rev-parse", "HEAD")
	}
	var online atomic.Bool
	var catalogs, packages, offline atomic.Int32
	backend := cgi.Handler{
		Path: bin, Args: []string{"http-backend"}, Dir: root,
		Env: append(gitEnv, "GIT_PROJECT_ROOT="+root, "GIT_HTTP_EXPORT_ALL=1"),
	}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !online.Load() {
			offline.Add(1)
			http.Error(w, "offline", http.StatusServiceUnavailable)
			return
		}
		if r.Method == "POST" {
			switch r.URL.Path {
			case "/demo/catalog.git/git-upload-pack":
				catalogs.Add(1)
			case "/demo/theme.git/git-upload-pack":
				packages.Add(1)
			}
		}
		backend.ServeHTTP(w, r)
	}))
	defer server.Close()
	origin, url := server.URL+"/demo/catalog.git", server.URL+"/demo/theme.git"
	dir := themeFixture(t)
	tree, err := plugins.ReadTree(dir, false)
	if err != nil {
		t.Fatal(err)
	}
	pin := publish(dir, "theme")
	cat := t.TempDir()
	raw := fmt.Sprintf(`{"catalogVersion":%d,"name":"Native","plugins":[{"id":"demo.test-theme","source":{"kind":"git","url":%q,"ref":"main"},"releases":[{"pluginApi":%d,"version":"1.0.0","minimumWork":%q,"execution":"data","commit":%q,"contentHash":%q}]}]}`, protocol.Number(), url, protocol.Number(), protocol.Engine(), pin, tree.Hash)
	if err := os.WriteFile(filepath.Join(cat, "work-catalog.json"), []byte(raw), 0600); err != nil {
		t.Fatal(err)
	}
	commit := publish(cat, "catalog")
	tool := t.TempDir()
	ca := filepath.Join(tool, "local.pem")
	if err := os.WriteFile(ca, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw}), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WORK_AUDIT_GIT", bin)
	t.Setenv("WORK_AUDIT_ORIGIN", server.URL)
	t.Setenv("WORK_AUDIT_CA", ca)
	const launch = `#!/bin/sh
exec "$WORK_AUDIT_GIT" -c "http.$WORK_AUDIT_ORIGIN/.sslCAInfo=$WORK_AUDIT_CA" "$@"
`
	if err := os.WriteFile(filepath.Join(tool, "git"), []byte(launch), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", tool+string(os.PathListSeparator)+os.Getenv("PATH"))
	w, eval := roadmapWindow(t)
	host := nativeRoadmap.plugins
	defer host.closeWindow(w.ID())
	host.mu.Lock()
	err = host.openLocked()
	wasAutomatic := host.db.AutoCheck
	host.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if wasAutomatic {
		defer eval("await call('PluginService.AutoCheck',true);return true")
	}
	api := fmt.Sprintf(`const origin=%q, url=%q, pin=%q, commit=%q, hash=%q, key='demo.test-theme';
 const rpc=(method,...args)=>call('PluginService.'+method,...args);
 const list=()=>rpc('List');
 const catalog=async()=>{for(let i=0;i<200;i++){
 const s=await list();if(!s.checking)return s.catalogs.find(c=>c.url===origin);
 await new Promise(r=>setTimeout(r,50))}throw Error('refresh timed out')};
 const installed=async()=>(await list()).installed.find(x=>x.current.manifest.key===key);
 const inspectGit=()=>rpc('Inspect',{kind:'git',url,ref:'main'},'','');
 const verify=(r,kind)=>r.manifest.key===key && r.manifest.hash===hash && r.manifest.execution==='data' &&
 !r.manifest.capabilities.length && r.source.url===url && r.source.kind===kind && r.source.ref==='main' &&
 r.source.commit===pin && r.source.catalog===(kind==='catalog'?origin:'');
 const checkInstall=async(review,kind)=>{
 if(!verify(review.release,kind))throw Error('review provenance');
 await rpc('Install',review.id,true);
 const item=await installed();
 if(!item?.enabled||!verify(item.current,kind))throw Error('installed source');
 const theme=JSON.parse(await rpc('Asset',key,hash,'themes','dark'));
 if(theme.tokens['--background']!=='#121212')throw Error('theme contents');
 };
 const remove=async()=>{await rpc('Manage',key,hash,'uninstall');if(await installed())throw Error('package still installed')};
 `, origin, url, pin, commit, tree.Hash)
	run := func(script string) {
		t.Helper()
		if got := eval("try {" + api + script + ";return true} catch(e){return String(e)}"); got != true {
			t.Fatal(got)
		}
	}
	disk := func(kind string) {
		t.Helper()
		data, err := os.ReadFile(filepath.Join(host.root, "registry.json"))
		var saved pluginState
		if err == nil {
			err = json.Unmarshal(data, &saved)
		}
		if err != nil {
			t.Fatal("missing persisted registry", err)
		}
		foundCatalog := false
		for _, row := range saved.Catalogs {
			if row.URL == origin {
				foundCatalog = row.Commit == commit && len(row.Releases) == 1 && row.Releases[0].Source.Commit == pin
			}
		}
		if foundCatalog != (kind == "catalog") {
			t.Fatal("persisted catalog does not match active sources")
		}
		item, ok := saved.Installed["demo.test-theme"]
		if kind == "" {
			if _, err := os.Lstat(filepath.Join(host.versions, tree.Hash)); ok || !errors.Is(err, os.ErrNotExist) {
				t.Fatal("uninstall did not remove the package or registry entry", err)
			}
			return
		}
		r, _, err := item.Current.Verify(host.versions)
		if err != nil || r.Manifest.Hash != tree.Hash || r.Source.Kind != kind || r.Source.URL != url || r.Source.Commit != pin {
			t.Fatal("persisted package verification failed", err)
		}
	}
	run(`await rpc('AutoCheck',false);
 await rpc('Catalog',origin,'main',true);
 const row=await catalog();
 if(!row?.warning||row.releases.length)throw Error('missing offline warning');`)
	if offline.Load() == 0 {
		t.Fatal("missing HTTPS request")
	}
	online.Store(true)
	run(`await rpc('RefreshCatalog',origin);
 const row=await catalog();
 if(row.warning||!row.checked||row.commit!==commit||row.ref!=='main'||row.releases.length!==1)throw Error(row.warning||'catalog pin');
 const [release]=row.releases;
 if(!verify(release,'catalog'))throw Error('catalog source');
 await checkInstall(await rpc('Inspect',release.source,key,hash),'catalog');
 try {await inspectGit();return 'same name accepted from another source'}catch(e){if(!String(e).includes('不同来源'))throw e}`)
	if catalogs.Load() == 0 || packages.Load() == 0 {
		t.Fatal("expected catalog and package uploads")
	}
	disk("catalog")
	t.Log("catalog: offline warning, HTTPS refresh, pinned package installation, asset read and source conflict verified")
	run(`await remove();await rpc('Catalog',origin,'main',false);if(await catalog())throw Error('source still registered');`)
	disk("")
	initial := packages.Load()
	run(`const review=await inspectGit();await rpc('Install',review.id,false);
 if(await installed())throw Error('review cancellation ignored');
 await checkInstall(await inspectGit(),'git');`)
	if packages.Load() <= initial {
		t.Fatal("no Git download")
	}
	disk("git")
	run(`await remove()`)
	disk("")
	t.Log("git: independent HTTPS fetch, review cancellation, retry, source, verified package and uninstall")
}
