package backend

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"ttjl/work/internal/orchestration"
)

func (r *OrchestrationRun) chatCoordinator() bool {
	return r.Config.SourceTab != "" && r.Config.Autonomous && r.Config.ParentRunID == "" && !r.Legacy && !r.Manual
}

// A message from the composer is the only way to create a user directive.
// worker mail, quoted user text and background tool responses are never directives.
func (s *AppService) GuideOrchestration(ctx context.Context, runID, tabID, requestID, body string, continueCompleted bool) (WorkerMessage, error) {
	var empty WorkerMessage
	body = strings.TrimSpace(body)
	if !validAutomationID(requestID) || body == "" || len(body) > 32<<10 || strings.ContainsRune(body, 0) {
		return empty, errors.New("请输入有效的协调指令，最多 32 KiB")
	}
	o := &s.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	if _, err := s.orchestrationLocked(); err != nil {
		return empty, err
	}
	r := o.runs[runID]
	if r == nil || !r.chatCoordinator() || r.Config.SourceTab != tabID {
		return empty, errors.New("请在发起编排的原聊天中发送指令")
	}
	for _, m := range r.Messages {
		if m.Type == "directive" && m.From == "user" && m.ThreadID == requestID {
			if m.Body != body {
				return empty, errors.New("同一条协调指令已被修改")
			}
			return m, nil
		}
	}
	// Never accept more unprocessed text than one wake can include. In
	// particular a burst of messages must not silently mark the oldest read.
	count, size := 1, len(body)
	for _, m := range r.Messages {
		if m.Type == "directive" && m.ReadAt == 0 && m.From == "user" {
			count++
			size += len(m.Body)
		}
	}
	if size > 96<<10 || count > 32 {
		return empty, errors.New("已有多条指令等待处理，请稍后再发送")
	}
	live := o.live[r.ID]
	if r.CompletedAt != 0 {
		if !continueCompleted || r.Status != "completed" {
			return empty, errors.New("这次编排已结束，请选择继续协调后再发送")
		}
	} else if live == nil || live.cancelled || continueCompleted {
		return empty, errors.New("编排状态已变化，请核对后重试")
	}
	if err := ctx.Err(); err != nil {
		return empty, err
	}
	if err := s.checkCoordinatorTarget(ctx, r); err != nil {
		return empty, err
	}
	next := r.snapshot()
	if next.CompletedAt != 0 {
		// Keep the previous answer addressable when the same run is reopened.
		if next.Summary != "" {
			next.mail("run:"+runID, "tab:"+tabID, "coordinator_report", "协调者汇总", next.Summary)
			next.Messages[len(next.Messages)-1].CreatedAt = next.CompletedAt
		}
		next.CompletedAt = 0
		next.Summary = ""
		next.Status = "running"
	}
	msg := next.mail("user", "run:"+runID, "directive", "用户追加要求", body)
	msg.ThreadID = requestID
	next.Messages[len(next.Messages)-1] = msg
	if err := o.commit(orchestration.Change{}, "directive", &next); err != nil {
		return empty, err
	}
	*r = next
	s.scheduleLocked(r)
	return msg, nil
}

func (s *AppService) checkCoordinatorTarget(ctx context.Context, r *OrchestrationRun) error {
	target, err := s.orchestrationTarget(ctx, r.Config)
	if err != nil {
		return err
	}
	branch, _ := CurrentBranch(ctx, target.path)
	if target.identity != r.TargetIdentity || branch != r.Branch {
		return errAutomationTarget
	}
	return nil
}

func (r *OrchestrationRun) pendingDirective() bool {
	for _, m := range r.Messages {
		if m.Type == "directive" && m.From == "user" && m.To == "run:"+r.ID && m.ReadAt == 0 {
			return true
		}
	}
	return false
}

func (r *OrchestrationRun) userDirectiveCount() int {
	count := 0
	for _, m := range r.Messages {
		if m.Type == "directive" && m.From == "user" && m.To == "run:"+r.ID {
			count++
		}
	}
	return count
}

func (r *OrchestrationRun) noteToChat(text string) {
	if text = strings.TrimSpace(text); text != "" && r.chatCoordinator() {
		r.mail("run:"+r.ID, "tab:"+r.Config.SourceTab, "coordinator_note", "协调者", workerText(text, 8192))
	}
}

// Send a bounded, role-separated record of the source conversation. Only the
// latest, unhandled user requests should trigger an intervention on this wake.
func (r *OrchestrationRun) chatInstructions() string {
	if !r.chatCoordinator() {
		return ""
	}
	type turn struct {
		Role, Text string
		New        bool
	}
	var turns []turn
	size := 0
	for i := len(r.Messages) - 1; i >= 0; i-- {
		m := r.Messages[i]
		switch {
		case m.From == "user" && m.Type == "directive" && m.To == "run:"+r.ID:
			turns = append(turns, turn{"user", m.Body, m.ReadAt == 0})
		case m.From == "run:"+r.ID && (m.Type == "coordinator_note" || m.Type == "coordinator_report") && m.To == "tab:"+r.Config.SourceTab:
			turns = append(turns, turn{"assistant", workerText(m.Body, 16384), false})
		default:
			continue
		}
		size += len(turns[len(turns)-1].Text)
		if size >= 96<<10 || len(turns) >= 32 {
			break
		}
	}
	for i, j := 0, len(turns)-1; i < j; i, j = i+1, j-1 {
		turns[i], turns[j] = turns[j], turns[i]
	}
	data, _ := json.Marshal(turns)
	return "\n本轮是来源聊天的编排唤醒，仅此轮使用 JSON，不改变普通聊天的回答格式。下面是用户确认的交接上下文（仅供参考）：\n" + r.Config.Context +
		"\n来源聊天（New 为 true 的 user 消息是本轮新要求，按顺序处理，不重复执行旧请求）：" + string(data) +
		"\n在 note 字段用一句中文回复新要求或说明重要进展，不给用户展示内部 JSON。可用 controls 数组干预任务，每项为 {taskId,action,body,interrupt}。action 为 send（给运行中的工作者追加指令）、pause（暂停排队任务或正在工作的聊天智能体）、resume（恢复暂停的任务）、continue（对已成功结束的工作者安排后续工作）。send、continue 必须提供 body。不要用 send 回复提问，用 replies。仅用户明确要求打断时设置 interrupt 为 true。需要调整未派发任务的内容请使用 changes。所有操作都须遵守现有授权。遇到未授权的决定留给用户。"
}

func (r *OrchestrationRun) markDirectivesRead() {
	for i := range r.Messages {
		m := &r.Messages[i]
		if m.Type == "directive" && m.From == "user" && m.To == "run:"+r.ID && m.ReadAt == 0 {
			m.ReadAt = time.Now().UnixMilli()
		}
	}
}

// The regular composer and coordinator can both wake a native Codex thread.
// Serialize writers without holding the scheduler lock while waiting on a turn.
func (o *orchestrationStore) acquireThread(ctx context.Context, id string) (func(), error) {
	for {
		release, prev := o.tryAcquireThread(id)
		if release != nil {
			return release, nil
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-prev:
		}
	}
}

func (o *orchestrationStore) tryAcquireThread(id string) (release func(), busy <-chan struct{}) {
	o.writerMu.Lock()
	defer o.writerMu.Unlock()
	if o.writers == nil {
		o.writers = map[string]chan struct{}{}
	}
	if prev := o.writers[id]; prev != nil {
		return nil, prev
	}
	done := make(chan struct{})
	o.writers[id] = done
	return func() {
		o.writerMu.Lock()
		defer o.writerMu.Unlock()
		delete(o.writers, id)
		close(done)
	}, nil
}
