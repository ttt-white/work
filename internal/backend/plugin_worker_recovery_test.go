package backend

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/plugins"
)

func TestPluginWorkerRollingBackoff(t *testing.T) {
	now := time.Unix(1000, 0)
	var r *PluginWorkerRecovery
	for _, delay := range []time.Duration{2, 4, 8, 16} {
		r = workerFailure(r, "release", "failure", now)
		wait := time.UnixMilli(r.RetryAt).Sub(now)
		if r.Paused || wait < delay*time.Second || wait >= delay*time.Second+250*time.Millisecond {
			t.Fatalf("unexpected retry after %v: %+v", wait, r)
		}
		now = time.UnixMilli(r.RetryAt)
	}
	paused := workerFailure(r, "release", "exit status 3", now)
	if !paused.Paused || paused.RetryAt != 0 {
		t.Fatal("fifth failure did not stop automatic retries", paused)
	}
	if failedProbe := workerFailure(paused, "release", "failed probe", now.Add(time.Hour)); !failedProbe.Paused {
		t.Fatal("a failed manual probe re-enabled retries")
	}
	for _, fresh := range []*PluginWorkerRecovery{
		workerFailure(paused, "other", "new release", now),
		workerFailure(r, "release", "old failures expired", now.Add(time.Minute)),
	} {
		if fresh.Paused || len(fresh.Failures) != 1 {
			t.Fatal("a stale failure was counted", fresh)
		}
	}
}

func installRecoveryWorker(t *testing.T, s *PluginService, id, body string) PluginRef {
	t.Helper()
	dir := t.TempDir()
	for file, data := range map[string]string{
		"work-plugin.json": fmt.Sprintf(`{"manifestVersion":0,"pluginApi":0,"id":%q,"name":"Recovery","version":"1.0.0","engines":{"work":">=0.1.0"},"execution":"trusted-worker","main":"worker.mjs","service":{"scope":"application","protocol":0},"capabilities":["storage:own"],"contributes":{"commands":[{"id":"run","title":"Run"}]}}`, id),
		"worker.mjs":       "export async function activate(work){" + body + "}",
	} {
		if err := os.WriteFile(filepath.Join(dir, file), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir}).Manifest
	s.mu.Lock()
	defer s.mu.Unlock()
	return pluginTestRef(s, 7, m.Key)
}

func TestPluginWorkerCrashIsolationAndManualRetry(t *testing.T) {
	if _, err := pluginNode(t.Context()); err != nil {
		t.Skip(err)
	}
	s := pluginTestService(t)
	broken := installRecoveryWorker(t, s, "unstable", `work.commands.register('run', () => process.exit(3));`)
	healthy := installRecoveryWorker(t, s, "notes", `work.commands.register('run', async () => {
		await work.storage.set('note', 'saved'); return work.storage.get('note');
	});`)
	start := func(ref PluginRef, retry bool) *pluginWorker {
		t.Helper()
		s.mu.Lock()
		w, err := s.startWorkerLocked(7, ref, "", nil, retry)
		s.mu.Unlock()
		if err == nil {
			err = w.waitReady(t.Context())
		}
		if err != nil {
			t.Fatal(err)
		}
		return w
	}
	run := func(w *pluginWorker) (string, error) {
		data, err := w.call(t.Context(), "command.invoke", map[string]string{"commandId": "run"}, 3*time.Second)
		return string(data), err
	}
	notes := start(healthy, false)
	for attempt := 1; attempt <= 5; attempt++ {
		w := start(broken, attempt > 1)
		if _, err := run(w); err == nil {
			t.Fatal("crash was not observed")
		}
		deadline := time.Now().Add(3 * time.Second)
		for {
			s.mu.Lock()
			r := s.db.Installed[broken.Key].WorkerRecovery
			s.mu.Unlock()
			if r != nil && len(r.Failures) == attempt {
				if r.Paused != (attempt == 5) || !strings.Contains(r.Reason, "3") {
					t.Fatalf("unexpected failure %d: %+v", attempt, r)
				}
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("failure %d was not recorded: %+v", attempt, r)
			}
			time.Sleep(5 * time.Millisecond)
		}
		s.restoreWindowWorkers(s.scope(7), nil)
		s.restoreApplicationServices()
		want := errWorkerBackoff
		if attempt == 5 {
			want = errWorkerPaused
		}
		if err := s.startWorker(t.Context(), 7, broken, "", nil); !errors.Is(err, want) {
			t.Fatalf("start bypassed recovery gate after failure %d: %v", attempt, err)
		}
	}
	if value, err := run(notes); err != nil || value != `"saved"` {
		t.Fatal("another plugin could not save", value, err)
	}
	s.mu.Lock()
	s.stopLocked(healthy.Key)
	s.loaded = false
	err := s.openLocked()
	stored := s.db.Private[healthy.Key]["note"]
	s.mu.Unlock()
	if err != nil || stored != `"saved"` {
		t.Fatal("the healthy plugin's note was not durable", stored, err)
	}
	if err := s.startWorker(t.Context(), 7, broken, "", nil); !errors.Is(err, errWorkerPaused) {
		t.Fatal("the pause did not survive registry reload", err)
	}
	w := start(broken, true)
	s.mu.Lock()
	err = s.manageLocked(broken.Key, broken.Hash, "untrust")
	s.mu.Unlock()
	if err != nil || w.ctx.Err() == nil {
		t.Fatal("trust revocation did not stop the service", err)
	}
	s.wg.Wait()
	s.restoreWindowWorkers(s.scope(8), nil)
	s.mu.Lock()
	item := s.db.Installed[broken.Key]
	restored := s.workers[broken.Key] != nil || s.starting[broken.Key] != nil
	s.mu.Unlock()
	if item.Trusted || restored || item.WorkerRecovery.Paused || item.WorkerRecovery.RetryAt != 0 {
		t.Fatal("revocation was treated as a crash or restored trust", item.WorkerRecovery)
	}
}

func TestPluginWorkerTrustRequiresReviewAndCleanExitStaysStopped(t *testing.T) {
	if _, err := pluginNode(t.Context()); err != nil {
		t.Skip(err)
	}
	s := pluginTestService(t)
	ref := installRecoveryWorker(t, s, "clean-exit", `work.commands.register('run', () => process.exit(0));`)
	if err := s.manageLocked(ref.Key, ref.Hash, "untrust"); err != nil {
		t.Fatal(err)
	}
	s.loaded = false
	if err := s.openLocked(); err != nil {
		t.Fatal(err)
	}
	if err := s.startWorker(t.Context(), 7, ref, "", nil); err == nil {
		t.Fatal("normal startup silently restored revoked trust")
	}
	request, err := s.reviewLocked(7, ref, PluginOperation{Kind: "worker"})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.startWorker(t.Context(), 7, ref, request.ID, nil); err != nil {
		t.Fatal(err)
	}
	if err := s.startWorker(t.Context(), 7, ref, request.ID, nil); !errors.Is(err, errPluginExpired) {
		t.Fatal("replayed worker confirmation", err)
	}
	s.mu.Lock()
	w := s.workers[ref.Key]
	s.mu.Unlock()
	_, _ = w.call(t.Context(), "command.invoke", map[string]string{"commandId": "run"}, 3*time.Second)
	s.wg.Wait()
	s.mu.Lock()
	defer s.mu.Unlock()
	item := s.db.Installed[ref.Key]
	if !item.Trusted || item.WorkerRecovery != nil || s.workers[ref.Key] != nil {
		t.Fatal("clean exit produced a recovery or lost trust", item.WorkerRecovery)
	}
}

func TestPluginWorkerStartupIsSharedUntilReady(t *testing.T) {
	if _, err := pluginNode(t.Context()); err != nil {
		t.Skip(err)
	}
	s := pluginTestService(t)
	ref := installRecoveryWorker(t, s, "slow", `await new Promise(resolve => setTimeout(resolve, 150));`)
	s.mu.Lock()
	first, err := s.startWorkerLocked(7, ref, "", nil, false)
	second, secondErr := s.startWorkerLocked(8, pluginTestRef(s, 8, ref.Key), "", nil, false)
	s.mu.Unlock()
	if err != nil || secondErr != nil || first != second {
		t.Fatal("application startup not shared", err, secondErr)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if !errors.Is(first.waitReady(ctx), context.Canceled) {
		t.Fatal("cancelled waiter did not return")
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		s.mu.Lock()
		started := s.workers[ref.Key] != nil
		visible := s.snapshotLocked(7).Installed[0].Running
		s.mu.Unlock()
		if started {
			if visible {
				t.Fatal("worker shown as running before activation completed")
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("worker did not launch")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if err := second.waitReady(t.Context()); err != nil {
		t.Fatal("cancelled waiter interrupted the shared worker", err)
	}
}
