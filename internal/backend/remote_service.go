package backend

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"ttjl/work/internal/remote"
)

var RemoteStatusChanged = mygo.NewEvent[bool]("remote-status-changed")

// RemoteService binds client calls to the native window, never to a host ID
// supplied by a JS call. Remote windows cannot change local sharing policy.
type RemoteService struct {
	app     *AppService
	mu      sync.Mutex
	node    *remote.Node
	closed  bool
	path    string
	windows map[int]string
	open    map[string]*mygo.Window // main thread only
}

func NewRemoteService(app *AppService) *RemoteService {
	r := &RemoteService{app: app, windows: map[int]string{}, open: map[string]*mygo.Window{}}
	r.path = remoteSettingsPath(app.Projects.File, mygo.IsDev())
	app.remote = r
	return r
}

// Keep local credentials separate from both development builds and the old
// keychain-backed v1 files. Upgrades leave those files untouched.
func remoteSettingsPath(projects string, dev bool) string {
	if projects == "" {
		return ""
	}
	file := "remote.v2.json"
	if dev {
		file = "remote.dev.v2.json"
	}
	return filepath.Join(filepath.Dir(projects), file)
}

func (r *RemoteService) restore() {
	if _, err := os.Stat(r.path); err == nil {
		_, _ = r.load()
	}
}
func (r *RemoteService) load() (*remote.Node, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return nil, remote.ErrOffline
	}
	if r.node == nil {
		node, err := remote.New(&remoteStore{path: r.path}, newRemoteRouter(r.app))
		if err != nil {
			return nil, err
		}
		r.node = node
		go node.WatchChanges(func() {
			if mygo.App.IsReady() {
				_ = RemoteStatusChanged.Broadcast(true)
			}
		})
	}
	return r.node, nil
}
func (r *RemoteService) shutdown() {
	r.mu.Lock()
	r.closed = true
	n := r.node
	r.mu.Unlock()
	if n != nil {
		n.Close()
	}
}
func (r *RemoteService) window(ctx context.Context) string {
	w := mygo.CallerWindow(ctx)
	if w == nil {
		return ""
	}
	id := w.ID()
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.windows[id]
}
func (r *RemoteService) local(ctx context.Context) (*remote.Node, error) {
	if r.window(ctx) != "" {
		return nil, errRemoteUnsupported
	}
	return r.load()
}
func (r *RemoteService) target(ctx context.Context) (*remote.Node, string, error) {
	id := r.window(ctx)
	if id == "" {
		return nil, "", errors.New("请从远程主机列表打开工作窗口")
	}
	n, err := r.load()
	return n, id, err
}

// A status-bar poll must not create an identity or write local credentials.
func (r *RemoteService) Pending(ctx context.Context) *remote.Approval {
	if r.window(ctx) != "" {
		return nil
	}
	r.mu.Lock()
	n := r.node
	r.mu.Unlock()
	if n == nil {
		return nil
	}
	return n.Status().Pending
}
func (r *RemoteService) Status(ctx context.Context) (remote.Status, error) {
	n, err := r.local(ctx)
	if err != nil {
		return remote.Status{}, err
	}
	status := n.Status()
	if !status.Settings.Enabled && !status.HasToken && len(status.Hosts) == 0 && len(status.Authorized) == 0 {
		legacy := "remote.v1"
		if filepath.Base(r.path) == "remote.dev.v2.json" {
			legacy = "remote.dev.v1"
		}
		if _, err := os.Stat(filepath.Join(filepath.Dir(r.path), legacy)); err == nil {
			status.Warning = "升级后需要重新配对设备，并重新设置共享或中继。旧版配置已保留。"
		}
	}
	return status, nil
}
func (r *RemoteService) Configure(ctx context.Context, s remote.Settings, token string) error {
	n, err := r.local(ctx)
	if err != nil {
		return err
	}
	return n.Configure(s, token)
}
func (r *RemoteService) Invite(ctx context.Context) (remote.PairingLink, error) {
	n, err := r.local(ctx)
	if err != nil {
		return remote.PairingLink{}, err
	}
	return n.IssueInvite()
}
func (r *RemoteService) Request(ctx context.Context) (remote.PairingLink, error) {
	n, err := r.local(ctx)
	if err != nil {
		return remote.PairingLink{}, err
	}
	return n.IssueRequest()
}
func (r *RemoteService) Inspect(link string) (remote.Approval, error) { return remote.Inspect(link) }
func (r *RemoteService) Grant(ctx context.Context, link string) (string, error) {
	n, err := r.local(ctx)
	if err != nil {
		return "", err
	}
	return n.Grant(link)
}
func (r *RemoteService) CancelPair(ctx context.Context, kind string, revision uint64) error {
	n, err := r.local(ctx)
	if err != nil {
		return err
	}
	return n.CancelPairAt(kind, revision)
}
func (r *RemoteService) Decide(ctx context.Context, id string, allow bool) error {
	n, err := r.local(ctx)
	if err != nil {
		return err
	}
	return n.Decide(id, allow)
}
func (r *RemoteService) Pair(ctx context.Context, name, link string) (string, error) {
	n, err := r.local(ctx)
	if err != nil {
		return "", err
	}
	return n.Pair(ctx, name, link)
}
func (r *RemoteService) Revoke(ctx context.Context, id string) error {
	n, err := r.local(ctx)
	if err != nil {
		return err
	}
	g := &r.app.mobile
	g.mu.Lock()
	delete(g.grants, id)
	delete(g.chatGrants, id)
	g.mu.Unlock()
	return n.Revoke(id)
}
func (r *RemoteService) Forget(ctx context.Context, id string) error {
	n, err := r.local(ctx)
	if err != nil {
		return err
	}
	return n.Forget(id)
}
func (r *RemoteService) Reconnect(ctx context.Context, id string) error {
	n, err := r.local(ctx)
	if err != nil {
		return err
	}
	n.Reconnect(id)
	return nil
}

func (r *RemoteService) Open(ctx context.Context, id string) error {
	n, err := r.local(ctx)
	if err != nil {
		return err
	}
	var target remote.Host
	for _, h := range n.Status().Hosts {
		if h.Device.ID == id {
			target = h
			break
		}
	}
	if target.Device.ID == "" {
		return remote.ErrOffline
	}
	if !target.Connected {
		n.Reconnect(id)
		attempt, cancel := context.WithTimeout(ctx, 12*time.Second)
		defer cancel()
		if n.Wait(attempt, id) != nil {
			return remote.ErrOffline
		}
	}
	mygo.RunOnMain(func() {
		if old := r.open[id]; old != nil && !old.IsDestroyed() {
			if old.IsMinimized() {
				old.Restore()
			}
			old.Show()
			old.Focus()
			return
		}
		if ctx.Err() != nil {
			err = ctx.Err()
			return
		}
		w := newAppWindow(mygo.WindowOptions{Title: appName + " · " + target.Device.Name, Width: 1280, Height: 800, Hidden: true, StateKey: "remote-" + id})
		if w.IsDestroyed() {
			err = errors.New("无法打开远程窗口")
			return
		}
		wid := w.ID()
		r.mu.Lock()
		r.windows[wid] = id
		r.mu.Unlock()
		r.open[id] = w
		r.app.editorClose.watch(w)
		w.OnClosed(func() {
			r.mu.Lock()
			delete(r.windows, wid)
			r.mu.Unlock()
			delete(r.open, id)
			CancelWindowDictation(r.app, wid)
		})
		q := url.Values{"remote": {id}, "hostOS": {target.Device.OS}, "hostName": {target.Device.Name}}
		if err = w.Page().LoadURL(BuildWindowURL(q.Encode())); err != nil {
			w.Destroy()
			return
		}
		w.Show()
	})
	return err
}
func (r *RemoteService) WindowHost(ctx context.Context) (remote.Host, error) {
	n, id, err := r.target(ctx)
	if err != nil {
		return remote.Host{}, err
	}
	for _, host := range n.Status().Hosts {
		if host.Device.ID == id {
			return host, nil
		}
	}
	return remote.Host{}, remote.ErrOffline
}
func (r *RemoteService) Call(ctx context.Context, method, args string) (string, error) {
	n, id, err := r.target(ctx)
	if err != nil {
		return "", err
	}
	bulk := len(args) > 64<<10
	switch method {
	case "readFile", "readEditorDocument", "readWorkspaceDragImage", "readTranscriptImage", "readConversationFile", "readSessionLog", "sessionDetail", "readCommitDiff", "readBranchDiff", "readRevisionDiff", "readWorkspaceDiff", "readCommitFileDiff", "readComparedFileDiff", "gitFileHistory", "compareGitCommits", "searchGitHistory", "gitGraphSync":
		bulk = true
	case "startTurn", "readTurn", "stopTurn", "terminalOutput", "directoryChanges":
		return "", errRemoteUnsupported
	}
	result, err := n.Call(ctx, id, method, json.RawMessage(args), bulk)
	return string(result), err
}
func callRemote[T any](ctx context.Context, n *remote.Node, host, method string, args ...any) (T, error) {
	var result T
	body, err := json.Marshal(args)
	if err != nil {
		return result, err
	}
	if len(args) == 0 {
		body = []byte("[]")
	}
	data, err := n.Call(ctx, host, method, body, len(body) > 64<<10)
	if err != nil {
		return result, err
	}
	err = json.Unmarshal(data, &result)
	return result, err
}
func (r *RemoteService) BrowseDirectory(ctx context.Context, path string, offset int) (RemoteDirectory, error) {
	n, id, err := r.target(ctx)
	if err != nil {
		return RemoteDirectory{}, err
	}
	return callRemote[RemoteDirectory](ctx, n, id, "browseDirectory", path, offset)
}

func (r *RemoteService) AddProject(ctx context.Context, path string) (Workspace, error) {
	n, id, err := r.target(ctx)
	if err != nil {
		return Workspace{}, err
	}
	return callRemote[Workspace](ctx, n, id, "addProject", path)
}
func (r *RemoteService) Tasks(ctx context.Context) ([]RemoteTask, error) {
	n, id, err := r.target(ctx)
	if err != nil {
		return nil, err
	}
	return callRemote[[]RemoteTask](ctx, n, id, "tasks")
}
func (r *RemoteService) StopTurn(ctx context.Context, task string) error {
	n, id, err := r.target(ctx)
	if err != nil {
		return err
	}
	_, err = callRemote[any](ctx, n, id, "stopTurn", task)
	return err
}
func (r *RemoteService) Chat(ctx context.Context, task string, req TurnRequest, out *mygo.Channel[TurnUpdate]) (TurnResult, error) {
	n, id, err := r.target(ctx)
	if err != nil {
		return TurnResult{}, err
	}
	_, err = callRemote[any](ctx, n, id, "startTurn", task, req)
	if err != nil && !errors.Is(err, remote.ErrUnknown) {
		return TurnResult{}, err
	}
	return followTask(ctx, n, id, task, out.Send, nil)
}
func (r *RemoteService) ResumeTurn(ctx context.Context, task string, out *mygo.Channel[TurnUpdate]) (TurnResult, error) {
	n, id, err := r.target(ctx)
	if err != nil {
		return TurnResult{}, err
	}
	return followTask(ctx, n, id, task, out.Send, nil)
}
func (r *RemoteService) TerminalAttach(ctx context.Context, task string, out *mygo.Channel[string]) error {
	n, id, err := r.target(ctx)
	if err != nil {
		return err
	}
	_, err = followTask(ctx, n, id, task, nil, out.Send)
	return err
}

// Only read subscriptions are retried. A write is never queued while offline.
func pollRemote[T any](ctx context.Context, n *remote.Node, id, method string, args ...any) (T, error) {
	var zero T
	for {
		if err := n.Wait(ctx, id); err != nil {
			return zero, err
		}
		result, err := callRemote[T](ctx, n, id, method, args...)
		if !errors.Is(err, remote.ErrOffline) && !errors.Is(err, remote.ErrUnknown) {
			return result, err
		}
		select {
		case <-ctx.Done():
			return zero, ctx.Err()
		case <-time.After(400 * time.Millisecond):
		}
	}
}
func followTask(ctx context.Context, n *remote.Node, id, task string, chat func(TurnUpdate) error, terminal func(string) error) (TurnResult, error) {
	method := "readTurn"
	if terminal != nil {
		method = "terminalOutput"
	}
	var seq uint64
	for {
		batch, err := pollRemote[remoteBatch](ctx, n, id, method, task, seq)
		if err != nil {
			return TurnResult{}, err
		}
		if terminal != nil {
			if batch.Gap {
				if err = terminal(missingTerminalOutput()); err != nil {
					return TurnResult{}, err
				}
			}
			if batch.Data != "" {
				if err = terminal(batch.Data); err != nil {
					return TurnResult{}, err
				}
			}
		} else {
			if batch.Gap {
				if err = chat(TurnUpdate{Delta: "\n[早期输出已超出主机缓存，仅显示保留部分]\n"}); err != nil {
					return TurnResult{}, err
				}
			}
			for _, u := range batch.Updates {
				if err = chat(u); err != nil {
					return TurnResult{}, err
				}
			}
		}
		if batch.Done {
			if batch.Failure != "" {
				// A delivered terminal failure has a receipt. A transport error
				// above must leave the subscription recoverable.
				if chat != nil {
					batch.Result.RemoteFailure = batch.Failure
					return batch.Result, nil
				}
				return batch.Result, errors.New(batch.Failure)
			}
			return batch.Result, nil
		}
		seq = batch.Next
	}
}
func (r *RemoteService) WatchWorkspaceDirectory(ctx context.Context, project, relative string, out *mygo.Channel[[]WorkspaceFileEvent]) error {
	n, id, err := r.target(ctx)
	if err != nil {
		return err
	}
	if err = out.Send([]WorkspaceFileEvent{}); err != nil {
		return err
	}
	for {
		batch, err := pollRemote[[]WorkspaceFileEvent](ctx, n, id, "directoryChanges", project, relative)
		if err != nil {
			return err
		}
		if err = out.Send(batch); err != nil {
			return err
		}
	}
}
