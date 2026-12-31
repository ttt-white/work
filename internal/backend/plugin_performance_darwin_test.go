//go:build plugin_native && darwin && arm64

package backend

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

// Only this opt-in benchmark has access to real PTYs. It runs one terminal at
// a time in an empty temporary project with no network services.
type terminalPerfShell struct{ nativeMarketShell }

func (terminalPerfShell) TerminalStart(ctx context.Context, req TerminalStartRequest) (TerminalStartResult, error) {
	return nativePlugins.app.TerminalStart(ctx, TerminalStartRequest{WorkspacePath: nativePlugins.app.Projects.Current, Cols: req.Cols, Rows: req.Rows})
}
func (terminalPerfShell) TerminalWrite(ctx context.Context, id, data string) error {
	return nativePlugins.app.TerminalWrite(ctx, id, data)
}
func (terminalPerfShell) TerminalResize(ctx context.Context, id string, cols, rows uint16) error {
	return nativePlugins.app.TerminalResize(ctx, id, cols, rows)
}
func (terminalPerfShell) TerminalAttach(ctx context.Context, id string, ch *mygo.Channel[string]) error {
	return nativePlugins.app.TerminalAttach(ctx, id, ch)
}
func (terminalPerfShell) TerminalClose(ctx context.Context, id string) error {
	return nativePlugins.app.TerminalClose(ctx, id)
}

func init() {
	if os.Getenv("WORK_NATIVE_BENCH") == "builtin" && strings.HasPrefix(os.Getenv("HOME"), os.TempDir()) {
		nativeTestShell = terminalPerfShell{}
	}
}

func TestTerminalPerformance(t *testing.T) {
	mode := os.Getenv("WORK_NATIVE_BENCH")
	if mode != "plugin" && mode != "builtin" {
		t.Skip("use scripts/perf/terminal runner")
	}
	root := os.Getenv("HOME")
	if !strings.HasPrefix(root, os.TempDir()) || os.Getenv("XDG_CONFIG_HOME") != filepath.Join(root, ".config") {
		t.Fatal("expected disposable home")
	}
	work := nativePlugins.app.Projects.Current
	script, err := os.ReadFile(filepath.Join(root, "perf.pl"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(work, "perf.pl"), script, 0600); err != nil {
		t.Fatal(err)
	}
	prior := http.DefaultTransport
	http.DefaultTransport = &offlineMarket{}
	defer func() { http.DefaultTransport = prior }()
	mygo.SetFrontend(os.DirFS(os.Getenv("WORK_PLUGIN_DIST")))
	ctx, cancel := context.WithTimeout(t.Context(), 100*time.Second)
	defer cancel()
	width, height := 870, 608
	if mode == "builtin" {
		width, height = 1182, 576
	}
	w := newAppWindow(mygo.WindowOptions{Title: "Work · PTY performance", Width: width, Height: height, Hidden: true, Page: mygo.PageOptions{Session: mygo.NewEphemeralSession(), BackgroundThrottling: mygo.ThrottlingOff, PreloadAllFrames: true, PreloadScript: sdkFramePreload}})
	w.OnClosed(func() { nativePlugins.closeWindow(w.ID()) })
	defer w.Destroy()
	ready := make(chan struct{})
	w.Page().OnDidFinishLoad(sync.OnceFunc(func() { close(ready) }))
	if err := w.Page().LoadURL("/"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	case <-ready:
	}
	w.Show()
	w.Focus()
	eval := func(script string) any {
		t.Helper()
		out, err := w.Page().EvalContext(ctx, `(async()=>{
 const q=s=>document.querySelector(s), call=(m,...args)=>mygo.call('PluginService.'+m,...args);
 const until=async(fn)=>{for(let n=0;n<400;n++){if(await fn()) return;await new Promise(r=>setTimeout(r,25))}
 throw Error('Timeout '+fn+' '+document.body.innerText.slice(-350))};
 `+script+`})()`)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	eval(`await until(()=>q('[data-app-rail-item=workspaces]'));return true;`)
	var viewID string
	if mode == "plugin" {
		if err := os.WriteFile(filepath.Join(work, "measure-host"), nil, 0600); err != nil {
			t.Fatal(err)
		}
		path, _ := json.Marshal(os.Getenv("WORK_NATIVE_PLUGIN_DIST"))
		eval(`const stage=await call('Inspect',{kind:'folder',path:` + string(path) + `},'','');
 const m=stage.release.manifest;await call('Install',stage.id,true);
 const page=()=>q('[data-app-rail-item="panel:'+m.key+'/terminal"]');await until(page);page().click();
 await until(()=>q('[data-plugin-review=native]'));
 q('[data-plugin-review=native] [role=checkbox]').click();
 await until(()=>q('[data-plugin-review=native] [aria-checked=true]'));
 [...document.querySelectorAll('[data-plugin-review=native] button')].find(b=>b.textContent.trim()==='信任并运行').click();
 await until(()=>q('[data-native-plugin-view]'));return true;`)
		waitNative(t, 12*time.Second, func() bool {
			nativePlugins.mu.Lock()
			defer nativePlugins.mu.Unlock()
			for _, v := range nativePlugins.nativeViews {
				if v.window == w && v.view != nil && v.visible {
					viewID = v.id
					return true
				}
			}
			return false
		})
		time.Sleep(1200 * time.Millisecond)
		nativePlugins.mu.Lock()
		v := nativePlugins.nativeViews[viewID]
		nativePlugins.mu.Unlock()
		if v == nil || v.view == nil {
			t.Fatal("missing native terminal")
		}
		v.view.InsertText("/usr/bin/perl ./perf.pl .\r")
	} else {
		eval(`await until(()=>q('[data-active-group]'));
 document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'t',code:'KeyT',metaKey:true,bubbles:true,cancelable:true}));
 await until(()=>q('[data-terminal-viewport] .xterm-helper-textarea'));
 const css=document.createElement('style');
 css.textContent='[data-terminal-viewport]{position:fixed;left:130px;top:40px;width:857px;height:518px;z-index:40;background:black} .xterm-rows,.xterm-rows *,.xterm-char-measure-element{font-family:Menlo!important}';
 document.head.append(css);q('.xterm-helper-textarea').focus();return true;`)
		time.Sleep(1000 * time.Millisecond)
		eval(`q('.xterm-helper-textarea').focus();await mygo.call('AppService.TerminalWrite','pty-1','/usr/bin/perl ./perf.pl .\r');return true;`)
	}
	response := filepath.Join(work, "response")
	waitNative(t, 65*time.Second, func() bool { b, _ := os.ReadFile(response); return strings.Count(string(b), "\n") == 14 })
	data, _ := os.ReadFile(response)
	t.Logf("%s DSR: %s", mode, data)
	if err := os.WriteFile(filepath.Join(root, "response"), data, 0600); err != nil {
		t.Fatal(err)
	}
	if os.Getenv("WORK_DISPLAY_PROBE") == "" {
		return
	}
	w.Focus()
	if mode == "builtin" {
		eval(`q('.xterm-helper-textarea').focus(); return true`)
	}
	meter := exec.CommandContext(ctx, os.Getenv("WORK_DISPLAY_PROBE"), strconv.Itoa(os.Getpid()))
	meter.Stderr = os.Stderr
	samples, err := meter.Output()
	if err != nil {
		changes, _ := os.ReadFile(filepath.Join(work, "changes"))
		t.Fatalf("%s: %v, %d colors written by PTY, front-end state %v", mode, err, len(changes),
			eval(`return {focus:document.hasFocus(),visible:document.visibilityState,native:!!q('[data-native-plugin-view]'),dialog:!!q('[role=dialog]')}`))
	}
	if changes, err := os.ReadFile(filepath.Join(work, "changes")); err != nil || string(changes) != strings.Repeat("01", 55)+"0" {
		t.Fatalf("mismatched PTY transitions: %d", len(changes))
	}
	var times []float64
	if err := json.Unmarshal(samples, &times); err != nil || len(times) != 100 {
		t.Fatal("bad display sample", err)
	}
	if err := os.WriteFile(filepath.Join(root, "latency.json"), samples, 0600); err != nil {
		t.Fatal(err)
	}
	if mode == "plugin" {
		measureTerminalHost(t, work, root, eval)
	}
}

// Time a click through the WebView event loop to the next animation frame.
// This measures host UI scheduling, not the separate key-to-screen test.
func measureTerminalHost(t *testing.T, work, root string, eval func(string) any) {
	t.Helper()
	measure := func() any {
		return eval(`const b=document.createElement('button');
 b.style.cssText='position:fixed;left:4px;top:4px;width:16px;height:16px;z-index:50';
 b.onclick=()=>{b.style.background=b.style.background==='blue'?'red':'blue'};
 document.body.append(b);
 const result=[];
 try {for(let n=0;n<70;n++) {
    await new Promise(r=>setTimeout(r,7+(n*13)%17));
    const start=performance.now(); b.click(); void b.offsetWidth;
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    if(n>=5) result.push(performance.now()-start);
 }} finally { b.remove(); }
 return result;`)
	}
	mark := func(name string) {
		if err := os.WriteFile(filepath.Join(work, name), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	report := map[string][]any{}
	for _, pass := range []string{"1", "2"} {
		if pass == "1" {
			report["idleMs"] = append(report["idleMs"], measure())
		}
		mark("load-" + pass)
		progress := func() int {
			b, _ := os.ReadFile(filepath.Join(work, "running-"+pass))
			return strings.Count(string(b), "\n")
		}
		waitNative(t, 4*time.Second, func() bool { return progress() > 0 })
		before := progress()
		report["busyMs"] = append(report["busyMs"], measure())
		transfers := progress() - before
		if transfers < 2 {
			t.Fatal("terminal stopped during load sampling")
		}
		report["outputMiB"] = append(report["outputMiB"], 10*transfers)
		mark("stop-" + pass)
		waitNative(t, 4*time.Second, func() bool { _, err := os.Stat(filepath.Join(work, "stopped-"+pass)); return err == nil })
		if pass == "2" {
			report["idleMs"] = append(report["idleMs"], measure())
		}
	}
	data, err := json.Marshal(report)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "host.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
}
