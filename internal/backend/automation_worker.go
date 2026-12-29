package backend

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode"

	"golang.org/x/time/rate"
)

var errActionUnavailable = errors.New("插件已停用、更新或未获信任，请检查插件后重新授权")

func actionText(s string) bool {
	return len(s) <= 2048 && !strings.ContainsFunc(s, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) })
}

func validBackgroundAction(i PluginInstall, id, handler string) bool {
	m := i.Current.Manifest
	a, err := m.Find("automationActions", id)
	if err != nil || a.Action != handler || !i.featureEnabled(a.Kind, id) || !i.Trusted || m.Execution != "trusted-worker" || m.Main == "" {
		return false
	}
	return handler == workerHandler && i.has("automation:run") || handler == buildHandler && i.has("build:automation") && i.has("storage:own")
}

func (s *PluginService) revokeActionsLocked(key, id string) {
	for w := range s.backgroundWorkers {
		if w.manifest.Key == key && (id == "" || id == w.backgroundAction) {
			w.cancel()
		}
	}
	for token, r := range s.actionReviews {
		k, a, _ := strings.Cut(r.action, "/")
		if k == key && (id == "" || id == a) {
			delete(s.actionReviews, token)
		}
	}
}

type ActionPreview struct {
	Plan  string `json:"plan"`
	Token string `json:"token"`
}
type actionReview struct {
	window             int
	action, hash, plan string
	expires            time.Time
}
type actionReply struct {
	Presets        []BuildPreset
	Plan           json.RawMessage
	OK             *bool
	Message, Error string
}

// Start a separate, short-lived process. Window changes cannot redirect it to
// another install. File-aware actions can query the live registered project
// roots after explicit unified workspace consent; other calls stay restricted.
func (s *PluginService) invokeAction(ctx context.Context, handler, action, hash, kind string, input any) (actionReply, error) {
	var out actionReply
	key, id, _ := strings.Cut(action, "/")
	s.mu.Lock()
	i, err := s.currentLocked(key, hash, true)
	rev := s.revisions[key]
	s.mu.Unlock()
	if err != nil || !validBackgroundAction(i, id, handler) {
		return out, errActionUnavailable
	}
	node, err := pluginNode(ctx)
	if err != nil {
		return out, err
	}
	current, _, err := i.Current.Verify(s.versions)
	if err != nil || current.Manifest.Hash != hash || current.Manifest.Key != key {
		return out, errActionUnavailable
	}
	wctx, cancel := context.WithCancel(s.ctx)
	defer cancel()
	w := &pluginWorker{owner: s, backgroundAction: id, actionHandler: handler, manifest: current.Manifest, ctx: wctx, cancel: cancel, outgoing: make(chan any, 64), waiting: map[int]chan workerPacket{}, calls: make(chan struct{}, 16), limiter: rate.NewLimiter(40, 180), logLimit: rate.NewLimiter(4, 16)}
	cmd := agentCommand(wctx, node, current.Directory(s.versions), "--input-type=module", "--eval", pluginBootstrap)
	cmd.WaitDelay = 2 * time.Second
	s.mu.Lock()
	latest, err := s.currentLocked(key, hash, true)
	if err != nil || rev != s.revisions[key] || !validBackgroundAction(latest, id, handler) || ctx.Err() != nil || wctx.Err() != nil {
		s.mu.Unlock()
		return out, errActionUnavailable
	}
	if s.backgroundWorkers == nil {
		s.backgroundWorkers = map[*pluginWorker]bool{}
	}
	writable := kind == "run"
	s.backgroundWorkers[w] = writable
	err = w.launch(cmd)
	s.mu.Unlock()
	defer func() { s.mu.Lock(); delete(s.backgroundWorkers, w); s.mu.Unlock() }()
	if err != nil {
		return out, errors.New("无法启动后台插件 Worker")
	}
	methods := []string{}
	if canLinkProjects(latest) {
		methods = append(methods, pluginProjectRoots)
	}
	caps := []string{"automation:run"}
	if handler == buildHandler {
		caps = []string{"build:automation"}
	}
	if i.has("storage:own") {
		caps = append(caps, "storage:own")
		methods = append(methods, "storage.get")
	}
	timeout := 90 * time.Second
	if writable {
		if i.has("storage:own") {
			methods = append(methods, "storage.compareAndSet")
		}
		timeout = 46 * time.Minute
	}
	_, err = w.call(ctx, "activate", map[string]any{"entry": current.Manifest.Main, "capabilities": caps, "methods": methods, "automationAction": id, "legacyBuild": handler == buildHandler}, 10*time.Second)
	if err != nil {
		return out, errors.New("后台插件 Worker 初始化失败，请检查版本和信任状态")
	}
	raw, err := w.call(ctx, "automation.request", map[string]any{"action": id, "input": input}, timeout)
	if err != nil || len(raw) > 96<<10 || json.Unmarshal(raw, &out) != nil {
		if handler == workerHandler {
			return out, errors.New("插件请求中断，请先核对操作结果")
		}
		if writable {
			return out, errors.New("后台执行中断，请在构建中心或 Jenkins 核对，勿重复提交")
		}
		return out, errors.New("无法读取自动化配置，请检查插件和连接")
	}
	if out.Error != "" {
		if !actionText(out.Error) {
			return out, errors.New("插件执行异常，请核对运行记录")
		}
		return out, errors.New(out.Error)
	}
	return out, nil
}

func (s *PluginService) reviewAction(ctx context.Context, window int, handler, action, hash, input string) (ActionPreview, error) {
	out, err := s.invokeAction(ctx, handler, action, hash, "preview", map[string]any{"kind": "preview", "input": json.RawMessage(input)})
	if err != nil {
		return ActionPreview{}, err
	}
	plan := string(out.Plan)
	if handler == workerHandler {
		if _, err := parseActionPlan(plan); err != nil {
			return ActionPreview{}, err
		}
	} else if _, err := parseBuildPlan(plan); err != nil {
		return ActionPreview{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	key, id, _ := strings.Cut(action, "/")
	i, err := s.currentLocked(key, hash, true)
	if err != nil || !validBackgroundAction(i, id, handler) || ctx.Err() != nil {
		return ActionPreview{}, errActionUnavailable
	}
	if s.actionReviews == nil {
		s.actionReviews = map[string]actionReview{}
	}
	now := time.Now()
	for token, r := range s.actionReviews {
		if r.window == window || !now.Before(r.expires) {
			delete(s.actionReviews, token)
		}
	}
	token := rand.Text()
	s.actionReviews[token] = actionReview{window, action, hash, plan, now.Add(5 * time.Minute)}
	return ActionPreview{plan, token}, nil
}

func (s *PluginService) takeActionReview(window int, c AutomationConfig, token string, confirmed, extraConfirmed bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, ok := s.actionReviews[token]
	if !ok || r.window != window || r.action != c.PluginAction || r.hash != c.PluginHash || r.plan != c.plan() || !time.Now().Before(r.expires) {
		if c.PluginPlan != "" {
			return errActionReview
		}
		return errBuildReview
	}
	if c.PluginPlan != "" {
		p, err := parseActionPlan(c.PluginPlan)
		if err != nil || !confirmed || extraConfirmed != *p.Write || c.BuildPlan != "" {
			return errActionReview
		}
	} else {
		p, err := parseBuildPlan(c.BuildPlan)
		if err != nil || !confirmed || extraConfirmed != *p.Deploy {
			return errBuildReview
		}
	}
	delete(s.actionReviews, token)
	return nil
}

func (s *AppService) saveReviewedAction(ctx context.Context, id string, revision int, c AutomationConfig, token string, confirmed, extraConfirmed bool) (Automation, error) {
	if s.plugins == nil {
		return Automation{}, errPluginDesktop
	}
	window, err := s.plugins.caller(ctx)
	if err != nil {
		return Automation{}, err
	}
	identity, err := s.validateAutomation(ctx, &c)
	if err != nil {
		return Automation{}, err
	}
	if err = s.plugins.takeActionReview(window, c, token, confirmed, extraConfirmed); err != nil {
		return Automation{}, err
	}
	return s.saveValidatedAutomation(ctx, id, revision, c, identity)
}

func (s *AppService) currentActionRun(d AutomationRunDetail) bool {
	m := &s.automations
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.stopped || m.live[d.Run.ID] == nil {
		return false
	}
	for _, task := range m.state.Automations {
		if task.ID == d.Run.AutomationID && task.Execution == nil && task.Config == d.Config {
			return d.Run.Trigger == "manual" || task.Config.Enabled
		}
	}
	return false
}
