//go:build roadmap_native && !plugin_native

package backend

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"ttjl/work/internal/plugins"
)

// Exercise the unsupported-system path in the unbundled native test binary.
// Never request desktop notification permission on a developer's machine.
func TestNotificationNativePluginFallback(t *testing.T) {
	if mygo.NotificationsSupported() {
		t.Skip("requires unsupported notification backend")
	}
	s := nativeRoadmap.plugins
	s.mu.Lock()
	err := s.openLocked()
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	const manifest = `{"manifestVersion":0,"pluginApi":0,"id":"native-notices","name":"测试通知","version":"1.0.0","engines":{"work":">=0.1.0"},"execution":"sandboxed-ui","capabilities":["notifications:show"],"contributes":{"panels":[{"id":"notices","title":"通知","entry":"panel.html","frame":"iframe","icon":"calendar"}]},"leftSidebar":[{"panel":"notices","title":"通知"}]}`
	for name, body := range map[string]string{"work-plugin.json": manifest, "panel.html": "<main>notices</main>"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir}).Manifest
	t.Cleanup(func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if err := s.manageLocked(m.Key, m.Hash, "uninstall"); err != nil {
			t.Error(err)
		}
	})
	w, eval := roadmapWindow(t)
	ref, err := json.Marshal(pluginTestRef(s, w.ID(), m.Key))
	if err != nil {
		t.Fatal(err)
	}
	result := eval(`const ref=` + string(ref) + `, instance='notice-probe';
 const api=(name,...args)=>call('PluginService.'+name,...args);
 const notify=(id,title,body)=>api('FrameCall',ref,'panels',id,'notifications.show',JSON.stringify({title,body}));
 await api('Methods',ref,'panels','notices',instance);
 try{await notify('not-active','test','');return 'unregistered frame allowed'}catch{}
 for(const [title,body] of [['任务完成','测试'],['',''],[' \t ','正文'],['任务\u0000标题',''],['任务','完成\u0000正文'],
   ['超'.repeat(86),''],['通知','超'.repeat(342)]]){
 if(JSON.parse(await notify(instance,title,body)).delivered!==false)return 'incorrect receipt'
 }return true`)
	if result != true {
		t.Fatal(result)
	}
}

func TestNotificationNativePullFallback(t *testing.T) {
	if mygo.NotificationsSupported() {
		t.Skip("requires unsupported notification backend")
	}
	s := nativeRoadmap
	p := s.Projects
	path := p.Current
	const repo = "github.com/team/app"
	if err := s.SetGitHubProject(t.Context(), path, "", repo, false); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.SetGitHubProject(context.Background(), path, repo, "", false); err != nil {
			t.Error(err)
		}
	})
	sub := p.github[path]
	page, err := decodeGitHubGraphQL([]byte(mergeTestInbox), "github.com")
	if err != nil {
		t.Fatal(err)
	}
	p.finishGitHub(path, sub, page, nil, time.Now())
	w, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool {
		switch c.Method {
		case "AppService.ListGitHubProjects", "AppService.SetGitHubProject", "AppService.MarkGitHubPulls":
			return true
		}
		return false
	})
	run(`await wait(()=>$('[data-activity-item-id="changes"]'))`)
	if err := GitHubInboxClicked.Emit(w, path); err != nil {
		t.Fatal(err)
	}
	run(`(await wait(()=>$('[aria-label="GitHub 项目设置"]'))).click();
 const toggle=()=>$('#project-github [role=switch][aria-label="GitHub PR 桌面通知"]');
 (await wait(toggle)).click();await wait(()=>toggle()?.getAttribute('aria-checked')==='true')`)
	update, err := decodeGitHubGraphQL([]byte(strings.Replace(mergeTestInbox, "10:00:00", "10:01:00", 1)), "github.com")
	if err != nil {
		t.Fatal(err)
	}
	count := p.finishGitHub(path, sub, update, nil, time.Now())
	if count != 1 {
		t.Fatal(count)
	}
	p.notifyGitHub(sub.notificationContext(t.Context()), w, path, sub, count)
	rows := s.ListGitHubProjects()
	if len(rows) != 1 || !strings.Contains(rows[0].NotificationProblem, "不支持") || !rows[0].Pulls[0].Unread {
		t.Fatal(rows)
	}
	if err := GitHubInboxChanged.Emit(w, true); err != nil {
		t.Fatal(err)
	}
	run(`const warn=()=>$('#project-github [role=alert]')?.textContent.includes('不支持桌面通知');await wait(warn);
 $('#project-github [role=switch][aria-label="GitHub PR 桌面通知"]').click();
 await wait(()=>!warn());(await wait(()=>$('[aria-label="关闭设置"]'))).click();
 (await wait(()=>$('[data-app-rail-item="activity"]'))).click();
 await wait(()=>document.body.innerText.includes('Private update'))`)
}

// Use the exact options and handler passed to MyGo, without posting a
// notification or requesting system permissions. Exercise a real WebView.
func TestNotificationNativePullClick(t *testing.T) {
	s := nativeRoadmap
	p := s.Projects
	path := p.Current
	const repo = "github.com/team/app"
	if err := s.SetGitHubProject(t.Context(), path, "", repo, true); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.SetGitHubProject(context.Background(), path, repo, "", false); err != nil {
			t.Error(err)
		}
	})
	sub := p.github[path]
	page, err := decodeGitHubGraphQL([]byte(mergeTestInbox), "github.com")
	if err != nil {
		t.Fatal(err)
	}
	if n := p.finishGitHub(path, sub, page, nil, time.Now()); n != 0 {
		t.Fatal("first refresh", n)
	}
	next := strings.Replace(mergeTestPR, "10:00:00", "10:01:00", 1)
	other := strings.NewReplacer(`"number":1`, `"number":2`, "PR_one", "PR_two", "Private update", "New change").Replace(next)
	update, err := decodeGitHubGraphQL([]byte(strings.Replace(mergeTestInbox, mergeTestPR, next+`},{`+other, 1)), "github.com")
	if err != nil {
		t.Fatal(err)
	}
	count := p.finishGitHub(path, sub, update, nil, time.Now())
	if count != 2 {
		t.Fatal("changed pulls", count)
	}
	window := func() (*mygo.Window, func(string)) {
		w, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool { return c.Method == "AppService.ListGitHubProjects" })
		run(`await wait(()=>$('[data-native-chat-prompt-editor]'));`)
		return w, run
	}
	wait := func(ok func() bool) {
		t.Helper()
		until := time.Now().Add(3 * time.Second)
		for !ok() && time.Now().Before(until) {
			time.Sleep(25 * time.Millisecond)
		}
		if !ok() {
			t.Fatal("window state not reached")
		}
	}
	const dialog = `await wait(()=>{const d=$('[aria-label="GitHub 项目设置"]')?.closest('[role="dialog"]');return d&&['team/app','Private update','New change'].every(v=>d.innerText.includes(v))});`
	primary, run := window()
	opts, click := p.githubNotification(sub.notificationContext(t.Context()), primary, path, sub, count)
	if opts.Title != filepath.Base(path) || opts.Body != "GitHub 有 2 个 PR 更新" || opts.ID != "github-"+ProjectFingerprint(path) {
		t.Fatal(opts)
	}
	primary.Show()
	primary.Minimize()
	wait(primary.IsMinimized)
	mygo.RunOnMain(click)
	wait(func() bool { return primary.IsVisible() && !primary.IsMinimized() })
	run(dialog)
	t.Log("minimized workbench restored; PR list opened")
	primary.Destroy()
	secondary, run2 := window()
	id := secondary.ID()
	p.Mu.Lock()
	if p.WindowPaths == nil {
		p.WindowPaths = map[int]string{}
	}
	p.WindowPaths[id] = path
	p.Mu.Unlock()
	t.Cleanup(func() { p.Mu.Lock(); delete(p.WindowPaths, id); p.Mu.Unlock() })
	mygo.RunOnMain(click)
	wait(secondary.IsVisible)
	run2(dialog)
	t.Log("closed primary; hidden local workbench selected")
	secondary.Hide()
	if err := s.SetGitHubProject(t.Context(), path, repo, repo, false); err != nil {
		t.Fatal(err)
	}
	mygo.RunOnMain(click)
	if secondary.IsVisible() {
		t.Fatal("click after notifications disabled")
	}
	if err := s.SetGitHubProject(t.Context(), path, repo, repo, true); err != nil {
		t.Fatal(err)
	}
	mygo.RunOnMain(click)
	if secondary.IsVisible() {
		t.Fatal("old click revived after re-enabling notifications")
	}
	_, click = p.githubNotification(sub.notificationContext(t.Context()), primary, path, sub, count)
	mygo.RunOnMain(click)
	wait(secondary.IsVisible)
	secondary.Hide()
	t.Log("re-enabled notifications: only a fresh click opened the workbench")
	if err := s.SetGitHubProject(t.Context(), path, repo, "", false); err != nil {
		t.Fatal(err)
	}
	mygo.RunOnMain(click)
	if secondary.IsVisible() {
		t.Fatal("stale click after disconnect")
	}
	if err := s.SetGitHubProject(t.Context(), path, "", repo, true); err != nil {
		t.Fatal(err)
	}
	mygo.RunOnMain(click)
	if secondary.IsVisible() {
		t.Fatal("old click applied to new subscription")
	}
}
