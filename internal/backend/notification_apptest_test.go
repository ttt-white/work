//go:build window_close_native && !plugin_native && !roadmap_native

package backend

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/apptest"
	"ttjl/work/internal/plugins"
)

// TestMain installs MyGo's fake window backend. Notifications never leave it.
func notificationTestWindow(t *testing.T) *mygo.Window {
	t.Helper()
	apptest.Reset()
	mygo.ClearNotifications()
	t.Cleanup(mygo.ClearNotifications)
	t.Cleanup(func() { apptest.FailNotifications(nil) })
	w := mygo.NewWindow(mygo.WindowOptions{Hidden: true})
	t.Cleanup(w.Destroy)
	return w
}

func TestNotificationAppPluginDelivery(t *testing.T) {
	w := notificationTestWindow(t)
	s := pluginTestService(t)
	const method = "notifications.show"
	install := func(id, capability string) PluginRef {
		t.Helper()
		dir := t.TempDir()
		manifest := `{"manifestVersion":0,"pluginApi":0,"id":"` + id + `","name":"归档助手","version":"1.0.0","engines":{"work":">=0.1.0"},"execution":"sandboxed-ui","capabilities":["` + capability + `"],"contributes":{"panels":[{"id":"notices","title":"通知","entry":"panel.html","frame":"iframe"}]}}`
		for name, body := range map[string]string{"work-plugin.json": manifest, "panel.html": "<main>通知</main>"} {
			if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
				t.Fatal(err)
			}
		}
		m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir}).Manifest
		ref := pluginTestRef(s, w.ID(), m.Key)
		methods, err := s.registerFrameLocked(w.ID(), ref, "panels", "notices", ref.Key, false)
		if err != nil || slices.Contains(methods, method) != (capability == "notifications:show") {
			t.Fatal(methods, err)
		}
		return ref
	}
	allowed := install("with-notice", "notifications:show")
	denied := install("without-notice", "storage:own")
	send := func(ref PluginRef, title, body string) (bool, error) {
		t.Helper()
		raw, _ := json.Marshal(map[string]string{"title": title, "body": body})
		value, err := s.host(t.Context(), s.scope(w.ID()), ref.Key, ref.Hash, "panels", ref.Key, method, raw, nil)
		receipt, _ := value.(map[string]bool)
		sent, ok := receipt["delivered"]
		if err == nil && !ok {
			t.Fatalf("missing delivery receipt: %v", value)
		}
		return sent, err
	}
	if sent, err := send(denied, "不应投递", ""); err == nil || sent {
		t.Fatal(sent, err)
	}
	title := strings.Repeat("事", 85) + "!"
	body := strings.Repeat("🙂", 256)
	for _, invalid := range [][2]string{{"", "正文"}, {title + "!", body}, {title, body + "!"}, {" \t ", "正文"}, {"任务\x00标题", ""}, {"任务", "完成\x00正文"}} {
		if sent, err := send(allowed, invalid[0], invalid[1]); sent || err != nil {
			t.Errorf("unexpected invalid notification receipt %q: %v, %v", invalid[0], sent, err)
		}
	}
	if len(apptest.Notifications()) != 0 {
		t.Fatal("invalid or undeclared notifications reached the backend")
	}
	apptest.FailNotifications(mygo.ErrNotificationsDenied)
	if sent, err := send(allowed, title, body); sent || !errors.Is(err, mygo.ErrNotificationsDenied) || len(apptest.Notifications()) != 0 {
		t.Fatal(sent, err)
	}
	apptest.FailNotifications(nil)
	for _, valid := range [][2]string{{title, body}, {"归档完成", "已保存两项\n请查看结果"}, {"完成", ""}} {
		if sent, err := send(allowed, valid[0], valid[1]); !sent || err != nil {
			t.Fatal(sent, err)
		}
		notes := apptest.Notifications()
		if len(notes) != 1 || notes[0].ID != "plugin-"+allowed.Key || notes[0].Title != "归档助手 · "+valid[0] || notes[0].Body != valid[1] {
			t.Fatal(notes)
		}
	}
	s.closeWindow(w.ID())
	if sent, err := send(allowed, "过期页面", ""); sent || err == nil {
		t.Fatal(sent, err)
	}
}

func TestNotificationAppPullDelivery(t *testing.T) {
	w := notificationTestWindow(t)
	path := filepath.Join(t.TempDir(), "测试项目")
	sub := &githubSubscription{Repository: "github.com/team/app", Notifications: true}
	p := &ProjectStore{Current: path, Paths: []string{path}, github: map[string]*githubSubscription{path: sub}}
	s := &AppService{Projects: p}
	previous := sub.notificationContext(t.Context())
	w.Blur()
	apptest.FailNotifications(mygo.ErrNotificationsDenied)
	p.notifyGitHub(previous, w, path, sub, 2)
	if sub.notificationProblem == "" || len(apptest.Notifications()) != 0 {
		t.Fatal("denial did not reach project")
	}
	for _, enabled := range []bool{false, true} {
		if err := s.SetGitHubProject(t.Context(), path, sub.Repository, sub.Repository, enabled); err != nil {
			t.Fatal(err)
		}
	}
	p.recordGitHubNotification(previous, path, sub, "late denial")
	if sub.notificationProblem != "" {
		t.Fatal("late delivery problem revived", sub.notificationProblem)
	}
	apptest.FailNotifications(nil)
	p.notifyGitHub(previous, w, path, sub, 1)
	if len(apptest.Notifications()) != 0 {
		t.Fatal("old poll delivered a notification after re-enabling")
	}
	current := sub.notificationContext(t.Context())
	apptest.FailNotifications(mygo.ErrNotificationsDenied)
	p.notifyGitHub(current, w, path, sub, 2)
	p.recordGitHubNotification(previous, path, sub, "")
	if sub.notificationProblem == "" {
		t.Fatal("late success erased a current problem")
	}
	apptest.FailNotifications(nil)
	p.notifyGitHub(current, w, path, sub, 2)
	notes := apptest.Notifications()
	if sub.notificationProblem != "" || len(notes) != 1 || notes[0].Title != "测试项目" || notes[0].Body != "GitHub 有 2 个 PR 更新" {
		t.Fatal(notes, sub.notificationProblem)
	}
	if err := s.SetGitHubProject(t.Context(), path, sub.Repository, sub.Repository, true); err != nil {
		t.Fatal(err)
	}
	p.File = t.TempDir() // a failed toggle must not invalidate the current notification
	if err := s.SetGitHubProject(t.Context(), path, sub.Repository, sub.Repository, false); !errors.Is(err, errGitHubSave) {
		t.Fatal(err)
	}
	w.Minimize()
	apptest.ClickNotification(notes[0].ID)
	if !w.IsVisible() || w.IsMinimized() || !w.IsFocused() {
		t.Fatal("click did not restore focus")
	}
}
