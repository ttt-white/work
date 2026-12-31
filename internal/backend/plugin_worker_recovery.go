package backend

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"time"
)

// Recovery belongs to the installed bytes, not the window which started them.
// Keep a bounded rolling history across successful handshakes and app restarts:
// a process can crash immediately after telling the host it is ready.
type PluginWorkerRecovery struct {
	Hash     string  `json:"hash"`
	Failures []int64 `json:"failures"`
	RetryAt  int64   `json:"retryAt"`
	Paused   bool    `json:"paused"`
	Reason   string  `json:"reason"`
}

const workerCrashLimit = 5

var (
	errWorkerPaused  = errors.New("应用服务连续失败，已暂停自动恢复。请在插件详情中重试一次、回滚或停用")
	errWorkerBackoff = errors.New("应用服务正在等待自动恢复")
)

func workerFailure(previous *PluginWorkerRecovery, hash, reason string, now time.Time) *PluginWorkerRecovery {
	next := &PluginWorkerRecovery{Hash: hash, Reason: workerText(reason, 1024)}
	if previous != nil && previous.Hash == hash {
		// A failed manual probe must not re-enable automatic launches.
		next.Paused = previous.Paused
		for _, at := range previous.Failures {
			if at > now.Add(-time.Minute).UnixMilli() && at <= now.UnixMilli() {
				next.Failures = append(next.Failures, at)
			}
		}
	}
	next.Failures = append(next.Failures, now.UnixMilli())
	if count := len(next.Failures); count >= workerCrashLimit {
		next.Failures = next.Failures[count-workerCrashLimit:]
		next.Paused = true
	} else if !next.Paused {
		delay := (time.Second << count) + rand.N(250*time.Millisecond)
		next.RetryAt = now.Add(delay).UnixMilli()
	}
	return next
}

func (s *PluginService) recordWorkerFailureLocked(w *pluginWorker, reason string) {
	key := w.manifest.Key
	item := s.db.Installed[key]
	if s.closed || !w.application || !item.Enabled || !item.Trusted || item.Current.Manifest.Hash != w.manifest.Hash {
		return
	}
	r := workerFailure(item.WorkerRecovery, w.manifest.Hash, reason, time.Now())
	item.WorkerRecovery = r
	if r.Paused {
		s.logLocked(key, errWorkerPaused.Error()+"。"+r.Reason)
	} else {
		s.logLocked(key, fmt.Sprintf("应用服务第 %d 次失败，将在 %s 重试。%s", len(r.Failures), time.UnixMilli(r.RetryAt).Format("15:04:05"), r.Reason))
	}
	// Keep the gate in memory even if writing the registry fails. The log
	// flusher retries the same snapshot when storage becomes available.
	s.db = s.nextLocked()
	s.db.Installed[key] = item
	s.flushLogsLocked()
	s.scheduleWorkerRetryLocked(key, r)
}

func (s *PluginService) workerReadyLocked(w *pluginWorker) {
	key := w.manifest.Key
	s.logLocked(key, "Worker 已启动 "+w.manifest.Version)
	item := s.db.Installed[key]
	if r := item.WorkerRecovery; r != nil && (r.Paused || r.RetryAt != 0) {
		next := *r
		next.Paused, next.RetryAt = false, 0
		item.WorkerRecovery = &next
		s.db = s.nextLocked()
		s.db.Installed[key] = item
		s.flushLogsLocked()
	}
}

func (s *PluginService) cancelWorkerRetryLocked(key string) {
	if cancel := s.workerRetries[key]; cancel != nil {
		cancel()
		delete(s.workerRetries, key)
	}
}

func (s *PluginService) scheduleWorkerRetryLocked(key string, r *PluginWorkerRecovery) {
	if r.Paused || s.workerRetries[key] != nil || s.closed {
		return
	}
	if s.workerRetries == nil {
		s.workerRetries = map[string]context.CancelFunc{}
	}
	ctx, cancel := context.WithCancel(s.ctx)
	s.workerRetries[key] = cancel
	s.wg.Go(func() {
		defer cancel()
		timer := time.NewTimer(time.Until(time.UnixMilli(r.RetryAt)))
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if ctx.Err() != nil {
			return
		}
		delete(s.workerRetries, key)
		if item := s.db.Installed[key]; item.WorkerRecovery == r && item.Current.Manifest.Hash == r.Hash {
			s.restoreApplicationServiceLocked(key, item)
		}
	})
}
