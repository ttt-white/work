package backend

import (
	"context"
	"crypto/rand"
	"errors"
	"time"

	"github.com/egoist/mygo"
)

// Only the initiating WebView sees the request. No renderer-supplied path or
// flag can invoke the destructive fallback without a real Trash failure.
type WorkspaceConfirmation struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Path    string `json:"path"`
	Project string `json:"project"`
}
type pendingConfirmation struct {
	request WorkspaceConfirmation
	answer  chan bool
}

var WorkspaceConfirmationRequested = mygo.NewEvent[WorkspaceConfirmation]("workspace-confirmation-requested")
var WorkspaceConfirmationClosed = mygo.NewEvent[string]("workspace-confirmation-closed")

func (s *AppService) confirmWorkspace(ctx context.Context, project, kind, path string) (bool, error) {
	w := mygo.CallerWindow(ctx)
	if w == nil {
		return false, errors.New("请在项目窗口中确认文件操作")
	}
	a := &s.explorer
	id := w.ID()
	request := WorkspaceConfirmation{ID: rand.Text(), Kind: kind, Path: path, Project: project}
	answer := make(chan bool, 1)
	a.mu.Lock()
	if a.pending == nil {
		a.pending = make(map[int]pendingConfirmation)
	}
	if _, exists := a.pending[id]; exists {
		a.mu.Unlock()
		return false, errors.New("请先完成当前文件操作的确认")
	}
	a.pending[id] = pendingConfirmation{request, answer}
	a.mu.Unlock()
	defer func() {
		a.mu.Lock()
		if a.pending[id].request.ID == request.ID {
			delete(a.pending, id)
		}
		a.mu.Unlock()
		_ = WorkspaceConfirmationClosed.Emit(w, request.ID)
	}()
	if err := WorkspaceConfirmationRequested.Emit(w, request); err != nil {
		return false, err
	}
	select {
	case accepted := <-answer:
		return accepted, ctx.Err()
	case <-ctx.Done():
		return false, ctx.Err()
	case <-time.After(5 * time.Minute):
		return false, errors.New("确认已过期，请重新发起文件操作")
	}
}
func (s *AppService) ResolveWorkspaceConfirmation(ctx context.Context, requestID string, allowed bool) error {
	id := workspaceWindowID(ctx)
	a := &s.explorer
	a.mu.Lock()
	defer a.mu.Unlock()
	request, ok := a.pending[id]
	if !ok || request.request.ID != requestID {
		return errors.New("文件操作已失效，请重试")
	}
	delete(a.pending, id)
	request.answer <- allowed
	return nil
}
