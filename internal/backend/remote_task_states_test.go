package backend

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func testObservedTurn(t *testing.T) (*remoteRouter, *remoteWorkspace, *remoteTurn, context.Context) {
	t.Helper()
	r := newRemoteRouter(&AppService{Projects: &ProjectStore{}, Terminals: NewTerminalManager()})
	w := r.owner(t.Context(), "device")
	turn := &remoteTurn{owner: w, changed: make(chan struct{}), task: RemoteTask{ID: "mobile-task-000001", Kind: "chat", Workspace: "/a", Prompt: "private prompt"}}
	w.turns[turn.task.ID] = turn
	return r, w, turn, context.WithValue(t.Context(), remoteChangeKey{}, turn)
}

func TestRemoteTaskStatusIsolationAndReplay(t *testing.T) {
	r, w, turn, ctx := testObservedTurn(t)
	initial, err := w.watchTaskStates(ctx, 0)
	if err != nil || len(initial.States) != 1 || initial.States[0].Status != "running" {
		t.Fatal(initial, err)
	}
	other, err := r.Handle(ctx, "other", "watchTaskStates", json.RawMessage("[0]"))
	if err != nil || strings.Contains(string(other.(json.RawMessage)), turn.task.ID) {
		t.Fatal(other, err)
	}
	if _, err = r.Handle(ctx, "other", "readTaskChanges", json.RawMessage(fmt.Sprintf("[%q,\"\"]", turn.task.ID))); !errors.Is(err, errRemoteTaskGone) {
		t.Fatal(err)
	}
	wait, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	result := make(chan remoteTaskStates, 1)
	go func() { next, _ := w.watchTaskStates(wait, initial.Revision); result <- next }()
	if err := turn.append(TurnUpdate{Approval: &TurnApproval{ID: "one", Title: "确认", Detail: "private command"}}); err != nil {
		t.Fatal(err)
	}
	next := <-result
	raw, _ := json.Marshal(next)
	if next.Revision <= initial.Revision || next.States[0].ApprovalID != "one" || next.States[0].Status != "pending" || strings.Contains(string(raw), "private") {
		t.Fatal(string(raw))
	}
	for range maxTurnEvents + 1 {
		if err := turn.append(TurnUpdate{Delta: "stream"}); err != nil {
			t.Fatal(err)
		}
	}
	batch, err := w.readTurn(ctx, turn.task.ID, 0)
	if err != nil || !batch.Gap || len(batch.Updates) != 128 || batch.Updates[len(batch.Updates)-1].Approval == nil {
		t.Fatal("lost outstanding approval", err)
	}
	continued, err := w.readTurn(ctx, turn.task.ID, 1)
	if err != nil || !continued.Gap || continued.Next != batch.Next+1 {
		t.Fatal(continued.Next, err)
	}
	for _, update := range continued.Updates {
		if update.Approval != nil {
			t.Fatal("replayed a consumed approval")
		}
	}
	if err := turn.append(TurnUpdate{ApprovalResolved: "one"}); err != nil {
		t.Fatal(err)
	}
	next, err = w.watchTaskStates(wait, next.Revision)
	if err != nil || next.States[0].Status != "running" || next.States[0].ApprovalID != "" {
		t.Fatal(next, err)
	}
	batch, err = w.readTurn(ctx, turn.task.ID, 0)
	if err != nil || !batch.Gap {
		t.Fatal(err)
	}
	for _, u := range batch.Updates {
		if u.Approval != nil {
			t.Fatal("resolved approval replayed")
		}
	}
	cancel()
	if _, err := w.watchTaskStates(wait, next.Revision); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestRemoteTaskCompletedChangesAndLimits(t *testing.T) {
	_, w, turn, ctx := testObservedTurn(t)
	// Only an actual, successful provider event can publish a change.
	if successfulFileChange("declined") || successfulFileChange("failed") || !successfulFileChange("completed") {
		t.Fatal("file completion state")
	}
	_ = turn.append(TurnUpdate{Delta: ToolChunkPrefix + "{\"kind\":\"edit\",\"filePath\":\"fake\"}"})
	calls := map[string]StreamedToolEvent{}
	emit := func(state string) {
		t.Helper()
		if err := updateToolCall(ctx, calls, func(string) error { return nil }, StreamedToolEvent{CallID: "fail", Kind: "edit", Label: "edit", FilePath: "declined", State: state}, nil); err != nil {
			t.Fatal(err)
		}
	}
	emit("running")
	emit("failed")
	emit("completed")
	read := func(id string) remoteTaskChanges {
		t.Helper()
		changes, err := w.readTaskChanges(turn.task.ID, id)
		if err != nil {
			t.Fatal(err)
		}
		return changes
	}
	if len(read("").Changes) != 0 {
		t.Fatal("mistook pending, failed, or model text for changes")
	}
	patch := "--- a/main.go\n+++ b/main.go\n@@ -1 +1,2 @@\n-old\n+new\n+next\n"
	recordRemoteChange(ctx, "1", "/a/main.go", "modified", "")
	for range 2 {
		recordRemoteChange(ctx, "1", "main.go", "modified", patch)
	}
	recordRemoteChange(ctx, "1", "new.go", "added", "")
	recordRemoteChange(ctx, "2", "main.go", "modified", strings.Repeat("+x\n", maxTaskPatch))
	list := read("")
	if len(list.Changes) != 3 || turn.changeRevision != 4 {
		t.Fatal(list, turn.changeRevision)
	}
	c := list.Changes[0]
	if c.Patch != "" || !c.HasPatch || c.Path != "main.go" || c.Added != 2 || c.Removed != 1 || list.Changes[1].HasPatch || !list.Changes[2].Truncated {
		t.Fatal(list)
	}
	if got := read(c.ID); len(got.Changes) != 1 || got.Changes[0].Patch != patch {
		t.Fatal(got)
	}
	if _, err := w.readTaskChanges(turn.task.ID, "not-retained"); err == nil {
		t.Fatal("unknown patch returned")
	}
	for i := range maxTaskChanges {
		recordRemoteChange(ctx, "3", fmt.Sprint(i), "added", strings.Repeat("+", maxTaskPatch))
	}
	if got := read(""); !got.Truncated || len(got.Changes) != maxTaskChanges || turn.patchBytes > maxTaskPatches {
		t.Fatal(len(got.Changes), turn.patchBytes)
	}
}

func TestRemoteTaskApprovalAfterGap(t *testing.T) {
	_, w, turn, ctx := testObservedTurn(t)
	for range maxTurnEvents {
		if err := turn.append(TurnUpdate{Delta: "."}); err != nil {
			t.Fatal(err)
		}
	}
	if err := turn.append(TurnUpdate{Approval: &TurnApproval{ID: "retained"}}); err != nil {
		t.Fatal(err)
	}
	var after uint64
	seen := 0
	for after < turn.seq {
		batch, err := w.readTurn(ctx, turn.task.ID, after)
		if err != nil || batch.Next <= after || len(batch.Updates) > 128 {
			t.Fatal(batch.Next, err)
		}
		for _, update := range batch.Updates {
			if update.Approval != nil {
				seen++
			}
		}
		after = batch.Next
	}
	if seen != 1 {
		t.Fatalf("got %d copies of a retained approval", seen)
	}
	turn.task.Done = true
	batch, err := w.readTurn(ctx, turn.task.ID, after-1)
	if err != nil || !batch.Done || batch.Updates[0].Approval != nil {
		t.Fatal("closed turn leaked an approval", err)
	}
}

func codexPatchFixture(t *testing.T) (TurnRequest, string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("POSIX fixture")
	}
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("CODEX_HOME", filepath.Join(root, ".codex"))
	t.Setenv("PATH", root+string(os.PathListSeparator)+os.Getenv("PATH"))
	const thread = "01945678-1234-7000-9000-123456789012"
	path := filepath.Join(root, ".codex", "sessions", "rollout-"+thread+".jsonl")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	meta := Frame{"id": thread, "cwd": root}
	journal, _ := json.Marshal(Frame{"type": "session_meta", "payload": meta})
	if err := os.WriteFile(path, journal, 0600); err != nil {
		t.Fatal(err)
	}
	meta["path"] = path
	response, _ := json.Marshal(Frame{"id": 2, "result": Frame{"thread": meta, "sandbox": "read-only", "approvalPolicy": "on-request", "approvalsReviewer": "user"}})
	t.Setenv("WORK_FIXTURE_OPEN", string(response))
	script := `#!/bin/sh
set -eu
IFS= read -r line
printf '%s\n' '{"id":1,"result":{}}'
IFS= read -r line
IFS= read -r line
printf '%s\n' "$WORK_FIXTURE_OPEN"
IFS= read -r line
printf '%s\n' '{"id":3,"result":{"turn":{"id":"t"}}}'
printf '%s\n' '{"method":"item/started","params":{"threadId":"here","turnId":"t","item":{"type":"fileChange","id":"edit","changes":[{"path":"preview","diff":"+preview"}]}}}'
printf '%s\n' '{"method":"item/fileChange/patchUpdated","params":{"threadId":"here","turnId":"t","itemId":"edit","changes":[{"path":"updated","diff":"+preview"}]}}'
printf '%s\n' '{"method":"item/completed","params":{"threadId":"here","turnId":"t","item":{"type":"fileChange","id":"failed","status":"failed","changes":[{"path":"failed","diff":"+bad"}]}}}'
printf '%s\n' '{"method":"item/completed","params":{"threadId":"here","turnId":"other","item":{"type":"fileChange","id":"foreign","status":"completed","changes":[{"path":"foreign","diff":"+bad"}]}}}'
printf '%s\n' '{"method":"item/completed","params":{"threadId":"here","turnId":"t","item":{"type":"fileChange","id":"declined","status":"declined","changes":[{"path":"declined","diff":"+bad"}]}}}'
for i in 1 2; do
printf '%s\n' '{"method":"item/completed","params":{"threadId":"here","turnId":"t","item":{"type":"fileChange","id":"edit","status":"completed","changes":[{"path":"main.go","kind":{"type":"update"},"diff":"@@ -1 +1 @@\n-old\n+new\n"},{"path":"new.go","kind":{"type":"add"},"diff":"a\nb\n"},{"path":"gone.go","kind":{"type":"delete"},"diff":"-end\n"},{"path":"file.go","kind":{"type":"update"}}]}}}'
done
printf '%s\n' '{"method":"item/agentMessage/delta","params":{"threadId":"here","turnId":"t","itemId":"answer","delta":"done"}}'
printf '%s\n' '{"method":"turn/completed","params":{"threadId":"here","turn":{"id":"t","status":"completed"}}}'
`
	if err := os.WriteFile(filepath.Join(root, "codex"), []byte(strings.ReplaceAll(script, "here", thread)), 0700); err != nil {
		t.Fatal(err)
	}
	return TurnRequest{Path: root, Agent: "codex", Model: "fixture", Prompt: "review", PermissionMode: permissionAsk}, thread
}

func TestRemoteTaskCodexCompletedPatch(t *testing.T) {
	_, w, turn, ctx := testObservedTurn(t)
	req, _ := codexPatchFixture(t)
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := codexServerTurn(ctx, req, Model{}, func(string) error { return nil }, &TurnUsage{}, nil); err != nil {
		t.Fatal(err)
	}
	list, err := w.readTaskChanges(turn.task.ID, "")
	if err != nil || len(list.Changes) != 4 || turn.changeRevision != 4 {
		t.Fatal(list, err)
	}
	if c := list.Changes; c[0].Path != "main.go" || c[0].Added != 1 || c[0].Removed != 1 || c[1].Added != 2 || c[2].Removed != 1 || c[3].HasPatch {
		t.Fatal(c)
	}
	if detail, err := w.readTaskChanges(turn.task.ID, list.Changes[0].ID); err != nil || detail.Changes[0].Patch != "@@ -1 +1 @@\n-old\n+new\n" {
		t.Fatal(detail, err)
	}
}

func TestRemoteTaskStructuredChanges(t *testing.T) {
	_, w, turn, ctx := testObservedTurn(t)
	calls := map[string]StreamedToolEvent{}
	for _, raw := range []string{
		`{"toolCallId":"acp","kind":"edit","status":"pending","locations":[{"path":"/a/main.go"}]}`,
		`{"toolCallId":"acp","status":"completed","content":[{"type":"diff","path":"/a/main.go","oldText":"first\nold\nend\n","newText":"first\nnew\nend\n"}]}`,
	} {
		var u acpUpdate
		if err := json.Unmarshal([]byte(raw), &u); err != nil {
			t.Fatal(err)
		}
		if err := acpTool(ctx, calls, func(string) error { return nil }, "/a", u); err != nil {
			t.Fatal(err)
		}
	}
	claude := StreamedToolEvent{CallID: "c", State: "completed", Kind: "edit", FilePath: "b.go"}
	recordClaudePatch(ctx, claude, json.RawMessage(`{"filePath":"/a/other.go","structuredPatch":[{"lines":["+wrong"]}]}`))
	if len(turn.changes) != 1 {
		t.Fatal(turn.changes)
	}
	recordClaudePatch(ctx, claude, json.RawMessage(`{"filePath":"/a/b.go","structuredPatch":[{"oldStart":2,"oldLines":1,"newStart":2,"newLines":1,"lines":["-old","+new"]}]}`))
	if len(turn.changes) != 2 {
		t.Fatal(turn.changes)
	}
	for _, c := range turn.changes {
		detail, err := w.readTaskChanges(turn.task.ID, c.ID)
		if err != nil || detail.Changes[0].Patch != "@@ -2,1 +2,1 @@\n-old\n+new\n" || c.Added != 1 || c.Removed != 1 {
			t.Fatal(detail, err)
		}
	}
}
