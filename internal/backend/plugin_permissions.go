package backend

import (
	"context"
	"crypto/rand"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"ttjl/work/internal/plugins"
)

// PluginRef is always constructed by the workbench, never by an iframe or a
// Worker. The caller window is read from MyGo and is never part of this DTO.
type PluginRef struct {
	Key      string `json:"key"`
	Hash     string `json:"hash"`
	Project  string `json:"project"`
	Identity string `json:"identity"`
	Epoch    string `json:"epoch"`
}
type pluginScope struct {
	window                int
	path, identity, epoch string
}

func (s *PluginService) scope(id int) pluginScope {
	p := s.app.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	return p.pluginScopeLocked(id)
}

func (p *ProjectStore) pluginScopeLocked(id int) pluginScope {
	path := p.WindowPath(id)
	identity := ""
	if path != "" && slices.Contains(p.Paths, path) && p.remotePath == "" {
		identity, _ = automationIdentity(path, path)
	}
	return pluginScope{id, path, identity, strconv.FormatUint(p.selectionRevision[p.selectionOwner(id)], 10)}
}
func (s *PluginService) resolveLocked(id int, ref PluginRef) (pluginScope, PluginInstall, error) {
	return s.resolveInstallLocked(id, ref, true)
}

func (s *PluginService) resolveInstallLocked(id int, ref PluginRef, requireActive bool) (pluginScope, PluginInstall, error) {
	scope := s.scope(id)
	if scope.path != ref.Project || scope.identity != ref.Identity || scope.epoch != ref.Epoch || scope.path != "" && scope.identity == "" {
		return scope, PluginInstall{}, errPluginChanged
	}
	i, err := s.currentLocked(ref.Key, ref.Hash, requireActive)
	return scope, i, err
}
func (i PluginInstall) has(capability string) bool {
	return slices.Contains(i.Current.Manifest.Capabilities, capability)
}
func (i PluginInstall) granted(scope pluginScope, capability string) bool {
	return scope.identity != "" && i.authorized(capability)
}

// A grant covers all registered Work projects. Requests still require a live scope.
func (i PluginInstall) authorized(capability string) bool {
	return i.has(capability) && slices.Contains(i.Grants, PluginGrant{Capability: capability})
}
func pluginGlobalCapability(capability string) bool {
	return slices.Contains([]string{"chat:read", "workspace:read", "agent:read", desktopTestCapability, trialCapability, webTestingCapability}, capability)
}
func (s *PluginService) Grant(ctx context.Context, ref PluginRef, capability string, allow bool) error {
	id, err := s.caller(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.grantLocked(id, ref, capability, allow)
}
func (s *PluginService) grantLocked(id int, ref PluginRef, capability string, allow bool) error {
	// Users can revoke access without re-enabling an inactive plugin.
	// Project identity and the installed hash are still bound to this review.
	_, i, err := s.resolveInstallLocked(id, ref, allow)
	if err != nil {
		return err
	}
	if capability == worklogCapability && i.has(capability) {
		if allow == (i.WorklogSince > 0) {
			return nil
		}
		i.WorklogSince = 0
		i.setDenied(capability, !allow)
		message := "已撤销本机工作日志权限"
		if allow {
			i.WorklogSince = time.Now().UnixMilli()
			message = "已授权本机所有现有和新增项目的工作日志"
		}
		db := s.nextLocked()
		db.Installed[ref.Key] = i
		return s.commitLocked(db, ref.Key, message, !allow)
	}
	native := capability == plugins.CapabilityNativeView && i.Current.Manifest.Execution == plugins.ExecutionTrustedNative
	if (!native && !pluginGlobalCapability(capability)) || !i.has(capability) {
		return errors.New("不能永久授予此权限")
	}
	if allow && i.authorized(capability) && (!native || i.trustsNative()) {
		return nil
	}
	previous := len(i.Grants)
	i.Grants = slices.DeleteFunc(slices.Clone(i.Grants), func(g PluginGrant) bool { return g.Capability == capability })
	if !allow && previous == len(i.Grants) {
		return nil
	}
	i.setDenied(capability, !allow)
	message := "已撤销全部 Work 项目的统一授权 "
	if allow {
		i.Grants = append(i.Grants, PluginGrant{Capability: capability})
		message = "已统一授权 Work 已加入及以后加入的全部项目 "
	}
	if native {
		i.NativeTrustHash = ""
		message = "已撤销此版本的原生执行权限 "
		if allow {
			i.NativeTrustHash = ref.Hash
			message = "已授权此版本的原生程序在本机运行 "
		}
	}
	db := s.nextLocked()
	db.Installed[ref.Key] = i
	return s.commitLocked(db, ref.Key, message+capability, !allow)
}
func (s *PluginService) Draft(ctx context.Context, ref PluginRef, command, text string, fromMessage bool) (string, error) {
	id, err := s.caller(ctx)
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.draftLocked(ctx, id, ref, command, text, fromMessage)
}
func (s *PluginService) draftLocked(ctx context.Context, id int, ref PluginRef, command, text string, fromMessage bool) (string, error) {
	scope, i, err := s.resolveLocked(id, ref)
	if err != nil {
		return "", err
	}
	m := i.Current.Manifest
	if !i.featureEnabled("chat", command) {
		return "", errPluginFeatureDisabled
	}
	if fromMessage && (!i.granted(scope, "chat:read") || !slices.ContainsFunc(m.Tasks, func(c plugins.TaskCommand) bool { return c.ID == command && c.MessageAction })) {
		return "", errors.New("请先统一授权该插件读取 Work 项目中选定的消息")
	}
	path, branch := "", ""
	if slices.ContainsFunc(m.Tasks, func(c plugins.TaskCommand) bool {
		return c.ID == command && (strings.Contains(c.Template, "{{branch}}") || strings.Contains(c.Template, "{{workspace}}"))
	}) {
		if !i.granted(scope, "workspace:read") {
			return "", errors.New("请先统一授权读取 Work 项目")
		}
		path = scope.path
		branch, _ = CurrentBranch(ctx, path)
	}
	draft, err := m.Draft(command, text, path, branch, i.Settings)
	if err != nil {
		return "", err
	}
	if s.scope(id) != scope {
		return "", errPluginChanged
	}
	return draft, ctx.Err()
}

// The UI reviews the exact copy returned by Review. Execution accepts only
// its one-use ID. There is no renderer-supplied replacement prompt or command.
type PluginOperation struct {
	Surface    string            `json:"surface,omitempty"`
	Kind       string            `json:"kind"`
	Command    string            `json:"command,omitempty"`
	Prompt     string            `json:"prompt,omitempty"`
	Agent      string            `json:"agent,omitempty"`
	Model      string            `json:"model,omitempty"`
	Effort     string            `json:"effort,omitempty"`
	Fast       bool              `json:"fast,omitempty"`
	Permission string            `json:"permission,omitempty"`
	Branch     string            `json:"branch,omitempty"`
	Automation *AutomationConfig `json:"automation,omitempty"`
	Worklog    *WorklogReview    `json:"worklog,omitempty"`
	TaskID     string            `json:"taskId,omitempty"`
	Revision   int               `json:"revision,omitempty"`
	Path       string            `json:"path,omitempty"`
	Version    string            `json:"version,omitempty"`
	Data       string            `json:"data,omitempty"`
}
type PluginRequest struct {
	ID        string          `json:"id"`
	Operation PluginOperation `json:"operation"`
}
type pluginPending struct {
	owner     *mygo.Window
	key, hash string
	scope     pluginScope
	expires   time.Time
	op        PluginOperation
	revision  uint64
	target    string
	modelKey  string
	workFacts [32]byte
	worker    *pluginWorker
	feedback  chan workerResult
}

func (s *PluginService) Review(ctx context.Context, ref PluginRef, op PluginOperation) (PluginRequest, error) {
	id, err := s.caller(ctx)
	if err != nil {
		return PluginRequest{}, err
	}
	return s.prepare(ctx, id, ref, op, nil)
}

// Normalize exactly once for the approval preview. On commit, verify the target
// identity again, including when an existing directory was replaced in place.
func (s *PluginService) prepare(ctx context.Context, id int, ref PluginRef, op PluginOperation, w *pluginWorker) (PluginRequest, error) {
	s.mu.Lock()
	scope, i, err := s.resolveLocked(id, ref)
	revision := s.revisions[ref.Key]
	s.mu.Unlock()
	if err != nil {
		return PluginRequest{}, err
	}
	var target string
	if op.Kind == "automation" {
		if op.Automation == nil || !i.has("automation:write") || op.Automation.plan() != "" || op.Automation.background() || op.Automation.Workflow != "" || op.Automation.PluginAction != "" || op.Automation.PluginHash != "" {
			return PluginRequest{}, errPluginChanged
		}
		config := *op.Automation
		target, err = s.app.validateAutomation(ctx, &config)
		if err != nil {
			return PluginRequest{}, err
		}
		if _, err = AutomationOccurrences(config.Rule, config.Timezone, time.Now(), 1); err != nil {
			return PluginRequest{}, err
		}
		op.Automation = &config
	}
	if op.Kind == "agent" || op.Kind == "agentTerminal" {
		m, e := s.app.Models.Lookup(op.Agent, op.Model, op.Effort)
		if e != nil || op.Fast && !m.Fast {
			return PluginRequest{}, errors.New("请重新选择可用的模型和推理强度")
		}
	}
	if op.Kind == "terminal" || op.Kind == "agentTerminal" || op.Kind == "agent" || op.Kind == "showFile" {
		if scope.path == "" {
			return PluginRequest{}, errPluginChanged
		}
		branch, _ := CurrentBranch(ctx, scope.path)
		if w == nil && op.Kind == "agent" && op.Branch != branch {
			return PluginRequest{}, errWorkspaceChanged
		}
		op.Branch = branch
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.revisions[ref.Key] != revision || ctx.Err() != nil || w != nil && (w != s.workers[ref.Key] || w.scope != scope || w.ctx.Err() != nil) {
		return PluginRequest{}, errPluginChanged
	}
	if w != nil {
		for _, r := range s.pending {
			if r.scope.window == id && time.Now().Before(r.expires) {
				return PluginRequest{}, errors.New("工作台正在等待另一项确认")
			}
		}
	}
	req, err := s.reviewLocked(id, ref, op)
	if err != nil {
		return req, err
	}
	pending := s.pending[req.ID]
	pending.target = target
	pending.worker = w
	if w != nil {
		pending.feedback = make(chan workerResult, 1)
		pending.expires = time.Now().Add(workerApprovalTimeout)
	}
	s.pending[req.ID] = pending
	return req, nil
}
func (s *PluginService) reviewLocked(id int, ref PluginRef, op PluginOperation) (PluginRequest, error) {
	scope, i, err := s.resolveLocked(id, ref)
	if err != nil {
		return PluginRequest{}, err
	}
	m := i.Current.Manifest
	denied := errors.New("插件未声明此操作、缺少目标或操作内容无效")
	if op.Worklog != nil || len(op.Prompt) > 256<<10 || len(op.Data) > 12<<20 || len(op.Command) > 32<<10 || strings.ContainsRune(op.Prompt, 0) || strings.ContainsRune(op.Command, 0) {
		return PluginRequest{}, denied
	}
	if kind := op.featureKind(); kind != "" {
		if kind == "chat" && op.Command != "" && !slices.ContainsFunc(m.Tasks, func(t plugins.TaskCommand) bool { return t.ID == op.Command }) {
			return PluginRequest{}, denied
		}
		if !i.featureEnabled(kind, op.Command) {
			return PluginRequest{}, errPluginFeatureDisabled
		}
	}
	if scope.identity == "" && op.Kind != "worker" && op.Kind != "command" && op.Kind != "react" {
		return PluginRequest{}, errors.New("请先打开本机项目")
	}
	switch op.Kind {
	case "agent", "agentTerminal":
		if !i.has("agent:launch") || op.Kind == "agent" && strings.TrimSpace(op.Prompt) == "" || op.Model == "" || !slices.Contains([]string{"pi", "claude", "codex", "antigravity"}, op.Agent) {
			return PluginRequest{}, denied
		}
		op.Prompt = strings.TrimSpace(op.Prompt)
		op.Permission = permissionAsk
		if op.Kind == "agentTerminal" {
			op.Permission = "cli"
		} else if op.Agent == "pi" {
			op.Permission = permissionFull
		}
	case "automation", "deleteAutomation":
		if !i.has("automation:write") || op.Automation == nil || op.Kind == "deleteAutomation" && op.TaskID == "" {
			return PluginRequest{}, denied
		}
		if op.TaskID != "" && op.Revision < 1 {
			return PluginRequest{}, denied
		}
	case "action":
		if !i.has("workspace:write") || !slices.Contains(plugins.SupportedActions, op.Command) {
			return PluginRequest{}, denied
		}
	case "showFile":
		if _, err := validateRelativeGitPath(op.Path); err != nil || !i.has("workspace:write") {
			return PluginRequest{}, denied
		}
	case "terminal":
		op.Command = strings.TrimSpace(op.Command)
		if !i.has("terminal:send") || strings.ContainsAny(op.Command, "\x1b\r") {
			return PluginRequest{}, denied
		}
	case "command":
		c, e := m.Find("commands", op.Command)
		if e != nil || c.When == "workspace" && scope.identity == "" {
			return PluginRequest{}, denied
		}
	case "react":
		c, err := m.FindAsset(op.Surface, op.Command)
		if !isPanelSurface(op.Surface) || err != nil || c.Frame != "react" {
			return PluginRequest{}, denied
		}
		op = PluginOperation{Kind: "react", Surface: op.Surface, Command: op.Command}
	case "worker":
		if m.Main == "" {
			return PluginRequest{}, denied
		}
	case "open", "save", "create":
		if err := validatePluginDocumentOp(m, op); err != nil {
			return PluginRequest{}, err
		}
	default:
		return PluginRequest{}, denied
	}
	return s.stageReviewLocked(scope, ref, op), nil
}

// Only call this after validating the operation against its source and scope.
func (s *PluginService) stageReviewLocked(scope pluginScope, ref PluginRef, op PluginOperation) PluginRequest {
	return s.stageFrameReviewLocked(scope, ref, op, "")
}

func (s *PluginService) stageFrameReviewLocked(scope pluginScope, ref PluginRef, op PluginOperation, linkedFrame string) PluginRequest {
	// A window can have one approval dialog per operation. Linked submissions
	// have no dialog and must not retire another frame's pending approval.
	for id, r := range s.pending {
		sameDialog := linkedFrame == "" && r.modelKey == ""
		sameFrame := linkedFrame != "" && r.modelKey != "" && r.target == linkedFrame
		if r.scope.window == scope.window && r.op.Kind == op.Kind && (sameDialog || sameFrame) || time.Now().After(r.expires) {
			s.retireLocked(id)
		}
	}
	token := rand.Text()
	reviewed := op
	if op.Automation != nil {
		config := *op.Automation
		reviewed.Automation = &config
	}
	if op.Worklog != nil {
		day := *op.Worklog
		reviewed.Worklog = &day
	}
	s.pending[token] = pluginPending{owner: s.windows[scope.window], key: ref.Key, hash: ref.Hash, scope: scope, expires: time.Now().Add(5 * time.Minute), op: reviewed, revision: s.revisions[ref.Key]}
	return PluginRequest{token, op}
}
func (s *PluginService) takeLocked(id int, token, kind string) (pluginPending, error) {
	r, ok := s.pending[token]
	if !ok || r.scope.window != id || r.op.Kind != kind {
		return pluginPending{}, errPluginExpired
	}
	delete(s.pending, token)
	if time.Now().After(r.expires) {
		r.complete(nil, errPluginExpired)
		return pluginPending{}, errPluginExpired
	}
	if err := s.recheckLocked(r); err != nil {
		r.complete(nil, err)
		return pluginPending{}, err
	}
	if r.modelKey != "" {
		if !s.selectedModelLocked(r.key, r.modelKey, r.op.Agent, r.op.Model, r.op.Effort) {
			return pluginPending{}, errPluginChanged
		}
		s.logLocked(r.key, "已使用关联模型 "+kind)
	} else {
		s.logLocked(r.key, "已执行插件操作 "+kind)
	}
	return r, nil
}
func (s *PluginService) Cancel(ctx context.Context, token string) error {
	id, err := s.caller(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if r, ok := s.pending[token]; ok && r.scope.window == id {
		s.retireLocked(token)
	}
	return nil
}
func (s *PluginService) RunTask(ctx context.Context, token, tab string, output *mygo.Channel[TurnUpdate]) (TurnResult, error) {
	id, err := s.caller(ctx)
	if err != nil {
		return TurnResult{}, err
	}
	s.mu.Lock()
	r, err := s.takeLocked(id, token, "agent")
	s.mu.Unlock()
	if err != nil {
		return TurnResult{}, err
	}
	op := r.op
	if err = s.before(ctx, r, "agent.launch.before"); err != nil {
		return TurnResult{}, err
	}
	if err = s.before(ctx, r, "agent.prompt.before"); err != nil {
		return TurnResult{}, err
	}
	if err = s.recheck(r); err != nil {
		return TurnResult{}, err
	}
	req := TurnRequest{TabID: tab, Path: r.scope.path, Branch: op.Branch, Agent: op.Agent, Model: op.Model, Effort: op.Effort, Fast: op.Fast, PermissionMode: op.Permission, Prompt: op.Prompt}
	return s.app.workbenchTurn(ctx, req, output.Send)
}
func (s *PluginService) recheck(r pluginPending) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.recheckLocked(r)
}
func (s *PluginService) recheckLocked(r pluginPending) error {
	if r.owner != s.windows[r.scope.window] || r.scope != s.scope(r.scope.window) || time.Now().After(r.expires) || r.revision != s.revisions[r.key] || !s.workerValidLocked(r) {
		return errPluginChanged
	}
	i, err := s.currentLocked(r.key, r.hash, true)
	if err == nil && !i.featureEnabled(r.op.featureKind(), r.op.Command) {
		return errPluginFeatureDisabled
	}
	return err
}
func (s *PluginService) SaveTask(ctx context.Context, token string) (saved Automation, resultErr error) {
	id, err := s.caller(ctx)
	if err != nil {
		return Automation{}, err
	}
	s.mu.Lock()
	r, err := s.takeLocked(id, token, "automation")
	s.mu.Unlock()
	if err != nil {
		return Automation{}, err
	}
	defer func() { r.complete(map[string]any{"automationId": saved.ID, "updated": true}, resultErr) }()
	return s.saveReviewed(ctx, r)
}
func (s *PluginService) saveReviewed(ctx context.Context, r pluginPending) (Automation, error) {
	config := *r.op.Automation
	identity, err := s.app.validateAutomation(ctx, &config)
	if err != nil {
		return Automation{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if identity != r.target || config != *r.op.Automation {
		return Automation{}, errAutomationTarget
	}
	if err = s.recheckLocked(r); err != nil {
		return Automation{}, err
	}
	// Persist only the reviewed host configuration. No callback, plugin identity
	// or permission survives in the scheduler's independent record.
	return s.app.saveValidatedAutomation(ctx, r.op.TaskID, r.op.Revision, config, identity)
}
func (s *PluginService) DeleteTask(ctx context.Context, token string) (resultErr error) {
	id, err := s.caller(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	r, err := s.takeLocked(id, token, "deleteAutomation")
	s.mu.Unlock()
	if err != nil {
		return err
	}
	defer func() { r.complete(map[string]bool{"deleted": true}, resultErr) }()
	list, err := s.app.ListAutomations()
	if err != nil {
		return err
	}
	for _, item := range list.Automations {
		if item.ID == r.op.TaskID && item.Revision == r.op.Revision && item.Config == *r.op.Automation {
			s.mu.Lock()
			defer s.mu.Unlock()
			if err = s.recheckLocked(r); err != nil {
				return err
			}
			return s.app.DeleteAutomation(item.ID, item.Revision)
		}
	}
	return errAutomationChanged
}
func (s *PluginService) RunTerminal(ctx context.Context, token string) (term TerminalStartResult, resultErr error) {
	id, err := s.caller(ctx)
	if err != nil {
		return TerminalStartResult{}, err
	}
	s.mu.Lock()
	kind := "terminal"
	if s.pending[token].op.Kind == "agentTerminal" {
		kind = "agentTerminal"
	}
	r, err := s.takeLocked(id, token, kind)
	s.mu.Unlock()
	if err != nil {
		return TerminalStartResult{}, err
	}
	defer func() { r.complete(map[string]string{"terminalId": term.ID}, resultErr) }()
	req := TerminalStartRequest{WorkspacePath: r.scope.path, Command: r.op.Command}
	if kind == "agentTerminal" {
		if err = s.before(ctx, r, "agent.launch.before"); err != nil {
			return term, err
		}
		if r.op.Prompt != "" {
			if err = s.before(ctx, r, "agent.prompt.before"); err != nil {
				return term, err
			}
		}
		req.Agent = r.op.Agent
		req.Model = r.op.Model
		req.Handoff = &TerminalHandoffOptions{Effort: r.op.Effort, Fast: r.op.Fast}
	} else if err = s.before(ctx, r, "terminal.send"); err != nil {
		return TerminalStartResult{}, err
	}
	if err = s.recheck(r); err != nil {
		return TerminalStartResult{}, err
	}
	if branch, _ := CurrentBranch(ctx, r.scope.path); branch != r.op.Branch {
		return term, errWorkspaceChanged
	}
	return s.app.TerminalStart(ctx, req)
}
func (s *PluginService) Command(ctx context.Context, token string) (string, error) {
	id, err := s.caller(ctx)
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	kind := s.pending[token].op.Kind
	if kind != "action" && kind != "showFile" {
		kind = "command"
	}
	r, err := s.takeLocked(id, token, kind)
	if err != nil {
		s.mu.Unlock()
		return "", err
	}
	if kind == "action" || kind == "showFile" {
		s.mu.Unlock()
		if kind == "action" {
			r.complete(map[string]bool{"ran": true}, nil)
			return r.op.Command, nil
		}
		r.complete(map[string]bool{"opened": true}, nil)
		return r.op.Path, nil
	}
	c, err := s.db.Installed[r.key].Current.Manifest.Find("commands", r.op.Command)
	worker := s.workers[r.key]
	s.mu.Unlock()
	if err != nil {
		return "", err
	}
	if c.Action != "" {
		return c.Action, nil
	}
	if worker == nil || worker.scope != r.scope {
		return "", errors.New("请先在当前窗口启动此版本的 Worker")
	}
	return "", worker.invoke(ctx, c.ID)
}
