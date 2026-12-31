package backend

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/egoist/mygo"
)

const (
	pluginModelList     = "model.list"
	pluginModelBegin    = "model.begin"
	pluginModelGenerate = "model.generate"
)

func pluginModelSupported(agent, model string) bool {
	if model == "" || strings.TrimSpace(model) != model || len(model) > 256 || strings.HasPrefix(model, "-") || strings.ContainsAny(model, "\x00\r\n") {
		return false
	}
	switch agent {
	case "pi":
		provider, name, ok := strings.Cut(model, "/")
		return ok && provider != "" && name != ""
	case "claude", "codex", "antigravity", "opencode", "cursor":
		return true
	}
	return false
}

func pluginModelMethod(name string) bool {
	return name == pluginModelList || name == pluginModelBegin || name == pluginModelGenerate
}

// A trusted React view may read the public catalog for the host picker. Only
// the iframe and declarative chat paths implement reviewed model generation.
func (f pluginFrame) allowsModelMethod(method string) bool {
	if !isPanelSurface(f.surface) || f.storageField != "" || !pluginModelMethod(method) {
		return false
	}
	return !f.react || method == pluginModelList
}

// One short-lived selection per frame lets a user submit before the plugin
// finishes preparing its prompt. This ID cannot execute a model on its own.
type pluginModelSelection struct {
	id, key, agent, model, effort string
	worker                        *pluginWorker
	expires                       time.Time
}

func (s *PluginService) selectedModelLocked(plugin, key, agent, model string, effort ...string) bool {
	if key == "" || !s.db.Installed[plugin].has("storage:own") {
		return false
	}
	var choice struct{ Source, Agent, Model, Effort string }
	selectedEffort := ""
	if len(effort) > 0 {
		selectedEffort = effort[0]
	}
	return json.Unmarshal([]byte(s.db.Private[plugin][key]), &choice) == nil && choice.Source == "work" && choice.Agent == agent && choice.Model == model && choice.Effort == selectedEffort
}

// Called with s.mu held. Never return provider configuration or credentials.
// Only the Work renderer sees the one-use review, never the requesting frame.
func (s *PluginService) modelRequestLocked(instance, method string, raw json.RawMessage) (any, error) {
	f := s.frames[instance]
	w := s.workers[f.key]
	if !f.allowsModelMethod(method) {
		return nil, errPluginChanged
	}
	if w == nil || !w.running() {
		return nil, errors.New("插件后台未运行，请先启动后重试")
	}
	// The application service can start without a window. The host has already
	// checked the requesting frame's live window and project before dispatch.
	if w.manifest.Hash != f.hash || w.scope != f.scope && !(w.application && method == pluginModelList) {
		return nil, errPluginChanged
	}
	catalog := s.app.Models
	if method == pluginModelList {
		catalog.mu.RLock()
		defer catalog.mu.RUnlock()
		models := []Frame{}
		for _, m := range catalog.Models {
			if pluginModelSupported(m.Agent, m.Value) {
				models = append(models, Frame{"agent": m.Agent, "model": m.Value, "label": m.Label, "default": m.Default})
			}
		}
		return models, nil
	}
	var req struct{ Agent, Model, Effort, Prompt, Key, Selection string }
	if json.Unmarshal(raw, &req) != nil || !pluginModelSupported(req.Agent, req.Model) {
		return nil, errors.New("模型无效")
	}
	if method == pluginModelGenerate && (strings.TrimSpace(req.Prompt) == "" || len(req.Prompt) > 64<<10 || strings.ContainsRune(req.Prompt, 0)) {
		return nil, errors.New("模型或提示内容无效")
	}
	if _, err := catalog.Lookup(req.Agent, req.Model, req.Effort); err != nil {
		return nil, err
	}
	if f.modelRun != nil {
		return nil, errors.New("上一次模型调用尚未结束")
	}
	if method == pluginModelBegin {
		if !s.selectedModelLocked(f.key, req.Key, req.Agent, req.Model, req.Effort) {
			return nil, errPluginChanged
		}
		f.modelSelection = &pluginModelSelection{id: rand.Text(), key: req.Key, agent: req.Agent, model: req.Model, effort: req.Effort, worker: w, expires: time.Now().Add(2 * time.Minute)}
		s.frames[instance] = f
		return Frame{"selection": f.modelSelection.id}, nil
	}
	var modelKey string
	if req.Selection != "" {
		choice := f.modelSelection
		if choice == nil || choice.id != req.Selection {
			return nil, errPluginExpired
		}
		f.modelSelection = nil
		s.frames[instance] = f
		if choice.worker != w || time.Now().After(choice.expires) || choice.agent != req.Agent || choice.model != req.Model || choice.effort != req.Effort || !s.selectedModelLocked(f.key, choice.key, req.Agent, req.Model, req.Effort) {
			return nil, errPluginChanged
		}
		modelKey = choice.key
	}
	linkedFrame := ""
	if modelKey != "" {
		linkedFrame = instance
	}
	r := s.stageFrameReviewLocked(f.scope, PluginRef{Key: f.key, Hash: f.hash}, PluginOperation{Kind: pluginModelGenerate, Agent: req.Agent, Model: req.Model, Effort: req.Effort, Prompt: req.Prompt}, linkedFrame)
	p := s.pending[r.ID]
	p.target, p.worker, p.expires = instance, w, time.Now().Add(2*time.Minute)
	p.modelKey = modelKey
	s.pending[r.ID] = p
	if modelKey != "" {
		// Keep the prompt in the service. Only the renderer receives this execution ID.
		return Frame{"id": r.ID, "linked": true}, nil
	}
	return r, nil
}

type pluginModelRun struct {
	cancel context.CancelFunc
	key    string
}

// Changes from another view must also invalidate prepared and running requests.
func (s *PluginService) modelChangedLocked(plugin, key string) {
	for id, f := range s.frames {
		if f.key != plugin {
			continue
		}
		if f.modelSelection != nil && f.modelSelection.key == key {
			f.modelSelection = nil
			s.frames[id] = f
		}
		if f.modelRun != nil && f.modelRun.key == key {
			f.modelRun.cancel()
		}
	}
	for token, p := range s.pending {
		if p.key == plugin && p.modelKey == key && p.op.Kind == pluginModelGenerate {
			s.retireLocked(token)
		}
	}
}

func (s *PluginService) closeModelLocked(instance string) {
	if run := s.frames[instance].modelRun; run != nil {
		run.cancel()
	}
	for token, p := range s.pending {
		if p.op.Kind == pluginModelGenerate && p.target == instance {
			s.retireLocked(token)
		}
	}
}

// GenerateModel streams assistant text to the calling window over a private
// channel. The final return value also covers providers with a single reply.
func (s *PluginService) GenerateModel(ctx context.Context, token string, output *mygo.Channel[string]) (string, error) {
	id, err := s.caller(ctx)
	if err != nil {
		return "", err
	}
	return s.generateModel(ctx, id, token, output.Send, s.app.pluginModelTurn)
}

type pluginModelTurn func(context.Context, TurnRequest, func(string) error) error

func (s *PluginService) generateModel(ctx context.Context, window int, token string, send func(string) error, generate pluginModelTurn) (string, error) {
	s.mu.Lock()
	p, err := s.takeLocked(window, token, pluginModelGenerate)
	if err != nil {
		s.mu.Unlock()
		return "", err
	}
	f, ok := s.frames[p.target]
	if !ok || p.worker == nil || f.scope != p.scope || f.key != p.key || f.hash != p.hash || !f.allowsModelMethod(pluginModelGenerate) || f.modelRun != nil {
		s.mu.Unlock()
		return "", errPluginChanged
	}
	p.expires = time.Now().Add(2 * time.Minute)
	op, cancel := context.WithDeadline(ctx, p.expires)
	run := &pluginModelRun{cancel: cancel, key: p.modelKey}
	f.modelRun = run
	s.frames[p.target] = f
	s.mu.Unlock()
	stop := context.AfterFunc(p.worker.ctx, cancel)
	defer func() {
		stop()
		cancel()
		s.mu.Lock()
		defer s.mu.Unlock()
		if current := s.frames[p.target]; current.modelRun == run {
			current.modelRun = nil
			s.frames[p.target] = current
		}
	}()
	current := func() error {
		s.mu.Lock()
		defer s.mu.Unlock()
		if op.Err() != nil || s.frames[p.target].modelRun != run {
			return errPluginCancelled
		}
		return s.recheckLocked(p)
	}
	if _, err = s.app.Models.Lookup(p.op.Agent, p.op.Model, p.op.Effort); err != nil {
		return "", err
	}
	if err = current(); err != nil {
		return "", err
	}
	var text strings.Builder
	emit := func(delta string) error {
		if delta == "" || strings.HasPrefix(delta, ReasoningChunkPrefix) || strings.HasPrefix(delta, CodexWarningPrefix) {
			return nil
		}
		if strings.HasPrefix(delta, ToolChunkPrefix) || text.Len()+len(delta) > 48<<10 || !utf8.ValidString(delta) || strings.ContainsRune(delta, 0) {
			return errors.New("模型返回了无效或过长的内容")
		}
		if err := current(); err != nil {
			return err
		}
		// Channel.Send may block on the receiver. Never hold the service lock here.
		if err := send(delta); err != nil {
			return err
		}
		text.WriteString(delta)
		return nil
	}
	req := TurnRequest{Agent: p.op.Agent, Model: p.op.Model, Effort: p.op.Effort, Prompt: p.op.Prompt}
	if err = generate(op, req, emit); err != nil {
		return "", err
	}
	if err = current(); err != nil {
		return "", err
	}
	if strings.TrimSpace(text.String()) == "" {
		return "", errors.New("模型未返回正文")
	}
	return text.String(), nil
}

// No workspace, saved conversation, attachments, approvals or extra CLI args
// come from the plugin. Prefix text so a prompt cannot become a slash command.
func (a *AppService) pluginModelTurn(ctx context.Context, req TurnRequest, send func(string) error) error {
	dir, err := os.MkdirTemp("", "work-plugin-model-*")
	if err != nil {
		return errors.New("无法建立独立模型目录")
	}
	defer os.RemoveAll(dir)
	a.agentRunning(1)
	defer a.agentRunning(-1)
	const instruction = "仅处理以下文本并返回正文。不要读取文件、执行操作、联网或调用工具。"
	// An app-server can resolve the /var alias on macOS before reporting cwd.
	req.Path, err = filepath.EvalSymlinks(dir)
	if err != nil {
		return errors.New("无法确认独立模型目录")
	}
	req.Prompt = instruction + "\n" + req.Prompt
	ctx = context.WithValue(ctx, isolatedReview{}, req.Path)
	var usage TurnUsage
	switch req.Agent {
	case "pi":
		err = pluginPiTurn(ctx, req, send)
	case "claude":
		err = ClaudeTurn(ctx, req, send, &usage)
	case "codex":
		err = pluginCodexTurn(ctx, req, send)
	case "cursor", "opencode", "antigravity":
		req.Plan = true
		err = acpTurn(ctx, req, send, &usage, nil, instruction)
	default:
		return errPluginChanged
	}
	if ctx.Err() != nil {
		return errPluginCancelled
	}
	if err != nil {
		return errors.New("模型调用失败，请检查所选模型、登录状态和权限")
	}
	return nil
}
