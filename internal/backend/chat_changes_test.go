package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func changeTestApp(t *testing.T) (*AppService, ChatChangeScope) {
	t.Helper()
	root := t.TempDir()
	return &AppService{Projects: &ProjectStore{File: filepath.Join(t.TempDir(), "projects.json"), Paths: []string{root, t.TempDir()}}}, ChatChangeScope{root, "chat-a"}
}
func changeTestTurn(t *testing.T, app *AppService, scope ChatChangeScope, turn int) context.Context {
	t.Helper()
	return context.WithValue(t.Context(), remoteChangeKey{}, &chatChangeCapture{app: app, scope: scope, turn: turn, message: fmt.Sprintf("reply-%d", turn)})
}
func TestChatChangePersistenceAndFork(t *testing.T) {
	s, a := changeTestApp(t)
	ctx := changeTestTurn(t, s, a, 1)
	rememberChatSource(ctx, "codex", "first")
	patch := "--- a/main.go\n+++ b/main.go\n@@ -1 +1,2 @@\n-old\n+new\n+next\n"
	recordRemoteChange(ctx, "same", "./main.go", "modified", "")
	for range 2 {
		recordCodexChange(ctx, "same", filepath.Join(a.Path, "main.go"), "modified", patch)
	}
	recordRemoteChange(ctx, "same", "main.go", "modified", "")
	recordRemoteChange(ctx, "same", "docs/none", "modified", "")
	recordRemoteChange(ctx, "bad", "../bad", "modified", "+x")
	recordRemoteChange(ctx, "bad", filepath.Join(s.Projects.Paths[1], "bad"), "modified", "+x")
	ctx = changeTestTurn(t, s, a, 42)
	rememberChatSource(ctx, "codex", "next")
	recordCodexChange(ctx, "same", "main.go", "added", "hello\nworld\n")
	recordCodexChange(ctx, "other", "main.go", "deleted", "bye\n")
	// No live captures or renderer cache are shared with the second service.
	s = &AppService{Projects: &ProjectStore{File: s.Projects.File, Paths: s.Projects.Paths}}
	summary, err := s.ChatChangeSummary(t.Context(), a)
	if err != nil || summary != (ChatChangeSummary{Files: 2, Edits: 4, Added: 4, Removed: 2, LastTurn: 42}) {
		t.Fatal(summary, err)
	}
	list, err := s.ChatChanges(t.Context(), a)
	if err != nil || len(list) != 4 || list[0].Turn != 42 || list[0].Kind != "deleted" || list[2].HasPatch || !list[3].HasPatch {
		t.Fatal(list, err)
	}
	if got, err := s.ChatChangePatch(t.Context(), a, list[3].ID); err != nil || got != patch {
		t.Fatal(got, err)
	}
	for _, other := range []ChatChangeScope{{a.Path, "other"}, {s.Projects.Paths[1], a.ConversationID}} {
		if got, err := s.ChatChangeSummary(t.Context(), other); err != nil || got.Edits != 0 {
			t.Fatal(got, err)
		}
		if _, err := s.ChatChangePatch(t.Context(), other, list[3].ID); err == nil {
			t.Fatal("cross-conversation patch")
		}
	}
	if _, err := s.ChatChanges(t.Context(), ChatChangeScope{t.TempDir(), a.ConversationID}); err == nil {
		t.Fatal("unregistered workspace")
	}
	fork := ChatChangeScope{a.Path, "fork"}
	if err := s.ForkChatChanges(t.Context(), a, fork.ConversationID, 1); err != nil {
		t.Fatal(err)
	}
	if err := s.RewindChatChanges(t.Context(), a, 42, 42, true); err != nil {
		t.Fatal(err)
	}
	if err := s.RewindChatChanges(t.Context(), a, 1, 42, false); err != nil {
		t.Fatal(err)
	}
	list, err = s.ChatChanges(t.Context(), a)
	if err != nil || len(list) != 4 || !list[0].Restored || !list[3].Withdrawn || list[3].Restored {
		t.Fatal(list, err)
	}
	if got, _ := s.ChatChangeSummary(t.Context(), a); got != summary {
		t.Fatal(got)
	}
	rows, err := s.ChatChanges(t.Context(), fork)
	if err != nil || len(rows) != 2 || rows[1].Withdrawn || rows[1].ID == list[3].ID {
		t.Fatal(rows, err)
	}
	if got, err := s.ChatChangePatch(t.Context(), fork, rows[1].ID); err != nil || got != patch {
		t.Fatal(got, err)
	}
	d := SessionDetailResult{ID: "codex:next", ProjectPath: a.Path}
	if err := s.restoreSessionChanges(t.Context(), &d, &sessionChangeHistory{turn: 1}); err != nil || d.ChangeOffset != 41 || d.ChangeTurn != 42 || d.ChangeConversationID != a.ConversationID {
		t.Fatal(d, err)
	}
}

func TestChatChangeLimits(t *testing.T) {
	s, a := changeTestApp(t)
	ctx := changeTestTurn(t, s, a, 1)
	for i := range maxTaskChanges + 1 {
		patch := ""
		if i < 11 {
			patch = "+" + strings.Repeat("读", maxTaskPatch/3+1)
		}
		recordRemoteChange(ctx, "call", fmt.Sprint(i), "added", patch)
	}
	list, err := s.ChatChanges(t.Context(), a)
	if err != nil || len(list) != maxTaskChanges {
		t.Fatal(len(list), err)
	}
	total := 0
	for _, row := range list {
		if !row.HasPatch {
			continue
		}
		patch, err := s.ChatChangePatch(t.Context(), a, row.ID)
		if err != nil || len(patch) > maxTaskPatch || !row.Truncated || !utf8.ValidString(patch) {
			t.Fatal(row, err)
		}
		total += len(patch)
	}
	if summary, err := s.ChatChangeSummary(t.Context(), a); err != nil || !summary.Truncated || total > maxTaskPatches || total < maxTaskPatch {
		t.Fatal(summary, total, err)
	}
}

func TestChatChangeStructuredOnly(t *testing.T) {
	s, a := changeTestApp(t)
	ctx := changeTestTurn(t, s, a, 1)
	calls := map[string]StreamedToolEvent{}
	send := func(string) error { return nil }
	for _, state := range []string{"running", "failed", "completed"} {
		if err := updateToolCall(ctx, calls, send, StreamedToolEvent{CallID: "bad", FilePath: "bad", Label: "edit", Kind: "edit", State: state}, nil); err != nil {
			t.Fatal(err)
		}
	}
	for _, raw := range []string{
		`{"toolCallId":"acp","kind":"edit","status":"pending","locations":[{"path":"main.go"}]}`,
		`{"toolCallId":"acp","status":"completed","content":[{"type":"diff","path":"main.go","oldText":"first\nold\nend\n","newText":"first\nnew\nend\n"}]}`,
	} {
		var u acpUpdate
		if err := json.Unmarshal([]byte(raw), &u); err != nil {
			t.Fatal(err)
		}
		if err := acpTool(ctx, calls, send, a.Path, u); err != nil {
			t.Fatal(err)
		}
	}
	call := StreamedToolEvent{CallID: "claude", Kind: "edit", State: "completed", FilePath: "b.go"}
	recordClaudePatch(ctx, call, json.RawMessage(`{"filePath":"other.go","structuredPatch":[{"lines":["+wrong"]}]}`))
	recordClaudePatch(ctx, call, json.RawMessage(`{"filePath":"b.go","structuredPatch":[{"oldStart":2,"oldLines":1,"newStart":2,"newLines":1,"lines":["-old","+new"]}]}`))
	rows, err := s.ChatChanges(ctx, a)
	if err != nil || len(rows) != 2 {
		t.Fatal(rows, err)
	}
	for _, row := range rows {
		if patch, err := s.ChatChangePatch(ctx, a, row.ID); err != nil || patch != "@@ -2,1 +2,1 @@\n-old\n+new\n" {
			t.Fatal(patch, err)
		}
	}
}

func TestChatChangeLegacySession(t *testing.T) {
	s, a := changeTestApp(t)
	f, err := os.CreateTemp(t.TempDir(), "history-*.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	header, _ := json.Marshal(Frame{"type": "session_meta", "payload": Frame{"id": "old", "cwd": a.Path}})
	fmt.Fprintln(f, string(header))
	fmt.Fprintln(f, `{"type":"event_msg","payload":{"type":"user_message","message":"work"}}
{"type":"event_msg","payload":{"type":"patch_apply_end","success":false,"call_id":"bad","changes":{"bad.go":{"type":"add","content":"bad"}}}}
{"type":"event_msg","payload":{"type":"patch_apply_end","success":true,"call_id":"ok","changes":{"file.go":{"type":"update","unified_diff":"@@ -1 +1 @@\n-old\n+new\n"}}}}
{"type":"event_msg","payload":{"type":"agent_message","message":"+not a change"}}`)
	fi, err := f.Stat()
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := f.Seek(0, 0); err != nil {
			t.Fatal(err)
		}
		var h sessionChangeHistory
		detail, err := parseSessionSnapshot(f, f.Name(), "codex", fi, &h)
		if err != nil {
			t.Fatal(err)
		}
		if err = s.restoreSessionChanges(t.Context(), &detail, &h); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := s.ChatChanges(t.Context(), ChatChangeScope{a.Path, "codex:old"})
	if err != nil || len(rows) != 1 || rows[0].Path != "file.go" || rows[0].Added != 1 || rows[0].Removed != 1 {
		t.Fatal(rows, err)
	}
}

func TestChatChangeCodexServer(t *testing.T) {
	s, scope := changeTestApp(t)
	req, thread := codexPatchFixture(t)
	scope.Path = req.Path
	s.Projects.Paths = []string{req.Path}
	s.Projects.Current = req.Path
	s.Models = &ModelCatalog{Models: []Model{{Agent: req.Agent, Value: req.Model}}}
	req.TabID, req.MessageID = "test-tab", "test-message"
	req.ConversationID, req.ChangeTurn = scope.ConversationID, 5
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	req.Branch, _ = CurrentBranch(ctx, req.Path)
	calls := map[string][]string{}
	var reply string
	result, err := s.desktopChat(ctx, req, func(update TurnUpdate) error {
		delta := update.Delta
		if !strings.HasPrefix(delta, ToolChunkPrefix) {
			reply += delta
			return nil
		}
		var tool StreamedToolEvent
		if err := json.Unmarshal([]byte(strings.TrimPrefix(delta, ToolChunkPrefix)), &tool); err != nil {
			return err
		}
		if tool.Diff != nil || strings.Contains(delta, "+new") {
			t.Fatal("patch in chat stream", delta)
		}
		calls[tool.CallID] = append(calls[tool.CallID], tool.State)
		return nil
	})
	if err != nil || result.Rejection != nil || reply != "done" {
		t.Fatal(err, result.Rejection, reply)
	}
	if len(calls) != 3 || strings.Join(calls["edit"], ",") != "running,completed" || strings.Join(calls["failed"], ",") != "failed" || strings.Join(calls["declined"], ",") != "failed" {
		t.Fatal(calls)
	}
	summary, err := s.ChatChangeSummary(ctx, scope)
	if err != nil || summary != (ChatChangeSummary{Files: 4, Edits: 4, Added: 3, Removed: 2, LastTurn: 5}) {
		t.Fatal(summary, err)
	}
	rows, err := s.ChatChanges(ctx, scope)
	if err != nil || len(rows) != 4 || rows[0].HasPatch || rows[3].Path != "main.go" || rows[3].Revision != 1 {
		t.Fatal(rows, err)
	}
	if patch, err := s.ChatChangePatch(ctx, scope, rows[3].ID); err != nil || patch != "@@ -1 +1 @@\n-old\n+new\n" {
		t.Fatal(patch, err)
	}
	d := SessionDetailResult{ID: "codex:" + thread, ProjectPath: scope.Path}
	if err := s.restoreSessionChanges(ctx, &d, &sessionChangeHistory{turn: 1}); err != nil || d.ChangeConversationID != scope.ConversationID || d.ChangeTurn != 5 || d.ChangeOffset != 4 {
		t.Fatal(d, err)
	}
}

func TestChatChangeStaleWindowsAndRetry(t *testing.T) {
	s, a := changeTestApp(t)
	var corrected int
	ctx := context.WithValue(t.Context(), approvalSinkKey{}, approvalSink{app: s, send: func(u TurnUpdate) error { corrected = u.ChangeTurn; return nil }})
	claim := func(msg string, expected int, fresh bool) *chatChangeCapture {
		t.Helper()
		c := &chatChangeCapture{app: s, scope: a, message: msg, turn: 1}
		if c.reserveTurn(ctx) != fresh || c.turn != expected {
			t.Fatal(msg, c.turn)
		}
		return c
	}
	first := claim("one", 1, true)
	second := claim("two", 2, true)
	if corrected != 2 {
		t.Fatal(corrected)
	}
	first.recordChange("call", "a.go", "modified", "+first")
	second.recordChange("call", "a.go", "modified", "+before")
	second = claim("two", 2, false)
	second.recordChange("call", "a.go", "modified", "+after")
	second.recordChange("call", "a.go", "modified", "+after")
	second.releaseRejectedTurn()
	claim("three", 3, true).releaseRejectedTurn()
	claim("retry", 3, true)
	rows, err := s.ChatChanges(ctx, a)
	if err != nil || len(rows) != 2 || rows[0].Turn != 2 || rows[1].Turn != 1 || rows[0].Revision != 2 {
		t.Fatal(rows, err)
	}
	if patch, err := s.ChatChangePatch(ctx, a, rows[0].ID); err != nil || patch != "+after" {
		t.Fatal(patch, err)
	}
}

func TestChatChangeSeededHistory(t *testing.T) {
	s, scope := changeTestApp(t)
	ctx := changeTestTurn(t, s, scope, 9)
	rememberChatSource(ctx, "codex", "after-compact")
	// Visible history includes two previously imported turns. Only the new
	// task belongs to turn 9, even if this file is reopened after a restart.
	var h sessionChangeHistory
	h.nextTurn()
	h.nextTurn()
	for range 2 {
		h.capture("codex", "event_msg", map[string]any{"payload": map[string]any{"type": "task_started"}}, scope.Path, 1)
		h.nextTurn()
	}
	d := SessionDetailResult{ID: "codex:after-compact", ProjectPath: scope.Path}
	if err := s.restoreSessionChanges(ctx, &d, &h); err != nil || d.ChangeTurn != 10 || d.ChangeOffset != 6 || d.ChangeConversationID != scope.ConversationID {
		t.Fatal(d, err)
	}
}

func TestChatChangeProviderHistory(t *testing.T) {
	for agent, lines := range map[string][]string{
		"claude": {
			`{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","name":"Edit","id":"good","input":{"file_path":"src/main.ts"}},{"type":"tool_use","name":"Write","id":"bad","input":{"file_path":"failed.ts"}}]}}`,
			`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"bad","is_error":true}]}}`,
			`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"good","is_error":false}]},"toolUseResult":{"filePath":"src/main.ts","structuredPatch":[{"oldStart":1,"oldLines":1,"newStart":1,"newLines":1,"lines":["-old","+new"]}]}}`,
		},
		"pi": {
			`{"type":"message","message":{"role":"assistant","content":[{"type":"toolCall","name":"edit","id":"good","arguments":{"path":"src/main.ts"}},{"type":"toolCall","name":"write","id":"bad","arguments":{"path":"failed.ts"}}]}}`,
			`{"type":"message","message":{"role":"toolResult","toolCallId":"bad","isError":true,"details":{"diff":"+bad"}}}`,
			`{"type":"message","message":{"role":"toolResult","toolCallId":"good","isError":false,"details":{"diff":"@@ -1,1 +1,1 @@\n-old\n+new\n"}}}`,
		},
	} {
		t.Run(agent, func(t *testing.T) {
			s, scope := changeTestApp(t)
			var h sessionChangeHistory
			h.nextTurn()
			for _, raw := range lines {
				var row map[string]any
				if err := json.Unmarshal([]byte(raw), &row); err != nil {
					t.Fatal(err)
				}
				h.capture(agent, row["type"].(string), row, scope.Path, 123)
			}
			d := SessionDetailResult{ProjectPath: scope.Path, ID: scope.ConversationID}
			if err := s.restoreSessionChanges(t.Context(), &d, &h); err != nil {
				t.Fatal(err)
			}
			rows, err := s.ChatChanges(t.Context(), scope)
			if err != nil || len(rows) != 1 || rows[0].Path != "src/main.ts" || rows[0].Added != 1 || rows[0].Removed != 1 || rows[0].At != 123 {
				t.Fatal(rows, err)
			}
		})
	}
}
