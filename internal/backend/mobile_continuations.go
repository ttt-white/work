package backend

import (
	"context"
	"errors"
	"slices"

	"github.com/egoist/mygo"
)

// These bindings are local-only and are deliberately absent from the remote
// method whitelist. A paired device still sees only its own task catalogue.
type MobileChatContinuation struct {
	RemoteTask
	TabID             string `json:"tabId"`
	PreviousMessageID string `json:"previousMessageId"`
	MessageID         string `json:"messageId"`
	Effort            string `json:"effort"`
}

// Caller holds desktopChats.mu. Sequence numbers order admissions even when
// several turns start within one millisecond or an old row has been evicted.
func (s *AppService) latestMobileSourceLocked(source *remoteTurn) bool {
	store := &s.desktopChats
	found := false
	for _, t := range store.turns {
		if t.desktopTab == source.desktopTab {
			if t.chatSequence > source.chatSequence {
				return false
			}
			found = found || t.conversation == source.conversation
		}
	}
	for _, t := range store.continuations {
		if t.desktopTab == source.desktopTab && t.chatSequence > source.chatSequence {
			return false
		}
	}
	return found
}

func (s *AppService) mobileContinuationMatchesLocked(previous *remoteTurn, req TurnRequest) bool {
	for _, t := range s.desktopChats.continuations {
		if t.conversation == previous.conversation && t.desktopTab == previous.desktopTab && t.messageID == req.PreviousMessageID && s.latestMobileSourceLocked(t) {
			t.mu.Lock()
			matches := sameDesktopChat(t, req)
			t.mu.Unlock()
			return matches
		}
	}
	return false
}

func (s *AppService) retainMobileContinuationLocked(t *remoteTurn) error {
	store := &s.desktopChats
	if store.continuations == nil {
		store.continuations = map[string]*remoteTurn{}
	}
	if len(store.continuations) >= maxRemoteTurns {
		var oldest *remoteTurn
		for _, row := range store.continuations {
			row.mu.Lock()
			done := row.task.Done
			row.mu.Unlock()
			if done && (oldest == nil || row.chatSequence < oldest.chatSequence) {
				oldest = row
			}
		}
		if oldest == nil {
			return errors.New("请先等待正在同步的手机对话结束")
		}
		delete(store.continuations, oldest.task.ID)
	}
	store.chatSequence++
	t.chatSequence = store.chatSequence
	store.continuations[t.task.ID] = t
	return nil
}

func (s *AppService) MobileChatContinuations(ctx context.Context, seen []string) []MobileChatContinuation {
	store := &s.desktopChats
	store.mu.Lock()
	defer store.mu.Unlock()
	var rows []MobileChatContinuation
	window := workspaceWindowID(ctx)
	if window < 0 {
		return rows
	}
	for _, t := range store.continuations {
		if t.desktopTab.window != window || slices.Contains(seen, t.task.ID) {
			continue
		}
		t.mu.Lock()
		task := t.task
		if t.longPrompt != "" {
			task.Prompt = t.longPrompt
		}
		rows = append(rows, MobileChatContinuation{task, t.desktopTab.tab, t.previousMessageID, t.messageID, t.effort})
		t.mu.Unlock()
	}
	slices.SortFunc(rows, func(a, b MobileChatContinuation) int {
		left, right := store.continuations[a.ID].chatSequence, store.continuations[b.ID].chatSequence
		if left < right {
			return -1
		}
		if left > right {
			return 1
		}
		return 0
	})
	return rows
}

func (s *AppService) mobileContinuation(ctx context.Context, id string) (*remoteTurn, error) {
	store := &s.desktopChats
	store.mu.Lock()
	t := store.continuations[id]
	store.mu.Unlock()
	window := workspaceWindowID(ctx)
	if t == nil || window < 0 || t.desktopTab.window != window {
		return nil, errRemoteTaskGone
	}
	return t, nil
}

func (s *AppService) followMobileChatTurn(ctx context.Context, id string, send func(TurnUpdate) error) (TurnResult, error) {
	t, err := s.mobileContinuation(ctx, id)
	if err != nil {
		return TurnResult{}, err
	}
	var seq uint64
	for {
		batch, err := t.read(ctx, seq)
		if err != nil {
			return TurnResult{}, err
		}
		if batch.Gap {
			if err := send(TurnUpdate{Delta: "\n\n[手机对话的部分输出已过期，请在原会话日志核对完整内容]\n\n"}); err != nil {
				return TurnResult{}, err
			}
		}
		for _, update := range batch.Updates {
			if err := send(update); err != nil {
				return TurnResult{}, err
			}
		}
		seq = batch.Next
		if batch.Done {
			if batch.Failure != "" {
				return batch.Result, errors.New(batch.Failure)
			}
			return batch.Result, nil
		}
	}
}

func (s *AppService) FollowMobileChatTurn(ctx context.Context, id string, out *mygo.Channel[TurnUpdate]) (TurnResult, error) {
	return s.followMobileChatTurn(ctx, id, out.Send)
}

func (s *AppService) ControlMobileChatTurn(ctx context.Context, id, action, approval string) error {
	t, err := s.mobileContinuation(ctx, id)
	if err != nil {
		return err
	}
	switch action {
	case "stop":
		return t.owner.stopTurn(id)
	case "allow", "deny":
		s.activity.mu.Lock()
		defer s.activity.mu.Unlock()
		for _, running := range s.activity.turns {
			if running.desktopChat == t && running.resolveApprovalLocked(approval, action == "allow") {
				return nil
			}
		}
		return errors.New("本轮对话或审批已结束，请核对最新状态")
	}
	return errors.New("不支持的对话操作")
}
