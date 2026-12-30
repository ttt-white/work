package backend

import (
	"errors"
	"slices"
)

// Recovery collectors are ordinary read-only graph workers. They can run only
// after every candidate terminates and at least one has passed its own checks.
func validateRecoveryTasks(c OrchestrationRequest) error {
	for i, t := range c.Tasks {
		if t.When == "any_success" && len(t.DependsOn) == 0 {
			return errors.New("成功汇合需要候选前置任务")
		}
		if len(t.RecoveryOf) == 0 {
			continue
		}
		if t.When != "any_success" || t.needsExclusiveAccess() || t.Verification != nil {
			return errors.New("恢复汇合必须为只读 any_success 任务，并复用候选任务的验收结果")
		}
		seen := map[int]bool{}
		for _, j := range t.RecoveryOf {
			if j < 0 || j >= len(c.Tasks) || seen[j] || !c.dependsOn(i, j) {
				return errors.New("恢复汇合只能覆盖无重复的前置任务")
			}
			seen[j] = true
		}
		for _, j := range t.DependsOn {
			if !seen[j] {
				return errors.New("恢复汇合必须覆盖全部成功候选")
			}
		}
	}
	return nil
}
func (r *OrchestrationRun) recoveryIdle(i int) bool {
	if r.Config.Tasks[i].When != "any_success" {
		return false
	}
	for _, j := range r.Config.Tasks[i].DependsOn {
		if r.Workers[j].Status != "skipped" {
			return false
		}
	}
	return true
}
func (r *OrchestrationRun) recoveryHandled(i int) bool {
	for j, t := range r.Config.Tasks {
		if !slices.Contains(t.RecoveryOf, i) {
			continue
		}
		done, failed := r.verificationState(j)
		if done && !failed && r.Workers[j].Status == "completed" || r.Workers[j].Status == "skipped" && r.recoveryIdle(j) {
			return true
		}
	}
	return false
}

func (r *OrchestrationRun) recoveredGraphSuccessful() bool {
	for i, w := range r.Workers {
		if r.recoveryHandled(i) || w.Status == "skipped" && (r.Config.Tasks[i].When == "failure" || r.Config.Tasks[i].When == "any_success") {
			continue
		}
		done, failed := r.verificationState(i)
		if !done || failed || w.Status != "completed" {
			return false
		}
	}
	return true
}
