//go:build js && wasm

// Browser-only remote client running inside the mobile page's dedicated worker.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"syscall/js"
	"time"

	"ttjl/work/internal/remote"
)

type storage struct{ initial []byte }

func (s *storage) Load() ([]byte, error) { return s.initial, nil }
func (s *storage) Save(data []byte) error {
	// A pairing is only successful after an encrypted IndexedDB commit. The JS
	// callback also checks for updates made concurrently by another tab.
	done := make(chan bool, 1)
	callback := js.FuncOf(func(_ js.Value, args []js.Value) any { done <- args[0].Bool(); return nil })
	defer callback.Release()
	js.Global().Call("saveWorkIdentity", string(data), callback)
	if !<-done {
		return errors.New("无法保存手机身份，请检查浏览器存储并关闭其他 Work 标签页后刷新")
	}
	return nil
}

type request struct {
	Action     string
	Host       string
	Generation uint64
	Revision   uint64
	Method     string
	Link       string
	Name       string
	Args       json.RawMessage
}

func dispatch(ctx context.Context, n *remote.Node, r request) (any, error) {
	origin := js.Global().Get("location").Get("origin").String()
	switch r.Action {
	case "status":
		return n.Status(), nil
	case "preview":
		return remote.InspectMobile(r.Link, origin)
	case "pair":
		if _, err := remote.InspectMobile(r.Link, origin); err != nil {
			return nil, err
		}
		return n.Pair(ctx, r.Name, r.Link)
	case "request":
		return n.IssueRequest()
	case "cancelRequest":
		return nil, n.CancelPairAt("request", r.Revision)
	case "forget":
		return nil, n.Forget(r.Host)
	case "reconnect":
		n.Reconnect(r.Host)
		return nil, nil
	case "call":
		if r.Generation == 0 {
			return nil, remote.ErrOffline
		}
		bulk := false
		switch r.Method {
		case "mobileSessionHistory", "mobileSessionDetail", "readTaskChanges", "gitHistory", "readCommitDiff", "readBranchDiff", "readEditorDocument", "saveEditorText", "readWorkspaceDiff", "searchWorkspaceContent":
			bulk = true
		case "stageSelectedChanges", "reviewGitChanges", "applyGitChanges":
			// Use the host's batch methods, including its index and disk version checks.
		case "generateCommitMessage":
			// The host reads the staged patch locally. Only the draft comes back.
		case "desktopChats", "readDesktopTurn", "controlDesktopTurn", "mobileRuns", "mobileAction", "watchTaskStates", "selectWorkspace":
		case "startTurn":
			// The mobile composer only supports restricted and per-operation approval.
			var args []json.RawMessage
			var req struct {
				PermissionMode string
				AllowEdits     bool
				Agent          string
			}
			if json.Unmarshal(r.Args, &args) != nil || len(args) != 2 || json.Unmarshal(args[1], &req) != nil || req.AllowEdits || (req.PermissionMode != "" && (req.PermissionMode != "ask" || (req.Agent != "codex" && req.Agent != "claude" && req.Agent != "antigravity"))) {
				return nil, errors.New("手机端不支持此权限")
			}
		case "workspace", "workspaceDetails", "addProject", "listWorkspaceDirectory", "stageChange", "commitChanges", "tasks", "catalog", "terminalStart", "terminalWrite", "terminalResize", "terminalClose", "terminalOutput", "readTurn", "stopTurn", "resolveTurnApproval":
		default:
			return nil, errors.New("手机端不支持此操作")
		}
		return n.CallAtGeneration(ctx, r.Host, r.Method, r.Args, bulk, r.Generation)
	}
	return nil, errors.New("未知的连接操作")
}

func main() {
	initial := js.Global().Get("workIdentity")
	store := &storage{}
	if initial.Type() == js.TypeString {
		store.initial = []byte(initial.String())
	}
	js.Global().Delete("workIdentity")
	node, err := remote.New(store, nil)
	store.initial = nil
	if err != nil {
		js.Global().Call("workReady", err.Error())
		return
	}
	defer node.Close()
	var mu sync.Mutex
	calls := map[int]context.CancelFunc{}
	invoke := js.FuncOf(func(_ js.Value, args []js.Value) any {
		id := args[0].Int()
		mu.Lock()
		if len(args) == 1 {
			cancel := calls[id]
			mu.Unlock()
			if cancel != nil {
				cancel()
			}
			return nil
		}
		var r request
		if json.Unmarshal([]byte(args[1].String()), &r) != nil || len(calls) >= 64 {
			mu.Unlock()
			js.Global().Call("workReply", id, "请求无效或过多，请稍后再试", "")
			return nil
		}
		timeout := 45 * time.Second
		if r.Action == "pair" {
			timeout = 10 * time.Minute
		}
		// The host gives its Git generator two minutes, excluding setup and Git checks.
		if r.Method == "saveEditorText" || r.Method == "readEditorDocument" || r.Method == "generateCommitMessage" {
			timeout = 3 * time.Minute
		}
		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		calls[id] = cancel
		mu.Unlock()
		go func() {
			defer cancel()
			result, err := dispatch(ctx, node, r)
			mu.Lock()
			delete(calls, id)
			mu.Unlock()
			var payload []byte
			if err == nil {
				payload, err = json.Marshal(result)
			}
			message := ""
			if err != nil {
				message = err.Error()
				if errors.Is(err, context.DeadlineExceeded) {
					message = "连接超时，请先核对主机状态和操作结果"
				}
			}
			// Preserve unknown write outcomes across the worker boundary. A host
			// rejection can also carry the same diagnostic over the RPC wire.
			unknown := errors.Is(err, remote.ErrUnknown) || errors.Is(err, context.DeadlineExceeded) || message == remote.ErrUnknown.Error()
			js.Global().Call("workReply", id, message, string(payload), unknown)
		}()
		return nil
	})
	defer invoke.Release()
	js.Global().Set("workInvoke", invoke)
	js.Global().Call("workReady", "")
	go node.WatchChanges(func() { js.Global().Call("workChanged") })
	select {}
}
