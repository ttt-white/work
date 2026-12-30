package backend

import (
	"bufio"
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"golang.org/x/time/rate"
	"ttjl/work/internal/plugins"
)

//go:embed plugin/worker.mjs
var pluginBootstrap string

var errWorkerStopped = errors.New("插件 Worker 已停止，请检查日志后重新启动")

type PluginSignal struct {
	Key      string `json:"key"`
	Hash     string `json:"hash"`
	Type     string `json:"type"`
	Data     string `json:"data"`
	Epoch    string `json:"epoch,omitempty"`
	Identity string `json:"identity,omitempty"`
	Instance string `json:"instance,omitempty"`
}

var PluginSignaled = mygo.NewEvent[PluginSignal]("plugin-signaled")

type workerPacket struct {
	Type, Message, Error, Method, Invocation, Connection string
	ID                                                   int
	Params, Value                                        json.RawMessage
}
type pluginWorker struct {
	ready         chan struct{}
	activationErr error
	serviceEvents map[string]bool
	application   bool
	admissions    int
	draining      bool
	drained       bool
	connections   map[string]pluginConnection
	hostRequests  map[int]context.CancelFunc

	backgroundAction string
	projectFiles     bool // guarded by PluginService.mu; live directory authority was issued
	actionHandler    string
	owner            *PluginService
	scope            pluginScope
	manifest         plugins.Manifest
	window           *mygo.Window
	ctx              context.Context
	cancel           context.CancelFunc
	outgoing         chan any
	mu               sync.Mutex
	seq              int
	waiting          map[int]chan workerPacket
	calls            chan struct{}
	invocation       string
	used             bool
	commandCtx       context.Context
	limiter          *rate.Limiter
	logLimit         *rate.Limiter
	status           []PluginStatus
	emit             func(string, []byte) error
}

func (w *pluginWorker) send(msg any) error {
	select {
	case <-w.ctx.Done():
		return errWorkerStopped
	case w.outgoing <- msg:
		return nil
	default:
		return errors.New("Worker 请求过多")
	}
}
func (w *pluginWorker) call(ctx context.Context, method string, params any, timeout time.Duration) (json.RawMessage, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	w.mu.Lock()
	w.seq++
	id := w.seq
	result := make(chan workerPacket, 1)
	w.waiting[id] = result
	w.mu.Unlock()
	defer func() { w.mu.Lock(); delete(w.waiting, id); w.mu.Unlock() }()
	if err := w.send(map[string]any{"id": id, "method": method, "params": params}); err != nil {
		return nil, err
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case reply := <-result:
		if reply.Error != "" {
			return nil, errors.New(reply.Error)
		}
		if reply.Value == nil {
			return json.RawMessage("null"), nil
		}
		return reply.Value, nil
	case <-ctx.Done():
		// Closing a panel cancels its request, never a background listener.
		if method == "panel.request" || w.application {
			_ = w.send(map[string]any{"type": "cancel", "id": id})
		} else {
			w.cancel()
		}
		return nil, ctx.Err()
	case <-w.ctx.Done():
		return nil, errWorkerStopped
	case <-timer.C:
		if method == "panel.request" || w.application {
			_ = w.send(map[string]any{"type": "cancel", "id": id})
			return nil, errors.New("面板请求超时，请核对处理结果")
		}
		w.log("Worker 调用超时，已停止 " + method)
		w.cancel()
		return nil, errors.New("Worker 超时，已停止")
	}
}
func (w *pluginWorker) log(message string) {
	if w.logLimit != nil && !w.logLimit.Allow() {
		return
	}
	s := w.owner
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.workers[w.manifest.Key] == w {
		s.logLocked(w.manifest.Key, message)
	}
}
func (w *pluginWorker) signal(kind string, b []byte) error {
	if w.emit != nil {
		return w.emit(kind, b)
	}
	if w.application {
		return PluginSignaled.Broadcast(PluginSignal{Key: w.manifest.Key, Hash: w.manifest.Hash, Type: kind, Data: string(b)})
	}
	if w.window == nil || w.window.IsDestroyed() || w.ctx.Err() != nil {
		return errWorkerStopped
	}
	return PluginSignaled.Emit(w.window, PluginSignal{Key: w.manifest.Key, Hash: w.manifest.Hash, Type: kind, Data: string(b), Epoch: w.scope.epoch, Identity: w.scope.identity})
}
func (w *pluginWorker) read(stream io.Reader) {
	scanner := bufio.NewScanner(stream)
	scanner.Buffer(nil, (1<<20)+1024)
	for scanner.Scan() {
		if w.ctx.Err() != nil {
			break
		}
		var msg workerPacket
		if json.Unmarshal(scanner.Bytes(), &msg) != nil {
			w.log(scanner.Text())
			continue
		}
		switch msg.Type {
		case "log":
			w.log(msg.Message)
		case "reply":
			w.mu.Lock()
			result := w.waiting[msg.ID]
			w.mu.Unlock()
			select {
			case result <- msg:
			default:
			}
		case "post":
			if len(msg.Params) <= 256<<10 && w.limiter.Allow() {
				_ = w.signal("panel.post", msg.Params)
			}
		case "cancel-host":
			w.mu.Lock()
			cancel := w.hostRequests[msg.ID]
			w.mu.Unlock()
			if cancel != nil {
				cancel()
			}
		case "host":
			if !w.limiter.Allow() {
				w.answer(msg.ID, nil, errors.New("调用过于频繁"))
				continue
			}
			select {
			case w.calls <- struct{}{}:
				// A host call may wait for consent or a hook. Continue draining the
				// process so hook replies and shutdown notifications can always arrive.
				w.owner.wg.Go(func() {
					defer func() { <-w.calls }()
					value, err := w.hostCall(msg)
					w.answer(msg.ID, value, err)
				})
			default:
				w.answer(msg.ID, nil, errors.New("Worker 并发请求过多"))
			}
		}
	}
	if scanner.Err() != nil {
		w.log("Worker 输出错误 " + scanner.Err().Error())
		w.cancel()
	}
}
func (w *pluginWorker) answer(id int, value any, err error) {
	answer := map[string]any{"type": "answer", "id": id, "value": value}
	if err != nil {
		answer["error"] = err.Error()
	}
	if w.send(answer) != nil {
		w.cancel()
	}
}
func (w *pluginWorker) launch(cmd *exec.Cmd) error {
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	// Let os/exec own the child's descriptors. WaitDelay then also bounds
	// shutdown when a child process inherited stdout or stderr.
	stdout, out := io.Pipe()
	stderr, diagnostics := io.Pipe()
	cmd.Stdout = out
	cmd.Stderr = diagnostics
	if err = startWorkerCommand(cmd); err != nil {
		stdin.Close()
		stdout.Close()
		stderr.Close()
		out.Close()
		diagnostics.Close()
		return err
	}
	s := w.owner
	s.wg.Go(func() {
		defer stdin.Close()
		enc := json.NewEncoder(stdin)
		for {
			select {
			case <-w.ctx.Done():
				return
			case msg := <-w.outgoing:
				if enc.Encode(msg) != nil {
					w.cancel()
					return
				}
			}
		}
	})
	s.wg.Go(func() {
		defer stderr.Close()
		sc := bufio.NewScanner(stderr)
		sc.Buffer(nil, 256<<10)
		for sc.Scan() {
			w.log(sc.Text())
		}
		if sc.Err() != nil {
			w.cancel()
		}
	})
	s.wg.Go(func() {
		defer stdout.Close()
		w.read(stdout)
	})
	s.wg.Go(func() {
		err := cmd.Wait()
		out.Close()
		diagnostics.Close()
		w.cancel()
		s.mu.Lock()
		defer s.mu.Unlock()
		key := w.manifest.Key
		if s.workers[key] == w {
			delete(s.workers, key)
			s.retireWorkerLocked(w)
			message := "Worker 已退出"
			if err != nil {
				message = "Worker 异常退出。" + err.Error()
			}
			s.logLocked(key, message)
			s.notifyLocked()
			if w.application && s.ctx.Err() == nil && !s.closed {
				s.wg.Go(func() {
					timer := time.NewTimer(2 * time.Second)
					defer timer.Stop()
					select {
					case <-s.ctx.Done():
						return
					case <-timer.C:
					}
					s.restoreApplicationServices()
				})
			}
		}
	})
	return nil
}
func (s *PluginService) retireWorkerLocked(w *pluginWorker) {
	for id, r := range s.pending {
		if r.worker == w {
			s.retireLocked(id)
		}
	}
}
func (s *PluginService) stopLocked(key string) {
	if w := s.workers[key]; w != nil {
		delete(s.workers, key)
		s.retireWorkerLocked(w)
		w.cancel()
		s.logLocked(key, "Worker 已停止")
	}
}
func (s *PluginService) StopWorker(ctx context.Context, key, hash string) error {
	if _, err := s.caller(ctx); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.currentLocked(key, hash, false); err != nil {
		return err
	}
	if w := s.workers[key]; w != nil && w.application && !w.drained {
		return s.beginDrainLocked(w, "stop", nil)
	}
	s.stopLocked(key)
	s.notifyLocked()
	return nil
}
func pluginNode(ctx context.Context) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cmd := agentCommand(ctx, "node", "", "--version")
	b, err := cmd.Output()
	v, _, _ := strings.Cut(strings.TrimPrefix(strings.TrimSpace(string(b)), "v"), ".")
	major, e := strconv.Atoi(v)
	if err != nil || e != nil || major < 24 {
		return "", errors.New("运行原生 Worker 需要本机 Node.js 24 或更高版本，其他插件仍可使用")
	}
	return cmd.Path, nil
}
func (s *PluginService) StartWorker(ctx context.Context, ref PluginRef, token string) error {
	id, err := s.caller(ctx)
	if err != nil {
		return err
	}
	return s.startWorker(ctx, id, ref, token, mygo.CallerWindow(ctx))
}
func (s *PluginService) startWorker(ctx context.Context, id int, ref PluginRef, token string, window *mygo.Window) error {
	s.mu.Lock()
	scope, i, err := s.resolveLocked(id, ref)
	revision := s.revisions[ref.Key]
	if err == nil && token != "" {
		var r pluginPending
		r, err = s.takeLocked(id, token, "worker")
		if err == nil && (r.key != ref.Key || r.hash != ref.Hash) {
			err = errPluginChanged
		}
	}
	existing := s.workers[ref.Key]
	s.mu.Unlock()
	if err != nil {
		return err
	}
	if existing != nil && existing.manifest.Hash == ref.Hash && (existing.application || existing.scope == scope) {
		return existing.waitReady(ctx)
	}
	if i.Current.Manifest.Main == "" {
		return errors.New("该插件不包含 Worker")
	}
	node, err := pluginNode(ctx)
	if err != nil {
		return err
	}
	current, _, err := i.Current.Verify(s.versions)
	if err != nil {
		return err
	}
	wctx, cancel := context.WithCancel(s.ctx)
	w := &pluginWorker{ready: make(chan struct{}), application: current.Manifest.Service != nil, connections: map[string]pluginConnection{}, hostRequests: map[int]context.CancelFunc{}, owner: s, scope: scope, window: window, manifest: current.Manifest, ctx: wctx, cancel: cancel, outgoing: make(chan any, 64), waiting: map[int]chan workerPacket{}, calls: make(chan struct{}, 16), limiter: rate.NewLimiter(40, 180), logLimit: rate.NewLimiter(4, 16)}
	defer close(w.ready)
	cmd := agentCommand(wctx, node, current.Directory(s.versions), "--input-type=module", "--eval", pluginBootstrap)
	cmd.WaitDelay = 2 * time.Second
	s.mu.Lock()
	_, latest, e := s.resolveLocked(id, ref)
	if existing = s.workers[ref.Key]; e == nil && revision == s.revisions[ref.Key] && existing != nil && existing.manifest.Hash == ref.Hash && (existing.application || existing.scope == scope) {
		s.mu.Unlock()
		cancel()
		return existing.waitReady(ctx)
	}
	if e != nil || revision != s.revisions[ref.Key] || latest.Trusted != i.Trusted || s.workers[ref.Key] != nil || ctx.Err() != nil || window != nil && window.IsDestroyed() {
		s.mu.Unlock()
		cancel()
		return errPluginChanged
	}
	if !latest.Trusted {
		db := s.nextLocked()
		latest.Trusted = true
		db.Installed[ref.Key] = latest
		if err = s.commitLocked(db, ref.Key, "已完全信任此版本的原生 Worker "+current.Manifest.Version, false); err != nil {
			s.mu.Unlock()
			cancel()
			return err
		}
	}
	w.draining = latest.Transition != nil
	s.workers[ref.Key] = w
	if err = w.launch(cmd); err != nil {
		delete(s.workers, ref.Key)
		s.mu.Unlock()
		cancel()
		return err
	}
	s.mu.Unlock()
	granted := slices.DeleteFunc(slices.Clone(current.Manifest.Capabilities), func(c string) bool { return strings.HasSuffix(c, ":read") && !latest.granted(scope, c) })
	s.mu.Lock()
	serviceInfo := s.serviceInfo(current.Manifest)
	s.mu.Unlock()
	_, err = w.call(ctx, "activate", map[string]any{"entry": current.Manifest.Main, "capabilities": granted, "methods": availableMethods("worker", latest), "service": serviceInfo}, pluginActivationTimeout(current.Manifest))
	w.activationErr = err
	if err != nil {
		w.log("初始化失败 " + err.Error())
		cancel()
		return err
	}
	if w.application {
		var ready struct {
			Protocol int
			Ready    bool
		}
		raw, e := w.call(ctx, "service.handshake", map[string]any{"protocol": 1}, 10*time.Second)
		if e != nil || json.Unmarshal(raw, &ready) != nil || ready.Protocol != 1 || !ready.Ready {
			cancel()
			return errors.New("插件服务启动握手失败")
		}
	}
	w.log("Worker 已启动 " + current.Manifest.Version)
	s.mu.Lock()
	s.notifyLocked()
	s.mu.Unlock()
	s.deliverEvent(scope, "workspace.changed", nil)
	return nil
}

func (w *pluginWorker) waitReady(ctx context.Context) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-w.ctx.Done():
		return errWorkerStopped
	case <-w.ready:
		if w.activationErr != nil {
			return w.activationErr
		}
		return w.ctx.Err()
	}
}

// Installation succeeds independently of the local Node runtime. Start the
// exact installed release in its original window and retain failures in logs.
func (s *PluginService) startInstalledWorker(ctx context.Context, scope pluginScope, ref PluginRef, window *mygo.Window) {
	s.mu.Lock()
	_, item, err := s.resolveLocked(scope.window, ref)
	start := err == nil && defaultWorkerTrust(item.Current.Manifest) && item.Transition == nil && s.workers[ref.Key] == nil && !s.closed
	s.mu.Unlock()
	if !start {
		return
	}
	if err = s.startWorker(ctx, scope.window, ref, "", window); err != nil {
		s.mu.Lock()
		defer s.mu.Unlock()
		if _, _, currentErr := s.resolveLocked(scope.window, ref); currentErr == nil && !s.closed && s.workers[ref.Key] == nil {
			s.logLocked(ref.Key, "插件已安装，Worker 自动启动失败 "+err.Error())
			s.flushLogsLocked()
		}
	}
}

func (s *PluginService) restoreWindowWorkers(scope pluginScope, window *mygo.Window) {
	s.mu.Lock()
	var refs []PluginRef
	for key, item := range s.db.Installed {
		if item.Enabled && defaultWorkerTrust(item.Current.Manifest) && s.workers[key] == nil {
			refs = append(refs, PluginRef{key, item.Current.Manifest.Hash, scope.path, scope.identity, scope.epoch})
		}
	}
	s.mu.Unlock()
	for _, ref := range refs {
		s.startInstalledWorker(s.ctx, scope, ref, window)
	}
}

// Replacements restore application services without a window, and ordinary
// Workers in a valid local window. Never attach an ordinary Worker to scope 0.
func (s *PluginService) restoreInstalledWorkerLocked(key string, previous *pluginWorker) {
	item := s.db.Installed[key]
	if !item.Enabled || !defaultWorkerTrust(item.Current.Manifest) || s.closed {
		return
	}
	var scope pluginScope
	var window *mygo.Window
	if item.Current.Manifest.Service != nil {
		scope = s.scope(0)
	} else if previous != nil && (!previous.application || previous.window != nil) && previous.scope == s.scope(previous.scope.window) && (previous.window == nil || !previous.window.IsDestroyed()) {
		scope, window = previous.scope, previous.window
	} else {
		for id, candidate := range s.windows {
			if candidate != nil && !candidate.IsDestroyed() {
				scope, window = s.scope(id), candidate
				break
			}
		}
		if window == nil {
			return
		}
	}
	ref := PluginRef{key, item.Current.Manifest.Hash, scope.path, scope.identity, scope.epoch}
	s.wg.Go(func() { s.startInstalledWorker(s.ctx, scope, ref, window) })
}

// A Worker can intercept its own plugin's reviewed operations only. Project
// grants never authorize a stream of other plugins' prompts or terminal input.
// An alteration always requires a new review.
func (s *PluginService) before(ctx context.Context, r pluginPending, event string) error {
	s.mu.Lock()
	if err := s.recheckLocked(r); err != nil {
		s.mu.Unlock()
		return err
	}
	w := s.workers[r.key]
	i := s.db.Installed[r.key]
	s.mu.Unlock()
	if w == nil || w.manifest.Hash != r.hash || w.scope != r.scope || w.ctx.Err() != nil || !i.featureEnabled("hooks", event) || !i.granted(w.scope, "workspace:read") || strings.HasPrefix(event, "agent.") && !i.granted(w.scope, "chat:read") {
		return ctx.Err()
	}
	c, err := w.manifest.Find("hooks", event)
	if err != nil {
		return ctx.Err()
	}
	payload := map[string]any{"workspaceId": r.scope.identity}
	switch event {
	case "agent.launch.before":
		payload["agent"] = r.op.Agent
		payload["command"] = agentBinary(r.op.Agent)
		payload["env"] = map[string]string{}
	case "agent.prompt.before":
		payload["agent"] = r.op.Agent
		payload["prompt"] = r.op.Prompt
		payload["inputKind"] = "launch"
	case "editor.save.before":
		payload["path"] = r.op.Path
	case "terminal.send":
		payload["text"] = r.op.Command
		payload["enter"] = true
		payload["inputKind"] = "launch"
	}
	response, err := w.call(ctx, "hook.run", map[string]any{"event": event, "payload": payload}, 2*time.Second)
	var answer struct {
		Decision string
		Payload  map[string]any
		Result   struct{ Deny string }
	}
	if err == nil {
		err = json.Unmarshal(response, &answer)
	}
	if err != nil {
		w.log("Hook 失败 " + err.Error())
		if c.OnError == "deny" {
			return fmt.Errorf("%s 的 Hook 失败，已停止操作", w.manifest.Name)
		}
		return ctx.Err()
	}
	if answer.Result.Deny != "" {
		return fmt.Errorf("%s 阻止了本次操作 %s", w.manifest.Name, answer.Result.Deny)
	}
	if answer.Decision == "continue" {
		a, _ := json.Marshal(payload)
		b, _ := json.Marshal(answer.Payload)
		if !bytes.Equal(a, b) {
			return errors.New("插件尝试更改已审阅内容，请重新确认")
		}
	}
	return ctx.Err()
}

func pluginActivationTimeout(m plugins.Manifest) time.Duration {
	if m.Service != nil {
		return 2 * time.Minute
	}
	return 10 * time.Second
}
func (s *PluginService) signalApplicationExecutions() {
	s.mu.Lock()
	var workers []*pluginWorker
	for _, w := range s.workers {
		if w.application && w.ctx.Err() == nil {
			workers = append(workers, w)
		}
	}
	s.mu.Unlock()
	for _, w := range workers {
		w.mu.Lock()
		on := w.serviceEvents["execution.changed"]
		w.mu.Unlock()
		if on {
			_ = w.send(map[string]any{"id": 0, "method": "event.deliver", "params": map[string]any{"event": "execution.changed", "payload": nil}})
		}
	}
}
