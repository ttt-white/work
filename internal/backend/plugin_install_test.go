package backend

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/plugins"
)

func stageWorkerInstall(t *testing.T, s *PluginService, dir string, window int) PluginReview {
	t.Helper()
	r, tree, err := plugins.Inspect(t.Context(), plugins.Source{Kind: "folder", Path: dir}, nil)
	if err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	review, err := s.stageLocked(window, r, tree)
	if err != nil {
		t.Fatal(err)
	}
	return review
}

func writeAutoStartWorker(t *testing.T, dir, version, service, body string) {
	t.Helper()
	for name, data := range map[string]string{
		"work-plugin.json": fmt.Sprintf(`{"manifestVersion":0,"pluginApi":0,"id":"auto-start","name":"Auto start","version":%q,"engines":{"work":">=0.1.0"},"execution":"trusted-worker","main":"worker.mjs",%s"contributes":{"commands":[{"id":"version","title":"Version"}]}}`, version, service),
		"worker.mjs":       fmt.Sprintf(`export function activate(work) { work.commands.register('version', () => %q); %s }`, version, body),
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func waitInstalledWorker(t *testing.T, s *PluginService, review PluginReview) *pluginWorker {
	t.Helper()
	m := review.Release.Manifest
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		s.mu.Lock()
		w := s.workers[m.Key]
		s.mu.Unlock()
		if w != nil && w.manifest.Hash == m.Hash && w.ctx.Err() == nil {
			select {
			case <-w.ready:
				if w.activationErr == nil {
					raw, err := w.call(t.Context(), "command.invoke", map[string]string{"commandId": "version"}, time.Second)
					if err != nil || string(raw) != fmt.Sprintf("%q", m.Version) {
						t.Fatal("installed release did not activate", string(raw), err)
					}
					return w
				}
			default:
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("installed Worker did not automatically start")
	return nil
}

func TestPluginWorkerAutomaticallyStartsOnInstallAndUpdate(t *testing.T) {
	if _, err := pluginNode(t.Context()); err != nil {
		t.Skip(err)
	}
	for _, application := range []bool{false, true} {
		t.Run(fmt.Sprintf("application=%v", application), func(t *testing.T) {
			s := pluginTestService(t)
			dir := t.TempDir()
			service, body := "", ""
			if application {
				service = `"service":{"scope":"application","protocol":0},`
				body = `work.service.status(() => ({active:0}));`
			}
			writeAutoStartWorker(t, dir, "1.0.0", service, body)
			review := stageWorkerInstall(t, s, dir, 7)
			if err := s.install(t.Context(), 7, review.ID, true, nil); err != nil {
				t.Fatal(err)
			}
			first := waitInstalledWorker(t, s, review)
			if first.scope.window != 7 {
				t.Fatal("Worker lost its installation window")
			}
			s.mu.Lock()
			view := s.snapshotLocked(7)
			pending := len(s.pending)
			s.mu.Unlock()
			if len(view.Installed) != 1 || !view.Installed[0].Running || !view.Installed[0].Trusted || pending != 0 {
				t.Fatal("installation required another startup or review", view.Installed)
			}

			writeAutoStartWorker(t, dir, "1.1.0", service, body)
			update := stageWorkerInstall(t, s, dir, 7)
			s.app.Projects.Mu.Lock()
			s.app.Projects.bumpSelection(7)
			s.app.Projects.Mu.Unlock()
			if err := s.install(t.Context(), 7, update.ID, true, nil); err == nil {
				t.Fatal("stale installation started an update after project selection changed")
			}
			s.mu.Lock()
			unchanged := s.workers[first.manifest.Key] == first && s.db.Installed[first.manifest.Key].Transition == nil
			s.mu.Unlock()
			if !unchanged {
				t.Fatal("stale installation stopped or drained the running Worker")
			}
			update = stageWorkerInstall(t, s, dir, 7)
			if err := s.install(t.Context(), 7, update.ID, true, nil); err != nil {
				t.Fatal(err)
			}
			if replacement := waitInstalledWorker(t, s, update); replacement == first || first.ctx.Err() == nil {
				t.Fatal("update did not replace the running Worker")
			}
		})
	}
}

func TestPluginWorkerInstallCancellationAndDisabledUpdate(t *testing.T) {
	s := pluginTestService(t)
	dir := t.TempDir()
	// A disabled update must not even attempt activation.
	writeAutoStartWorker(t, dir, "1.0.0", "", `throw Error('must not activate');`)
	review := stageWorkerInstall(t, s, dir, 7)
	if err := s.install(t.Context(), 7, review.ID, false, nil); err != nil {
		t.Fatal(err)
	}
	if len(s.db.Installed) != 0 || len(s.workers) != 0 {
		t.Fatal("cancelled installation ran a Worker")
	}
	r := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir})
	if err := s.manageLocked(r.Manifest.Key, r.Manifest.Hash, "disable"); err != nil {
		t.Fatal(err)
	}
	writeAutoStartWorker(t, dir, "1.1.0", "", `throw Error('must not activate');`)
	update := stageWorkerInstall(t, s, dir, 7)
	if err := s.install(t.Context(), 7, update.ID, true, nil); err != nil {
		t.Fatal(err)
	}
	i := s.db.Installed[r.Manifest.Key]
	if i.Enabled || i.Current.Manifest.Version != "1.1.0" || len(s.workers) != 0 {
		t.Fatal("disabled update ran a Worker", i)
	}
	for _, log := range s.db.Logs {
		if strings.Contains(log.Message, "自动启动失败") {
			t.Fatal("disabled update attempted to start", log)
		}
	}
}

func TestPluginWorkerActivationFailureKeepsInstallation(t *testing.T) {
	if _, err := pluginNode(t.Context()); err != nil {
		t.Skip(err)
	}
	s := pluginTestService(t)
	dir := t.TempDir()
	writeAutoStartWorker(t, dir, "1.0.0", "", `throw Error('activation failed test');`)
	review := stageWorkerInstall(t, s, dir, 7)
	if err := s.install(t.Context(), 7, review.ID, true, nil); err != nil {
		t.Fatal("startup failure was treated as installation failure", err)
	}
	s.wg.Wait()
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.db.Installed[review.Release.Manifest.Key]
	if !i.Enabled || i.Current.Manifest.Hash != review.Release.Manifest.Hash || len(s.workers) != 0 {
		t.Fatal("startup failure damaged installation or left Worker running", i)
	}
	for _, log := range s.db.Logs {
		if strings.Contains(log.Message, "activation failed test") {
			return
		}
	}
	t.Fatal("startup failure was not recorded")
}

func TestPluginWorkerRestorationSharesConcurrentStarts(t *testing.T) {
	if _, err := pluginNode(t.Context()); err != nil {
		t.Skip(err)
	}
	s := pluginTestService(t)
	dir := t.TempDir()
	writeAutoStartWorker(t, dir, "1.0.0", "", `return new Promise(resolve => setTimeout(resolve, 100));`)
	m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir}).Manifest
	ref := pluginTestRef(s, 7, m.Key)
	errors := make(chan error, 9)
	go func() { s.restoreWindowWorkers(s.scope(7), nil); errors <- nil }()
	for range 8 {
		go func() { errors <- s.startWorker(t.Context(), 7, ref, "", nil) }()
	}
	for range 9 {
		if err := <-errors; err != nil {
			t.Fatal("restoration and a simultaneous panel open did not share activation", err)
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.snapshotLocked(7).Installed[0].Running || len(s.workers) != 1 {
		t.Fatal("restored Worker is not running")
	}
	starts := 0
	for _, log := range s.db.Logs {
		if strings.HasPrefix(log.Message, "Worker 已启动") {
			starts++
		}
	}
	if starts != 1 {
		t.Fatal("concurrent starts activated multiple Workers", starts)
	}
}

func TestPluginWorkerDevelopmentReloadRestoresApplicationService(t *testing.T) {
	if _, err := pluginNode(t.Context()); err != nil {
		t.Skip(err)
	}
	s := pluginTestService(t)
	dir := t.TempDir()
	service := `"service":{"scope":"application","protocol":0},`
	body := `work.service.status(() => ({active:0}));`
	writeAutoStartWorker(t, dir, "1.0.0", service, body)
	src := plugins.Source{Kind: "development", Path: dir}
	pluginInstallSource(t, s, src)
	for _, version := range []string{"1.1.0", "1.2.0"} {
		writeAutoStartWorker(t, dir, version, service, body)
		next, tree, err := plugins.Inspect(t.Context(), src, nil)
		if err != nil {
			t.Fatal(err)
		}
		s.mu.Lock()
		err = s.reloadLocked(s.db.Installed[next.Manifest.Key], next, tree)
		s.mu.Unlock()
		if err != nil {
			t.Fatal(err)
		}
		waitInstalledWorker(t, s, PluginReview{Release: next})
		// Reload must also restore an installed service with no live process.
		s.mu.Lock()
		s.stopLocked(next.Manifest.Key)
		s.mu.Unlock()
	}
}
