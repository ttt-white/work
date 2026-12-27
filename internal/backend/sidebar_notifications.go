package backend

import (
	"context"
	"fmt"
	"path/filepath"
	"slices"
	"strings"

	"github.com/egoist/mygo"
)

var WorkspaceNotificationClicked = mygo.NewEvent[string]("workspace-notification-clicked")

// The notification contains no prompt, reply, draft or tool output. Only the
// window that owns the tab receives the activation event.
func (s *AppService) NotifyWorkspaceTurn(ctx context.Context, path, tabID string, failed bool) error {
	window := mygo.CallerWindow(ctx)
	if window == nil || window.IsDestroyed() || len(tabID) == 0 || len(tabID) > 128 || strings.ContainsAny(tabID, "\x00\r\n") {
		return nil
	}
	p := s.Projects
	p.Mu.Lock()
	known := path != "" && slices.Contains(p.Paths, path)
	p.Mu.Unlock()
	if !known || window.IsFocused() || !mygo.NotificationsSupported() {
		return nil
	}
	body := "智能体已完成任务"
	if failed {
		body = "智能体任务失败"
	}
	note := mygo.NewNotification(mygo.NotificationOptions{
		ID: fmt.Sprintf("chat-%d-%s", window.ID(), tabID), Title: filepath.Base(path), Body: body,
	})
	note.OnClick(func() {
		if window.IsDestroyed() {
			return
		}
		window.Show()
		window.Focus()
		_ = WorkspaceNotificationClicked.Emit(window, tabID)
	})
	return note.ShowContext(ctx)
}
