package backend

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"
)

// Verification is an opt-in execution contract, independent of worker_done.
type TaskVerification struct {
	Artifacts []VerificationArtifact `json:"artifacts,omitempty" yaml:"artifacts,omitempty"`
	Commands  []VerificationCommand  `json:"commands,omitempty" yaml:"commands,omitempty"`
	Manual    bool                   `json:"manual,omitempty" yaml:"manual,omitempty"`
}
type VerificationArtifact struct {
	Path     string `json:"path" yaml:"path"`
	Nonempty bool   `json:"nonempty,omitempty" yaml:"nonempty,omitempty"`
	Format   string `json:"format,omitempty" yaml:"format,omitempty"`
}
type VerificationCommand struct {
	Argv           []string `json:"argv" yaml:"argv"`
	TimeoutSeconds int      `json:"timeoutSeconds" yaml:"timeout_seconds"`
}
type VerificationEvidence struct {
	Check  string `json:"check"`
	Passed bool   `json:"passed"`
	Detail string `json:"detail"`
}
type VerificationAttempt struct {
	Version  string                 `json:"version"`
	Revision int                    `json:"revision"`
	Status   string                 `json:"status"`
	Evidence []VerificationEvidence `json:"evidence"`
	Reason   string                 `json:"reason"`
}
type VerificationReceipt struct {
	At          int64  `json:"at"`
	RequestID   string `json:"requestId"`
	Fingerprint string `json:"fingerprint"`
}
type VerificationRecord struct {
	History    []VerificationAttempt  `json:"history,omitempty"`
	DispatchID string                 `json:"dispatchId"`
	Version    string                 `json:"version"`
	Revision   int                    `json:"revision"`
	Status     string                 `json:"status"`
	Evidence   []VerificationEvidence `json:"evidence"`
	Receipts   []VerificationReceipt  `json:"receipts,omitempty"`
	Reason     string                 `json:"reason,omitempty"`
}
type VerificationOperation struct {
	Ref       ExecutionTaskRef `json:"ref"`
	Version   string           `json:"version"`
	Revision  int              `json:"revision"`
	RequestID string           `json:"requestId"`
	Pass      bool             `json:"pass"`
	Reason    string           `json:"reason"`
}

func cloneVerification[T any](v *T) *T {
	if v == nil {
		return nil
	}
	b, _ := json.Marshal(v)
	var out T
	_ = json.Unmarshal(b, &out)
	return &out
}
func sameTaskVerification(a, b *TaskVerification) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return string(x) == string(y)
}
func validateVerification(v *TaskVerification) error {
	if v == nil {
		return nil
	}
	if len(v.Artifacts) > 32 || len(v.Commands) > 8 || len(v.Artifacts)+len(v.Commands) == 0 && !v.Manual {
		return errors.New("验收必须声明检查或人工确认，文件最多 32 项、命令最多 8 项")
	}
	for _, a := range v.Artifacts {
		if a.Path == "" || len(a.Path) > 1024 || strings.ContainsAny(a.Path, "\\\x00\n\r:") || strings.HasPrefix(a.Path, "/") || filepath.ToSlash(filepath.Clean(a.Path)) != a.Path || a.Path == ".." || strings.HasPrefix(a.Path, "../") || a.Path == "." {
			return errors.New("验收文件必须为工作区内的规范相对路径")
		}
		if a.Format != "" && a.Format != "json" && a.Format != "markdown" && a.Format != "text" {
			return errors.New("不支持的验收文件格式")
		}
	}
	totalSeconds := 0
	for _, c := range v.Commands {
		totalSeconds += c.TimeoutSeconds
		if len(c.Argv) == 0 || len(c.Argv) > 64 || strings.TrimSpace(c.Argv[0]) == "" || c.TimeoutSeconds < 1 || c.TimeoutSeconds > 600 {
			return errors.New("验收命令需要 argv 和 1 至 600 秒超时")
		}
		argvBytes := 0
		for _, arg := range c.Argv {
			argvBytes += len(arg) + 1
			if len(arg) > 8192 || strings.ContainsRune(arg, 0) {
				return errors.New("验收命令参数无效")
			}
		}
		if argvBytes > 32<<10 {
			return errors.New("命令参数总长度不得超过 32 KiB")
		}
	}
	if totalSeconds > 900 {
		return errors.New("单任务的命令验收总超时不得超过 900 秒")
	}
	return nil
}
func (r *OrchestrationRun) verificationState(i int) (done, failed bool) {
	w := r.Workers[i]
	if r.Config.Tasks[i].Verification == nil || w.Status != "completed" {
		return w.CompletedAt > 0, w.CompletedAt > 0 && w.Status != "completed"
	}
	v := w.Verification
	if v == nil || v.DispatchID != w.DispatchID {
		return false, false
	}
	return v.Status == "passed" || v.Status == "failed", v.Status == "failed"
}
func (r *OrchestrationRun) verificationWaiting() bool {
	for i := range r.Workers {
		if done, _ := r.verificationState(i); !done && r.Workers[i].Status == "completed" {
			return true
		}
	}
	return false
}

// Caller holds the scheduler lock. Running checks reserve the checkout even
// though the agent process has finished; manual waits deliberately do not.
func (s *AppService) scheduleVerificationLocked(r *OrchestrationRun) {
	o := &s.orchestration
	for i := range r.Workers {
		w := &r.Workers[i]
		spec := r.Config.Tasks[i].Verification
		if spec == nil || w.Status != "completed" {
			continue
		}
		if w.Verification == nil || w.Verification.DispatchID != w.DispatchID {
			w.Verification = &VerificationRecord{DispatchID: w.DispatchID, Revision: 1, Status: "pending", Evidence: []VerificationEvidence{}}
			if err := o.save(r); err != nil {
				r.Status = "paused"
				r.Error = err.Error()
				return
			}
		}
		if w.Verification.Status != "pending" || o.workspaceBusy(r, i) {
			continue
		}
		w.Verification.Status = "running"
		w.Verification.Revision++
		if err := o.save(r); err != nil {
			w.Verification.Status = "interrupted"
			return
		}
		snap := r.snapshot()
		dispatch := w.DispatchID
		index := i
		parent := o.execution(r.ID).ctx
		o.wg.Go(func() {
			result := s.checkTaskVerification(parent, snap, index)
			o.mu.Lock()
			defer o.mu.Unlock()
			current := &r.Workers[index]
			if current.DispatchID != dispatch || current.Verification == nil || current.Verification.Status != "running" {
				return
			}
			result.Revision = current.Verification.Revision + 1
			result.Receipts = current.Verification.Receipts
			result.History = current.Verification.History
			current.Verification = &result
			if d := r.dispatch(dispatch); d != nil {
				d.Verification = cloneVerification(&result)
			}
			if err := o.save(r); err != nil {
				current.Verification.Status = "interrupted"
				r.Status = "paused"
				r.Error = err.Error()
				return
			}
			s.scheduleLocked(r)
			s.scheduleWorkspaceWaiters(r)
		})
	}
}
func (s *AppService) verificationDelivery(ctx context.Context, r OrchestrationRun, i int) (acceptanceGit, func(), acceptanceBaseline, error) {
	path := s.orchestration.orchestrationFile("acceptance", r.ID, r.Workers[i].DispatchID)
	var b acceptanceBaseline
	if err := readAcceptance(filepath.Join(path, "base.json"), &b); err != nil {
		return acceptanceGit{}, nil, b, err
	}
	if b.Error != "" || b.Delivered.Tree == "" || b.Identity != r.Tasks[i].TargetIdentity {
		return acceptanceGit{}, nil, b, errors.New("没有可用的版本化交付，请重新执行任务")
	}
	target, err := s.orchestrationTarget(ctx, r.Config)
	if err != nil || target.identity != b.Identity || target.path != b.Path {
		return acceptanceGit{}, nil, b, errAutomationTarget
	}
	g, closeGit, err := openAcceptanceGit(ctx, b.Path, path)
	return g, closeGit, b, err
}
func (s *AppService) checkTaskVerification(parent context.Context, r OrchestrationRun, i int) VerificationRecord {
	ctx, cancel := context.WithTimeout(parent, 15*time.Minute)
	defer cancel()
	spec := r.Config.Tasks[i].Verification
	out := VerificationRecord{DispatchID: r.Workers[i].DispatchID, Status: "passed", Evidence: []VerificationEvidence{}}
	if len(spec.Artifacts)+len(spec.Commands) == 0 {
		if spec.Manual {
			out.Status = "waiting_human"
		}
		return out
	}
	g, closeGit, b, err := s.verificationDelivery(ctx, r, i)
	if err != nil {
		out.Status = "failed"
		out.Reason = err.Error()
		return out
	}
	defer closeGit()
	out.Version = b.Delivered.version()
	same := func() bool { now, e := g.snapshot(ctx); return e == nil && now.version() == out.Version }
	if !same() {
		out.Status = "stale"
		out.Reason = "工作区已偏离交付版本"
		return out
	}
	for _, a := range spec.Artifacts {
		data, cut, e := g.run(ctx, 8<<20, "show", b.Delivered.Tree+":"+a.Path)
		mode, _, modeErr := g.run(ctx, 4096, "ls-tree", b.Delivered.Tree, "--", a.Path)
		pass := e == nil && modeErr == nil && strings.HasPrefix(mode, "100") && !cut && (!a.Nonempty || len(strings.TrimSpace(data)) > 0)
		if a.Format == "json" {
			pass = pass && json.Valid([]byte(data))
		}
		if a.Format == "text" || a.Format == "markdown" {
			pass = pass && !strings.ContainsRune(data, 0)
		}
		out.Evidence = append(out.Evidence, VerificationEvidence{Check: "artifact:" + a.Path, Passed: pass, Detail: fmt.Sprintf("format=%s; bytes=%d", a.Format, len(data))})
		if !pass {
			out.Status = "failed"
		}
	}
	// No shell string construction: argv is frozen by the confirmed request.
	for _, c := range spec.Commands {
		if ctx.Err() != nil {
			out.Status = "interrupted"
			break
		}
		commandCtx, stop := context.WithTimeout(ctx, time.Duration(c.TimeoutSeconds)*time.Second)
		cmd := agentCommand(commandCtx, c.Argv[0], b.Path, c.Argv[1:]...)
		isolateAutomationCommand(cmd)
		buffer := &cappedWriter{limit: 64 << 10}
		cmd.Stdout = buffer
		cmd.Stderr = buffer
		err := runWorkerCommand(cmd)
		stop()
		detail := strings.ToValidUTF8(buffer.buffer.String(), "�")
		if err != nil {
			detail += "\n" + err.Error()
			out.Status = "failed"
		}
		if buffer.exceeded {
			detail += "\n[output truncated]"
		}
		out.Evidence = append(out.Evidence, VerificationEvidence{Check: strings.Join(c.Argv, " "), Passed: err == nil, Detail: detail})
	}
	if ctx.Err() != nil {
		out.Status = "interrupted"
	} else if !same() {
		out.Status = "stale"
		out.Reason = "检查期间交付版本发生变化"
	}
	if out.Status == "passed" && spec.Manual {
		out.Status = "waiting_human"
	}
	return out
}

// This method is called only by the authenticated worker RPC adapter. Receipts
// persist with the run, so a lost response cannot apply a decision twice.
func (s *AppService) executionVerification(ctx context.Context, owner, action string, p VerificationOperation) (*VerificationRecord, error) {
	o := &s.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	if _, err := s.orchestrationLocked(); err != nil {
		return nil, err
	}
	r, i, err := o.executionTask(p.Ref)
	if err != nil || r.Execution.PluginKey != owner {
		return nil, errRunGone
	}
	v := r.Workers[i].Verification
	if v == nil || v.DispatchID != p.Ref.DispatchID {
		return nil, errors.New("本次派发没有验收记录")
	}
	if action == "read" {
		return cloneVerification(v), nil
	}
	if executionWindow(ctx) == nil {
		return nil, errPluginDesktop
	}
	if !validAutomationID(p.RequestID) || len(p.Reason) > 4096 {
		return nil, errors.New("验收操作标识或说明无效")
	}
	fingerprint, _ := json.Marshal([]any{action, p})
	for _, receipt := range v.Receipts {
		if receipt.RequestID == p.RequestID {
			if receipt.Fingerprint != string(fingerprint) {
				return nil, errors.New("验收 requestId 已用于其他操作")
			}
			return cloneVerification(v), nil
		}
	}
	if r.Status == "cancelled" {
		return nil, errors.New("已停止的运行不能继续验收，请重新预览计划")
	}
	if len(v.Receipts) >= 256 {
		return nil, errors.New("本次验收操作次数已达上限")
	}
	if p.Revision != v.Revision || p.Version != v.Version {
		return nil, errors.New("验收版本已变化，请刷新")
	}
	beforeRun := r.snapshot()
	switch action {
	case "decide":
		if v.Status != "waiting_human" {
			return nil, errors.New("只有自动检查通过后才能人工验收")
		}
		if v.Version != "" {
			checkCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
			defer cancel()
			g, closeGit, _, e := s.verificationDelivery(checkCtx, r.snapshot(), i)
			if e != nil {
				return nil, e
			}
			defer closeGit()
			now, e := g.snapshot(checkCtx)
			if e != nil || now.version() != v.Version {
				v.Status = "stale"
				v.Revision++
				_ = o.save(r)
				return nil, errors.New("交付版本已变化，人工验收已失效")
			}
		}
		v.Status = "failed"
		if p.Pass {
			v.Status = "passed"
		}
		v.Reason = p.Reason
	case "retry":
		if v.Status != "failed" && v.Status != "interrupted" && v.Status != "stale" {
			return nil, errors.New("当前验收状态不能重试")
		}
		for j, w := range r.Workers {
			if r.Config.dependsOn(j, i) && w.StartedAt > 0 {
				return nil, errors.New("后续任务已启动，不能重试先前验收；请重新生成计划")
			}
		}
		for j, w := range r.Workers {
			derivedFailure := w.Status == "failed" && w.StartedAt == 0 && r.Config.Tasks[j].When == "any_success"
			if (w.Status == "skipped" || derivedFailure) && r.Config.dependsOn(j, i) {
				r.Workers[j] = newWorker(r.Tasks[j].ID)
				r.Tasks[j].Status = "pending"
				r.Tasks[j].DispatchID = ""
				r.Tasks[j].Result = ""
			}
		}
		v.History = append(v.History, VerificationAttempt{v.Version, v.Revision, v.Status, v.Evidence, v.Reason})
		v.Status = "pending"
		v.Evidence = []VerificationEvidence{}
		v.Reason = ""
	default:
		return nil, errors.New("未知验收操作")
	}
	v.Revision++
	v.Receipts = append(v.Receipts, VerificationReceipt{time.Now().UnixMilli(), p.RequestID, string(fingerprint)})
	if d := r.dispatch(p.Ref.DispatchID); d != nil {
		d.Verification = cloneVerification(v)
	}
	r.CompletedAt = 0
	r.Status = "waiting"
	if err := o.save(r); err != nil {
		*r = beforeRun
		return nil, err
	}
	s.scheduleLocked(r)
	return cloneVerification(r.Workers[i].Verification), nil
}
