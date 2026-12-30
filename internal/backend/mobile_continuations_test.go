package backend

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

func continuationFixture(t *testing.T) (*AppService, *remoteRouter, *remoteTurn) {
	t.Helper()
	project := t.TempDir()
	app := &AppService{Projects: &ProjectStore{Current: project, Paths: []string{project}}, Models: &ModelCatalog{}}
	router := newRemoteRouter(app)
	root := newChatTurn(&app.desktopChats, "desktop-origin", TurnRequest{Path: project, Branch: "main", Agent: "unknown", Prompt: "original"})
	root.desktopTab, root.messageID, root.conversation = chatOwner{0, "original-tab"}, "desktop-answer", "conversation"
	root.chatSequence, app.desktopChats.chatSequence = 1, 1
	app.desktopChats.turns = map[string]*remoteTurn{root.task.ID: root}
	root.finish(TurnResult{}, nil, false)
	return app, router, root
}

func waitContinuation(t *testing.T, turn *remoteTurn) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	var seq uint64
	for {
		batch, err := turn.read(ctx, seq)
		if err != nil {
			t.Fatal(err)
		}
		if batch.Done {
			return
		}
		seq = batch.Next
	}
}

func TestMobileContinuationAdmissionAndIsolation(t *testing.T) {
	app, router, root := continuationFixture(t)
	phone := router.owner(t.Context(), "phone")
	other := router.owner(t.Context(), "other")
	req := remoteChatRequest{DesktopTurn: root.task.ID, TurnRequest: TurnRequest{Path: root.task.Workspace, Branch: "main", Agent: "unknown", DisplayPrompt: "phone question"}}
	if err := router.startChat(phone, "mobile-first-0001", req); err != nil {
		t.Fatal(err)
	}
	phone.mu.Lock()
	first := phone.turns["mobile-first-0001"]
	phone.mu.Unlock()
	waitContinuation(t, first)
	rows := app.MobileChatContinuations(t.Context(), nil)
	if len(rows) != 1 || rows[0].TabID != root.desktopTab.tab || rows[0].PreviousMessageID != root.messageID || rows[0].MessageID != first.messageID || rows[0].Prompt != "phone question" {
		t.Fatal(rows)
	}
	if len(app.MobileChatContinuations(t.Context(), []string{first.task.ID})) != 0 {
		t.Fatal("already received prompt was retransmitted")
	}
	wrongWindow := context.WithValue(t.Context(), executionCallerKey{}, executionCaller{window: 42})
	if len(app.MobileChatContinuations(wrongWindow, nil)) != 0 {
		t.Fatal("another desktop window received the continuation")
	}
	if _, err := app.mobileContinuation(wrongWindow, first.task.ID); !errors.Is(err, errRemoteTaskGone) {
		t.Fatal(err)
	}
	if len(other.tasks()) != 0 {
		t.Fatal("mobile tasks crossed devices")
	}
	if err := router.startChat(other, "mobile-stale-0001", req); !errors.Is(err, errChatChanged) {
		t.Fatal("stale desktop preview accepted", err)
	}
	for _, method := range []string{"mobileChatContinuations", "followMobileChatTurn", "controlMobileChatTurn"} {
		if _, err := router.Handle(t.Context(), "phone", method, []byte("[]")); !errors.Is(err, errRemoteUnsupported) {
			t.Fatal(method, err)
		}
	}
	stale, err := app.desktopChat(t.Context(), TurnRequest{TabID: root.desktopTab.tab, Path: root.task.Workspace, Branch: "main", Agent: "unknown", PreviousMessageID: root.messageID}, func(TurnUpdate) error { return nil })
	if err != nil || stale.Rejection == nil || stale.Rejection.Code != "conversation_changed" {
		t.Fatal(stale, err)
	}
	req.DesktopTurn, req.ParentTurn = "", first.task.ID
	if err := router.startChat(other, "mobile-wrong-0001", req); !errors.Is(err, errChatChanged) {
		t.Fatal("another device claimed parent", err)
	}
	if err := router.startChat(phone, "mobile-next-00001", req); err != nil {
		t.Fatal(err)
	}
	phone.mu.Lock()
	second := phone.turns["mobile-next-00001"]
	phone.mu.Unlock()
	waitContinuation(t, second)
	rows = app.MobileChatContinuations(t.Context(), nil)
	if len(rows) != 2 || rows[1].PreviousMessageID != first.messageID {
		t.Fatal(rows)
	}
	app.desktopChats.mu.Lock()
	matches := app.mobileContinuationMatchesLocked(root, TurnRequest{Path: root.task.Workspace, Branch: "main", Agent: "unknown", PreviousMessageID: second.messageID})
	app.desktopChats.mu.Unlock()
	if !matches {
		t.Fatal("desktop cannot continue the latest mobile answer")
	}
	// A local continuation keeps the conversation identity, so a following
	// phone can discover the new desktop turn under the same conversation.
	_, _ = app.desktopChat(t.Context(), TurnRequest{TabID: root.desktopTab.tab, Path: root.task.Workspace, Branch: "main", Agent: "unknown", PreviousMessageID: second.messageID, MessageID: "desktop-again"}, func(TurnUpdate) error { return nil })
	chats, err := app.listDesktopChats(phone, "phone", root.task.Workspace)
	if err != nil || len(chats.Chats) != 1 || chats.Chats[0].Conversation != root.conversation {
		t.Fatal(chats, err)
	}
	if err := router.startChat(phone, "mobile-stale-next", req); !errors.Is(err, errChatChanged) {
		t.Fatal("old mobile parent accepted after desktop advanced", err)
	}
}

func TestMobileContinuationConcurrentTakeover(t *testing.T) {
	app, router, root := continuationFixture(t)
	peers := []*remoteWorkspace{router.owner(t.Context(), "one"), router.owner(t.Context(), "two")}
	outcomes := make(chan error, 2)
	var ready sync.WaitGroup
	ready.Add(2)
	start := make(chan struct{})
	for i, peer := range peers {
		go func() {
			ready.Done()
			<-start
			outcomes <- router.startChat(peer, strings.Repeat(string(rune('a'+i)), 16), remoteChatRequest{DesktopTurn: root.task.ID, TurnRequest: TurnRequest{Path: root.task.Workspace, Branch: "main", Agent: "unknown"}})
		}()
	}
	ready.Wait()
	close(start)
	accepted, rejected := 0, 0
	for range peers {
		if err := <-outcomes; err == nil {
			accepted++
		} else if errors.Is(err, errChatChanged) {
			rejected++
		} else {
			t.Fatal(err)
		}
	}
	if accepted != 1 || rejected != 1 {
		t.Fatal(accepted, rejected)
	}
	app.desktopChats.mu.Lock()
	var turns []*remoteTurn
	for _, row := range app.desktopChats.continuations {
		turns = append(turns, row)
	}
	app.desktopChats.mu.Unlock()
	for _, row := range turns {
		waitContinuation(t, row)
	}
}

func TestMobileContinuationAllowsExplicitNewConversation(t *testing.T) {
	for _, previous := range []string{"", "different-archive-answer"} {
		t.Run(previous, func(t *testing.T) {
			app, router, root := continuationFixture(t)
			phone := router.owner(t.Context(), "phone")
			turn := newChatTurn(phone, "mobile-new-chat-01", TurnRequest{Path: root.task.Workspace, Branch: "main", Agent: "unknown"})
			turn.desktopTab, turn.conversation, turn.messageID = root.desktopTab, root.conversation, "mobile-answer"
			app.desktopChats.mu.Lock()
			if err := app.retainMobileContinuationLocked(turn); err != nil {
				t.Fatal(err)
			}
			app.desktopChats.mu.Unlock()
			turn.finish(TurnResult{}, nil, false)
			result, _ := app.desktopChat(t.Context(), TurnRequest{TabID: root.desktopTab.tab, Path: root.task.Workspace, Branch: "main", Agent: "unknown", MessageID: "new-conversation-answer", PreviousMessageID: previous}, func(TurnUpdate) error { return nil })
			if result.Rejection != nil {
				t.Fatal("new conversation blocked by old mobile turn", result.Rejection)
			}
			app.desktopChats.mu.Lock()
			stale := !app.latestMobileSourceLocked(turn)
			app.desktopChats.mu.Unlock()
			if !stale {
				t.Fatal("old phone source still targets reused desktop tab")
			}
		})
	}
}

func TestMobileContinuationRacesDesktopWriter(t *testing.T) {
	for range 10 {
		app, router, root := continuationFixture(t)
		phone := router.owner(t.Context(), "phone")
		start := make(chan struct{})
		outcomes := make(chan bool, 2)
		go func() {
			<-start
			result, _ := app.desktopChat(t.Context(), TurnRequest{Path: root.task.Workspace, Branch: "main", TabID: root.desktopTab.tab, Agent: "unknown", PreviousMessageID: root.messageID, MessageID: "desktop-new-answer"}, func(TurnUpdate) error { return nil })
			outcomes <- result.Rejection == nil
		}()
		go func() {
			<-start
			outcomes <- router.startChat(phone, "mobile-race-00001", remoteChatRequest{DesktopTurn: root.task.ID, TurnRequest: TurnRequest{Path: root.task.Workspace, Branch: "main", Agent: "unknown"}}) == nil
		}()
		close(start)
		first, second := <-outcomes, <-outcomes
		if first == second {
			t.Fatal("desktop and mobile must admit exactly one writer", first, second)
		}
		phone.mu.Lock()
		turn := phone.turns["mobile-race-00001"]
		phone.mu.Unlock()
		if turn != nil {
			waitContinuation(t, turn)
		}
	}
}

func TestMobileContinuationReplayAndLocalApproval(t *testing.T) {
	app, router, root := continuationFixture(t)
	phone := router.owner(t.Context(), "phone")
	req := TurnRequest{Path: root.task.Workspace, Branch: "main", Agent: "claude", PermissionMode: permissionAsk}
	turn := newChatTurn(phone, "mobile-replay-0001", req)
	turn.desktopTab, turn.conversation, turn.messageID = root.desktopTab, root.conversation, "mobile-answer"
	ctx, cancel := context.WithTimeout(phone.ctx, 3*time.Second)
	defer cancel()
	turn.cancel = cancel
	phone.turns[turn.task.ID] = turn
	app.desktopChats.mu.Lock()
	if err := app.retainMobileContinuationLocked(turn); err != nil {
		t.Fatal(err)
	}
	app.desktopChats.mu.Unlock()
	tracked, finish := TrackTurn(app, context.WithValue(ctx, desktopChatKey{}, turn), req, cancel)
	defer finish()
	tracked = context.WithValue(tracked, approvalSinkKey{}, approvalSink{app, turn.append})
	decision := make(chan bool, 1)
	go func() { decision <- requestTurnApproval(tracked, "command", "echo checked") }()
	batch, err := turn.read(ctx, 0)
	if err != nil || len(batch.Updates) != 1 || batch.Updates[0].Approval == nil {
		t.Fatal(batch, err)
	}
	approval := batch.Updates[0].Approval.ID
	if err := app.ControlMobileChatTurn(t.Context(), turn.task.ID, "allow", approval); err != nil {
		t.Fatal(err)
	}
	if !<-decision {
		t.Fatal("local desktop approval was lost")
	}
	if err := app.ControlMobileChatTurn(t.Context(), turn.task.ID, "allow", approval); err == nil {
		t.Fatal("approval reused")
	}
	if err := turn.append(TurnUpdate{Delta: "phone answer"}); err != nil {
		t.Fatal(err)
	}
	turn.finish(TurnResult{}, nil, false)
	var text strings.Builder
	if _, err := app.followMobileChatTurn(t.Context(), turn.task.ID, func(u TurnUpdate) error { text.WriteString(u.Delta); return nil }); err != nil {
		t.Fatal(err)
	}
	if text.String() != "phone answer" {
		t.Fatal(text.String())
	}
}
