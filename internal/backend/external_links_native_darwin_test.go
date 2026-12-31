//go:build roadmap_native && !plugin_native

package backend

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"ttjl/work/internal/plugins"
)

// Keep external content out of the privileged Work window. The caller verifies
// the exact target before the isolated WebKit instance opens it.
func externalLinkWindow(t *testing.T, permit func(mygo.CallInfo) bool, fixtures ...mygo.Middleware) (func(string), <-chan string) {
	t.Helper()
	if os.Getenv("WORK_AUDIT_LINKS") != "1" {
		t.Skip("set WORK_AUDIT_LINKS=1 for external link checks")
	}
	if permit == nil {
		permit = func(mygo.CallInfo) bool { return false }
	}
	w, run := offlineWorkWindow(t, permit, fixtures...)
	w.SetOpacity(0)
	w.ShowInactive()
	opened := make(chan string, 8)
	w.Page().SetWindowOpenHandler(func(req mygo.WindowOpenRequest) *mygo.WindowOptions {
		select {
		case opened <- req.URL:
		default:
		}
		return nil
	})
	return run, opened
}

func verifyExternalLink(t *testing.T, opened <-chan string, expected, check string) {
	t.Helper()
	select {
	case url := <-opened:
		if url != expected {
			t.Fatalf("unexpected destination %q", url)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("missing URL handoff")
	}
	web := mygo.NewWindow(mygo.WindowOptions{Hidden: true, DisableFocus: true, Page: mygo.PageOptions{Untrusted: true, Session: mygo.NewEphemeralSession(), BackgroundThrottling: mygo.ThrottlingOff}})
	defer web.Destroy()
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	if err := web.Page().LoadURL(expected); err != nil {
		t.Fatal(err)
	}
	for ctx.Err() == nil {
		got, err := web.Page().EvalContext(ctx, check)
		if err == nil && got == true {
			t.Logf("WebKit verified %s", expected)
			return
		}
		time.Sleep(150 * time.Millisecond)
	}
	t.Fatalf("page not rendered: %s", expected)
}

func TestLinksNativeAgentDocs(t *testing.T) {
	run, opened := externalLinkWindow(t, nil, func(ctx context.Context, call mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		if call.Method == "AppService.CheckAgentCLIs" {
			return nativeCLIInventory(AgentCLI{Agent: "opencode"}), nil
		}
		return next(ctx)
	})
	run(`(await wait(()=>$('[data-app-rail-item="account"]'))).click();
    (await wait(()=>$('[data-settings-nav="agents"]'))).click();
    (await wait(()=>$('[data-agent-settings="opencode"] [aria-label$=" 详情"]'))).click();
    const row=$('[data-agent-settings="opencode"]');
    await wait(()=>row.querySelector('[data-install-command]')?.innerText.includes('opencode'));
    const link=await wait(()=>row.querySelector('a[target="_blank"][rel~="noreferrer"]'));
    if(link.innerText.trim()!=='官方安装文档')throw Error(link.innerText);
    link.click()`)
	verifyExternalLink(t, opened, "https://opencode.ai/docs/", `location.origin==='https://opencode.ai' && /opencode/i.test(document.title) && /install/i.test(document.body.innerText)`)
}

func TestLinksNativeTerminal(t *testing.T) {
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.RequestURI() != "/Case?Item=Keep" {
			http.NotFound(w, r)
			return
		}
		fmt.Fprint(w, "<html><body>terminal-click-ok</body></html>")
	}))
	defer service.Close()
	target := service.URL + "/Case?Item=Keep#Docs"
	directory := t.TempDir()
	run, opened := externalLinkWindow(t, func(call mygo.CallInfo) bool {
		switch call.Method {
		case "AppService.TerminalAttach", "AppService.TerminalResize", "AppService.TerminalClose":
			return true
		}
		return false
	}, func(ctx context.Context, call mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		if call.Method != "AppService.TerminalStart" {
			return next(ctx)
		}
		req := call.Args[0].(TerminalStartRequest)
		cmd := exec.CommandContext(t.Context(), "/bin/sh", "-c", `printf '\033]8;;%s\007Docs\033]8;;\007\r\n' "$1"; read -r _`, "terminal", target)
		cmd.Env = []string{"PATH=/usr/bin:/bin"}
		cmd.Dir = directory
		id := "test-link-pty"
		session, err := startPTY(cmd, req, directory, req.Cols, req.Rows, workspaceWindowID(ctx), id, nativeRoadmap.Terminals)
		if err != nil {
			return nil, err
		}
		t.Cleanup(func() {
			session.closePTY()
			mgr := nativeRoadmap.Terminals
			mgr.Mu.Lock()
			delete(mgr.Sessions, id)
			mgr.Mu.Unlock()
		})
		return TerminalStartResult{ID: id, Command: "test", Title: "测试终端"}, nil
	})
	run(`const menu=await wait(()=>$('[data-active-group] [aria-label="窗格操作"]'));
    menu.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
    (await wait(()=>$('[data-pane-menu-item="new"]'))).click();
    (await wait(()=>[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='新建终端'||b.getAttribute('aria-label')==='新建终端'))).click();
    await wait(()=>$('.xterm-screen')?.offsetWidth);
    await wait(()=>$('.xterm-rows')?.textContent.includes('Docs'));
    window.clickLink=async()=>{
      const row=$('.xterm-screen'),rect=row.getBoundingClientRect(),x=rect.left+9,y=rect.top+8;
      const node=document.elementFromPoint(x,y);
      const fire=type=>node.dispatchEvent(new MouseEvent(type,{bubbles:true,view:window,metaKey:true,clientX:x,clientY:y,buttons:type==='mousedown'?1:0}));
      node.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,view:window,clientX:x+120,clientY:y}));
      await wait(()=>{fire('mousemove');return $('.xterm[data-terminal-osc-link]')});
      fire('mousedown');fire('mouseup');return wait(()=>$('[data-terminal-external-link]'));
    };
    const dialog=await clickLink();
    if(!dialog.innerText.includes('/Case?Item=Keep#Docs'))throw Error(dialog.innerText);
    dialog.querySelector('button').click();await wait(()=>!$('[data-terminal-external-link]'));`)
	select {
	case <-opened:
		t.Fatal("cancel opened a URL")
	case <-time.After(250 * time.Millisecond):
	}
	run(`const dialog=await clickLink();dialog.querySelector('a[rel~="noopener"][rel~="noreferrer"]').click();`)
	verifyExternalLink(t, opened, target, fmt.Sprintf(`location.href===%q && document.body.innerText.includes('terminal-click-ok')`, target))
}

// Pin a public catalog listing (work-plugin@32f35754) as data only. Neither
// the plugin archive nor the local user's registry is read or executed.
func TestLinksNativePluginSource(t *testing.T) {
	const commit = "217e4687582c171d13c35cd92897d0c7210eba9a"
	const digest = "61d758c3ff12786bb94606f0ca88e566a9cb74e7977aeefd4c4bdc74da10c442"
	const repo = "https://github.com/ttt-white/work-plugin"
	manifest := plugins.Manifest{Key: "ttt-white.chat-dingtalk", Name: "钉钉助手", Version: "0.1.3", Execution: "trusted-worker", Hash: digest, Engine: ">=1.4.0", Listing: &plugins.CatalogListing{Name: "Work 插件"}}
	release := plugins.Release{Manifest: manifest, Source: plugins.Source{Kind: "catalog", URL: workCatalogURL, Ref: "main", Commit: commit, Path: "dingtalk/src", Catalog: workCatalogURL}}
	local, _ := workTheme(t)
	snapshot := PluginSnapshot{Installed: []PluginInstall{}, Logs: []PluginLog{}, Bundles: []plugins.Release{local}, Selected: map[string]string{}, Catalogs: []PluginCatalog{{URL: workCatalogURL, Ref: "main", Releases: []plugins.Release{release}}}, Project: nativeRoadmap.Projects.Current}
	run, opened := externalLinkWindow(t, nil, func(ctx context.Context, call mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		if call.Method == "PluginService.List" {
			return snapshot, nil
		}
		return next(ctx)
	})
	run(`(await wait(()=>$('[data-app-rail-item="plugins"]'))).click();
    (await wait(()=>$('[data-plugin-key="ttt-white.chat-dingtalk"] [data-plugin-row-name]'))).click();
    window.detail=()=>document.querySelector('[data-plugin-details="ttt-white.chat-dingtalk"]');
    window.tab=label=>[...detail().querySelectorAll('[role="tab"]')].find(b=>b.innerText.trim()===label);
    await wait(()=>detail()?.innerText.includes('0.1.3'));
    tab('版本与来源').dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));
    await wait(()=>detail().innerText.includes('` + commit + `')&&detail().innerText.includes('` + digest + `')&&detail().innerText.includes('dingtalk/src'));
    tab('详情').dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));
    window.external=label=>[...detail().querySelectorAll('button')].find(b=>b.innerText.trim()===label);
    (await wait(()=>external('仓库'))).click();`)
	verifyExternalLink(t, opened, repo, `location.pathname==='/ttt-white/work-plugin' && document.title.includes('ttt-white/work-plugin') && document.body.innerText.includes('work-catalog.json')`)
	run(`external('在 GitHub 上阅读 README').click()`)
	verifyExternalLink(t, opened, repo+"/tree/"+commit+"/dingtalk/src#readme", `location.pathname.endsWith('/dingtalk/src') && document.body.innerText.includes('work-plugin.json')`)
	run(`(await wait(()=>$('[data-plugin-key="demo.test-theme"] [data-plugin-row-name]'))).click();
    const local=await wait(()=>$('[data-plugin-details="demo.test-theme"]'));
    await wait(()=>local.innerText.includes('1.0.0'));
    if(local.innerText.includes('仓库') || local.innerText.includes('GitHub'))throw Error('local fixture exposed an external URL');`)
}
