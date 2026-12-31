package backend

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode"
)

const workerApprovalTimeout = 2 * time.Minute

var errWorkerConsent = errors.New("此操作只能从用户主动调用的插件命令发起，每次命令只允许一次请求")
var errPluginCancelled = errors.New("已取消插件操作")

type workerResult struct {
	value any
	err   error
}

func (r pluginPending) complete(value any, err error) {
	if r.feedback == nil {
		return
	}
	select {
	case r.feedback <- workerResult{value, err}:
	default:
	}
}
func (s *PluginService) retireLocked(id string) {
	r, ok := s.pending[id]
	if !ok {
		return
	}
	delete(s.pending, id)
	r.complete(nil, errPluginCancelled)
}
func (s *PluginService) workerValidLocked(r pluginPending) bool {
	return r.worker == nil || s.workers[r.key] == r.worker && r.worker.ctx.Err() == nil
}
func (s *PluginService) pruneScopeLocked(scope pluginScope) {
	stale := func(other pluginScope) bool { return other.window == scope.window && other != scope }
	if stage, ok := s.staged[scope.window]; ok && stale(stage.scope) {
		delete(s.staged, scope.window)
	}
	for id, r := range s.pending {
		if stale(r.scope) {
			s.retireLocked(id)
		}
	}
	s.stopEditorsLocked(func(r pluginPending) bool { return stale(r.scope) })
	s.invalidateFramesLocked(func(f pluginFrame) bool { return stale(f.scope) })
	// Keep the process while navigating between projects. Reattaching requires
	// a fresh PluginRef for the same local project identity and window.
	for _, v := range s.nativeViews {
		if stale(v.scope) && v.visible {
			s.hideNativeLocked(v)
		}
	}
	for k, w := range s.workers {
		if !w.application && stale(w.scope) {
			s.stopLocked(k)
			s.notifyLocked()
		}
	}
}

// This token stays between the native host and the bootstrap. Event handlers,
// hooks, activation and timers that outlive the command cannot queue actions.
func (w *pluginWorker) invoke(ctx context.Context, command string) error {
	w.mu.Lock()
	if w.invocation != "" {
		w.mu.Unlock()
		return errWorkerConsent
	}
	token := rand.Text()
	w.invocation = token
	w.used = false
	callCtx, cancel := context.WithCancel(ctx)
	w.commandCtx = callCtx
	w.mu.Unlock()
	defer func() { cancel(); w.mu.Lock(); w.invocation = ""; w.commandCtx = nil; w.mu.Unlock() }()
	_, err := w.call(ctx, "command.invoke", map[string]string{"commandId": command, "invocation": token}, workerApprovalTimeout+30*time.Second)
	return err
}
func (w *pluginWorker) consumeInvocation(token string) (context.Context, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if token == "" || w.invocation != token || w.used || w.commandCtx == nil || w.commandCtx.Err() != nil {
		return nil, errWorkerConsent
	}
	w.used = true
	return w.commandCtx, nil
}

func (s *PluginService) workerOperation(scope pluginScope, method string, params json.RawMessage) (PluginOperation, error) {
	var p struct {
		WorkspaceID, ProjectID, HostID, AutomationID, Agent, Model, Effort, Command, Path, Action string
		Fast                                                                                      bool
		Name, Prompt, Schedule, Timezone                                                          *string
		Enabled                                                                                   *bool
	}
	var op PluginOperation
	if len(params) > 128<<10 || json.Unmarshal(params, &p) != nil || scope.identity == "" || p.HostID != "" && p.HostID != "local" || p.WorkspaceID != "" && p.WorkspaceID != scope.identity || p.ProjectID != "" && p.ProjectID != scope.identity {
		return op, errPluginChanged
	}
	switch method {
	case "commands.run":
		op.Kind = "action"
		op.Command = p.Action
	case "editor.open":
		op.Kind = "showFile"
		op.Path = p.Path
	case "terminal.create":
		op.Kind = "terminal"
		op.Command = p.Command
		if strings.ContainsFunc(op.Command, func(r rune) bool {
			return r != '\n' && r != '\t' && (unicode.IsControl(r) || unicode.Is(unicode.Cf, r))
		}) {
			return op, errors.New("命令中含不可见控制符")
		}
	case "agent.launch":
		op.Kind = "agentTerminal"
		op.Agent = p.Agent
		op.Model = p.Model
		op.Effort = p.Effort
		op.Fast = p.Fast
		if p.Prompt != nil {
			op.Prompt = strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(*p.Prompt, "\r\n", "\n"), "\r", "\n"), "\t", "  ")
		}
		if strings.ContainsFunc(op.Prompt, func(r rune) bool { return r != '\n' && unicode.IsControl(r) }) {
			return op, errors.New("提示词中含控制符")
		}
		if op.Model == "" {
			s.app.Models.mu.RLock()
			for _, m := range s.app.Models.Models {
				if m.Agent == p.Agent && (op.Model == "" || m.Default) {
					op.Model = m.Value
				}
			}
			s.app.Models.mu.RUnlock()
		}
	case "automation.create", "automation.update", "automation.delete":
		op.Kind = "automation"
		cfg := AutomationConfig{ProjectPath: scope.path, WorkspacePath: scope.path, WorkspaceMode: "existing", Agent: p.Agent, Surface: "chat", Model: p.Model, Effort: p.Effort, Fast: p.Fast, Enabled: true, PrecheckTimeoutSeconds: 60, Timezone: "UTC"}
		if method != "automation.create" {
			list, err := s.app.ListAutomations()
			if err != nil {
				return op, err
			}
			for _, task := range list.Automations {
				if task.ID != p.AutomationID || task.Config.plan() != "" || task.Config.WorkspaceMode != "existing" || task.Config.WorkspacePath != scope.path {
					continue
				}
				identity, e := automationIdentity(task.Config.ProjectPath, scope.path)
				if e != nil || identity != task.TargetIdentity {
					return op, errAutomationTarget
				}
				cfg = task.Config
				op.TaskID = task.ID
				op.Revision = task.Revision
				break
			}
			if op.TaskID == "" {
				return op, errAutomationChanged
			}
		}
		if method == "automation.delete" {
			op.Kind = "deleteAutomation"
		} else {
			if p.Name != nil {
				cfg.Name = *p.Name
			}
			if p.Prompt != nil {
				cfg.Prompt = *p.Prompt
			}
			if p.Schedule != nil {
				cfg.Rule = *p.Schedule
			}
			if p.Timezone != nil {
				cfg.Timezone = *p.Timezone
			}
			if p.Enabled != nil {
				cfg.Enabled = *p.Enabled
			}
		}
		op.Automation = &cfg
	default:
		return op, errWorkerConsent
	}
	return op, nil
}
func (w *pluginWorker) propose(msg workerPacket) (any, error) {
	ctx, err := w.consumeInvocation(msg.Invocation)
	if err != nil {
		return nil, err
	}
	s := w.owner
	scope := w.scope
	ref := PluginRef{w.manifest.Key, w.manifest.Hash, scope.path, scope.identity, scope.epoch}
	op, err := s.workerOperation(scope, msg.Method, msg.Params)
	if err != nil {
		return nil, err
	}
	request, err := s.prepare(ctx, scope.window, ref, op, w)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	pending, ok := s.pending[request.ID]
	s.mu.Unlock()
	if !ok {
		return nil, errPluginChanged
	}
	defer func() {
		s.mu.Lock()
		s.retireLocked(request.ID)
		s.mu.Unlock()
		_ = w.signal("approval.closed", []byte(request.ID))
	}()
	b, err := json.Marshal(struct {
		Scope   PluginRef
		Request PluginRequest
	}{ref, request})
	if err != nil {
		return nil, err
	}
	if err = w.signal("approval.requested", b); err != nil {
		return nil, err
	}
	timer := time.NewTimer(time.Until(pending.expires))
	defer timer.Stop()
	select {
	case reply := <-pending.feedback:
		if errors.Is(reply.err, errPluginCancelled) {
			switch msg.Method {
			case "automation.update":
				return map[string]any{"updated": false, "reason": "cancelled"}, nil
			case "automation.delete":
				return map[string]any{"deleted": false, "reason": "cancelled"}, nil
			}
		}
		return reply.value, reply.err
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-w.ctx.Done():
		return nil, errWorkerStopped
	case <-timer.C:
		return nil, errPluginExpired
	}
}
