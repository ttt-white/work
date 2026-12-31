package backend

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"ttjl/work/internal/hostcontrol"
	"ttjl/work/internal/remote"
)

func TestHostProfileLazyIdentityAndRestart(t *testing.T) {
	profile := t.TempDir()
	h, err := newHostRuntime(profile)
	if err != nil {
		t.Fatal(err)
	}
	status, err := h.handle(t.Context(), hostcontrol.Command{Operation: "status"})
	if err != nil || !status.Running || status.Configured || status.Status != nil {
		t.Fatal(status, err)
	}
	if _, err = os.Stat(filepath.Join(profile, "remote.v2.json")); !os.IsNotExist(err) {
		t.Fatal("status created identity", err)
	}
	if h.app.Projects.Current != "" || h.app.Projects.File != filepath.Join(profile, "projects.json") {
		t.Fatal("desktop/launch profile leaked")
	}
	for _, invalid := range []remote.Settings{
		{Name: "Host", Mode: "lan", Port: 0},
		{Name: "Host", Mode: "relay", Enabled: true, Port: 48438, Relay: "relay.invalid:443"},
	} {
		if _, err = h.handle(t.Context(), hostcontrol.Command{Operation: "configure", Settings: invalid}); err == nil {
			t.Fatal("accepted invalid initial settings")
		}
		status, err = h.handle(t.Context(), hostcontrol.Command{Operation: "status"})
		if err != nil || status.Configured || status.Status != nil {
			t.Fatal("failed first configuration reported configured", err)
		}
		if _, err = os.Stat(h.path); !os.IsNotExist(err) {
			t.Fatal("failed first configuration persisted an identity", err)
		}
	}
	status, err = h.handle(t.Context(), hostcontrol.Command{Operation: "configure", Settings: remote.Settings{Name: "Host", Mode: "lan", Port: 48438}})
	if err != nil {
		t.Fatal(err)
	}
	id := status.Status.Self.ID
	h.close()
	h, err = newHostRuntime(profile)
	if err != nil {
		t.Fatal(err)
	}
	defer h.close()
	status, err = h.handle(t.Context(), hostcontrol.Command{Operation: "status"})
	if err != nil || status.Status.Self.ID != id {
		t.Fatal("identity changed", err)
	}
	if _, err = h.handle(t.Context(), hostcontrol.Command{Operation: "arbitrary"}); err == nil {
		t.Fatal("unknown management command")
	}
}

func TestRemotePairedWorkspaceControls(t *testing.T) {
	h, err := newHostRuntime(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer h.close()
	defer StopAutomations(h.app)
	defer StopOrchestrations(h.app)
	router := newRemoteRouter(h.app)
	defer router.Detach("paired")
	call := func(method string, args ...any) json.RawMessage {
		t.Helper()
		raw, _ := json.Marshal(args)
		value, err := router.Handle(t.Context(), "paired", method, raw)
		if err != nil {
			t.Fatalf("%s: %v", method, err)
		}
		if value == nil {
			return json.RawMessage("null")
		}
		return value.(json.RawMessage)
	}
	project, err := CanonicalPath(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	call("addProject", project)
	prefs := OrchestrationPreferences{NestedWorkerMaxDepth: 3, WorkerAutoReleaseEnabled: true}
	var saved OrchestrationPreferences
	if err := json.Unmarshal(call("saveOrchestrationPreferences", prefs), &saved); err != nil || saved.Revision != 1 {
		t.Fatal(saved, err)
	}
	config := AutomationConfig{Name: "远程检查", Prompt: "检查项目", ProjectPath: project, WorkspaceMode: "existing", WorkspacePath: project, Agent: "claude", Surface: "chat", Rule: "0 9 * * *", Timezone: "UTC", PrecheckTimeoutSeconds: 60}
	var task Automation
	if err := json.Unmarshal(call("saveAutomation", "", 0, config), &task); err != nil || task.ID == "" {
		t.Fatal(task, err)
	}
	if err := json.Unmarshal(call("setAutomationEnabled", task.ID, task.Revision, true), &task); err != nil || !task.Config.Enabled {
		t.Fatal(task, err)
	}
	call("deleteAutomation", task.ID, task.Revision)
	call("acceptance.inbox")
	raw, _ := json.Marshal([]string{"missing", "missing"})
	if _, err := router.Handle(t.Context(), "paired", "acceptance.read", raw); !errors.Is(err, errRunGone) {
		t.Fatal("paired acceptance did not reach host scope", err)
	}
	var list AutomationList
	if err := json.Unmarshal(call("listAutomations"), &list); err != nil || len(list.Automations) != 0 {
		t.Fatal(list, err)
	}
	// Task control reaches the host's domain validation, without a separate
	// remote feature grant. No run is started with an invalid identifier.
	for _, method := range []string{"cancelOrchestration", "answerWorker", "holdOrchestrationTask", "runAutomation"} {
		args := map[string][]any{"cancelOrchestration": {"missing", ""}, "answerWorker": {"missing", "w", "e", "allow", ""}, "holdOrchestrationTask": {"missing", "t", true}, "runAutomation": {"missing", 1, ""}}
		raw, _ := json.Marshal(args[method])
		if _, err := router.Handle(t.Context(), "paired", method, raw); err == nil || errors.Is(err, errRemoteUnsupported) {
			t.Fatal(method, err)
		}
	}
}

func TestRemoteBufferedDiscussionRetainsResultAndStops(t *testing.T) {
	h, err := newHostRuntime(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer h.close()
	router := newRemoteRouter(h.app)
	w := router.owner(t.Context(), "paired")
	defer router.Detach("paired")
	id := "discussion-stream-123456789"
	started := make(chan struct{})
	release := make(chan struct{})
	run := func(ctx context.Context, send func(TurnUpdate) error) (TurnResult, error) {
		if workspaceWindowID(ctx) != w.id || ctx.Value(remoteOwnerKey{}) != w {
			return TurnResult{}, errors.New("lost remote owner")
		}
		if err := send(TurnUpdate{Delta: "规划输出"}); err != nil {
			return TurnResult{}, err
		}
		close(started)
		select {
		case <-ctx.Done():
			return TurnResult{}, ctx.Err()
		case <-release:
			return TurnResult{Proposal: &OrchestrationProposal{PreviewID: "retained"}}, nil
		}
	}
	if err := w.startBufferedTurn(id, TurnRequest{Prompt: "规划"}, false, run, h.app); err != nil {
		t.Fatal(err)
	}
	<-started
	batch, err := w.readTurn(t.Context(), id, 0)
	if err != nil || len(batch.Updates) != 1 || batch.Updates[0].Delta != "规划输出" {
		t.Fatal(batch, err)
	}
	close(release)
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	batch, err = w.readTurn(ctx, id, batch.Next)
	if err != nil || !batch.Done || batch.Result.Proposal == nil || batch.Result.Proposal.PreviewID != "retained" {
		t.Fatal(batch, err)
	}
	// Replaying the retained result never invokes the provider again.
	batch, err = w.readTurn(ctx, id, 0)
	if err != nil || !batch.Done || len(batch.Updates) != 1 {
		t.Fatal(batch, err)
	}
	id = "discussion-cancel-123456789"
	if err := w.startBufferedTurn(id, TurnRequest{}, false, func(ctx context.Context, _ func(TurnUpdate) error) (TurnResult, error) {
		<-ctx.Done()
		return TurnResult{}, ctx.Err()
	}, h.app); err != nil {
		t.Fatal(err)
	}
	if err := w.stopTurn(id); err != nil {
		t.Fatal(err)
	}
	batch, err = w.readTurn(ctx, id, 0)
	if err != nil || !batch.Done || !batch.Result.Interrupted || batch.Failure != "" {
		t.Fatal(batch, err)
	}
}
func TestRemoteBrowseOutsideRegisteredProjects(t *testing.T) {
	profile := t.TempDir()
	h, err := newHostRuntime(profile)
	if err != nil {
		t.Fatal(err)
	}
	defer h.close()
	other := t.TempDir()
	hidden := filepath.Join(other, ".隐藏 文件夹")
	if err = os.Mkdir(hidden, 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(other, "文件.txt"), []byte("visible"), 0600); err != nil {
		t.Fatal(err)
	}
	router := newRemoteRouter(h.app)
	raw, _ := json.Marshal([]any{other, 0})
	result, err := router.Handle(context.Background(), "paired", "browseDirectory", raw)
	if err != nil {
		t.Fatal(err)
	}
	var page RemoteDirectory
	if err = json.Unmarshal(result.(json.RawMessage), &page); err != nil {
		t.Fatal(err)
	}
	if len(page.Entries) != 2 || len(page.Roots) == 0 {
		t.Fatal(page)
	}
	found := false
	for _, entry := range page.Entries {
		if entry.Name == ".隐藏 文件夹" && entry.Directory {
			found = true
		}
	}
	if !found {
		t.Fatal("hidden directory filtered")
	}
	raw, _ = json.Marshal([]string{hidden})
	if _, err = router.Handle(t.Context(), "paired", "addProject", raw); err != nil {
		t.Fatal(err)
	}
	if h.app.Projects.Current != "" {
		t.Fatal("remote changed primary project")
	}
	if h.app.mobile.grants["paired"] == "" || h.app.mobile.chatGrants["paired"] == "" {
		t.Fatal("paired peer needed extra feature delegation")
	}
	for _, method := range []string{"PrepareHostSetup", "configure", "Secret"} {
		if _, err = router.Handle(t.Context(), "paired", method, json.RawMessage("[]")); err == nil {
			t.Fatal("unlisted method", method)
		}
	}
	router.Detach("paired")
	if h.app.mobile.grants["paired"] != "" || h.app.mobile.chatGrants["paired"] != "" {
		t.Fatal("revocation retained control tokens")
	}
	if _, err = browseRemoteDirectory(t.Context(), "relative", 0); err == nil {
		t.Fatal("relative host path")
	}
	if _, err = browseRemoteDirectory(t.Context(), other, -1); err == nil {
		t.Fatal("negative offset")
	}
}
