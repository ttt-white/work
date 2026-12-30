package backend

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// AcceptanceService is bound locally and explicitly routed for paired peers.
type AcceptanceService struct{ app *AppService }

func NewAcceptanceService(s *AppService) *AcceptanceService { return &AcceptanceService{s} }

type acceptanceManager struct{ jobs map[string]context.CancelFunc }

func (m *acceptanceManager) busy(id string) bool {
	for key := range m.jobs {
		if strings.HasPrefix(key, id+"/") {
			return true
		}
	}
	return false
}

type acceptanceBaseline struct {
	Version                        int
	Path, Project, Identity, Error string
	Base, Delivered                acceptanceTree
}
type AcceptanceAttempt struct {
	Review     *ReviewReport     `json:"review,omitempty"`
	Revision   int               `json:"revision"`
	Version    string            `json:"version"`
	Status     string            `json:"status"`
	StartedAt  int64             `json:"startedAt"`
	FinishedAt int64             `json:"finishedAt"`
	Commands   []string          `json:"commands"`
	Checks     []AutomationCheck `json:"checks"`
	Decision   string            `json:"decision"`
	Reason     string            `json:"reason"`
	DecidedAt  int64             `json:"decidedAt"`
}
type acceptanceHistory struct {
	Version  int
	Attempts []AcceptanceAttempt
}
type acceptanceSettings struct {
	Version  int
	Commands []string
}
type AcceptanceRecord struct {
	DispatchID string              `json:"dispatchId"`
	Head       string              `json:"head"`
	Branch     string              `json:"branch"`
	Existing   []string            `json:"existing"`
	Files      []AcceptanceFile    `json:"files"`
	Patch      string              `json:"patch"`
	Truncated  bool                `json:"truncated"`
	Commands   []string            `json:"commands"`
	Attempts   []AcceptanceAttempt `json:"attempts"`
	Status     string              `json:"status"`
	Version    string              `json:"version"`
	Revision   int                 `json:"revision"`
	Delivered  string              `json:"delivered"`
	Warning    string              `json:"warning"`
}
type AcceptanceTarget struct {
	RunID      string `json:"runId"`
	DispatchID string `json:"dispatchId"`
	Version    string `json:"version"`
	Revision   int    `json:"revision"`
}

var errAcceptanceChanged = errors.New("交付版本或验收记录已变化，请刷新后重新核对")

func saveAcceptance(file string, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return writeAppSettings(file, data)
}
func readAcceptance(file string, value any) error {
	data, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, value)
}

type acceptanceScope struct {
	key, dir, settings string
	baseline           acceptanceBaseline
	worker             OrchestrationWorker
}

func (a *AcceptanceService) scope(ctx context.Context, id, dispatch string) (acceptanceScope, error) {
	var sc acceptanceScope
	if !a.app.workspaceServiceContext(ctx) {
		return sc, errors.New("请在当前主机的工作台验收")
	}
	if !validAutomationID(id) || !validAutomationID(dispatch) {
		return sc, errWorkerGone
	}
	run, err := a.app.readRun(id, true)
	if err != nil {
		return sc, err
	}
	i := slices.IndexFunc(run.Workers, func(w OrchestrationWorker) bool { return w.DispatchID == dispatch })
	if i < 0 {
		return sc, errWorkerGone
	}
	sc.worker = run.Workers[i]
	sc.key = id + "/" + dispatch
	o := &a.app.orchestration
	sc.dir = o.orchestrationFile("acceptance", id, dispatch)
	if err = readAcceptance(filepath.Join(sc.dir, "base.json"), &sc.baseline); os.IsNotExist(err) {
		return sc, errors.New("该次执行没有 Git 基线。旧版任务或未启动的工作者仍可查看执行记录")
	} else if err != nil {
		return sc, err
	}
	b := sc.baseline
	if b.Error != "" {
		return sc, errors.New(b.Error)
	}
	project, _ := taskPaths(run.Config, run.Config.Tasks[i])
	if b.Version != 1 || b.Project != project || b.Identity != sc.worker.Identity || b.Path != sc.worker.WorkspacePath {
		return sc, errAutomationTarget
	}
	sc.settings = o.orchestrationFile("acceptance-projects", fmt.Sprintf("%x.json", sha256.Sum256([]byte(project))))
	return sc, nil
}
func (sc acceptanceScope) current(ctx context.Context, s *AppService) error {
	b := sc.baseline
	t, err := s.orchestrationTarget(ctx, OrchestrationRequest{ProjectPath: b.Project, WorkspacePath: b.Path})
	if err != nil || t.identity != b.Identity {
		return errAutomationTarget
	}
	branch, detached := CurrentBranch(ctx, b.Path)
	if branch != b.Base.Branch || detached != b.Base.Detached {
		return errAcceptanceChanged
	}
	return nil
}
func (sc acceptanceScope) history(m *acceptanceManager) (acceptanceHistory, error) {
	h := acceptanceHistory{Version: 1, Attempts: []AcceptanceAttempt{}}
	err := readAcceptance(filepath.Join(sc.dir, "history.json"), &h)
	if os.IsNotExist(err) {
		return h, nil
	}
	if err != nil || h.Version != 1 {
		return h, errors.New("无法读取此版本的验收记录")
	}
	if n := len(h.Attempts); n > 0 && h.Attempts[n-1].Status == "running" && m.jobs[sc.key] == nil {
		h.Attempts[n-1].Status = "interrupted"
		h.Attempts[n-1].FinishedAt = time.Now().UnixMilli()
		err = sc.save(h)
	}
	return h, err
}
func (sc acceptanceScope) save(h acceptanceHistory) error {
	return saveAcceptance(filepath.Join(sc.dir, "history.json"), h)
}
func (sc acceptanceScope) latest(ctx context.Context, s *AppService) (acceptanceTree, error) {
	if err := sc.current(ctx, s); err != nil {
		return acceptanceTree{}, err
	}
	g, cleanup, err := openAcceptanceGit(ctx, sc.baseline.Path, sc.dir)
	if err != nil {
		return acceptanceTree{}, err
	}
	defer cleanup()
	t, err := g.snapshot(ctx)
	if err == nil && (t.Branch != sc.baseline.Base.Branch || t.Detached != sc.baseline.Base.Detached) {
		err = errAcceptanceChanged
	}
	return t, err
}
func (a *AcceptanceService) Delivery(ctx context.Context, id, dispatch string) (AcceptanceDiff, error) {
	var d AcceptanceDiff
	sc, err := a.scope(ctx, id, dispatch)
	if err != nil {
		return d, err
	}
	err = readAcceptance(filepath.Join(sc.dir, "delivery.json"), &d)
	return d, err
}
func (a *AcceptanceService) Read(ctx context.Context, id, dispatch string) (AcceptanceRecord, error) {
	var r AcceptanceRecord
	sc, err := a.scope(ctx, id, dispatch)
	if err != nil {
		return r, err
	}
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	b := sc.baseline
	r.Head = b.Base.Head
	r.Branch = b.Base.Branch
	r.Existing = append([]string{}, b.Base.Dirty...)
	r.DispatchID = dispatch
	r.Status = "pending"
	if b.Delivered.Tree != "" {
		r.Delivered = b.Delivered.version()
	}
	current, problem := sc.latest(ctx, a.app)
	if problem == nil {
		r.Version = current.version()
	} else {
		r.Warning = problem.Error()
	}
	o := &a.app.orchestration
	o.mu.Lock()
	h, err := sc.history(&o.acceptance)
	o.mu.Unlock()
	if err != nil {
		return r, err
	}
	r.Attempts = h.Attempts
	cfg := acceptanceSettings{Version: 1, Commands: []string{}}
	if err = readAcceptance(sc.settings, &cfg); err != nil && !os.IsNotExist(err) || cfg.Version != 1 {
		return r, errors.New("无法读取此项目的验收命令")
	}
	r.Commands = cfg.Commands
	expected := r.Delivered
	if n := len(h.Attempts); n > 0 {
		last := h.Attempts[n-1]
		r.Status = last.Status
		r.Revision = last.Revision
		expected = last.Version
		if last.Decision != "" {
			r.Status = last.Decision
		}
	}
	if sc.worker.CompletedAt == 0 {
		r.Status = "working"
	} else if r.Status != "running" && (problem != nil || expected == "" || expected != r.Version) {
		r.Status = "stale"
	}
	r.Files = []AcceptanceFile{}
	if problem != nil || r.Version == r.Delivered {
		var d AcceptanceDiff
		if e := readAcceptance(filepath.Join(sc.dir, "delivery.json"), &d); e == nil {
			r.Files, r.Patch, r.Truncated = d.Files, d.Patch, d.Truncated
			return r, nil
		}
		if problem != nil {
			return r, nil
		}
	}
	if current.Tree != "" {
		g, cleanup, e := openAcceptanceGit(ctx, b.Path, sc.dir)
		if e != nil {
			return r, e
		}
		defer cleanup()
		r.Files, r.Patch, r.Truncated, err = g.difference(ctx, b.Base, current)
	}
	return r, err
}
func (a *AcceptanceService) mutate(ctx context.Context, t AcceptanceTarget, fn func(*orchestrationStore, acceptanceScope, *acceptanceHistory) error) error {
	sc, err := a.scope(ctx, t.RunID, t.DispatchID)
	if err != nil {
		return err
	}
	if sc.worker.CompletedAt == 0 {
		return errors.New("请先等待工作者结束")
	}
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	tree, err := sc.latest(ctx, a.app)
	if err != nil {
		return err
	}
	if tree.version() != t.Version {
		return errAcceptanceChanged
	}
	o := &a.app.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	r := o.runs[t.RunID]
	if r == nil || o.stopped || r.Execution != nil && r.Execution.Scheduled {
		return errRunGone
	}
	i := r.workerIndex(sc.worker.ID)
	if i < 0 || r.Workers[i].DispatchID != t.DispatchID || r.Workers[i].CompletedAt == 0 {
		return errAcceptanceChanged
	}
	if o.acceptance.jobs[sc.key] != nil {
		return errors.New("已有验收检查在执行")
	}
	h, err := sc.history(&o.acceptance)
	if err != nil {
		return err
	}
	revision := 0
	if n := len(h.Attempts); n > 0 {
		revision = h.Attempts[n-1].Revision
	}
	if revision != t.Revision {
		return errAcceptanceChanged
	}
	if err = fn(o, sc, &h); err == nil {
		o.signal()
	}
	return err
}
func (a *AcceptanceService) Start(ctx context.Context, t AcceptanceTarget, commands []string) error {
	return a.startChecks(ctx, t, commands, nil)
}
func (a *AcceptanceService) startChecks(ctx context.Context, t AcceptanceTarget, commands []string, plan *ReviewPlan) error {
	if len(commands) == 0 || len(commands) > 12 {
		return errors.New("请确认 1 至 12 条验证命令")
	}
	commands = slices.Clone(commands)
	for i, c := range commands {
		commands[i] = strings.TrimSpace(c)
		if commands[i] == "" || len(c) > 4096 || strings.ContainsAny(c, "\x00\r\n") {
			return errors.New("每条验证命令应为 1 至 4096 字节的单行文本")
		}
	}
	return a.mutate(ctx, t, func(o *orchestrationStore, sc acceptanceScope, h *acceptanceHistory) error {
		if err := saveAcceptance(sc.settings, acceptanceSettings{1, commands}); err != nil {
			return err
		}
		jobCtx, cancel := context.WithCancel(o.lifetime)
		if w, ok := ctx.Value(remoteOwnerKey{}).(*remoteWorkspace); ok {
			stop := context.AfterFunc(w.ctx, cancel)
			context.AfterFunc(jobCtx, func() { stop() })
		}
		h.Attempts = append(h.Attempts, AcceptanceAttempt{Revision: t.Revision + 1, Version: t.Version, Commands: commands, Checks: []AutomationCheck{}, Status: "running", StartedAt: time.Now().UnixMilli()})
		if plan != nil {
			h.Attempts[len(h.Attempts)-1].Review = &ReviewReport{Plan: *plan, Rounds: []ReviewRound{}}
		}
		if err := sc.save(*h); err != nil {
			cancel()
			return err
		}
		if o.acceptance.jobs == nil {
			o.acceptance.jobs = make(map[string]context.CancelFunc)
		}
		o.acceptance.jobs[sc.key] = cancel
		o.wg.Go(func() { defer cancel(); a.execute(jobCtx, sc, *h) })
		return nil
	})
}
func (a *AcceptanceService) execute(ctx context.Context, sc acceptanceScope, h acceptanceHistory) {
	last := &h.Attempts[len(h.Attempts)-1]
	o := &a.app.orchestration
	status := "passed"
	if last.Review != nil {
		if e := a.review(ctx, sc, h); e != nil {
			status = "failed"
			last.Review.Problem = e.Error()
		}
	} else {
		for _, command := range last.Commands {
			if ctx.Err() != nil {
				status = "stopped"
				break
			}
			if err := sc.current(ctx, a.app); err != nil {
				last.Checks = append(last.Checks, AutomationCheck{Command: command, ExitCode: -1, Error: err.Error()})
				status = "failed"
				break
			}
			result := automationCommand(ctx, sc.baseline.Path, command, 600)
			last.Checks = append(last.Checks, *result)
			if result.Error != "" || result.ExitCode != 0 {
				status = "failed"
				break
			}
			if err := sc.save(h); err != nil {
				status = "interrupted"
				break
			}
		}
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if ctx.Err() != nil {
		status = "stopped"
	}
	last.Status = status
	last.FinishedAt = time.Now().UnixMilli()
	_ = sc.save(h)
	delete(o.acceptance.jobs, sc.key)
	o.signal()
}
func (a *AcceptanceService) Stop(ctx context.Context, id, dispatch string, revision int) error {
	sc, err := a.scope(ctx, id, dispatch)
	if err != nil {
		return err
	}
	o := &a.app.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	h, err := sc.history(&o.acceptance)
	if err != nil {
		return err
	}
	n := len(h.Attempts)
	stop := o.acceptance.jobs[sc.key]
	if stop == nil || n == 0 || h.Attempts[n-1].Revision != revision {
		return errAcceptanceChanged
	}
	stop()
	return nil
}
func (a *AcceptanceService) Decide(ctx context.Context, t AcceptanceTarget, decision, reason string) error {
	reason = strings.TrimSpace(reason)
	if len(reason) > 8192 || !slices.Contains([]string{"accepted", "rejected", "changes"}, decision) || decision != "accepted" && reason == "" {
		return errors.New("请填写验收意见，最多 8 KiB")
	}
	return a.mutate(ctx, t, func(_ *orchestrationStore, sc acceptanceScope, h *acceptanceHistory) error {
		if len(h.Attempts) == 0 {
			if sc.baseline.Delivered.Tree == "" || sc.baseline.Delivered.version() != t.Version {
				return errAcceptanceChanged
			}
			h.Attempts = append(h.Attempts, AcceptanceAttempt{Version: t.Version, Status: "manual", Commands: []string{}, Checks: []AutomationCheck{}})
		}
		last := &h.Attempts[len(h.Attempts)-1]
		if last.Version != t.Version || last.Decision != "" {
			return errAcceptanceChanged
		}
		if decision == "accepted" && (sc.worker.Status != "completed" || last.Status != "passed" && last.Status != "manual") {
			return errors.New("请先解决任务或验证失败的问题")
		}
		last.Decision = decision
		last.Reason = reason
		last.DecidedAt = time.Now().UnixMilli()
		last.Revision++
		return sc.save(*h)
	})
}
