package backend

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"ttjl/work/internal/orchestration"
)

func (r *OrchestrationRun) question(id string) (int, *WorkerExchange) {
	for i, w := range r.Workers {
		for j := range w.Exchanges {
			if w.Exchanges[j].ID == id {
				return i, &w.Exchanges[j]
			}
		}
	}
	return -1, nil
}
func (q *cliSession) mailCommand(ctx context.Context) (any, error) {
	c, r := q.cmd, q.run
	a := c.Args
	switch c.Name {
	case "check", "inbox":
		return q.checkMail()
	case "reply", "approve", "deny":
		if q.workerRun != nil {
			return nil, errors.New("工作者不能代替协调者答复")
		}
		id := cmp.Or(a["prompt"], a["id"])
		i, ex := r.question(id)
		if ex == nil {
			return nil, errors.New("找不到有效的问题或审批")
		}
		w := r.Workers[i]
		decision, answer := "reply", a["body"]
		if c.Name != "reply" {
			if a["dispatch"] != w.DispatchID || strings.TrimSpace(a["reason"]) == "" || ex.Kind != "edit" && ex.Kind != "tool" {
				return nil, errors.New("请提供当前派发的审批 ID 和理由")
			}
			decision = "deny"
			if c.Name == "approve" {
				decision = "allow"
			}
			answer = a["reason"]
		}
		by := "user"
		if q.owner != "local" {
			by = "coordinator"
		}
		deliver, err := q.store.prepareAnswer(r, w.ID, id, decision, answer, by)
		if err != nil {
			return nil, err
		}
		q.after = deliver
		return ex, nil
	case "ask":
		if c.Has("resume") {
			i, ex := r.question(a["resume"])
			if ex == nil || ex.Kind != "ask" || q.workerRun != nil && i != q.workerIndex {
				return nil, errors.New("未找到本次提问")
			}
			if ex.AnsweredAt == 0 && r.Workers[i].CompletedAt != 0 {
				return nil, errors.New("提问已关闭")
			}
			return Frame{"id": ex.ID, "pending": ex.AnsweredAt == 0, "answer": ex.Answer}, nil
		}
		if q.workerRun == nil || c.Has("to") && a["to"] != "run:"+r.ID {
			return nil, errors.New("只有工作者可向当前运行提问")
		}
		question := strings.TrimSpace(a["question"])
		if question == "" || len(question) > 16384 {
			return nil, errors.New("请填写有效的问题")
		}
		if c.Has("options") {
			question += "\n选项：" + a["options"]
		}
		i := q.workerIndex
		w := &r.Workers[i]
		if w.Status != "running" {
			return nil, errors.New("当前派发不接受新问题")
		}
		msg := r.mail(q.actor, "run:"+r.ID, "question", "工作者提问", question)
		ex := WorkerExchange{ID: msg.ID, Kind: "ask", Question: question, CreatedAt: msg.CreatedAt}
		w.Exchanges = append(w.Exchanges, ex)
		w.Status = "waiting"
		q.schedule = true
		q.after = func() { q.store.live[r.ID].answers[ex.ID] = make(chan WorkerExchange, 1) }
		return Frame{"id": msg.ID, "messageId": msg.ID, "pending": true}, nil
	default:
		return q.sendMail(ctx)
	}
}

type mailboxRow struct {
	runID, status string
	msg           *WorkerMessage
	position      int
}

func (r mailboxRow) timestamp() int64 {
	return cmp.Or(r.msg.CreatedMicros, r.msg.CreatedAt*1000)
}

func mailPriority(m *WorkerMessage) int {
	switch m.Priority {
	case "urgent":
		return 0
	case "high":
		return 1
	default:
		return 2
	}
}

// Build a per-read index. Pending-only views retain just open questions,
// so a long history of answered messages does not need a second full copy.
func (r *OrchestrationRun) questionStatuses(pendingOnly bool) map[string]string {
	statuses := make(map[string]string)
	// Walk backwards to keep the first match, as question() does.
	for i := len(r.Workers) - 1; i >= 0; i-- {
		w := &r.Workers[i]
		for j := len(w.Exchanges) - 1; j >= 0; j-- {
			ex := &w.Exchanges[j]
			switch {
			case ex.AnsweredAt == 0 && w.CompletedAt == 0:
				statuses[ex.ID] = "pending"
			case pendingOnly:
				delete(statuses, ex.ID)
			case ex.AnsweredAt != 0:
				statuses[ex.ID] = "answered"
			default:
				statuses[ex.ID] = "closed"
			}
		}
	}
	return statuses
}

type mailSelection struct {
	rows   []mailboxRow
	shared string
	types  []string
}

func (q *cliSession) checkMail() (any, error) {
	selection, err := q.selectMail()
	if err != nil {
		return nil, err
	}
	return q.mailPage(selection), nil
}

func (q *cliSession) selectMail() (*mailSelection, error) {
	c, a := q.cmd, q.cmd.Args
	check := c.Name == "check"
	consume := check && !c.Has("peek") && !c.Has("all")
	to := a["terminal"]
	if check && to == "" || q.workerRun != nil {
		to = q.actor
	}
	if check && c.Has("dispatch") {
		to = "dispatch:" + a["dispatch"]
	}
	if q.workerRun != nil && to != q.actor {
		return nil, errors.New("只能检查当前工作者的收件箱")
	}
	if consume && to != q.actor {
		return nil, errors.New("仅收件人可消费消息，请用 --peek 查看")
	}
	var types []string
	if a["types"] != "" {
		types = strings.Split(a["types"], ",")
	}
	shared := ""
	if consume {
		q.mailbox = q.owner + "\x00" + to
		if q.waitForBoundRuns() {
			q.mailbox = q.owner + "\x00bound-runs"
		}
		if q.waiter != nil {
			if q.waiter.key != "" && q.waiter.key != q.mailbox {
				return nil, errors.New("收件人已改变，请重新检查")
			}
			shared = q.waiter.delivery
		}
	}
	runs := q.allRuns()
	if !check && q.run == nil && q.owner == "local" && !c.Has("run") && !c.Has("pending-questions") && !strings.Contains(to, ":") {
		boxes, err := q.store.db.Mailboxes()
		if err != nil {
			return nil, err
		}
		for _, raw := range boxes {
			box := &OrchestrationRun{}
			if err := json.Unmarshal(raw, &box.Messages); err != nil {
				return nil, errors.New("无法读取终端收件箱")
			}
			runs = append(runs, box)
		}
	}
	matches := len(types) == 0 || !c.Has("wait") || shared != ""
	pendingOnly := c.Has("pending-questions")
	var rows []mailboxRow
	for _, r := range runs {
		var statuses map[string]string
		for i := range r.Messages {
			m := &r.Messages[i]
			if to != "" && m.To != to {
				continue
			}
			if c.Has("ack") {
				if m.DeliveryID == a["ack"] && m.ReadAt == 0 {
					m.ReadAt = time.Now().UnixMilli()
				}
				if !c.Has("wait") {
					continue
				}
			}
			if shared != "" && m.DeliveryID != shared || shared == "" && check && !c.Has("all") && m.ReadAt != 0 {
				continue
			}
			// On consuming checks --types is a wake condition, never a partial
			// acknowledgment. Read-only views may filter their results instead.
			if len(types) > 0 && !slices.Contains(types, m.Type) {
				if !consume {
					continue
				}
			} else {
				matches = true
			}
			status := ""
			if m.Type == "question" {
				if statuses == nil {
					statuses = r.questionStatuses(pendingOnly)
				}
				status = cmp.Or(statuses[m.ID], "closed")
			}
			if pendingOnly && status != "pending" {
				continue
			}
			if !check {
				// Inbox sorting and encoding can outlive the store lock. WorkerMessage
				// consists only of value fields and immutable strings.
				message := *m
				m = &message
			}
			rows = append(rows, mailboxRow{runID: r.ID, status: status, msg: m, position: i})
		}
	}
	if !matches {
		rows = nil
	}
	return &mailSelection{rows: rows, shared: shared, types: types}, nil
}

func (q *cliSession) mailPage(selection *mailSelection) Frame {
	c := q.cmd
	check := c.Name == "check"
	consume := check && !c.Has("peek") && !c.Has("all")
	start, limit := c.Int("cursor", 0), c.Int("limit", 50)
	rows, shared, types := selection.rows, selection.shared, selection.types
	recent := !check || c.Has("all")
	if recent {
		slices.SortStableFunc(rows, func(a, b mailboxRow) int {
			return cmp.Or(cmp.Compare(b.timestamp(), a.timestamp()), cmp.Compare(b.position, a.position))
		})
	} else if consume && shared == "" {
		// Select urgent and then high-priority mail first. Display the selected
		// batch in arrival order, leaving any displaced messages unread.
		slices.SortStableFunc(rows, func(a, b mailboxRow) int { return cmp.Compare(mailPriority(a.msg), mailPriority(b.msg)) })
	}
	more := false
	if shared == "" {
		start = min(start, len(rows))
		end := min(start+limit, len(rows))
		more = end < len(rows)
		rows = rows[start:end]
		if consume {
			slices.SortFunc(rows, func(a, b mailboxRow) int { return cmp.Compare(a.position, b.position) })
		}
	}
	if q.waiter != nil && consume && len(rows) == 0 {
		if q.store.readers == nil {
			q.store.readers = map[*mailWaiter]struct{}{}
		}
		q.waiter.key, q.waiter.types = q.mailbox, types
		q.store.readers[q.waiter] = struct{}{}
	}
	delivery := shared
	if consume && len(rows) > 0 && delivery == "" {
		delivery = "delivery_" + rand.Text()
		// Only the first commit wakes the waiting cohort. Replaying the same
		// delivery must never include a new listener that arrived afterwards.
		q.after = func() {
			for reader := range q.store.readers {
				if reader.key != q.mailbox || reader.delivery != "" {
					continue
				}
				if len(reader.types) == 0 || slices.ContainsFunc(rows, func(row mailboxRow) bool { return slices.Contains(reader.types, row.msg.Type) }) {
					reader.delivery = delivery
				}
			}
		}
	}
	list := make([]Frame, 0, len(rows))
	for _, entry := range rows {
		m := entry.msg
		if consume && shared == "" {
			m.ReadAt = time.Now().UnixMilli()
			m.DeliveryID = delivery
		}
		body := m.Body
		if !check && !c.Has("full") {
			body = truncateRunes(body, 200)
		}
		row := Frame{"id": m.ID, "runId": entry.runID, "type": m.Type, "subject": m.Subject, "body": body, "from": strings.TrimPrefix(m.From, "dispatch:"), "to": m.To, "handled": m.ReadAt > 0, "createdAt": m.CreatedAt, "questionStatus": entry.status, "outcome": m.Outcome, "replyTo": m.ReplyTo}
		if m.Priority != "" {
			row["priority"] = m.Priority
		}
		if c.Has("full") {
			row["payload"], row["threadId"], row["priority"] = m.Payload, m.ThreadID, m.Priority
			row["from_handle"], row["to_handle"], row["read"] = m.From, m.To, 0
			if m.ReadAt > 0 {
				row["read"] = 1
			}
		}
		list = append(list, row)
	}
	out := Frame{"messages": list, "empty": len(list) == 0}
	if more {
		next := start + len(list)
		if consume {
			next = start
		} // The returned batch has left the unread queue.
		out["nextCursor"] = fmt.Sprint(next)
	}
	if c.Has("format") {
		var lines []string
		for _, msg := range list {
			lines = append(lines, fmt.Sprintf("[%s] %s — %s\n%s", msg["type"], msg["from"], msg["subject"], msg["body"]))
		}
		out["formatted"] = strings.Join(lines, "\n\n")
	}
	if delivery != "" {
		out["deliveryId"] = delivery
	}
	return out
}

// A question link is advisory. It associates the dispatch and its report with
// an open question, but never answers it or authorizes the worker to edit.
func (q *cliSession) linkQuestion(d *WorkerDispatch, receipt Frame) string {
	id := q.cmd.Args["for"]
	if !q.cmd.Has("for") {
		return ""
	}
	r := q.run
	i, ex := r.question(id)
	why := ""
	switch {
	case q.actor != "run:"+r.ID || q.workerRun != nil:
		why = "只有当前协调者可以关联问题"
	case ex == nil || ex.Kind != "ask":
		why = "未找到当前运行中的问题"
	case ex.AnsweredAt != 0 || r.Workers[i].CompletedAt != 0:
		why = "问题已处理或关闭"
	case d == nil || d.WorkerID == r.Workers[i].ID:
		why = "不能将问题派回提问者"
	case d.ForQuestion != "" && d.ForQuestion != id:
		why = "派发已关联其他问题"
	}
	info := Frame{"question": id, "linked": why == ""}
	receipt["forQuestion"] = info
	if why != "" {
		info["why"] = why
		receipt["questionNotLinked"] = id + "：" + why
		return ""
	}
	d.ForQuestion = id
	return id
}

func (q *cliSession) sendMail(ctx context.Context) (any, error) {
	c, r := q.cmd, q.run
	a := c.Args
	kind := cmp.Or(a["type"], "status")
	subject := strings.TrimSpace(a["subject"])
	body := a["body"]
	to := cmp.Or(a["to"], "run:"+r.ID)
	if subject == "" || len(subject) > 1024 || len(body) > 128<<10 {
		return nil, errors.New("请填写有效的主题和正文")
	}
	if c.Has("payload") && !json.Valid([]byte(a["payload"])) {
		return nil, errors.New("--payload 需要有效 JSON")
	}
	if c.Has("delivery") && a["delivery"] != "immediate" && a["delivery"] != "queue" {
		return nil, errors.New("--delivery 应为 queue 或 immediate")
	}
	if kind == "worker_done" {
		if q.workerRun == nil || to != "run:"+r.ID || !slices.Contains([]string{"succeeded", "failed"}, a["outcome"]) || strings.TrimSpace(body) == "" {
			return nil, errors.New("worker_done 必须由当前工作者明确报告 succeeded 或 failed")
		}
		i := q.workerIndex
		w := r.Workers[i]
		attempt := q.store.live[r.ID].workers[i]
		if w.TaskID != a["task-id"] || w.DispatchID != a["dispatch-id"] || w.Status != "running" || attempt.reported {
			return nil, errors.New("dispatch_inactive: 派发无效或已报告")
		}
		if r.Execution != nil && r.hasWorkerMail(w.DispatchID) {
			return nil, errors.New("请先查看刚收到的追加要求再提交结果")
		}
		m := r.mail(q.actor, to, kind, subject, body)
		m.Outcome = a["outcome"]
		m = r.executionReport(i, m)
		m.Payload = messagePayload(a)
		r.Messages[len(r.Messages)-1] = m
		q.after = func() { attempt.reported = true; attempt.finish <- m }
		return m, nil
	}
	if slices.Contains([]string{"dispatch", "approval", "reply", "worker_started", "directive", "coordinator_note", "coordinator_report"}, kind) {
		return nil, errors.New("请使用对应的专用命令")
	}
	if r.Execution != nil && q.workerRun != nil && to != "run:"+r.ID {
		return nil, errors.New("Execution 工作者只能向当前话题报告结果")
	}
	if to == "run:"+r.ID {
		q.schedule = kind == "escalation" || kind == "followup"
		m := r.mail(q.actor, to, kind, subject, body)
		m.Priority = a["priority"]
		m.ThreadID = a["thread-id"]
		m.Payload = messagePayload(a)
		r.Messages[len(r.Messages)-1] = m
		return m, nil
	}
	recipients := []int{}
	for i, w := range r.Workers {
		if w.DispatchID == "" || "dispatch:"+w.DispatchID == q.actor {
			continue
		}
		direct := to == "dispatch:"+w.DispatchID || to == w.TerminalID || to == w.ID || w.SessionID != "" && (to == "chat_session_id:"+w.SessionID || to == "orca_session_id:"+w.SessionID)
		if direct && w.CompletedAt != 0 {
			if q.actor != "run:"+r.ID {
				return nil, errors.New("只有当前协调者可以继续已结束的工作者")
			}
			if a["delivery"] == "immediate" || q.workerRun != nil {
				return nil, errors.New("dispatch_inactive: 工作者已经结束")
			}
			if q.coordinator != nil {
				if kind == "question" {
					return nil, errors.New("工作者已结束，不能继续提问")
				}
				if err := q.service.continueWorker(ctx, r, i, strings.TrimSpace(subject+"\n"+body)); err != nil {
					return nil, err
				}
				j := len(r.Tasks) - 1
				r.Config.Tasks[j].Title = subject
				if r.Tasks[j].DispatchID == "" {
					r.reserveDispatch(j)
				}
				d := r.dispatch(r.Tasks[j].DispatchID)
				out := Frame{"runId": r.ID, "dispatchId": d.ID, "taskId": d.TaskID, "followUp": true, "status": "queued"}
				q.linkQuestion(d, out)
				q.schedule = true
				return out, nil
			}
			return q.followUp(ctx, i, subject, body)
		}
		if w.CompletedAt != 0 {
			continue
		}
		if direct || to == "@all" || to == "@idle" && w.Status == "waiting" || to == "@"+r.Config.Tasks[i].Agent || w.WorktreeID != "" && to == "@worktree:"+w.WorktreeID {
			recipients = append(recipients, i)
		}
	}
	if len(recipients) == 0 {
		return nil, errors.New("找不到可接收消息的工作者")
	}
	messages := []WorkerMessage{}
	receipt := Frame{}
	var wakes []func()
	interrupted := false
	for _, i := range recipients {
		w := r.Workers[i]
		l := q.store.live[r.ID]
		if l == nil || l.workers[i] == nil {
			return nil, errWorkerGone
		}
		attempt := l.workers[i]
		if attempt.cancelled || attempt.abandoned || attempt.reported {
			return nil, errors.New("dispatch_inactive: 工作者正在结束")
		}
		if a["delivery"] == "immediate" && (w.Status != "running" || attempt.interrupt != nil || w.TerminalID != "") {
			return nil, errors.New("worker_busy: 工作者忙，消息未排队")
		}
		m := r.mail(q.actor, "dispatch:"+w.DispatchID, kind, subject, body)
		m.Priority = a["priority"]
		m.ThreadID = a["thread-id"]
		m.ReplyTo = q.linkQuestion(r.dispatch(w.DispatchID), receipt)
		m.Payload = messagePayload(a)
		r.Messages[len(r.Messages)-1] = m
		messages = append(messages, m)
		if c.Has("interrupt") && attempt.interrupt != nil && w.Status == "running" {
			interrupted = true
			wakes = append(wakes, attempt.interrupt)
		}
		wakes = append(wakes, func() {
			select {
			case attempt.wake <- struct{}{}:
			default:
			}
		})
	}
	q.after = func() {
		for _, wake := range wakes {
			wake()
		}
	}
	receipt["messages"], receipt["count"] = messages, len(messages)
	receipt["interrupted"], receipt["queued"] = interrupted, !interrupted
	return receipt, nil
}
func messagePayload(a map[string]string) string {
	fields := map[string]string{}
	for _, k := range []string{"payload", "task-id", "dispatch-id", "files-modified", "report-path", "phase"} {
		if a[k] != "" {
			fields[k] = a[k]
		}
	}
	if len(fields) == 0 {
		return ""
	}
	data, _ := json.Marshal(fields)
	return string(data)
}
func (q *cliSession) followUp(ctx context.Context, i int, subject, body string) (any, error) {
	r := q.run
	w := &r.Workers[i]
	t := r.Config.Tasks[i]
	if w.Attached || w.TakenOver || w.ResourceState == "release_pending" || w.ResourceState == "transferred" || w.ResourceState == "release_unknown" || w.StopReason == "lost" || r.Legacy || w.Status != "completed" {
		return nil, errors.New("此工作者状态不允许自动继续，请核对记录")
	}
	project, _ := taskPaths(r.Config, t)
	t.ProjectPath = project
	t.WorkspacePath = w.WorkspacePath
	t.NewWorktree = false
	t.ChildWorktree = false
	t.WorktreeName = ""
	t.BaseBranch = ""
	t.SetupHash = ""
	t.Prompt = subject + "\n" + body
	t.DependsOn = []int{}
	t.ParentID = ""
	t.AllowEdits = false
	t.ReviewEdits = false
	t.NativeApproval = false
	cfg := OrchestrationRequest{Goal: subject, SourceTab: r.Config.SourceTab, Context: workerText(w.Output, 64000), Mode: "handoff", RequestID: "cli_" + rand.Text(), ProjectPath: project, WorkspacePath: w.WorkspacePath, ParentRunID: r.ID, ParentWorkerID: w.ID, Coordinator: r.Config.Coordinator, Tasks: []WorkerTask{t}, FollowUp: true, Concurrency: 1}
	task, err := q.service.confirmTask(ctx, cfg, t)
	if err != nil || task.TargetIdentity != w.Identity || task.Branch != w.Branch {
		return nil, errAutomationTarget
	}
	if err = q.service.resolveWorkerTask(&t); err != nil {
		return nil, err
	}
	next := newWorker(task.ID)
	next.SessionID = w.SessionID
	next.Thread = w.Thread
	next.SessionMode = "context"
	next.KeepOpen = w.KeepOpen
	if w.ClosedAt == 0 {
		next.TerminalID = w.TerminalID
		next.Owned = w.Owned
	}

	child := &OrchestrationRun{ID: "run_" + rand.Text(), Tasks: []OrchestrationTask{task}, Config: cfg, Workers: []OrchestrationWorker{next}, Depth: r.Depth, CreatedAt: time.Now().UnixMilli(), Status: "running", TargetIdentity: w.Identity, Branch: w.Branch}
	child.reserveDispatch(0)
	child.grant(t, task)
	w.ClosedAt = child.CreatedAt
	w.ReleaseAt = 0
	w.KeepOpen = false
	w.Owned = false
	w.ResourceState = "transferred"
	r.mail(q.actor, "dispatch:"+w.DispatchID, "followup", subject, body)
	out := Frame{"runId": child.ID, "taskId": task.ID, "dispatchId": child.Workers[0].DispatchID, "followUp": true}
	r.Messages[len(r.Messages)-1].ReplyTo = q.linkQuestion(&child.Dispatches[0], out)
	r.Revision++
	data, err := json.Marshal(r)
	if err != nil {
		return nil, err
	}
	q.change.Records = append(q.change.Records, orchestration.Record{ID: r.ID, Request: r.Config.RequestID, Kind: "followup", Snapshot: data})
	q.after = func() { *q.store.runs[r.ID] = *r }
	q.run = child
	q.schedule = true
	return out, nil
}

// Desktop and CLI both persist messages before interrupting a provider.
func (s *AppService) SendOrchestrationMessage(ctx context.Context, runID, to, body string, interrupt bool) error {
	args := map[string]string{"run": runID, "to": to, "body": body, "subject": "追加指令"}
	if interrupt {
		args["interrupt"] = "true"
	}
	_, err := s.handleCommand(ctx, orchestration.Command{Name: "send", ID: "req_" + rand.Text(), Args: args})
	return err
}

// A terminal coordinating multiple runs may block on any of its mailboxes.
// Select just one matching run so acknowledgements, sharing and persistence
// still use the ordinary single-run transaction. An explicit target wins.
func (q *cliSession) waitForBoundRuns() bool {
	c := q.cmd
	return q.coordinator == nil && q.workerRun == nil && c.Name == "check" && c.Has("wait") && !c.Has("run") && !c.Has("terminal") && !c.Has("dispatch") && !c.Has("ack")
}

func (q *cliSession) nextMailbox() (string, error) {
	ids, err := q.store.db.BoundRuns(q.owner)
	if err != nil || len(ids) == 0 {
		return "", err
	}
	types := strings.Split(q.cmd.Args["types"], ",")
	best := ids[0]
	var selected *WorkerMessage
	for _, id := range ids {
		r := q.store.runs[id]
		if r == nil {
			continue
		}
		for i := range r.Messages {
			m := &r.Messages[i]
			if m.To != "run:"+id {
				continue
			}
			if q.waiter != nil && q.waiter.delivery != "" {
				if m.DeliveryID == q.waiter.delivery {
					return id, nil
				}
				continue
			}
			if m.ReadAt != 0 || q.cmd.Args["types"] != "" && !slices.Contains(types, m.Type) {
				continue
			}
			if selected == nil || mailPriority(m) < mailPriority(selected) || mailPriority(m) == mailPriority(selected) && m.CreatedAt < selected.CreatedAt {
				selected, best = m, id
			}
		}
	}
	return best, nil
}
