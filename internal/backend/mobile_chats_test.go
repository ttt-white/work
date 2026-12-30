package backend

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func writeChatLog(t *testing.T, path string, rows ...Frame) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	file, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	enc := json.NewEncoder(file)
	for _, row := range rows {
		if err := enc.Encode(row); err != nil {
			t.Fatal(err)
		}
	}
}

func mobileCall[T any](t *testing.T, r *remoteRouter, peer, method string, args ...any) T {
	t.Helper()
	var out T
	body, err := json.Marshal(args)
	if err != nil {
		t.Fatal(err)
	}
	v, err := r.Handle(t.Context(), peer, method, body)
	if err != nil {
		t.Fatal(method, err)
	}
	if v != nil {
		if err = json.Unmarshal(v.(json.RawMessage), &out); err != nil {
			t.Fatal(method, err)
		}
	}
	return out
}

func TestMobileSessionHistoryScopesAndSnapshots(t *testing.T) {
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("USERPROFILE", root)
	t.Setenv("CODEX_HOME", filepath.Join(root, ".codex"))
	project := filepath.Join(root, "project")
	app := &AppService{Projects: &ProjectStore{Paths: []string{project}, Current: project}}
	r := newRemoteRouter(app)
	w := r.owner(t.Context(), "phone")
	const thread = "01945678-1234-7000-9000-123456789012"
	path := filepath.Join(root, ".codex", "sessions", "record.jsonl")
	writeChatLog(t, path,
		Frame{"type": "session_meta", "payload": Frame{"id": thread, "cwd": project}},
		Frame{"type": "turn_context", "payload": Frame{"model": "fixture", "effort": "high"}},
		Frame{"type": "event_msg", "payload": Frame{"type": "user_message", "message": "项目里的问题"}},
		Frame{"type": "response_item", "payload": Frame{"type": "message", "role": "user", "content": []Frame{{"type": "input_text", "text": "项目里的问题"}}}},
		Frame{"type": "response_item", "payload": Frame{"type": "function_call_output", "output": "private tool output"}},
		Frame{"type": "event_msg", "payload": Frame{"type": "agent_reasoning", "text": "private reasoning"}},
		Frame{"type": "event_msg", "payload": Frame{"type": "agent_message", "message": "已回答"}},
	)
	writeChatLog(t, filepath.Join(root, ".claude", "projects", "other.jsonl"), Frame{"type": "user", "cwd": filepath.Join(root, "other", "project"), "message": Frame{"content": "同名目录不能串项目"}})
	writeChatLog(t, filepath.Join(root, ".pi", "agent", "sessions", "pi.jsonl"), Frame{"type": "session", "id": "example", "cwd": project}, Frame{"type": "message", "message": Frame{"role": "user", "content": "Pi 的问题"}})
	list := mobileCall[mobileSessionList](t, r, "phone", "mobileSessionHistory", project, 250)
	if len(list.Records) != 2 || list.More {
		t.Fatal(list)
	}
	var ref mobileSessionRef
	for _, row := range list.Records {
		if row.Agent == "codex" {
			ref = row.mobileSessionRef
		} else if row.ID != "pi:example" {
			t.Fatal(row)
		}
	}
	if ref.FilePath != path || ref.ID != "codex:"+thread {
		t.Fatal(list)
	}
	detail := mobileCall[mobileTranscript](t, r, "phone", "mobileSessionDetail", project, ref)
	if !slices.Equal(detail.Messages, []SessionMessagePreview{{"user", "项目里的问题"}, {"assistant", "已回答"}}) || detail.Resume == nil || detail.Resume.ThreadID != thread || detail.Model != "fixture" || detail.Effort != "high" {
		t.Fatal(detail)
	}
	fake := ref
	fake.ID = "codex:wrong"
	if _, err := r.mobileSessionDetail(t.Context(), w, project, fake); err == nil {
		t.Fatal("wrong thread opened")
	}
	if _, err := r.mobileSessionDetail(t.Context(), w, root, ref); err == nil {
		t.Fatal("wrong project opened")
	}
	other := r.owner(t.Context(), "other")
	other.turns["private"] = newChatTurn(other, "private", TurnRequest{Path: project, Agent: "codex", Resume: detail.Resume})
	if _, err := r.mobileSessionDetail(t.Context(), w, project, ref); err == nil {
		t.Fatal("other device's turn opened")
	}
	if rows, err := r.mobileSessionHistory(t.Context(), w, project, 250); err != nil || len(rows.Records) != 1 || rows.Records[0].Agent != "pi" {
		t.Fatal(rows, err)
	}
	delete(other.turns, "private")
	request := remoteChatRequest{Session: &ref, SessionVersion: detail.Version, TurnRequest: TurnRequest{Agent: "codex", Path: project, Resume: detail.Resume}}
	release, err := app.orchestration.acquireThread(t.Context(), thread)
	if err != nil {
		t.Fatal(err)
	}
	if err := r.startChat(w, "busy-thread-00001", request); !errors.Is(err, errChatChanged) || len(w.turns) != 0 {
		t.Fatal("a takeover queued behind an active writer", err)
	}
	release()
	first := newChatTurn(&app.desktopChats, "first", TurnRequest{Path: project, Agent: "codex"})
	app.desktopChats.turns = map[string]*remoteTurn{"first": first}
	if err := first.append(TurnUpdate{Resume: detail.Resume}); err != nil {
		t.Fatal(err)
	}
	if err := r.startChat(w, "busy-thread-00002", request); !errors.Is(err, errChatChanged) || len(w.turns) != 0 {
		t.Fatal("a takeover raced a newly created thread", err)
	}
	first.finish(TurnResult{}, nil, false)
	// Even a log replaced within the same millisecond must invalidate the
	// version that accompanied the visible transcript.
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.WriteString("{}\n")
	if closeErr := f.Close(); err != nil || closeErr != nil {
		t.Fatal(err, closeErr)
	}
	if err := os.Chtimes(path, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	if err := r.startChat(w, "stale-thread-0001", request); !errors.Is(err, errChatChanged) || len(w.turns) != 0 {
		t.Fatal("a modified log with the original timestamp was accepted", err)
	}
	later := time.UnixMilli(ref.UpdatedAt + 1000)
	if err := os.Chtimes(path, later, later); err != nil {
		t.Fatal(err)
	}
	if _, err := r.mobileSessionDetail(t.Context(), w, project, ref); !errors.Is(err, errChatChanged) {
		t.Fatal(err)
	}
	if err := r.startChat(w, "test-turn-00000001", remoteChatRequest{Session: &ref, TurnRequest: TurnRequest{Path: project}}); !errors.Is(err, errChatChanged) || len(w.turns) != 0 {
		t.Fatal(err)
	}
}

func TestMobileDesktopChatPairedControl(t *testing.T) {
	s := &AppService{Projects: &ProjectStore{Current: "project", Paths: []string{"project"}}}
	r := newRemoteRouter(s)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	w := r.owner(ctx, "phone")
	other := r.owner(ctx, "other")
	s.mobile.grants = map[string]string{"other": "orchestration-grant"}
	s.mobile.chatGrants = map[string]string{"phone": "chat-grant"}
	req := TurnRequest{Path: "project", TabID: "desktop-tab", Agent: "claude", Prompt: "hidden attachment", DisplayPrompt: "电脑问题", DisplayHistory: []SessionMessagePreview{{"user", "前文"}, {"tool", "hidden result"}}}
	task := newChatTurn(&s.desktopChats, "desktop-task-id", req)
	task.desktopTab = chatOwner{window: 0, tab: req.TabID}
	s.desktopChats.turns = map[string]*remoteTurn{task.task.ID: task}
	tracked, finish := TrackTurn(s, context.WithValue(ctx, desktopChatKey{}, task), req, cancel)
	defer finish()
	tracked = context.WithValue(tracked, approvalSinkKey{}, approvalSink{s, task.append})
	if err := task.append(TurnUpdate{Delta: "正文"}); err != nil {
		t.Fatal(err)
	}
	snapshot, err := w.watchTaskStates(ctx, 0)
	if err != nil || snapshot.Desktop["project"].Running != 1 || len(snapshot.States) != 0 {
		t.Fatal(snapshot, err)
	}
	before := mobileCall[desktopChatList](t, r, "phone", "desktopChats", "project")
	if len(before.Chats) != 1 || before.Chats[0].Prompt != "电脑问题" || before.Grant != "chat-grant" {
		t.Fatal(before)
	}
	if len(w.tasks()) != 0 || !errors.Is(w.stopTurn(task.task.ID), errRemoteTaskGone) {
		t.Fatal("desktop task changed device ownership")
	}
	decision := make(chan bool, 1)
	go func() { decision <- requestTurnApproval(tracked, "操作", "private detail") }()
	nextState, err := w.watchTaskStates(ctx, snapshot.Revision)
	if err != nil || nextState.Desktop["project"].Pending != 1 || nextState.DesktopRevision <= before.Revision {
		t.Fatal(nextState, err)
	}
	state, err := s.listDesktopChats(w, "phone", "project")
	if err != nil || len(state.Chats) != 1 || state.Chats[0].State.Status != "pending" {
		t.Fatal(state, err)
	}
	id := state.Chats[0].ID
	approval := state.Chats[0].State.ApprovalID
	read := mobileCall[remoteBatch](t, r, "phone", "readDesktopTurn", "project", id, 0)
	if len(read.Updates) != 2 || read.Updates[1].Approval == nil || read.Updates[1].Approval.Detail != "private detail" || len(read.History) != 1 || read.History[0].Text != "前文" {
		t.Fatal(read)
	}
	view := mobileCall[remoteBatch](t, r, "other", "readDesktopTurn", "project", id, 0)
	if len(view.Updates) != 2 || view.Updates[1].Approval == nil {
		t.Fatal("paired device lacked full chat control", view)
	}
	if err := r.startChat(w, "test-turn-00000001", remoteChatRequest{DesktopTurn: id, TurnRequest: req}); !errors.Is(err, errChatChanged) {
		t.Fatal("submitted over current writer", err)
	}
	for _, test := range []struct {
		w                           *remoteWorkspace
		peer, path, grant, approval string
	}{
		{other, "other", "project", "chat-grant", approval}, {other, "other", "project", "orchestration-grant", approval},
		{w, "phone", "other", "chat-grant", approval}, {w, "phone", "project", "chat-grant", "old"},
	} {
		if s.controlDesktopTurn(test.w, test.peer, test.path, id, test.grant, "allow", test.approval) == nil {
			t.Fatal("stale approval accepted", test)
		}
	}
	if s.ResolveTurnApproval(w.ctx, approval, true) == nil {
		t.Fatal("ordinary grant bypassed delegation")
	}
	if err := s.controlDesktopTurn(w, "phone", "project", id, "chat-grant", "deny", approval); err != nil {
		t.Fatal(err)
	}
	if <-decision || s.ResolveTurnApproval(ctx, approval, true) == nil || s.controlDesktopTurn(w, "phone", "project", id, "chat-grant", "allow", approval) == nil {
		t.Fatal("approval replay")
	}
	next, err := s.readDesktopTurn(ctx, w, "phone", "project", id, read.Next)
	if err != nil || len(next.History) != 0 || len(next.Updates) != 1 || next.Updates[0].ApprovalResolved != approval {
		t.Fatal(next, err)
	}
	delete(s.mobile.chatGrants, "phone")
	if s.controlDesktopTurn(w, "phone", "project", id, "chat-grant", "stop", "") == nil || ctx.Err() != nil {
		t.Fatal("revoked device stopped turn")
	}
	s.mobile.chatGrants["phone"] = "new-grant"
	if s.controlDesktopTurn(w, "phone", "project", id, "chat-grant", "stop", "") == nil {
		t.Fatal("stale grant stopped turn")
	}
	if err := s.controlDesktopTurn(w, "phone", "project", id, "new-grant", "stop", ""); err != nil || ctx.Err() == nil {
		t.Fatal(err)
	}
	if s.controlDesktopTurn(w, "phone", "project", id, "new-grant", "stop", "") == nil {
		t.Fatal("duplicate stop")
	}
}

func TestMobileHistoryTextBounds(t *testing.T) {
	text := strings.Repeat("文件", 100000)
	tail := chatHistoryTail([]SessionMessagePreview{{"user", "earlier"}, {"assistant", text}, {"user", "latest"}})
	if len(tail) != 2 || tail[1].Text != "latest" || !utf8.ValidString(tail[0].Text) || len(tail[0].Text)+len(tail[1].Text) > 192000 {
		t.Fatal(len(tail))
	}
	question := strings.Repeat("前文", 3000) + "最后的问题"
	turn := newChatTurn(nil, "long", TurnRequest{Prompt: "hidden context", DisplayPrompt: question})
	turn.finish(TurnResult{}, nil, false)
	batch, err := turn.read(t.Context(), 0)
	if err != nil || batch.Prompt != question || !utf8.ValidString(turn.task.Prompt) || len(turn.task.Prompt) > 8195 {
		t.Fatal("opening a long prompt returned only its label", err)
	}
}

func TestMobileDesktopConversationIdentity(t *testing.T) {
	prev := newChatTurn(nil, "first", TurnRequest{Path: "project", Agent: "claude", Branch: "main", Prompt: "继续"})
	prev.messageID = "first-answer"
	req := TurnRequest{Path: "project", Agent: "claude", Branch: "main", DisplayHistory: []SessionMessagePreview{{"user", "继续"}}}
	if sameDesktopChat(prev, req) {
		t.Fatal("same words linked unrelated conversations")
	}
	req.PreviousMessageID = prev.messageID
	if !sameDesktopChat(prev, req) {
		t.Fatal("continuation lost original draft")
	}
	req.Branch = "elsewhere"
	if sameDesktopChat(prev, req) {
		t.Fatal("cross-branch continuation")
	}
	req.Branch = "main"
	prev.task.Agent, req.Agent = "codex", "codex"
	prev.task.Resume = &CodexResume{ThreadID: "original"}
	req.Resume = &CodexResume{ThreadID: "another"}
	if sameDesktopChat(prev, req) {
		t.Fatal("a different native thread inherited the old draft")
	}
	req.PreviousMessageID = ""
	req.Resume = &CodexResume{ThreadID: "original"}
	if !sameDesktopChat(prev, req) {
		t.Fatal("native continuation lost its identity")
	}
}
