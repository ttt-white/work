package backend

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/remote"
)

type memoryIdentity struct{ data []byte }

func (s *memoryIdentity) Load() ([]byte, error)  { return bytes.Clone(s.data), nil }
func (s *memoryIdentity) Save(data []byte) error { s.data = bytes.Clone(data); return nil }
func mustRemote[T any](t *testing.T, ctx context.Context, c *remote.Node, id, method string, args ...any) T {
	t.Helper()
	v, err := callRemote[T](ctx, c, id, method, args...)
	if err != nil {
		t.Fatalf("%s: %v", method, err)
	}
	return v
}
func TestRemoteWorkspaceThroughRelay(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	relay, err := remote.NewRelay(strings.Repeat("x", 48), 16, 1024*1024)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewTLSServer(relay)
	defer server.Close()
	defer relay.Close()
	fp := sha256.Sum256(server.Certificate().Raw)
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	project := filepath.Join(base, "中文 项目")
	if err = os.Mkdir(project, 0700); err != nil {
		t.Fatal(err)
	}
	git := func(args ...string) string {
		t.Helper()
		out, e := Git(ctx, project, args...)
		if e != nil {
			t.Fatal(e)
		}
		return strings.TrimSpace(string(out))
	}
	git("init", "-b", "main")
	file := "说明 文档.md"
	if err = os.WriteFile(filepath.Join(project, file), []byte("before"), 0600); err != nil {
		t.Fatal(err)
	}
	git("add", file)
	git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture")
	app := &AppService{Projects: &ProjectStore{File: filepath.Join(base, "projects.json"), Paths: []string{base}, Current: base}, Terminals: NewTerminalManager(), Models: &ModelCatalog{Models: []Model{{Agent: "claude", Value: "fixture"}}}}
	defer StopAutomations(app)
	router := newRemoteRouter(app)
	host, err := remote.New(&memoryIdentity{}, router)
	if err != nil {
		t.Fatal(err)
	}
	defer host.Close()
	settings := remote.Settings{Enabled: true, Mode: "relay", Name: "公司", Relay: "wss" + strings.TrimPrefix(server.URL, "https"), Pin: hex.EncodeToString(fp[:]), Port: 48438}
	if err = host.Configure(settings, strings.Repeat("x", 48)); err != nil {
		t.Fatal(err)
	}
	for !host.Status().RelayOnline {
		if ctx.Err() != nil {
			t.Fatal(ctx.Err())
		}
		time.Sleep(5 * time.Millisecond)
	}
	storage := &memoryIdentity{}
	newClient := func() *remote.Node {
		c, e := remote.New(storage, newRemoteRouter(app))
		if e != nil {
			t.Fatal(e)
		}
		t.Cleanup(c.Close)
		return c
	}
	client := newClient()
	request, err := client.Request()
	if err != nil {
		t.Fatal(err)
	}
	grant, err := host.Grant(request)
	if err != nil {
		t.Fatal(err)
	}
	id, err := client.Pair(ctx, "办公室", grant)
	if err != nil {
		t.Fatal(err)
	}
	if err = client.Wait(ctx, id); err != nil {
		t.Fatal(err)
	}
	if _, err = callRemote[any](ctx, client, id, "openWindow", "test", ""); err == nil {
		t.Fatal("local window API reachable over network")
	}
	if _, err = callRemote[any](ctx, client, id, "addProject", ".."); err == nil {
		t.Fatal("accepted relative project path")
	}
	workspace := mustRemote[Workspace](t, ctx, client, id, "addProject", project)
	if workspace.Path != project || workspace.Branch != "main" || app.Projects.Current != base {
		t.Fatalf("selection not isolated: %+v", workspace)
	}
	doc := mustRemote[WorkspaceDocument](t, ctx, client, id, "readEditorDocument", project, file, "")
	if doc.Content != "before" {
		t.Fatal(doc)
	}
	mustRemote[string](t, ctx, client, id, "saveWorkspaceText", project, file, doc.Content, "after")
	if _, err = callRemote[string](ctx, client, id, "saveWorkspaceText", project, file, doc.Content, "conflict"); err == nil {
		t.Fatal("stale save accepted")
	}
	snapshot := mustRemote[Workspace](t, ctx, client, id, "workspace", "")
	if len(snapshot.Changes) != 1 || snapshot.Changes[0].Path != file || snapshot.Changes[0].ReviewVersion == "" {
		t.Fatal("missing remote review version")
	}
	if _, err = callRemote[Workspace](ctx, client, id, "stageChange", project, file, true, "stale"); err == nil || git("show", ":"+file) != "before" {
		t.Fatal("remote stage accepted a stale review")
	}
	mustRemote[Workspace](t, ctx, client, id, "stageChange", project, file, true, snapshot.Changes[0].ReviewVersion)
	if git("show", ":"+file) != "after" {
		t.Fatal("unexpected staged content")
	}
	t.Setenv("SHELL", "/bin/sh")
	bin := t.TempDir()
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	fixture := `#!/bin/sh
read -r line
case "$line" in
  *request-approval*)
    printf '%s\n' '{"type":"control_request","request_id":"p","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"echo local"},"tool_use_id":"cmd"}}'
    read -r decision
    case "$decision" in *'"behavior":"deny"'*) ;; *) exit 1;; esac
    printf '%s\n' '{"type":"result","subtype":"success","result":"denied"}'
    exit 0;;
esac
printf '%s\n' '{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"first"}}}'
sleep 0.5
printf '%s\n' '{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"second"}}}' '{"type":"result","subtype":"success"}'
`
	if err = os.WriteFile(filepath.Join(bin, "claude"), []byte(fixture), 0700); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS == "windows" {
		cmd := exec.CommandContext(ctx, "go", "build", "-o", filepath.Join(bin, "claude.exe"), "./testdata/remote-agent")
		cmd.Env = append(os.Environ(), "CGO_ENABLED=0")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("build Windows AI fixture: %v: %s", err, out)
		}
	}
	terminalCommand := "printf 'ready\\n'; read value; printf 'reply=%s\\n' \"$value\"; read again"
	activeCommand := "read active"
	if runtime.GOOS == "windows" {
		terminalCommand = "Write-Output ready; $value=Read-Host; Write-Output ('reply='+$value); $again=Read-Host"
		activeCommand = "$active=Read-Host"
	}
	t.Run("host scheduler", func(t *testing.T) {
		config := AutomationConfig{
			Name: "远程检查", Prompt: "检查项目", ProjectPath: project, WorkspaceMode: "existing", WorkspacePath: project,
			Agent: "claude", Model: "fixture", Surface: "chat", Enabled: true, Rule: "* * * * *", Timezone: "UTC", PrecheckTimeoutSeconds: 60,
		}
		if _, err := callRemote[[]int64](ctx, client, id, "previewAutomationSchedule", "bad", config.Timezone); err == nil {
			t.Fatal("invalid schedule accepted")
		}
		preview := mustRemote[[]int64](t, ctx, client, id, "previewAutomationSchedule", config.Rule, config.Timezone)
		task := mustRemote[Automation](t, ctx, client, id, "saveAutomation", "", 0, config)
		if len(preview) != 5 || (task.NextRunAt != preview[0] && task.NextRunAt != preview[1]) {
			t.Fatalf("host schedule and preview differ: %d %v", task.NextRunAt, preview)
		}
		config.Name = "远程检查（已修改）"
		edited := mustRemote[Automation](t, ctx, client, id, "saveAutomation", task.ID, task.Revision, config)
		if _, err := callRemote[AutomationRun](ctx, client, id, "runAutomation", task.ID, task.Revision, ""); err == nil {
			t.Fatal("stale revision dispatched")
		}
		list := mustRemote[AutomationList](t, ctx, client, id, "listAutomations")
		if len(list.Automations) != 1 || list.Automations[0].Config.Name != config.Name || len(list.Runs) != 0 {
			t.Fatal(list)
		}
		checkOutput := func(runID, trigger string) {
			t.Helper()
			for {
				d := mustRemote[AutomationRunDetail](t, ctx, client, id, "readAutomationRun", runID)
				if d.Run.CompletedAt != 0 {
					if d.Run.Status != "completed" || d.Output != "firstsecond" || d.Run.Trigger != trigger || d.Run.WorkspacePath != project || d.Run.Name != config.Name {
						t.Fatal(d)
					}
					return
				}
				time.Sleep(25 * time.Millisecond)
			}
		}
		run := mustRemote[AutomationRun](t, ctx, client, id, "runAutomation", task.ID, edited.Revision, "")
		checkOutput(run.ID, "manual")
		if err := TickAutomations(app, time.UnixMilli(edited.NextRunAt)); err != nil {
			t.Fatal(err)
		}
		list = mustRemote[AutomationList](t, ctx, client, id, "listAutomations")
		if len(list.Runs) != 2 || list.Runs[0].ScheduledFor != edited.NextRunAt || list.Automations[0].NextRunAt <= edited.NextRunAt {
			t.Fatal(list)
		}
		checkOutput(list.Runs[0].ID, "scheduled")
		mustRemote[any](t, ctx, client, id, "deleteAutomation", task.ID, edited.Revision)
	})
	term := mustRemote[TerminalStartResult](t, ctx, client, id, "terminalStart", TerminalStartRequest{WorkspacePath: project, Command: terminalCommand})
	if app.TerminalWrite(ctx, term.ID, "oops") == nil {
		t.Fatal("terminal crossed owner boundary")
	}
	var first remoteBatch
	var initial []byte
	for !bytes.Contains(initial, []byte("ready")) {
		first = mustRemote[remoteBatch](t, ctx, client, id, "terminalOutput", term.ID, first.Next)
		data, decodeErr := base64.StdEncoding.DecodeString(first.Data)
		if decodeErr != nil {
			t.Fatal(decodeErr)
		}
		initial = append(initial, data...)
		if first.Gap || first.Done {
			t.Fatalf("terminal ended before prompt: %q", initial)
		}
	}
	turn := "remote-turn-123456789"
	req := TurnRequest{Path: project, Branch: "main", Agent: "claude", Model: "fixture", Prompt: "hello"}
	mustRemote[any](t, ctx, client, id, "startTurn", turn, req)
	if _, err = callRemote[any](ctx, client, id, "startTurn", turn, req); err == nil {
		t.Fatal("duplicate turn accepted")
	}
	batch := mustRemote[remoteBatch](t, ctx, client, id, "readTurn", turn, 0)
	if len(batch.Updates) == 0 || batch.Updates[0].Delta != "first" {
		t.Fatalf("bad initial stream: %+v", batch)
	}
	client.Close()
	if _, err = callRemote[any](ctx, client, id, "terminalWrite", term.ID, "offline\r"); !errors.Is(err, remote.ErrOffline) {
		t.Fatalf("offline write: %v", err)
	}
	settings.Name = "公司改名"
	if err = host.Configure(settings, ""); err != nil {
		t.Fatal(err)
	}
	client = newClient()
	if err = client.Wait(ctx, id); err != nil {
		t.Fatal(err)
	}
	tasks := mustRemote[[]RemoteTask](t, ctx, client, id, "tasks")
	if len(tasks) != 2 {
		t.Fatalf("lost tasks: %+v", tasks)
	}
	var reply strings.Builder
	if _, err = followTask(ctx, client, id, turn, func(update TurnUpdate) error { reply.WriteString(update.Delta); return nil }, nil); err != nil || reply.String() != "firstsecond" {
		t.Fatalf("turn replay %q %v", reply.String(), err)
	}
	tail := mustRemote[remoteBatch](t, ctx, client, id, "readTurn", turn, 1)
	if !tail.Done || len(tail.Updates) != 1 || tail.Updates[0].Delta != "second" {
		t.Fatal(tail)
	}
	// An approval awaiting this peer survives reconnect. It is neither
	// answerable from a local window nor replayed after it was resolved.
	const pending = "remote-approval-12345"
	req.Prompt, req.PermissionMode = "request-approval", permissionAsk
	mustRemote[any](t, ctx, client, id, "startTurn", pending, req)
	ask := mustRemote[remoteBatch](t, ctx, client, id, "readTurn", pending, 0)
	if len(ask.Updates) != 1 || ask.Updates[0].Approval == nil || ask.Updates[0].Approval.Detail != "echo local" {
		t.Fatal(ask)
	}
	approvalID := ask.Updates[0].Approval.ID
	if app.ResolveTurnApproval(ctx, approvalID, true) == nil {
		t.Fatal("wrong window answered a remote approval")
	}
	client.Close()
	client = newClient()
	if err = client.Wait(ctx, id); err != nil {
		t.Fatal(err)
	}
	tasks = mustRemote[[]RemoteTask](t, ctx, client, id, "tasks")
	if last := tasks[len(tasks)-1]; last.ID != pending || last.Done || last.PermissionMode != permissionAsk {
		t.Fatal(tasks)
	}
	mustRemote[any](t, ctx, client, id, "resolveTurnApproval", approvalID, false)
	var resolved bool
	reply.Reset()
	_, err = followTask(ctx, client, id, pending, func(update TurnUpdate) error {
		if update.Approval != nil {
			t.Fatal("resolved approval replayed")
		}
		resolved = resolved || update.ApprovalResolved == approvalID
		reply.WriteString(update.Delta)
		return nil
	}, nil)
	if err != nil || !resolved || reply.String() != "denied" {
		t.Fatal(err, resolved, reply.String())
	}
	mustRemote[any](t, ctx, client, id, "terminalWrite", term.ID, "live\r")
	var output []byte
	for seq := first.Next; !bytes.Contains(output, []byte("reply=live")); {
		b := mustRemote[remoteBatch](t, ctx, client, id, "terminalOutput", term.ID, seq)
		chunk, _ := base64.StdEncoding.DecodeString(b.Data)
		output = append(output, chunk...)
		seq = b.Next
		if b.Done || b.Gap || bytes.Contains(output, []byte("offline")) {
			t.Fatalf("unexpected terminal output: %q", output)
		}
	}
	client.Close()
	// The last output must be discoverable even if a process finishes
	// between disconnect and opening the next window.
	router.mu.Lock()
	owner := router.owners[client.Status().Self.ID]
	router.mu.Unlock()
	owner.mu.Lock()
	running := owner.terminals[term.ID]
	owner.mu.Unlock()
	if _, err = running.ptmx.Write([]byte("finish\r")); err != nil {
		t.Fatal(err)
	}
	select {
	case <-running.Done:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	client = newClient()
	if err = client.Wait(ctx, id); err != nil {
		t.Fatal(err)
	}
	tasks = mustRemote[[]RemoteTask](t, ctx, client, id, "tasks")
	found := false
	for _, task := range tasks {
		if task.ID == term.ID && task.Done {
			found = true
		}
	}
	if !found {
		t.Fatalf("finished terminal missing: %+v", tasks)
	}
	replay := mustRemote[remoteBatch](t, ctx, client, id, "terminalOutput", term.ID, 0)
	data, _ := base64.StdEncoding.DecodeString(replay.Data)
	if !replay.Done || !bytes.Contains(data, []byte("reply=live")) {
		t.Fatalf("bad replay %q", data)
	}
	// The same paired connection can change orchestration settings and stream
	// a planning turn. No desktop-only control grant is installed for this peer.
	prefs := mustRemote[OrchestrationPreferences](t, ctx, client, id, "saveOrchestrationPreferences", OrchestrationPreferences{NestedWorkerMaxDepth: 3})
	if prefs.Revision != 1 {
		t.Fatal(prefs)
	}
	discussion := OrchestrationDiscussion{Config: OrchestrationRequest{ProjectPath: project, WorkspacePath: project, SourceTab: "remote-discussion", Coordinator: WorkerTask{Agent: "claude", Model: "fixture"}}, Branch: "main", Message: "检查项目"}
	mustRemote[any](t, ctx, client, id, "startDiscussion", "remote-discussion-123456789", discussion)
	result, err := followTask(ctx, client, id, "remote-discussion-123456789", func(TurnUpdate) error { return nil }, nil)
	if err != nil || result.RemoteFailure != "" || result.Proposal == nil || result.Proposal.PreviewID == "" {
		t.Fatal(result, err)
	}
	mustRemote[TerminalStartResult](t, ctx, client, id, "terminalStart", TerminalStartRequest{WorkspacePath: project, Command: activeCommand})
	if err = host.Revoke(client.Status().Self.ID); err != nil {
		t.Fatal(err)
	}
	app.Terminals.Mu.Lock()
	defer app.Terminals.Mu.Unlock()
	if len(app.Terminals.Sessions) != 0 {
		t.Fatal("terminal survived revocation")
	}
}
