package backend

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"ttjl/work/internal/orchestration"
)

func (s *PluginService) retryPluginReadonly(ctx context.Context, w *pluginWorker, raw json.RawMessage) error {
	var p struct{ Ref ExecutionTaskRef }
	if json.Unmarshal(raw, &p) != nil {
		return errPluginChanged
	}
	o := &s.app.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	r, i, e := o.executionTask(p.Ref)
	if e != nil {
		return e
	}
	window, ok := o.executionRetryWindows[r.ID]
	if !ok || r.Execution.PluginKey != w.manifest.Key || r.Execution.Scheduled || r.Execution.OriginSeq != 0 || r.CompletedAt == 0 || r.Status != "failed" || o.dirty[r.ID] || o.live[r.ID] != nil || r.Manual || r.Legacy || len(r.Gates) > 0 {
		return errWorkerGone
	}
	target := -1
	for j, worker := range r.Workers {
		spec := r.Config.Tasks[j]
		if spec.needsExclusiveAccess() || spec.Surface != "chat" || spec.NewWorktree || worker.Attempt > 1 || worker.TakenOver || worker.Attached || worker.EditGranted || len(worker.Exchanges) > 0 || r.Tasks[j].Held || r.Tasks[j].Manual {
			return errWorkerGone
		}
		switch worker.Status {
		case "failed":
			if target >= 0 || worker.Attempt != 1 || worker.StopReason != "worker_done" {
				return errWorkerGone
			}
			target = j
		case "completed", "skipped":
		default:
			return errWorkerGone
		}
	}
	if target != i {
		return errWorkerGone
	}
	next := r.snapshot()
	worker := next.Workers[i]
	if e = s.app.checkExecutionOrigin(ctx, r.Execution, i); e != nil {
		return e
	}
	if e = s.app.retryTask(ctx, &next, worker.TaskID, worker.DispatchID, false); e != nil {
		return e
	}
	if e = o.commit(orchestration.Change{}, "plugin_readonly_retry", &next); e != nil {
		return e
	}
	delete(o.executionRetryWindows, r.ID)
	*r = next
	o.execution(r.ID).executionWindow = &window
	s.app.scheduleLocked(r)
	return nil
}
func (s *PluginService) pluginQueries() []any {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []any{}
	for key, i := range s.db.Installed {
		m := i.Current.Manifest
		if !i.Enabled || !i.Trusted || m.Execution != "trusted-worker" || len(m.Problems) > 0 {
			continue
		}
		queries := []any{}
		for _, q := range m.Items {
			if q.Kind == "botQueries" && i.featureEnabled(q.Kind, q.ID) && i.featureEnabled("panels", q.Entry) {
				queries = append(queries, map[string]any{"id": q.ID, "title": q.Title, "panel": q.Entry})
			}
		}
		if len(queries) > 0 {
			_, id, _ := stringsCutPluginKey(key)
			out = append(out, map[string]any{"key": key, "hash": m.Hash, "id": id, "name": m.Name, "queries": queries})
		}
	}
	return out
}
func stringsCutPluginKey(key string) (string, string, bool) {
	for i, c := range key {
		if c == '.' {
			return key[:i], key[i+1:], true
		}
	}
	return key, "", false
}
func (s *PluginService) callPluginQuery(ctx context.Context, scope pluginScope, caller *pluginWorker, raw json.RawMessage) (any, error) {
	var p struct {
		Key, Hash, Query, Method string
		Input                    json.RawMessage
	}
	if json.Unmarshal(raw, &p) != nil || p.Key == caller.manifest.Key {
		return nil, errPluginChanged
	}
	s.mu.Lock()
	i, e := s.currentLocked(p.Key, p.Hash, true)
	q, qe := i.Current.Manifest.Find("botQueries", p.Query)
	w := s.workers[p.Key]
	revision := s.revisions[p.Key]
	allowed := p.Method == "work.bot."+p.Query || slices.Contains(q.QueryMethods, p.Method)
	if e != nil || qe != nil || !allowed || !i.Trusted || !i.featureEnabled(q.Kind, q.ID) || !i.featureEnabled("panels", q.Entry) {
		s.mu.Unlock()
		return nil, errors.New("查询插件未授权此只读接口")
	}
	s.mu.Unlock()
	if w == nil {
		ref := PluginRef{p.Key, p.Hash, scope.path, scope.identity, scope.epoch}
		if e = s.startWorker(ctx, scope.window, ref, "", executionWindow(ctx)); e != nil {
			return nil, e
		}
		s.mu.Lock()
		w = s.workers[p.Key]
		s.mu.Unlock()
	}
	if w == nil || !w.application && w.scope != scope {
		return nil, errors.New("查询插件正在其他工作区运行")
	}
	data, e := w.panelCall(ctx, scope, "panel.request", map[string]any{"name": p.Method, "input": p.Input, "panel": workerPanel(q.Entry, "panels")})
	if e != nil {
		return nil, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	latest, e := s.currentLocked(p.Key, p.Hash, true)
	if e != nil || revision != s.revisions[p.Key] || !latest.featureEnabled(q.Kind, q.ID) || s.workers[p.Key] != w {
		return nil, errPluginChanged
	}
	var packet struct{ Output json.RawMessage }
	if json.Unmarshal(data, &packet) != nil || len(packet.Output) > 256<<10 {
		return nil, errors.New("查询返回无效")
	}
	return packet.Output, nil
}
