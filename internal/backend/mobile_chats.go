package backend

import (
	"context"
	"crypto/rand"
	"errors"
	"slices"
	"strings"
)

// Only AppService.Chat on the host publishes here. In particular, never mix
// other paired clients' tasks, terminals, plugins or background jobs into it.
type desktopChatKey struct{}

type desktopChatRow struct {
	RemoteTask
	Conversation string          `json:"conversation"`
	Effort       string          `json:"effort,omitempty"`
	State        remoteTaskState `json:"state"`
}

type desktopChatList struct {
	Revision uint64           `json:"revision"`
	Chats    []desktopChatRow `json:"chats,omitempty"`
	Grant    string           `json:"grant,omitempty"`
}

// Keep the same bounded text context as the desktop composer. No attachment
// data, tool arguments, scratch instructions or drafts are needed for replay.
func chatHistoryTail(messages []SessionMessagePreview) []SessionMessagePreview {
	var out []SessionMessagePreview
	remaining := 192000
	for i := len(messages) - 1; i >= 0 && len(out) < 24 && remaining > 0; i-- {
		m := messages[i]
		if (m.Role != "user" && m.Role != "assistant") || strings.TrimSpace(m.Text) == "" {
			continue
		}
		if len(m.Text) > remaining {
			m.Text = strings.ToValidUTF8(m.Text[len(m.Text)-remaining:], "")
		}
		m.Text = strings.Clone(m.Text)
		remaining -= len(m.Text)
		out = append(out, m)
	}
	slices.Reverse(out)
	return out
}

func (s *AppService) desktopChat(ctx context.Context, req TurnRequest, send func(TurnUpdate) error) (TurnResult, error) {
	window := workspaceWindowID(ctx)
	if window < 0 || req.TabID == "" || req.Path == "" {
		return s.workbenchTurn(ctx, req, send)
	}
	w := &s.desktopChats
	t := newChatTurn(w, "desktop-"+rand.Text(), req)
	t.desktopTab = chatOwner{window, req.TabID}
	t.messageID = req.MessageID
	t.conversation = t.task.ID
	// Let a late reader receive the prior messages immediately, even while the
	// provider is starting and has not produced its first token.
	_ = t.append(TurnUpdate{})
	w.mu.Lock()
	// Admission is shared with phone takeovers. A stale renderer cannot send
	// with the history from before an accepted mobile continuation.
	for _, previous := range w.continuations {
		if previous.desktopTab != t.desktopTab || !s.latestMobileSourceLocked(previous) {
			continue
		}
		previous.mu.Lock()
		busy := !previous.task.Done
		resume := previous.task.Resume
		previous.mu.Unlock()
		stale := req.PreviousMessageID != previous.messageID
		if stale {
			// Loading a different archive or clearing the tab deliberately
			// starts a new conversation. Only reject an old writer of this one.
			known := false
			for _, row := range w.turns {
				known = known || row.desktopTab == t.desktopTab && row.conversation == previous.conversation && row.messageID == req.PreviousMessageID
			}
			for _, row := range w.continuations {
				known = known || row.desktopTab == t.desktopTab && row.conversation == previous.conversation && row.messageID == req.PreviousMessageID
			}
			sameThread := resume != nil && req.Resume != nil && resume.ThreadID == req.Resume.ThreadID
			if !known && !sameThread {
				continue
			}
		}
		if busy || stale {
			w.mu.Unlock()
			return TurnResult{Rejection: &TurnRejection{Code: "conversation_changed", Message: "手机已继续这条对话，请等待同步后再发送"}}, nil
		}
	}
	w.chatSequence++
	t.chatSequence = w.chatSequence
	if w.turns == nil {
		w.turns = map[string]*remoteTurn{}
	}
	var oldest *remoteTurn
	for key, prev := range w.turns {
		prev.mu.Lock()
		if prev.task.Done {
			// Replacing a tab with a different Vault record must never move
			// a phone draft or an approval to the new conversation.
			if prev.desktopTab == t.desktopTab && (sameDesktopChat(prev, req) || s.mobileContinuationMatchesLocked(prev, req)) {
				t.conversation = prev.conversation
				delete(w.turns, key)
			} else if oldest == nil || oldest.task.StartedAt > prev.task.StartedAt {
				oldest = prev
			}
		}
		prev.mu.Unlock()
	}
	if len(w.turns) >= maxRemoteTurns && oldest != nil {
		delete(w.turns, oldest.task.ID)
	}
	if len(w.turns) >= maxRemoteTurns {
		// Sharing must never prevent the original desktop from starting a turn.
		w.mu.Unlock()
		return s.workbenchTurn(ctx, req, send)
	}
	w.turns[t.task.ID] = t
	w.signalTasksLocked()
	w.mu.Unlock()
	ctx = context.WithValue(ctx, desktopChatKey{}, t)
	result, err := s.workbenchTurn(ctx, req, func(update TurnUpdate) error {
		// Mobile readers cannot interrupt the desktop stream. Only publish
		// visible answers, native thread identity and one-shot approval events.
		if update.Commands == nil && !strings.HasPrefix(update.Delta, ReasoningChunkPrefix) && !strings.HasPrefix(update.Delta, ToolChunkPrefix) {
			_ = t.append(update)
		}
		return send(update)
	})
	t.finish(result, err, ctx.Err() != nil)
	return result, err
}

func sameDesktopChat(previous *remoteTurn, next TurnRequest) bool {
	if previous.task.Workspace != next.Path || previous.task.Branch != next.Branch || previous.task.Agent != next.Agent {
		return false
	}
	if previous.task.Resume != nil || next.Resume != nil {
		return previous.task.Resume != nil && next.Resume != nil && *previous.task.Resume == *next.Resume
	}
	return previous.messageID != "" && previous.messageID == next.PreviousMessageID
}

func (s *AppService) listDesktopChats(w *remoteWorkspace, peer, path string) (desktopChatList, error) {
	if !s.mobileProject(w, path) {
		return desktopChatList{}, errWorkspaceChanged
	}
	s.mobile.mu.Lock()
	result := desktopChatList{Grant: s.mobile.chatGrants[peer]}
	store := &s.desktopChats
	store.mu.Lock()
	// Read the grant and its revision atomically with MobileControl.
	s.mobile.mu.Unlock()
	defer store.mu.Unlock()
	result.Revision = store.taskRevision
	for _, t := range store.turns {
		t.mu.Lock()
		if t.task.Workspace == path {
			state := t.stateLocked()
			if result.Grant == "" {
				state.ApprovalID = ""
			}
			result.Chats = append(result.Chats, desktopChatRow{RemoteTask: t.task, Conversation: t.conversation, Effort: t.effort, State: state})
		}
		t.mu.Unlock()
	}
	return result, nil
}

func (s *AppService) desktopTurn(w *remoteWorkspace, path, id string) (*remoteTurn, error) {
	if !s.mobileProject(w, path) {
		return nil, errWorkspaceChanged
	}
	s.desktopChats.mu.Lock()
	t := s.desktopChats.turns[id]
	s.desktopChats.mu.Unlock()
	if t == nil || t.task.Workspace != path {
		return nil, errRemoteTaskGone
	}
	return t, nil
}

func (s *AppService) readDesktopTurn(ctx context.Context, w *remoteWorkspace, peer, path, id string, after uint64) (remoteBatch, error) {
	t, err := s.desktopTurn(w, path, id)
	if err != nil {
		return remoteBatch{}, err
	}
	batch, err := t.read(ctx, after)
	if err != nil || !s.mobileProject(w, path) {
		return remoteBatch{}, errRemoteTaskGone
	}
	s.mobile.mu.Lock()
	control := s.mobile.chatGrants[peer] != ""
	s.mobile.mu.Unlock()
	if !control {
		for i := range batch.Updates {
			batch.Updates[i].Approval = nil
			batch.Updates[i].ApprovalResolved = ""
		}
	}
	return batch, nil
}

// Never route these decisions through a synthetic desktop window ID. The
// live process must be precisely the one associated with the selected turn.
func (s *AppService) controlDesktopTurn(w *remoteWorkspace, peer, path, id, grant, action, approval string) error {
	s.mobile.mu.Lock()
	defer s.mobile.mu.Unlock()
	if grant == "" || s.mobile.chatGrants[peer] != grant {
		return errors.New("电脑未授权此设备控制对话，请在已授权设备中开启对话控制")
	}
	t, err := s.desktopTurn(w, path, id)
	if err != nil {
		return err
	}
	s.activity.mu.Lock()
	defer s.activity.mu.Unlock()
	for _, turn := range s.activity.turns {
		if turn.desktopChat != t || turn.workspace != path || turn.Interrupted.Load() {
			continue
		}
		switch action {
		case "stop":
			turn.Interrupted.Store(true)
			turn.cancel()
			return nil
		case "allow", "deny":
			if approval != "" && turn.resolveApprovalLocked(approval, action == "allow") {
				return nil
			}
		}
	}
	return errors.New("本轮对话或审批已结束，请核对电脑上的最新状态")
}
