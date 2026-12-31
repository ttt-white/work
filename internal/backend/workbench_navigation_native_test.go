//go:build roadmap_native && !plugin_native

package backend

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/sqlite"
	"ttjl/work/internal/remote"
)

// Pair the native caller to a separate scheduler through a loopback TLS relay.
// The model catalog and Pi executable are fixtures. The renderer, session
// index, RPC dispatch, workspace, scheduler and run output are real.
func navigationHost(t *testing.T, ctx context.Context, app *AppService) string {
	t.Helper()
	router := newRemoteRouter(app)
	router.methods["catalog"] = func() Catalog { return Catalog{Models: app.Models.Models} }
	router.methods["checkAgentCLIs"] = func(bool) []AgentCLI { return []AgentCLI{} }
	return navigationHostRouter(t, ctx, router)
}

func nativeRelayHost(t *testing.T, ctx context.Context, router remote.Handler) (*remote.Node, remote.Route) {
	t.Helper()
	key := strings.Repeat("a", 48)
	relay, err := remote.NewRelay(key, 16, 1024*1024)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewTLSServer(relay)
	t.Cleanup(server.Close)
	t.Cleanup(relay.Close)
	fp := sha256.Sum256(server.Certificate().Raw)
	host, err := remote.New(&memoryIdentity{}, router)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(host.Close)
	settings := remote.Settings{Enabled: true, Mode: "relay", Name: "Office", Relay: "wss" + strings.TrimPrefix(server.URL, "https"), Pin: hex.EncodeToString(fp[:]), Port: 48438}
	if err = host.Configure(settings, key); err != nil {
		t.Fatal(err)
	}
	for !host.Status().RelayOnline {
		if ctx.Err() != nil {
			t.Fatal(ctx.Err())
		}
		time.Sleep(10 * time.Millisecond)
	}
	return host, remote.Route{Relay: settings.Relay, Pin: settings.Pin}
}

func navigationHostRouter(t *testing.T, ctx context.Context, router remote.Handler) string {
	t.Helper()
	host, _ := nativeRelayHost(t, ctx, router)
	client, err := remote.New(&memoryIdentity{}, newRemoteRouter(nativeRoadmap))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	req, err := client.Request()
	if err != nil {
		t.Fatal(err)
	}
	grant, err := host.Grant(req)
	if err != nil {
		t.Fatal(err)
	}
	id, err := client.Pair(ctx, "Office", grant)
	if err != nil {
		t.Fatal(err)
	}
	if err = client.Wait(ctx, id); err != nil {
		t.Fatal(err)
	}
	r := nativeRoadmap.remote
	r.mu.Lock()
	original := r.node
	r.node = client
	r.mu.Unlock()
	t.Cleanup(func() { r.mu.Lock(); r.node = original; r.mu.Unlock() })
	return id
}

func TestNavigationNativeRemoteWindow(t *testing.T) {
	dist := os.Getenv("WORK_AUDIT_DIST")
	if dist == "" {
		t.Skip("WORK_AUDIT_DIST must point at a built desktop frontend")
	}
	if _, err := os.Stat(filepath.Join(dist, "index.html")); err != nil {
		t.Fatal(err)
	}
	// Resolve the native library before the test switches to an empty agent profile.
	if err := sqlite.Load(); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 55*time.Second)
	defer cancel()
	_, logs, _ := sessionIndexFixture(t, 0)
	project, err := CanonicalPath(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	app := &AppService{Projects: &ProjectStore{Current: project, Paths: []string{project}, File: filepath.Join(t.TempDir(), "projects.json")}, Models: &ModelCatalog{}, Commands: NewCommandCatalog(), Terminals: NewTerminalManager()}
	pluginAgentFixture(t, app)
	t.Cleanup(func() { StopAutomations(app) })
	log := fmt.Sprintf("{\"type\":\"session\",\"id\":\"audit\",\"cwd\":%q}\n", project) +
		"{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"独有回放标题\"}}\n" +
		"{\"type\":\"message\",\"message\":{\"role\":\"assistant\",\"content\":\"" + strings.Repeat("细节", 150) + "完整正文标记\"}}\n"
	if err = os.WriteFile(filepath.Join(logs, "history.jsonl"), []byte(log), 0600); err != nil {
		t.Fatal(err)
	}
	id := navigationHost(t, ctx, app)
	config := AutomationConfig{Name: "远程巡检", Prompt: "Reviewed", ProjectPath: project, WorkspacePath: project, WorkspaceMode: "existing", Agent: "pi", Model: "demo/model", Surface: "chat", Rule: "0 9 * * *", Timezone: "UTC", PrecheckTimeoutSeconds: 60, Enabled: true}
	task, err := app.SaveAutomation(ctx, "", 0, config)
	if err != nil {
		t.Fatal(err)
	}
	mygo.SetFrontend(os.DirFS(dist))
	t.Cleanup(func() { mygo.SetFrontend(roadmapFrontend) })
	w := newAppWindow(mygo.WindowOptions{Width: 1280, Height: 820, Hidden: true, Title: "Work Navigation", Page: mygo.PageOptions{Session: mygo.NewEphemeralSession(), BackgroundThrottling: mygo.ThrottlingOff}})
	r := nativeRoadmap.remote
	wid := w.ID()
	r.mu.Lock()
	r.windows[wid] = id
	r.mu.Unlock()
	t.Cleanup(func() { w.Destroy(); r.mu.Lock(); delete(r.windows, wid); r.mu.Unlock() })
	opened := make(chan string, 2)
	w.Page().SetWindowOpenHandler(func(req mygo.WindowOpenRequest) *mygo.WindowOptions {
		select {
		case opened <- req.URL:
		default:
		}
		return nil
	})
	ready := make(chan struct{}, 1)
	w.Page().OnDidFinishLoad(func() {
		select {
		case ready <- struct{}{}:
		default:
		}
	})
	query := url.Values{"remote": {id}, "hostName": {"Office"}, "hostOS": {runtime.GOOS}}
	if err = w.Page().LoadURL(BuildWindowURL(query.Encode())); err != nil {
		t.Fatal(err)
	}
	select {
	case <-ready:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	run := func(t *testing.T, js string) {
		t.Helper()
		got, err := w.Page().EvalContext(ctx, `(async()=>{
 const el=s=>document.querySelector(s);
 const wait=async (fn,what)=>{const stop=performance.now()+8000;
 while(performance.now()<stop){const value=fn();if(value)return value;await new Promise(r=>setTimeout(r,40))}
 throw Error('missing '+what+' / '+document.body.innerText.slice(-650))};
 const find=s=>wait(()=>el(s),s);
 const button=label=>wait(()=>[...document.querySelectorAll('button:not(:disabled)')].find(b=>b.getClientRects().length&&(b.innerText.trim()===label||b.getAttribute('aria-label')===label)),label);
 const fill=(field,text)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,text); field.dispatchEvent(new Event('input',{bubbles:true}))};
 const menu=async()=>{const trigger=await find('[data-active-group] [aria-label="窗格操作"]');
 trigger.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
 (await find('[data-pane-menu-item="new"]')).click();return find('.new-tab-menu [role="combobox"]')};
 try{ `+js+`
 return true}catch(e){return String(e)} })()`)
		if err != nil || got != true {
			t.Fatalf("native workbench: %v %v", got, err)
		}
	}
	if !t.Run("history", func(t *testing.T) {
		run(t, `const input=await menu();fill(input,'独有回放标题');
 const row=await find('.new-tab-menu [role="option"]');
 if(!row.innerText.includes('打开历史会话')) throw Error(row.innerText);
 row.click();await wait(()=>el('[data-active-group]')?.textContent.includes('完整正文标记'),'full transcript');`)
	}) {
		return
	}
	if !t.Run("web address", func(t *testing.T) {
		run(t, `const input=await menu();fill(input,'file:///tmp/audit');
 await find('.new-tab-menu [role="status"]');
 if(el('.new-tab-menu [role="option"]'))throw Error('file URL exposed');
 fill(input,'https://example.invalid/Case?Tag=Keep#Anchor');
 (await find('.new-tab-menu [role="option"]')).click();`)
		select {
		case href := <-opened:
			if href != "https://example.invalid/Case?Tag=Keep#Anchor" {
				t.Fatal(href)
			}
		case <-time.After(4 * time.Second):
			t.Fatal("web URL not handed off to MyGo")
		}
	}) {
		return
	}
	t.Run("host scheduler", func(t *testing.T) {
		run(t, `(await find('[data-app-rail-item="automations"]')).click();
 (await find('[data-automation-row]')).click();
 (await button('编辑')).click();
 const settings=await find('[aria-label="自动化设置"]');
 await wait(()=>settings.innerText.includes('由 Office 存储和调度')&&settings.innerText.includes('下次 '),'Office and preview');
 fill(await find('[aria-label="自动化名称"]'),'Office 修订');
 (await button('保存更改')).click();
 await wait(()=>!el('[aria-label="自动化设置"]')&&document.body.innerText.includes('Office 修订'),'save');
 (await button('编辑')).click();
 const saved=(await find('[aria-label="自动化名称"]')).value;
 if(saved!=='Office 修订')throw Error('stale title: '+saved+' / '+el('[data-automations-page-title]')?.textContent);
 (await button('取消')).click();
 (await button('立即运行')).click();
 await wait(()=>document.body.innerText.includes('offline-completed'),'host run output');
 await button('重新运行');`)
		list, err := app.ListAutomations()
		if err != nil || len(list.Automations) != 1 || list.Automations[0].ID != task.ID || list.Automations[0].Revision != task.Revision+1 || len(list.Runs) != 1 || list.Runs[0].Status != "completed" || list.Runs[0].WorkspacePath != project {
			t.Fatal(list, err)
		}
		local, err := nativeRoadmap.ListAutomations()
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range local.Automations {
			if row.ID == task.ID || row.Config.ProjectPath == project {
				t.Fatal("leaked to local scheduler")
			}
		}
	})
}
