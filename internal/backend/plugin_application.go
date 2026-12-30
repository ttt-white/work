package backend

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"ttjl/work/internal/plugins"
)

type pluginConnection struct {
	scope  pluginScope
	ctx    context.Context
	native *mygo.Window
}

func (w *pluginWorker) panelCall(ctx context.Context, scope pluginScope, method string, p map[string]any) (json.RawMessage, error) {
	if !w.application {
		return w.call(ctx, method, p, pluginPanelTimeout)
	}
	token := rand.Text()
	w.owner.mu.Lock()
	native := w.owner.windows[scope.window]
	w.owner.mu.Unlock()
	w.mu.Lock()
	w.connections[token] = pluginConnection{scope, ctx, native}
	w.mu.Unlock()
	defer func() { w.mu.Lock(); delete(w.connections, token); w.mu.Unlock() }()
	p["connection"] = token
	p["windowId"] = scope.window
	return w.call(ctx, method, p, pluginPanelTimeout)
}
func (w *pluginWorker) hostCall(msg workerPacket) (any, error) {
	scope, base, native := w.scope, w.ctx, w.window
	if w.application {
		scope, native = pluginScope{window: -1}, nil
		if msg.Connection != "" {
			w.mu.Lock()
			c, ok := w.connections[msg.Connection]
			w.mu.Unlock()
			if !ok || c.ctx.Err() != nil {
				return nil, errPluginChanged
			}
			scope, base, native = c.scope, c.ctx, c.native
		}
	}
	ctx, cancel := context.WithCancel(base)
	stop := context.AfterFunc(w.ctx, cancel)
	defer func() { stop(); cancel(); w.mu.Lock(); delete(w.hostRequests, msg.ID); w.mu.Unlock() }()
	w.mu.Lock()
	if w.hostRequests == nil {
		w.hostRequests = map[int]context.CancelFunc{}
	}
	w.hostRequests[msg.ID] = cancel
	w.mu.Unlock()
	ctx = context.WithValue(ctx, executionCallerKey{}, executionCaller{w.manifest.Key, scope.window, native})
	return w.owner.host(ctx, scope, w.manifest.Key, w.manifest.Hash, "worker", msg.Invocation, msg.Method, msg.Params, w)
}
func (s *PluginService) serviceInfo(m plugins.Manifest) any {
	if m.Service == nil {
		return nil
	}
	return map[string]any{"protocol": 1, "scope": "application", "dataDirectory": filepath.Join(s.root, "data", m.Key), "draining": s.db.Installed[m.Key].Transition != nil}
}
func (s *PluginService) restoreApplicationServices() {
	s.mu.Lock()
	var refs []PluginRef
	for key, i := range s.db.Installed {
		if i.Enabled && i.Trusted && i.Current.Manifest.Service != nil && len(i.Current.Manifest.Problems) == 0 && s.workers[key] == nil {
			scope := s.scope(0)
			refs = append(refs, PluginRef{key, i.Current.Manifest.Hash, scope.path, scope.identity, scope.epoch})
		}
	}
	for key, i := range s.db.Installed {
		if i.Transition != nil {
			s.resumeDrainLocked(key)
		}
	}
	s.mu.Unlock()
	for _, ref := range refs {
		if e := s.startWorker(s.ctx, 0, ref, "", nil); e != nil {
			s.mu.Lock()
			s.logLocked(ref.Key, "应用服务未启动 "+e.Error())
			s.mu.Unlock()
		}
	}
}

// A durable drain follows the installation across crashes and project windows.
func (s *PluginService) beginDrainLocked(w *pluginWorker, reason string, release *plugins.Release) error {
	item, ok := s.db.Installed[w.manifest.Key]
	if !ok {
		return errPluginChanged
	}
	if item.Transition != nil {
		if item.Transition.Action == reason {
			return nil
		}
		return errors.New("已有生命周期操作正在等待任务完成")
	}
	item.Transition = &PluginTransition{Action: reason, Release: release}
	item.Draining = "正在等待已接收任务完成"
	db := s.nextLocked()
	db.Installed[w.manifest.Key] = item
	if e := s.commitLocked(db, w.manifest.Key, "正在等待已接收任务完成 · "+reason, false); e != nil {
		return e
	}
	w.draining = true
	s.resumeDrainLocked(w.manifest.Key)
	return nil
}
func (s *PluginService) resumeDrainLocked(key string) {
	if s.drains == nil {
		s.drains = map[string]bool{}
	}
	if s.drains[key] {
		return
	}
	s.drains[key] = true
	s.wg.Go(func() {
		defer func() { s.mu.Lock(); delete(s.drains, key); s.mu.Unlock() }()
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		var sent *pluginWorker
		for {
			s.mu.Lock()
			item, ok := s.db.Installed[key]
			w := s.workers[key]
			s.mu.Unlock()
			if !ok || item.Transition == nil {
				return
			}
			if w != nil && w.ctx.Err() == nil {
				if sent != w {
					if _, e := w.call(s.ctx, "service.drain", map[string]string{"reason": item.Transition.Action}, 10*time.Second); e == nil {
						sent = w
					}
				}
				var state struct{ Active int }
				raw, e := w.call(s.ctx, "service.status", nil, 5*time.Second)
				if sent == w && e == nil && json.Unmarshal(raw, &state) == nil && state.Active == 0 && s.applicationActive(key) == 0 {
					s.mu.Lock()
					if s.workers[key] == w && w.admissions == 0 {
						w.drained = true
						if e := s.finishDrainLocked(key, item); e != nil {
							w.drained = false
							s.logLocked(key, "生命周期操作待重试 "+e.Error())
						} else {
							s.mu.Unlock()
							return
						}
					}
					s.mu.Unlock()
				}
			} else {
				s.restoreApplicationServices()
			}
			select {
			case <-s.ctx.Done():
				return
			case <-ticker.C:
			}
		}
	})
}
func (s *PluginService) finishDrainLocked(key string, old PluginInstall) error {
	transition := old.Transition
	previous := s.workers[key]
	if transition.Action == "update" {
		if transition.Release == nil {
			return errors.New("更新版本缺失")
		}
		r, _, e := transition.Release.Verify(s.versions)
		if e != nil {
			return e
		}
		if len(r.Manifest.Problems) > 0 {
			return errors.New("更新版本不兼容")
		}
		next := freshInstall(r)
		next.Previous = &old.Current
		next.Enabled = old.Enabled
		next.Settings = retainSettings(r.Manifest, old.Settings)
		next.DisabledFeatures = disabledFeatures(r.Manifest, old)
		db := s.nextLocked()
		db.Installed[key] = next
		if e = s.commitLocked(db, key, "已更新至 "+r.Manifest.Version, true); e != nil {
			return e
		}
		if old.Previous != nil {
			s.releaseLocked(old.Previous.Manifest.Hash)
		}
		s.restoreInstalledWorkerLocked(key, previous)
		return nil
	}
	if transition.Action == "stop" {
		old.Transition = nil
		old.Draining = ""
		db := s.nextLocked()
		db.Installed[key] = old
		if e := s.commitLocked(db, key, "应用服务已停止", false); e != nil {
			return e
		}
		s.stopLocked(key)
		return nil
	}
	err := s.manageLocked(key, old.Current.Manifest.Hash, transition.Action)
	if err == nil && transition.Action == "rollback" {
		s.restoreInstalledWorkerLocked(key, previous)
	}
	return err
}
func (s *PluginService) applicationActive(key string) int {
	o := &s.app.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	n := 0
	for _, r := range o.runs {
		if r.Execution != nil && r.Execution.PluginKey == key && r.CompletedAt == 0 {
			n++
		}
	}
	return n
}
func (s *PluginService) serviceCall(ctx context.Context, scope pluginScope, w *pluginWorker, method string, raw json.RawMessage) (any, error) {
	b := &ExecutionService{s.app, w.manifest.Key}
	if err := b.local(ctx); err != nil {
		return nil, err
	}
	decode := func(out any) error {
		if len(raw) == 0 {
			return nil
		}
		return json.Unmarshal(raw, out)
	}
	switch method {
	case "service.presentation":
		var p PluginPresentation
		if e := decode(&p); e != nil {
			return nil, e
		}
		if _, e := w.manifest.Find("panels", p.Panel); e != nil {
			return nil, e
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		i, ok := s.db.Installed[w.manifest.Key]
		if !ok {
			return nil, errPluginChanged
		}
		if i.Presentation == nil || *i.Presentation != p {
			i.Presentation = &p
			s.db.Installed[w.manifest.Key] = i
			s.notifyLocked()
		}
		return true, nil
	case "service.badge":
		var p struct{ Count int }
		if e := decode(&p); e != nil || p.Count < 0 || p.Count > 999999 {
			return nil, errors.New("菜单角标无效")
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		i, ok := s.db.Installed[w.manifest.Key]
		if !ok {
			return nil, errPluginChanged
		}
		if i.Badge != p.Count {
			i.Badge = p.Count
			s.db.Installed[w.manifest.Key] = i
			s.notifyLocked()
		}
		return true, nil
	case "service.subscribe":
		var p struct{ Event string }
		if e := decode(&p); e != nil {
			return nil, e
		}
		if p.Event != "execution.changed" {
			return nil, errors.New("未知的应用服务事件")
		}
		w.mu.Lock()
		if w.serviceEvents == nil {
			w.serviceEvents = map[string]bool{}
		}
		w.serviceEvents[p.Event] = true
		w.mu.Unlock()
		return true, nil
	case "execution.verification.read", "execution.verification.decide", "execution.verification.retry":
		var p VerificationOperation
		if e := decode(&p); e != nil {
			return nil, e
		}
		action := strings.TrimPrefix(method, "execution.verification.")
		if action != "read" && (scope.window < 0 || executionWindow(ctx) == nil) {
			return nil, errPluginDesktop
		}
		return s.app.executionVerification(ctx, w.manifest.Key, action, p)
	case "execution.delivery":
		var p ExecutionTaskRef
		if e := decode(&p); e != nil {
			return nil, e
		}
		o := &s.app.orchestration
		o.mu.Lock()
		_, openErr := s.app.orchestrationLocked()
		run, _, e := o.executionTask(p)
		if openErr != nil {
			e = openErr
		}
		if e == nil && run.Execution.PluginKey != w.manifest.Key {
			e = errRunGone
		}
		o.mu.Unlock()
		if e != nil {
			return nil, e
		}
		service := NewAcceptanceService(s.app)
		diff, e := service.Delivery(ctx, p.RunID, p.DispatchID)
		if e != nil {
			return nil, e
		}
		record, e := service.Read(ctx, p.RunID, p.DispatchID)
		return map[string]any{"delivery": diff, "record": record}, e
	case "service.paths":
		dir := filepath.Join(s.root, "data", w.manifest.Key)
		if err := os.MkdirAll(dir, 0700); err != nil {
			return nil, err
		}
		return map[string]string{"dataDirectory": dir}, nil
	case "service.migrate":
		return s.exportLegacyService(ctx, w, raw)
	case "execution.sessions":
		if scope.window < 0 || executionWindow(ctx) == nil {
			return nil, errPluginDesktop
		}
		s.mu.Lock()
		install := s.db.Installed[w.manifest.Key]
		granted := install.granted(scope, "chat:read")
		s.mu.Unlock()
		if !granted {
			return nil, errors.New("请先在插件权限中授权读取当前项目会话")
		}
		records, e := s.app.SessionHistoryDepth(ctx, 250)
		if e != nil {
			return nil, e
		}
		out := []map[string]any{}
		for _, r := range records {
			if r.ProjectPath != scope.path {
				continue
			}
			messages := []SessionMessagePreview{}
			for _, m := range r.Messages {
				if m.Role == "user" || m.Role == "assistant" {
					m.Text = string([]rune(m.Text)[:min(len([]rune(m.Text)), 200)])
					messages = append(messages, m)
				}
			}
			if len(messages) > 4 {
				messages = messages[len(messages)-4:]
			}
			if len(messages) == 0 {
				continue
			}
			out = append(out, map[string]any{"id": r.ID, "agent": r.Agent, "title": workerText(r.Title, 160), "projectPath": r.ProjectPath, "messages": messages})
		}
		return out, nil
	case "execution.catalog":
		s.app.Models.mu.RLock()
		models := slices.Clone(s.app.Models.Models)
		s.app.Models.mu.RUnlock()
		p := s.app.Projects
		p.Mu.Lock()
		paths := slices.Clone(p.Paths)
		p.Mu.Unlock()
		return map[string]any{"models": models, "projects": paths}, nil
	case "execution.scope":
		var v ExecutionScope
		if e := decode(&v); e != nil {
			return nil, e
		}
		out, _, e := s.app.resolveExecutionScope(ctx, v)
		return out, e
	case "execution.resolve":
		var v WorkerTask
		if e := decode(&v); e != nil {
			return nil, e
		}
		e := s.app.resolveWorkerTask(&v)
		return v, e
	case "execution.prepare":
		var v OrchestrationRequest
		if e := decode(&v); e != nil {
			return nil, e
		}
		e := s.app.prepareWorkerTasks(ctx, &v)
		return v, e
	case "execution.start":
		var v struct {
			Request OrchestrationRequest
			Source  ExecutionRunSource
		}
		if e := decode(&v); e != nil {
			return nil, e
		}
		v.Source.PluginKey = w.manifest.Key
		// A manual task is accepted only while its initiating window exists. A
		// schedule has no window and is restricted by source.check to read-only.
		if !v.Source.Scheduled && (scope.window < 0 || executionWindow(ctx) == nil) {
			return nil, errPluginDesktop
		}
		s.mu.Lock()
		draining := w.draining
		if !draining {
			w.admissions++
		}
		s.mu.Unlock()
		if !draining {
			defer func() { s.mu.Lock(); w.admissions--; s.mu.Unlock() }()
		}
		if draining {
			o := &s.app.orchestration
			o.mu.Lock()
			defer o.mu.Unlock()
			for _, r := range o.runs {
				if r.Execution != nil && r.Execution.PluginKey == w.manifest.Key && r.Config.RequestID == v.Request.RequestID {
					return o.copy(r), nil
				}
			}
			return nil, errors.New("插件正在停用，不能接收新任务")
		}
		return s.app.startOrchestration(ctx, v.Request, &v.Source)
	case "execution.generate":
		s.mu.Lock()
		draining := w.draining
		if !draining {
			w.admissions++
		}
		s.mu.Unlock()
		if !draining {
			defer func() { s.mu.Lock(); w.admissions--; s.mu.Unlock() }()
		}
		if draining {
			return nil, errors.New("插件正在停用")
		}
		var v struct {
			Task   WorkerTask
			Prompt string
		}
		if e := decode(&v); e != nil {
			return nil, e
		}
		if strings.TrimSpace(v.Prompt) == "" || len(v.Prompt) > 128<<10 {
			return nil, errors.New("模型输入无效")
		}
		if e := s.app.resolveWorkerTask(&v.Task); e != nil {
			return nil, e
		}
		dir, e := os.MkdirTemp("", "work-plugin-model-")
		if e != nil {
			return nil, e
		}
		defer os.RemoveAll(dir)
		identity, e := automationIdentity(dir, dir)
		if e != nil {
			return nil, e
		}
		target := automationTarget{project: dir, path: dir, identity: identity}
		task := v.Task
		task.AllowEdits, task.NativeApproval, task.ReviewEdits = false, false, false
		req := task.request(rand.Text(), v.Prompt, target, "")
		req.Plan = true
		result, e := s.app.streamBackground(context.WithValue(ctx, executionTurnKey{}, executionTurn{chatRoot: dir}), target, req, nil)
		return map[string]any{"output": result.output, "truncated": result.truncated}, e
	case "execution.tasks":
		var p struct{ Tracked []string }
		if e := decode(&p); e != nil {
			return nil, e
		}
		return b.ListReadyTasks(ctx, p.Tracked)
	case "execution.topicTasks":
		var p struct{ Topic string }
		if e := decode(&p); e != nil {
			return nil, e
		}
		o := &s.app.orchestration
		o.mu.Lock()
		defer o.mu.Unlock()
		if _, e := s.app.orchestrationLocked(); e != nil {
			return nil, e
		}
		page := o.executionTasksLocked(scope.window, p.Topic, nil, nil, w.manifest.Key)
		page.Tasks = slices.DeleteFunc(page.Tasks, func(t ExecutionTaskBinding) bool { return o.runs[t.Ref.RunID].Execution.PluginKey != w.manifest.Key })
		return page, nil
	case "execution.history":
		var p struct{ Topic, BeforeRun string }
		if e := decode(&p); e != nil {
			return nil, e
		}
		return b.ReadTaskHistory(ctx, p.Topic, p.BeforeRun)
	case "execution.ready":
		if scope.window < 0 || executionWindow(ctx) == nil {
			return false, errPluginDesktop
		}
		var p ExecutionTaskRef
		if e := decode(&p); e != nil {
			return false, e
		}
		return b.ConfirmPaneReady(ctx, p)
	case "execution.feed":
		var p struct {
			Refs  []ExecutionTaskRef
			After int64
		}
		if e := decode(&p); e != nil {
			return nil, e
		}
		return b.ReadTaskFeed(ctx, p.Refs, p.After)
	case "execution.control":
		var p ExecutionControl
		if e := decode(&p); e != nil {
			return nil, e
		}
		if p.Action == "retry" {
			s.mu.Lock()
			draining := w.draining
			if !draining {
				w.admissions++
			}
			s.mu.Unlock()
			if draining {
				return nil, errors.New("插件正在停用，不能重跑任务")
			}
			defer func() { s.mu.Lock(); w.admissions--; s.mu.Unlock() }()
		}
		if scope.window < 0 && p.Action != "stop" && p.Action != "pause" {
			return nil, errPluginDesktop
		}
		return nil, b.ControlTask(ctx, p)
	case "execution.changes":
		var p struct{ After string }
		if e := decode(&p); e != nil {
			return nil, e
		}
		o := &s.app.orchestration
		o.mu.Lock()
		defer o.mu.Unlock()
		if _, e := s.app.orchestrationLocked(); e != nil {
			return nil, e
		}
		ids := []string{}
		for id, r := range o.runs {
			if id > p.After && r.Execution != nil && r.Execution.PluginKey == w.manifest.Key {
				ids = append(ids, id)
			}
		}
		slices.Sort(ids)
		rows := []map[string]any{}
		for _, id := range ids[:min(len(ids), 128)] {
			rows = append(rows, map[string]any{"id": id, "revision": o.runs[id].Revision})
		}
		after := ""
		if len(ids) > 128 {
			after = ids[127]
		}
		return map[string]any{"rows": rows, "after": after}, nil
	case "execution.snapshots", "execution.snapshot":
		var p struct{ RunID string }
		if e := decode(&p); e != nil {
			return nil, e
		}
		o := &s.app.orchestration
		o.mu.Lock()
		defer o.mu.Unlock()
		if _, e := s.app.orchestrationLocked(); e != nil {
			return nil, e
		}
		out := []OrchestrationRun{}
		for _, r := range o.runs {
			if r.Execution != nil && r.Execution.PluginKey == w.manifest.Key && (p.RunID == "" || r.ID == p.RunID) {
				out = append(out, o.copy(r))
			}
		}
		if method == "execution.snapshot" {
			if len(out) != 1 {
				return nil, errRunGone
			}
			return out[0], nil
		}
		return out, nil
	case "execution.retryCandidates":
		o := &s.app.orchestration
		o.mu.Lock()
		defer o.mu.Unlock()
		out := []any{}
		for id, window := range o.executionRetryWindows {
			r := o.runs[id]
			if r == nil || r.Execution == nil || r.Execution.PluginKey != w.manifest.Key {
				continue
			}
			for _, worker := range r.Workers {
				if worker.Status == "failed" {
					out = append(out, map[string]any{"ref": ExecutionTaskRef{id, worker.TaskID, worker.DispatchID}, "completedAt": r.CompletedAt, "createdAt": r.CreatedAt, "window": window})
				}
			}
		}
		return out, nil
	case "execution.retryReadonly":
		s.mu.Lock()
		draining := w.draining
		if !draining {
			w.admissions++
		}
		s.mu.Unlock()
		if draining {
			return nil, errors.New("插件正在停用，不能重跑任务")
		}
		defer func() { s.mu.Lock(); w.admissions--; s.mu.Unlock() }()
		return nil, s.retryPluginReadonly(ctx, w, raw)
	case "plugins.queries":
		return s.pluginQueries(), nil
	case "plugins.query":
		return s.callPluginQuery(ctx, scope, w, raw)
	}
	return nil, errors.New("未知服务接口")
}

type PluginExecutionPanes struct {
	Panel    string                 `json:"panel"`
	Allocate bool                   `json:"allocate"`
	Tasks    []ExecutionTaskBinding `json:"tasks"`
}

// Window clients can refresh private plugin panes without keeping a plugin's
// menu mounted. The host derives ownership; callers cannot impersonate it.
func (s *PluginService) ExecutionPanes(ctx context.Context, key, hash string, tracked []string) (PluginExecutionPanes, error) {
	id, e := s.caller(ctx)
	if e != nil {
		return PluginExecutionPanes{}, e
	}
	s.mu.Lock()
	i, e := s.currentLocked(key, hash, true)
	native := mygo.CallerWindow(ctx)
	s.mu.Unlock()
	if e != nil {
		return PluginExecutionPanes{}, e
	}
	if !i.Trusted || i.Current.Manifest.Service == nil || i.Presentation == nil {
		return PluginExecutionPanes{}, nil
	}
	ctx = context.WithValue(ctx, executionCallerKey{}, executionCaller{key, id, native})
	tasks, e := (&ExecutionService{s.app, key}).ListReadyTasks(ctx, tracked)
	return PluginExecutionPanes{i.Presentation.Panel, i.Presentation.Allocate, tasks}, e
}
