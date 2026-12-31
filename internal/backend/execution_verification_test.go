package backend

import (
	"context"
	"github.com/egoist/mygo"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"ttjl/work/internal/plugins/protocol"
)

func verificationFixture(t *testing.T) (*AppService, *OrchestrationRun, string) {
	t.Helper()
	s, dir := githubFixture(t)
	if _, err := Git(t.Context(), dir, "init", "-b", "main"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ListOrchestrations(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { StopOrchestrations(s) })
	c := OrchestrationRequest{ProjectPath: dir, WorkspacePath: dir, RequestID: "verification_test", Mode: "graph", Concurrency: 1, Tasks: []WorkerTask{{Agent: "codex", Surface: "chat", Verification: &TaskVerification{Artifacts: []VerificationArtifact{{Path: "report.json", Nonempty: true, Format: "json"}}, Manual: true}}}}
	target, err := s.orchestrationTarget(t.Context(), c)
	if err != nil {
		t.Fatal(err)
	}
	s.captureAcceptance(t.Context(), "run_verify", "dispatch_verify", workerEnvironment{target, "main"})
	if err := os.WriteFile(filepath.Join(dir, "report.json"), []byte("{\"ok\":true}"), 0600); err != nil {
		t.Fatal(err)
	}
	s.finishAcceptance("run_verify", "dispatch_verify")
	r := &OrchestrationRun{ID: "run_verify", Depth: 1, CreatedAt: 1, Status: "waiting", Config: c, Execution: &ExecutionRunSource{PluginKey: "local.md", PluginAPI: new(protocol.Number()), TopicID: "md_test", Scope: ExecutionScope{ProjectPath: dir, WorkspacePath: dir, Branch: "main", Identity: target.identity}}, Tasks: []OrchestrationTask{{ID: "task_verify", TargetIdentity: target.identity, Branch: "main"}}, Workers: []OrchestrationWorker{{ID: "worker_verify", TaskID: "task_verify", DispatchID: "dispatch_verify", Status: "completed", StartedAt: 1, CompletedAt: 2, Identity: target.identity, Branch: "main", WorkspacePath: dir}}}
	s.orchestration.runs[r.ID] = r
	return s, r, dir
}
func TestVerificationArtifactsManualStaleAndReceipts(t *testing.T) {
	s, r, dir := verificationFixture(t)
	v := s.checkTaskVerification(t.Context(), r.snapshot(), 0)
	if v.Status != "waiting_human" || v.Version == "" || len(v.Evidence) != 1 || !v.Evidence[0].Passed {
		t.Fatalf("%+v", v)
	}
	v.Revision = 3
	r.Workers[0].Verification = &v
	p := VerificationOperation{Ref: ExecutionTaskRef{r.ID, r.Tasks[0].ID, r.Workers[0].DispatchID}, Version: v.Version, Revision: 3, RequestID: "decide_1", Pass: true, Reason: "reviewed"}
	if _, err := s.executionVerification(t.Context(), "other.plugin", "read", p); err == nil {
		t.Fatal("cross-plugin read")
	}
	if _, err := s.executionVerification(t.Context(), "local.md", "decide", p); err == nil {
		t.Fatal("background decision")
	}
	ctx := context.WithValue(t.Context(), executionCallerKey{}, executionCaller{key: "local.md", native: &mygo.Window{}})
	bad := p
	bad.Revision++
	if _, err := s.executionVerification(ctx, "local.md", "decide", bad); err == nil {
		t.Fatal("stale revision accepted")
	}
	got, err := s.executionVerification(ctx, "local.md", "decide", p)
	if err != nil || got.Status != "passed" {
		t.Fatal(got, err)
	}
	if _, err = s.executionVerification(ctx, "local.md", "decide", p); err != nil {
		t.Fatal("lost reply not idempotent", err)
	}
	p.Pass = false
	if _, err = s.executionVerification(ctx, "local.md", "decide", p); err == nil {
		t.Fatal("receipt reused for different decision")
	}
	r.CompletedAt = 0
	r.Workers[0].Verification = &VerificationRecord{DispatchID: r.Workers[0].DispatchID, Version: v.Version, Revision: 9, Status: "waiting_human"}
	_ = os.WriteFile(filepath.Join(dir, "report.json"), []byte("changed"), 0600)
	p.Pass = true
	p.Revision = 9
	p.RequestID = "decide_2"
	if _, err = s.executionVerification(ctx, "local.md", "decide", p); err == nil || r.Workers[0].Verification.Status != "stale" {
		t.Fatal("changed delivery accepted", err)
	}
}
func TestVerificationGatesDependenciesAndRecovery(t *testing.T) {
	s, r, _ := verificationFixture(t)
	r.Config.Tasks = append(r.Config.Tasks, WorkerTask{DependsOn: []int{0}})
	r.Tasks = append(r.Tasks, OrchestrationTask{ID: "task_next"})
	r.Workers = append(r.Workers, newWorker("task_next"))
	for _, status := range []string{"pending", "running", "waiting_human", "interrupted", "stale"} {
		r.Workers[0].Verification = &VerificationRecord{DispatchID: "dispatch_verify", Status: status, Revision: 1}
		if ok, failed := r.dependencies(1); ok || failed {
			t.Fatalf("%s unlocked dependency", status)
		}
	}
	r.Workers[0].Verification.Status = "failed"
	if ok, failed := r.dependencies(1); ok || !failed {
		t.Fatal("failure not propagated")
	}
	r.Config.Tasks[1].When = "failure"
	if ok, failed := r.dependencies(1); !ok || failed {
		t.Fatal("failure branch not ready")
	}
	r.Workers[0].Verification.Status = "passed"
	r.Config.Tasks[1].When = ""
	if ok, failed := r.dependencies(1); !ok || failed {
		t.Fatal("passed gate remained blocked")
	}
	r.Workers[0].Verification.DispatchID = "old_dispatch"
	if ok, _ := r.dependencies(1); ok {
		t.Fatal("old attempt unlocked dependency")
	}
	r.Workers[0].Verification = &VerificationRecord{DispatchID: "dispatch_verify", Status: "running", Revision: 1}
	s.orchestration.mu.Lock()
	err := s.orchestration.recover(r, false)
	s.orchestration.mu.Unlock()
	if err != nil || r.CompletedAt != 0 || r.Workers[0].Verification.Status != "interrupted" {
		t.Fatal(r, err)
	}
}
func TestVerificationArgvAndContentVersion(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX argv fixture")
	}
	s, r, dir := verificationFixture(t)
	literal := "$(touch SHOULD_NOT_EXIST); literal"
	r.Config.Tasks[0].Verification = &TaskVerification{Commands: []VerificationCommand{{Argv: []string{"/usr/bin/printf", "%s", literal}, TimeoutSeconds: 2}}}
	result := s.checkTaskVerification(t.Context(), r.snapshot(), 0)
	if result.Status != "passed" || result.Evidence[0].Detail != literal {
		t.Fatal(result)
	}
	if _, err := os.Stat(filepath.Join(dir, "SHOULD_NOT_EXIST")); !os.IsNotExist(err) {
		t.Fatal("shell interpolation")
	}
	_ = os.WriteFile(filepath.Join(dir, "report.json"), []byte("{}"), 0600)
	if result = s.checkTaskVerification(t.Context(), r.snapshot(), 0); result.Status != "stale" {
		t.Fatal(result)
	}
}
func TestVerificationValidationAndGrantIsolation(t *testing.T) {
	for _, path := range []string{"../secret", "/etc/passwd", "x/../file", "a\\b", ".", "C:/file"} {
		if validateVerification(&TaskVerification{Artifacts: []VerificationArtifact{{Path: path}}}) == nil {
			t.Fatal(path)
		}
	}
	if validateVerification(&TaskVerification{Commands: []VerificationCommand{{Argv: []string{"echo"}, TimeoutSeconds: 0}}}) == nil {
		t.Fatal("no command timeout")
	}
	r := &OrchestrationRun{Config: OrchestrationRequest{}, Grants: []WorkerGrant{{TargetIdentity: "checkout", Branch: "main", Spec: WorkerTask{Agent: "codex", Surface: "chat", Verification: &TaskVerification{Manual: true}}}}}
	task := WorkerTask{Agent: "codex", Surface: "chat", Verification: &TaskVerification{Commands: []VerificationCommand{{Argv: []string{"unapproved"}, TimeoutSeconds: 1}}}}
	if r.approved(task, OrchestrationTask{TargetIdentity: "checkout", Branch: "main"}) {
		t.Fatal("grant authorized new check command")
	}
	text := strings.Repeat("x", 9000)
	if validateVerification(&TaskVerification{Commands: []VerificationCommand{{Argv: []string{"echo", text}, TimeoutSeconds: 1}}}) == nil {
		t.Fatal("unbounded argv")
	}
}

func TestVerificationRetainsLegacyBranchSemantics(t *testing.T) {
	for _, status := range []string{"failed", "cancelled", "unconfirmed", "skipped", "completed"} {
		r := OrchestrationRun{Config: OrchestrationRequest{Tasks: []WorkerTask{{}, {When: "failure", DependsOn: []int{0}}}}, Workers: []OrchestrationWorker{{Status: status, CompletedAt: 1}, {}}}
		ok, _ := r.dependencies(1)
		if ok != (status == "failed") {
			t.Fatal("legacy failure branch changed", status, ok)
		}
	}
}

func TestVerificationCannotReviveCancelledRun(t *testing.T) {
	s, r, _ := verificationFixture(t)
	r.Workers[0].Verification = &VerificationRecord{DispatchID: "dispatch_verify", Status: "waiting_human", Revision: 1}
	ctx := context.WithValue(t.Context(), executionCallerKey{}, executionCaller{key: "local.md", native: &mygo.Window{}})
	s.orchestration.execution(r.ID)
	service := &ExecutionService{app: s, pluginKey: "local.md"}
	if err := service.ControlTask(ctx, ExecutionControl{Action: "stopRun", Ref: ExecutionTaskRef{r.ID, r.Tasks[0].ID, "dispatch_verify"}}); err != nil {
		t.Fatal(err)
	}
	completedAt := r.CompletedAt
	if r.Status != "cancelled" || completedAt == 0 {
		t.Fatal("manual wait could not be stopped")
	}
	s.orchestration.mu.Lock()
	err := s.orchestration.recover(r, false)
	s.orchestration.mu.Unlock()
	if err != nil || r.Status != "cancelled" || r.CompletedAt != completedAt {
		t.Fatal("recovery revived stopped run", r, err)
	}
	p := VerificationOperation{Ref: ExecutionTaskRef{r.ID, r.Tasks[0].ID, "dispatch_verify"}, Revision: 1, RequestID: "revive", Pass: true}
	if _, err = s.executionVerification(ctx, "local.md", "decide", p); err == nil {
		t.Fatal("decision revived stopped run")
	}
}

func TestVerificationFailedCheckCannotRecoverAsSuccess(t *testing.T) {
	s, r, _ := verificationFixture(t)
	r.Status = "running"
	r.Workers[0].Verification = &VerificationRecord{DispatchID: "dispatch_verify", Status: "failed", Revision: 1}
	s.orchestration.mu.Lock()
	err := s.orchestration.recover(r, false)
	s.orchestration.mu.Unlock()
	if err != nil || r.Status != "failed" || r.CompletedAt == 0 || r.Workers[0].Verification.Status != "failed" {
		t.Fatal("failed verification recovered as success", r.Status, err)
	}
}

func TestVerificationFailureCannotBeManuallyPassed(t *testing.T) {
	s, r, dir := verificationFixture(t)
	_ = os.WriteFile(filepath.Join(dir, "report.json"), []byte("invalid json"), 0600)
	s.finishAcceptance(r.ID, "dispatch_verify")
	v := s.checkTaskVerification(t.Context(), r.snapshot(), 0)
	if v.Status != "failed" {
		t.Fatal(v)
	}
	v.Revision = 1
	r.Workers[0].Verification = &v
	ctx := context.WithValue(t.Context(), executionCallerKey{}, executionCaller{key: "local.md", native: &mygo.Window{}})
	p := VerificationOperation{Ref: ExecutionTaskRef{r.ID, r.Tasks[0].ID, "dispatch_verify"}, Version: v.Version, Revision: 1, RequestID: "override", Pass: true}
	if _, err := s.executionVerification(ctx, "local.md", "decide", p); err == nil {
		t.Fatal("manual decision overrode automatic failure")
	}
	p.Ref.DispatchID = "previous_dispatch"
	if _, err := s.executionVerification(ctx, "local.md", "read", p); err == nil {
		t.Fatal("previous dispatch accepted")
	}
}

func TestVerificationCommandBoundsAndWorkspaceReservation(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX command fixture")
	}
	s, r, _ := verificationFixture(t)
	r.Config.Tasks[0].Verification = &TaskVerification{Commands: []VerificationCommand{{Argv: []string{"/usr/bin/printf", "%070000d", "0"}, TimeoutSeconds: 2}}}
	v := s.checkTaskVerification(t.Context(), r.snapshot(), 0)
	if v.Status != "passed" || len(v.Evidence[0].Detail) > 66000 || !strings.Contains(v.Evidence[0].Detail, "truncated") {
		t.Fatal(v.Status, len(v.Evidence[0].Detail))
	}
	r.Config.Tasks[0].Verification.Commands[0] = VerificationCommand{Argv: []string{"/bin/sleep", "5"}, TimeoutSeconds: 1}
	v = s.checkTaskVerification(t.Context(), r.snapshot(), 0)
	if v.Status != "failed" || v.Evidence[0].Passed {
		t.Fatal("timed out command passed", v)
	}
	r.Workers[0].Verification = &VerificationRecord{DispatchID: "dispatch_verify", Status: "running"}
	other := r.snapshot()
	other.ID = "run_other"
	if !s.orchestration.workspaceBusy(&other, 0) {
		t.Fatal("verification did not reserve checkout")
	}
	r.Workers[0].Verification.Status = "waiting_human"
	if s.orchestration.workspaceBusy(&other, 0) {
		t.Fatal("manual wait retained checkout")
	}
	snap := r.snapshot()
	snap.Config.Tasks[0].Verification.Commands[0].Argv[0] = "changed"
	if r.Config.Tasks[0].Verification.Commands[0].Argv[0] == "changed" {
		t.Fatal("snapshot shared verification argv")
	}
}
