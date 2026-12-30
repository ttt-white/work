package backend

import (
	"context"
	"fmt"
	"github.com/egoist/mygo"
	"slices"
	"testing"
)

func recoveryGraphFixture(t *testing.T) (*AppService, *OrchestrationRun) {
	t.Helper()
	s, r, _ := verificationFixture(t)
	manual := &TaskVerification{Manual: true}
	r.Config.Tasks = []WorkerTask{
		{Agent: "codex", Surface: "chat", Verification: manual},
		{Agent: "codex", Surface: "chat", When: "failure", DependsOn: []int{0}, Verification: manual},
		{Agent: "codex", Surface: "chat", DependsOn: []int{1}, Verification: manual},
		{Agent: "codex", Surface: "chat", When: "any_success", DependsOn: []int{0, 2}, RecoveryOf: []int{0, 1, 2}},
		{Agent: "codex", Surface: "chat", DependsOn: []int{3}, Verification: manual},
	}
	r.Workers = nil
	r.Tasks = nil
	for i := range r.Config.Tasks {
		id := fmt.Sprintf("task_%d", i)
		r.Tasks = append(r.Tasks, OrchestrationTask{ID: id})
		r.Workers = append(r.Workers, newWorker(id))
	}
	if err := validateRecoveryTasks(r.Config); err != nil {
		t.Fatal(err)
	}
	return s, r
}
func finishRecoveryNode(t *testing.T, r *OrchestrationRun, i int, outcome string) {
	t.Helper()
	ready, _ := r.readyTasks()
	if !slices.Contains(ready, i) {
		t.Fatalf("node %d not ready: %v", i, ready)
	}
	w := &r.Workers[i]
	w.StartedAt = 1
	w.CompletedAt = 2
	w.Status = "completed"
	w.Outcome = "succeeded"
	w.DispatchID = fmt.Sprintf("dispatch_%d", i)
	if outcome == "execution_failed" {
		w.Status = "failed"
		w.Outcome = "failed"
	}
	if r.Config.Tasks[i].Verification != nil {
		status := "passed"
		if outcome == "verification_failed" {
			status = "failed"
		}
		w.Verification = &VerificationRecord{DispatchID: w.DispatchID, Status: status, Revision: 1}
	}
	r.Tasks[i].Status = w.Status
}
func TestRecoveryFirstSuccessSkipsAllRepairs(t *testing.T) {
	s, r := recoveryGraphFixture(t)
	finishRecoveryNode(t, r, 0, "passed")
	ready, _ := r.readyTasks()
	if !slices.Contains(ready, 3) || r.Workers[1].Status != "skipped" || r.Workers[2].Status != "skipped" {
		t.Fatal(ready, r.Workers)
	}
	finishRecoveryNode(t, r, 3, "passed")
	finishRecoveryNode(t, r, 4, "passed")
	s.orchestration.mu.Lock()
	s.scheduleLocked(r)
	s.orchestration.mu.Unlock()
	if r.Status != "completed" || r.CompletedAt == 0 {
		t.Fatal(r.Status)
	}
}
func TestRecoveryUsesPassedVerificationAndPreservesFailedAttempt(t *testing.T) {
	for _, failure := range []string{"execution_failed", "verification_failed"} {
		t.Run(failure, func(t *testing.T) {
			s, r := recoveryGraphFixture(t)
			finishRecoveryNode(t, r, 0, failure)
			finishRecoveryNode(t, r, 1, "passed")
			finishRecoveryNode(t, r, 2, "passed")
			if ok, _ := r.dependencies(4); ok {
				t.Fatal("downstream bypassed collector")
			}
			finishRecoveryNode(t, r, 3, "passed")
			finishRecoveryNode(t, r, 4, "passed")
			s.orchestration.mu.Lock()
			s.scheduleLocked(r)
			s.orchestration.mu.Unlock()
			if r.Status != "completed" || !r.recoveryHandled(0) {
				t.Fatal(r.Status)
			}
			if failure == "verification_failed" && (r.Workers[0].Outcome != "succeeded" || r.Workers[0].Verification.Status != "failed") {
				t.Fatal("failed verification history was erased")
			}
		})
	}
}
func TestRecoveryExhaustionAndRepairFailureNeverUnlockDownstream(t *testing.T) {
	for _, repairFails := range []bool{false, true} {
		t.Run(fmt.Sprint(repairFails), func(t *testing.T) {
			s, r := recoveryGraphFixture(t)
			finishRecoveryNode(t, r, 0, "verification_failed")
			if repairFails {
				finishRecoveryNode(t, r, 1, "execution_failed")
			} else {
				finishRecoveryNode(t, r, 1, "passed")
				finishRecoveryNode(t, r, 2, "verification_failed")
			}
			ready, _ := r.readyTasks()
			if slices.Contains(ready, 3) || slices.Contains(ready, 4) || r.Workers[3].Status != "failed" {
				t.Fatal(ready, r.Workers)
			}
			s.orchestration.mu.Lock()
			s.scheduleLocked(r)
			s.orchestration.mu.Unlock()
			if r.Status != "failed" || r.recoveryHandled(0) {
				t.Fatal(r.Status)
			}
		})
	}
}
func TestRecoveryWaitsForHumanAndSurvivesRestart(t *testing.T) {
	s, r := recoveryGraphFixture(t)
	finishRecoveryNode(t, r, 0, "passed")
	r.Workers[0].Verification.Status = "waiting_human"
	if ready, _ := r.readyTasks(); len(ready) > 0 {
		t.Fatal("manual gate bypassed", ready)
	}
	r.Workers[0].Verification.Status = "failed"
	dispatch := r.Workers[0].DispatchID
	s.orchestration.mu.Lock()
	err := s.orchestration.recover(r, false)
	s.orchestration.mu.Unlock()
	ready, _ := r.readyTasks()
	if err != nil || len(r.Config.Tasks) != 5 || r.CompletedAt != 0 || r.Workers[0].DispatchID != dispatch || !slices.Contains(ready, 1) {
		t.Fatal(r.Status, ready, err)
	}
	r.Workers[1].Status = "unconfirmed"
	r.Workers[1].CompletedAt = 2
	r.Config.Tasks[2].When = "failure"
	if ok, _ := r.dependencies(2); ok {
		t.Fatal("unknown outcome triggered automatic repair")
	}
}
func TestRecoveryMetadataCannotCoverUnrelatedWorkOrExpandGrant(t *testing.T) {
	_, r := recoveryGraphFixture(t)
	r.Config.Tasks[3].RecoveryOf = append(r.Config.Tasks[3].RecoveryOf, 4)
	if validateRecoveryTasks(r.Config) == nil {
		t.Fatal("collector covered downstream")
	}
	r.Config.Tasks[3].RecoveryOf = []int{0, 1, 2}
	r.Config.Tasks[3].AllowEdits = true
	if validateRecoveryTasks(r.Config) == nil {
		t.Fatal("collector obtained write grant")
	}
}

func TestRecoveryRestoresSuccessfulCollectorAfterCrash(t *testing.T) {
	s, r := recoveryGraphFixture(t)
	finishRecoveryNode(t, r, 0, "verification_failed")
	finishRecoveryNode(t, r, 1, "passed")
	finishRecoveryNode(t, r, 2, "passed")
	finishRecoveryNode(t, r, 3, "passed")
	finishRecoveryNode(t, r, 4, "passed")
	r.Status = "running"
	r.CompletedAt = 0
	s.orchestration.mu.Lock()
	err := s.orchestration.recover(r, false)
	s.orchestration.mu.Unlock()
	if err != nil || r.Status != "completed" || r.CompletedAt == 0 || r.Workers[0].Verification.Status != "failed" {
		t.Fatal(r.Status, err)
	}
}

func TestRecoverySkippedRetryDoesNotTriggerAnotherRepair(t *testing.T) {
	_, r := recoveryGraphFixture(t)
	base := r.Config.Tasks[0]
	repair := r.Config.Tasks[1]
	repair.DependsOn = []int{2}
	retry := base
	retry.DependsOn = []int{3}
	collector := r.Config.Tasks[3]
	collector.DependsOn = []int{0, 2, 4}
	collector.RecoveryOf = []int{0, 1, 2, 3, 4}
	r.Config.Tasks = append(append([]WorkerTask{}, r.Config.Tasks[:3]...), repair, retry, collector)
	r.Workers = nil
	r.Tasks = nil
	for i := range r.Config.Tasks {
		id := fmt.Sprintf("task_%d", i)
		r.Tasks = append(r.Tasks, OrchestrationTask{ID: id})
		r.Workers = append(r.Workers, newWorker(id))
	}
	finishRecoveryNode(t, r, 0, "verification_failed")
	finishRecoveryNode(t, r, 1, "execution_failed")
	ready, _ := r.readyTasks()
	if len(ready) != 0 || r.Workers[3].Status != "skipped" || r.Workers[4].Status != "skipped" || r.Workers[5].Status != "failed" {
		t.Fatal(ready, r.Workers)
	}
}

func TestRecoveryRecheckResetsUnstartedCollector(t *testing.T) {
	s, r := recoveryGraphFixture(t)
	finishRecoveryNode(t, r, 0, "verification_failed")
	finishRecoveryNode(t, r, 1, "verification_failed")
	r.readyTasks()
	if r.Workers[2].Status != "skipped" || r.Workers[3].Status != "failed" || r.Workers[3].StartedAt != 0 {
		t.Fatal(r.Workers)
	}
	ctx := context.WithValue(t.Context(), executionCallerKey{}, executionCaller{key: "local.md", native: &mygo.Window{}})
	v := r.Workers[1].Verification
	p := VerificationOperation{Ref: ExecutionTaskRef{r.ID, r.Tasks[1].ID, r.Workers[1].DispatchID}, Version: v.Version, Revision: v.Revision, RequestID: "repair_recheck"}
	if _, err := s.executionVerification(ctx, "local.md", "retry", p); err != nil {
		t.Fatal(err)
	}
	s.orchestration.mu.Lock()
	defer s.orchestration.mu.Unlock()
	if r.Workers[2].Status != "queued" || r.Workers[3].Status != "queued" || r.Workers[4].Status != "queued" {
		t.Fatal("derived failure survived recheck", r.Workers)
	}
}
