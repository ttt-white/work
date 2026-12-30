package backend

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	maxRemoteTurns = 16
	maxTurnHistory = 2 << 20
	maxTurnEvents  = 8192
)

type RemoteTask struct {
	Failure        string       `json:"failure,omitempty"`
	PermissionMode string       `json:"permissionMode,omitempty"`
	Plan           bool         `json:"plan,omitempty"`
	ID             string       `json:"id"`
	Kind           string       `json:"kind"`
	Workspace      string       `json:"workspace"`
	Branch         string       `json:"branch"`
	Agent          string       `json:"agent"`
	Model          string       `json:"model"`
	Resume         *CodexResume `json:"resume,omitempty"`
	Prompt         string       `json:"prompt"`
	StartedAt      int64        `json:"startedAt"`
	Done           bool         `json:"done"`
}
type remoteTurn struct {
	owner             *remoteWorkspace
	desktopTab        chatOwner
	messageID         string
	previousMessageID string
	chatSequence      uint64
	conversation      string
	longPrompt        string
	prior             []SessionMessagePreview
	effort            string
	pending           *TurnApproval
	pendingSeq        uint64
	stopped           bool
	changes           []remoteTaskChange
	changeRevision    uint64
	changesTruncated  bool
	patchBytes        int
	mu                sync.Mutex
	task              RemoteTask
	cancel            context.CancelFunc
	updates           []TurnUpdate
	sizes             []int
	bytes             int
	seq               uint64
	changed           chan struct{}
	result            TurnResult
	failure           string
}
type remoteBatch struct {
	Prompt  string                  `json:"Prompt,omitempty"`
	History []SessionMessagePreview `json:"History,omitempty"`
	Next    uint64
	Gap     bool
	Data    string
	Updates []TurnUpdate
	Done    bool
	Result  TurnResult
	Failure string
}

var errRemoteTaskGone = errors.New("远程任务已结束或历史已过期")

func newChatTurn(owner *remoteWorkspace, id string, req TurnRequest) *remoteTurn {
	prompt := req.DisplayPrompt
	if prompt == "" {
		prompt = req.Prompt
	}
	task := RemoteTask{
		ID: id, Kind: "chat", Workspace: req.Path, Branch: req.Branch, Agent: req.Agent, Model: req.Model,
		Resume: req.Resume, StartedAt: time.Now().UnixMilli(), Prompt: strings.Clone(workerText(prompt, 8192)),
		PermissionMode: req.PermissionMode, Plan: req.Plan,
	}
	prior := req.DisplayHistory
	if len(prior) == 0 {
		prior = req.History
	}
	t := &remoteTurn{owner: owner, task: task, effort: req.Effort, prior: chatHistoryTail(prior), changed: make(chan struct{})}
	// The catalogue contains only a label. When opening a long question,
	// include its visible body once, never the expanded provider prompt.
	if len(req.DisplayPrompt) > 8192 {
		t.longPrompt = strings.Clone(workerText(req.DisplayPrompt, 192000))
	}
	return t
}

// Only the hosting app owns these contexts. Losing a socket, closing the
// client window or detaching a reader cannot interrupt an active turn.
func (w *remoteWorkspace) startTurn(app *AppService, id string, req TurnRequest, takeover bool, source ...*remoteTurn) error {
	return w.startBufferedTurn(id, req, takeover, func(ctx context.Context, send func(TurnUpdate) error) (TurnResult, error) {
		return StreamTurn(app, ctx, req, send)
	}, app, source...)
}

func (w *remoteWorkspace) startBufferedTurn(id string, req TurnRequest, takeover bool, run func(context.Context, func(TurnUpdate) error) (TurnResult, error), app *AppService, source ...*remoteTurn) error {
	if len(id) < 16 || len(id) > 96 || strings.ContainsAny(id, "/\r\n") {
		return errors.New("无效的任务标识")
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.ctx.Err() != nil {
		return w.ctx.Err()
	}
	if w.turns[id] != nil {
		return errors.New("该任务已提交")
	}
	var oldest *remoteTurn
	active := 0
	for _, turn := range w.turns {
		turn.mu.Lock()
		t := turn.task
		turn.mu.Unlock()
		if !t.Done {
			if takeover && req.Resume != nil && t.Resume != nil && t.Resume.ThreadID == req.Resume.ThreadID {
				return errChatChanged
			}
			active++
			continue
		}
		if oldest == nil || oldest.task.StartedAt > t.StartedAt {
			oldest = turn
		}
	}
	if active >= 4 || len(w.turns) >= maxRemoteTurns && oldest == nil {
		return errors.New("请先等待正在运行的任务结束")
	}
	// A phone is sending against a specific preview. Never queue it behind
	// another writer and silently run it later with different context.
	var release func()
	if takeover && req.Agent == "codex" && req.Resume != nil {
		release, _ = app.orchestration.tryAcquireThread(req.Resume.ThreadID)
		if release == nil {
			return errChatChanged
		}
	}
	if len(w.turns) >= maxRemoteTurns {
		delete(w.turns, oldest.task.ID)
	}
	ctx, cancel := context.WithCancel(context.WithValue(w.ctx, remoteOwnerKey{}, w))
	if release != nil {
		ctx = context.WithValue(ctx, reservedThreadKey{}, req.Resume.ThreadID)
	}
	t := newChatTurn(w, id, req)
	if len(source) != 0 && source[0] != nil {
		previous := source[0]
		t.desktopTab, t.conversation = previous.desktopTab, previous.conversation
		t.previousMessageID, t.messageID = previous.messageID, "mobile-reply-"+id
		if err := app.retainMobileContinuationLocked(t); err != nil {
			cancel()
			if release != nil {
				release()
			}
			return err
		}
	}
	t.cancel = cancel
	w.turns[id] = t
	w.signalTasksLocked()
	ctx = context.WithValue(ctx, remoteChangeKey{}, t)
	if t.desktopTab.tab != "" {
		ctx = context.WithValue(ctx, desktopChatKey{}, t)
	}
	go func() {
		defer cancel()
		result, err := run(ctx, t.append)
		if release != nil {
			release()
		}
		t.finish(result, err, ctx.Err() != nil)
	}()
	return nil
}

func (t *remoteTurn) finish(result TurnResult, err error, cancelled bool) {
	defer t.signalTasks()
	t.mu.Lock()
	defer t.mu.Unlock()
	t.task.Done = true
	t.pending = nil
	t.result = result
	if t.stopped && cancelled {
		t.result.Interrupted = true
	} else if err != nil {
		t.failure = err.Error()
		t.task.Failure = workerText(t.failure, 1024)
	}
	close(t.changed)
}

func (t *remoteTurn) append(update TurnUpdate) error {
	data, err := json.Marshal(update)
	if err != nil {
		return err
	}
	if update.Approval != nil || update.ApprovalResolved != "" || update.Resume != nil && t.desktopTab.tab != "" {
		defer t.signalTasks()
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if update.Approval != nil {
		t.pending = update.Approval
		t.pendingSeq = t.seq + 1
	}
	if update.Resume != nil {
		t.task.Resume = update.Resume
	}
	// A reconnect must never show a decision that has already been made.
	if update.ApprovalResolved != "" {
		if t.pending != nil && t.pending.ID == update.ApprovalResolved {
			t.pending = nil
		}
		for i := len(t.updates) - 1; i >= 0; i-- {
			if a := t.updates[i].Approval; a != nil && a.ID == update.ApprovalResolved {
				t.updates[i].Approval = nil
				break
			}
		}
	}
	t.seq++
	t.bytes += len(data)
	t.updates = append(t.updates, update)
	t.sizes = append(t.sizes, len(data))
	for t.bytes > maxTurnHistory || len(t.updates) > maxTurnEvents {
		t.bytes -= t.sizes[0]
		t.sizes = t.sizes[1:]
		t.updates[0] = TurnUpdate{}
		t.updates = t.updates[1:]
	}
	close(t.changed)
	t.changed = make(chan struct{})
	return nil
}
func (w *remoteWorkspace) stopTurn(id string) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if t := w.turns[id]; t != nil {
		t.mu.Lock()
		if !t.task.Done && !t.stopped {
			t.stopped = true
			t.cancel()
			w.signalTasksLocked()
		}
		t.mu.Unlock()
		return nil
	}
	return errRemoteTaskGone
}
func (w *remoteWorkspace) readTurn(ctx context.Context, id string, after uint64) (remoteBatch, error) {
	w.mu.Lock()
	t := w.turns[id]
	w.mu.Unlock()
	if t == nil {
		return remoteBatch{}, errRemoteTaskGone
	}
	return t.read(ctx, after)
}

func (t *remoteTurn) read(ctx context.Context, after uint64) (remoteBatch, error) {
	t.mu.Lock()
	if t.seq == after && !t.task.Done {
		changed := t.changed
		t.mu.Unlock()
		select {
		case <-ctx.Done():
			return remoteBatch{}, ctx.Err()
		case <-changed:
		case <-time.After(12 * time.Second):
		}
		t.mu.Lock()
	}
	defer t.mu.Unlock()
	first := t.seq - uint64(len(t.updates))
	if after > t.seq {
		return remoteBatch{}, errRemoteTaskGone
	}
	start := int(max(first, after) - first)
	// Replay only a missed, evicted approval. The extra event does not
	// advance the history cursor and still counts toward the batch limit.
	replay := t.pending != nil && !t.stopped && !t.task.Done && after < t.pendingSeq && t.pendingSeq <= first
	limit := 128
	if replay {
		limit--
	}
	end := min(len(t.updates), start+limit)
	next := first + uint64(end)
	updates := slices.Clone(t.updates[start:end])
	if replay {
		updates = append(updates, TurnUpdate{Approval: t.pending})
	}
	if t.stopped || t.task.Done {
		for i := range updates {
			updates[i].Approval = nil
		}
	}
	batch := remoteBatch{Next: next, Gap: after < first, Updates: updates, Done: t.task.Done && next == t.seq, Result: t.result, Failure: t.failure}
	if after == 0 {
		batch.Prompt = t.longPrompt
		batch.History = t.prior
	}
	return batch, nil
}
func (w *remoteWorkspace) canStartTerminal() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	var oldest *PTYSession
	if w.ctx.Err() != nil {
		return false
	}
	if len(w.terminals) < 32 {
		return true
	}
	for _, p := range w.terminals {
		select {
		case <-p.Done:
			if oldest == nil || oldest.StartedAt > p.StartedAt {
				oldest = p
			}
		default:
		}
	}
	if oldest == nil {
		return false
	}
	delete(w.terminals, oldest.ID)
	return true
}
func (w *remoteWorkspace) addTerminal(p *PTYSession) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.ctx.Err() != nil {
		p.closePTY()
		return
	}
	w.terminals[p.ID] = p
}

// Byte offsets let an existing xterm consume exactly the unseen suffix. A new
// window starts at zero and receives the retained tail, including final output.
func (w *remoteWorkspace) terminalOutput(ctx context.Context, id string, after uint64) (remoteBatch, error) {
	w.mu.Lock()
	p := w.terminals[id]
	w.mu.Unlock()
	if p == nil {
		return remoteBatch{}, errRemoteTaskGone
	}
	p.Mu.Lock()
	if p.outputOffset == after && !p.Closed {
		if p.outputReady == nil {
			p.outputReady = make(chan struct{})
		}
		ready := p.outputReady
		p.Mu.Unlock()
		select {
		case <-ctx.Done():
			return remoteBatch{}, ctx.Err()
		case <-p.Done:
		case <-ready:
		case <-time.After(12 * time.Second):
		}
		p.Mu.Lock()
	}
	defer p.Mu.Unlock()
	if after > p.outputOffset {
		return remoteBatch{}, errRemoteTaskGone
	}
	first := p.outputOffset - uint64(len(p.scrollback.data))
	start := max(first, after)
	end := min(p.outputOffset, start+(48<<10))
	chunk := p.scrollback.span(int(start-first), int(end-first))
	return remoteBatch{Next: end, Data: base64.StdEncoding.EncodeToString(chunk), Done: p.Closed && end == p.outputOffset, Gap: after < first}, nil
}
func (w *remoteWorkspace) tasks() []RemoteTask {
	w.mu.Lock()
	defer w.mu.Unlock()
	out := []RemoteTask{}
	for _, p := range w.terminals {
		done := false
		select {
		case <-p.Done:
			done = true
		default:
		}
		out = append(out, RemoteTask{ID: p.ID, Kind: "terminal", Done: done, Workspace: p.Workspace, Agent: p.Agent, StartedAt: p.StartedAt})
	}
	for _, t := range w.turns {
		t.mu.Lock()
		out = append(out, t.task)
		t.mu.Unlock()
	}
	slices.SortFunc(out, func(a, b RemoteTask) int { return int(a.StartedAt - b.StartedAt) })
	return out
}
func missingTerminalOutput() string {
	return base64.StdEncoding.EncodeToString([]byte("\r\n[早期输出已超出主机缓存，仅显示保留部分]\r\n"))
}
