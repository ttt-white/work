package backend

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// This context is installed only on a live chat dispatch. It cannot be set by
// the request body, a planning turn, a worker's text or an automation.
type workerApprovalKey struct{}
type workerApprovalSink struct {
	mode    string
	request func(context.Context, string) bool
}

func (s *AppService) workerApprovals(ctx context.Context, r *OrchestrationRun, index int, env workerEnvironment, t WorkerTask, edits bool) context.Context {
	mode := ""
	switch {
	case t.NativeApproval:
		mode = permissionAsk
	case edits && t.Agent == "codex":
		mode = permissionWorkerWrite
	case edits && t.Agent == "antigravity":
		mode = permissionEdits
	default:
		return ctx
	}
	return context.WithValue(ctx, workerApprovalKey{}, workerApprovalSink{mode, func(ctx context.Context, question string) bool {
		answer, err := s.workerExchange(ctx, r, index, env, "tool", question, false)
		return err == nil && answer.Decision == "allow" && ctx.Err() == nil
	}})
}

func parseWorkerQuestion(output string) (string, string) {
	var msg struct {
		Kind     string `json:"orchestration"`
		Question string `json:"question"`
	}
	if json.Unmarshal(workerJSON(output), &msg) != nil || msg.Kind != "ask" && msg.Kind != "edit" {
		return "", ""
	}
	return msg.Kind, workerText(strings.TrimSpace(msg.Question), 4096)
}

// The first durable answer wins. Agent-supplied text is never interpreted as a
// human answer. Coordinator decisions need both host opt-in and explicit task
// delegation, and concern only the already selected worker's file editor.
func (s *AppService) AnswerWorker(id, workerID, exchangeID, decision, answer string) error {
	return s.answerWorker(id, workerID, exchangeID, decision, answer, "user")
}
func (s *AppService) answerWorker(id, workerID, exchangeID, decision, answer, by string) error {
	m := &s.orchestration
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.runs[id]
	if r == nil || r.Execution != nil {
		return errRunGone
	}
	next := r.snapshot()
	deliver, err := m.prepareAnswer(&next, workerID, exchangeID, decision, answer, by)
	if err != nil {
		return err
	}
	if err = m.save(&next); err != nil {
		return err
	}
	*r = next
	deliver()
	return nil
}
func (m *orchestrationStore) prepareAnswer(r *OrchestrationRun, workerID, exchangeID, decision, answer, by string) (func(), error) {
	o := m
	id := r.ID
	live := o.live[id]
	if m.stopped || live == nil || r == nil || live.cancelled {
		return nil, errors.New("编排已停止")
	}
	index := r.workerIndex(workerID)
	if index < 0 {
		return nil, errWorkerGone
	}
	w := &r.Workers[index]
	pending := live.answers[exchangeID]
	if live.workers[index] == nil || live.workers[index].cancelled || pending == nil || w.Status != "waiting" || len(w.Exchanges) == 0 {
		return nil, errors.New("请求已处理或已经失效")
	}
	record := &w.Exchanges[len(w.Exchanges)-1]
	if r.Execution != nil && decision == "allow" && (r.Execution.Scheduled || record.Kind == "edit" || !r.Config.Tasks[index].needsExclusiveAccess()) {
		return nil, errors.New("不能超出已确认的 Execution 权限，请修改计划后重新派单")
	}
	if record.ID != exchangeID || record.AnsweredAt != 0 {
		return nil, errors.New("请求已在其他窗口处理")
	}
	answer = strings.TrimSpace(answer)
	if len(answer) > 16384 || strings.ContainsRune(answer, 0) {
		return nil, errors.New("答复过长或包含无效字符")
	}
	if by == "coordinator" {
		prefs, err := m.workerPreferences()
		if err != nil {
			return nil, err
		}
		if answer == "" || record.Kind == "edit" && decision == "allow" && (!prefs.CoordinatorApprovalsEnabled || !r.Config.Tasks[index].ReviewEdits) || record.Kind == "ask" && !r.Config.Autonomous && !r.Manual {
			return nil, errors.New("协调者无法批准此请求")
		}
	}
	if record.Kind == "tool" {
		if by != "user" || decision != "allow" && decision != "deny" {
			return nil, errors.New("原生工具请求必须由用户单独批准或拒绝")
		}
		if decision == "allow" {
			if m.workspaceBusy(r, index) {
				return nil, errors.New("工作区正在使用中，暂时无法批准")
			}
			answer = "批准本次请求。" + answer
		} else {
			answer = "拒绝本次请求。" + answer
		}
	} else if record.Kind == "edit" {
		switch decision {
		case "allow":
			previous := r.Config.Tasks[index].AllowEdits
			r.Config.Tasks[index].AllowEdits = true
			busy := m.workspaceBusy(r, index)
			r.Config.Tasks[index].AllowEdits = previous
			if busy {
				return nil, errors.New("当前工作区正被其他任务使用，请稍后再批准编辑")
			}
			w.EditGranted = true
			answer = "允许在此工作区编辑文件。" + answer
		case "deny":
			answer = "拒绝编辑文件，仅做只读分析。" + answer
		default:
			return nil, errors.New("请选择允许或拒绝")
		}
	} else if decision != "reply" || answer == "" {
		return nil, errors.New("请填写答复")
	} else if (r.Config.Tasks[index].needsExclusiveAccess() || w.EditGranted || w.Attached) && m.workspaceBusy(r, index) {
		return nil, errors.New("助手正在读取同一工作区，请等助手完成或取消助手后再恢复编辑")
	}

	record.By = by
	record.Answer = answer
	record.Decision = decision
	record.AnsweredAt = time.Now().UnixMilli()
	w.Status = "running"
	r.mail("run:"+id, "dispatch:"+w.DispatchID, "reply", "答复", answer)
	msg := &r.Messages[len(r.Messages)-1]
	msg.ReplyTo = record.ID
	msg.ReadAt = record.AnsweredAt

	if record.Kind == "ask" && r.Config.Tasks[index].Surface == "terminal" {
		msg.ReadAt = 0
	}
	reply := *record
	return func() { delete(live.answers, exchangeID); pending <- reply }, nil
}
func (s *AppService) workerExchange(ctx context.Context, r *OrchestrationRun, index int, env workerEnvironment, kind, question string, delegate bool, spec ...*ExecutionCardSpec) (WorkerExchange, error) {
	m := &s.orchestration
	ch := make(chan WorkerExchange, 1)
	ex := WorkerExchange{ID: rand.Text(), Kind: kind, Question: question, CreatedAt: time.Now().UnixMilli()}
	m.mu.Lock()
	if r.Execution != nil && kind == "ask" && len(spec) > 0 {
		ex.ExecutionQuestion = spec[0]
	}
	if r.Execution != nil && (r.Execution.Scheduled || kind == "edit") {
		m.mu.Unlock()
		return ex, errors.New("任务需要额外授权，请在计划中确认后重新派单")
	}
	if err := ctx.Err(); err != nil {
		m.mu.Unlock()
		return ex, err
	}
	live := m.live[r.ID]
	w := &r.Workers[index]
	if live == nil || live.cancelled || live.workers[index] == nil || live.workers[index].abandoned || live.workers[index].cancelled || w.Status != "running" {
		m.mu.Unlock()
		return ex, errWorkerGone
	}
	w.Status = "waiting"
	if kind == "tool" {
		message := r.mail("dispatch:"+w.DispatchID, "run:"+r.ID, "approval", "智能体请求批准操作", question)
		ex.ID = message.ID
	}
	if kind == "ask" {
		message := r.mail("dispatch:"+w.DispatchID, "run:"+r.ID, "question", "工作者提问", question)
		ex.ID = message.ID
	}
	w.Exchanges = append(w.Exchanges, ex)
	if err := m.save(r); err != nil {
		m.mu.Unlock()
		return ex, err
	}
	live.answers[ex.ID] = ch
	if kind == "ask" && r.Config.Autonomous {
		s.scheduleLocked(r)
	}
	if delegate {
		prefs, err := m.workerPreferences()
		delegate = err == nil && prefs.CoordinatorApprovalsEnabled
	}
	goal, workerID, path, coordinator, runID := r.Config.Goal, w.ID, w.WorkspacePath, r.Config.Coordinator, r.ID
	m.mu.Unlock()
	var reviewed chan struct{}
	if delegate {
		reviewCtx, cancel := context.WithCancel(ctx)
		reviewed = make(chan struct{})
		go func() {
			defer close(reviewed)
			prompt := "你是协调者。只评估用户目标是否需要此工作者在指定工作区编辑文件。不要执行任何修改。理由不足时拒绝。只输出 {\"decision\":\"allow\",\"reason\":\"具体原因\"} 或将 allow 改为 deny。\n用户目标：" + goal + "\n工作区：" + path + "\n请求：" + question
			req := coordinator.request(ex.ID, prompt, env.target, env.branch)
			req.Plan = true
			result, err := s.streamBackground(reviewCtx, env.target, req, nil)
			var reply struct {
				Decision string `json:"decision"`
				Reason   string `json:"reason"`
			}
			if err == nil && json.Unmarshal(workerJSON(result.output), &reply) == nil && reviewCtx.Err() == nil {
				err = s.answerWorker(runID, workerID, ex.ID, reply.Decision, reply.Reason, "coordinator")
			} else if err == nil {
				err = errors.New("协调者未给出可用的审批意见")
			}
			if err != nil && reviewCtx.Err() == nil {
				m.mu.Lock()
				if live.answers[ex.ID] != nil {
					r.Workers[index].Warning = "协调者未能处理权限请求，请手动决定。"
				}
				m.mu.Unlock()
			}
		}()
		defer func() { cancel(); <-reviewed }()
	}
	select {
	case <-ctx.Done():
		m.mu.Lock()
		delete(live.answers, ex.ID)
		m.mu.Unlock()
		return ex, ctx.Err()
	case reply := <-ch:
		return reply, nil
	}
}
