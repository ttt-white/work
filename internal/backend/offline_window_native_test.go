//go:build roadmap_native && !plugin_native

package backend

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

// Load Work with the production renderer and window-scoped IPC. Only the
// selected service methods can run in addition to workspace initialization.
func offlineWorkWindow(t *testing.T, permit func(mygo.CallInfo) bool, fixtures ...mygo.Middleware) (*mygo.Window, func(string)) {
	t.Helper()
	dist := os.Getenv("WORK_AUDIT_DIST")
	if dist == "" {
		t.Skip("requires WORK_AUDIT_DIST")
	}
	if _, err := os.Stat(filepath.Join(dist, "index.html")); err != nil {
		t.Fatal(err)
	}
	mygo.SetFrontend(os.DirFS(dist))
	t.Cleanup(func() { mygo.SetFrontend(roadmapFrontend) })
	models := []Model{{Agent: "claude", Value: "default", Label: "Offline Claude", Default: true, Efforts: []string{}}}
	catalog := nativeRoadmap.Models
	catalog.mu.Lock()
	old := catalog.Models
	catalog.Models = models
	catalog.mu.Unlock()
	t.Cleanup(func() { catalog.mu.Lock(); catalog.Models = old; catalog.mu.Unlock() })
	w := mygo.NewWindow(mygo.WindowOptions{Hidden: true, Title: "Work offline fixture", Width: 1180, Height: 780, Page: mygo.PageOptions{Session: mygo.NewEphemeralSession(), BackgroundThrottling: mygo.ThrottlingOff, PreloadScript: `localStorage.setItem('work.editor.preferences.v1','{"autoSave":false}');localStorage.setItem('work-shell-preferences','{"defaultAgent":"claude"}');`}})
	t.Cleanup(w.Destroy)
	// Inject only within this window. Unhandled calls still pass through the
	// default offline restrictions below.
	for _, fixture := range fixtures {
		mygo.Intercept(func(ctx context.Context, call mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
			if mygo.CallerWindow(ctx) == w {
				return fixture(ctx, call, next)
			}
			return next(ctx)
		})
	}
	// Do not scan the launching user's history or probe any real providers.
	mygo.Intercept(func(ctx context.Context, call mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		if mygo.CallerWindow(ctx) != w {
			return next(ctx)
		}
		switch call.Method {
		case "AppService.Catalog":
			return Catalog{Models: models, Unavailable: []string{}}, nil
		case "AppService.CachedSessionHistory", "AppService.SessionHistoryDepth":
			return []SessionRecord{}, nil
		case "AppService.CheckAgentCLIs":
			return []AgentCLI{}, nil
		case "AppService.SlashCommands":
			return SlashCatalog{Agent: "claude", Skills: []SlashSkillItem{}, Commands: []SlashCommandItem{}}, nil
		case "AppService.SelectWorkspace", "AppService.Workspace", "AppService.WorkspaceDetails", "AppService.WorkspaceChangeStats", "AppService.WorkspaceColumns", "AppService.Info":
			return next(ctx)
		default:
			if permit(call) {
				return next(ctx)
			}
			return nil, errors.New("offline test: " + call.Method)
		}
	})
	// Public npm downloads can take longer than local UI checks.
	limit := 75 * time.Second
	if len(fixtures) > 0 && os.Getenv("WORK_TEST_ISOLATED_NPM") == "1" {
		limit = 10 * time.Minute
	}
	ctx, cancel := context.WithTimeout(t.Context(), limit)
	t.Cleanup(cancel)
	ready := make(chan struct{}, 1)
	w.Page().OnDidFinishLoad(func() {
		select {
		case ready <- struct{}{}:
		default:
		}
	})
	if err := w.Page().LoadURL("/"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-ready:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	return w, func(js string) {
		t.Helper()
		result, err := w.Page().EvalContext(ctx, ` (async()=>{
 const $=s=>document.querySelector(s);
 const wait=async (predicate,timeout=8000)=>{const end=performance.now()+timeout;
 do{const result=predicate();if(result)return result;await new Promise(resolve=>setTimeout(resolve,50))}while(performance.now()<end);
 throw Error('timeout '+predicate+' / '+document.body.innerText.slice(-850))};
 try{ `+js+`;return true}catch(error){return String(error)} })()`)
		if err != nil || result != true {
			t.Fatalf("native result=%v err=%v", result, err)
		}
	}
}
