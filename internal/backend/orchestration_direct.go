package backend

import (
	"cmp"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"ttjl/work/internal/orchestration"
)

// A PTY handle can be reused after a desktop restart. Its mailbox is scoped
// to this particular process, never to the short, visible handle alone.
func terminalOwner(id string) string { return fmt.Sprintf("tty:%x", sha256.Sum256([]byte(id))) }
func (q *cliSession) localAgent(id string) *PTYSession {
	mgr := q.service.ensureTerminals()
	mgr.Mu.Lock()
	defer mgr.Mu.Unlock()
	sess := mgr.Sessions[id]
	if sess == nil || !orchestration.Agent(sess.Agent) || sess.custom || sess.workerCapability == "" {
		return nil
	}
	select {
	case <-sess.Done:
		return nil
	default:
		return sess
	}
}
func (q *cliSession) directMail() (any, bool, error) {
	c := q.cmd
	if q.coordinator != nil || q.workerRun != nil || c.Has("run") || c.Has("dispatch") {
		return nil, false, nil
	}
	a := c.Args
	var target string
	switch c.Name {
	case "send":
		target = a["to"]
	case "check", "inbox":
		target = a["terminal"]
		if target == "" && q.terminalID != "" && c.Name == "check" {
			current, err := q.store.db.Current(q.owner)
			if err != nil {
				return nil, true, err
			}
			if current == "" {
				target = q.terminalID
			}
		}
	default:
		return nil, false, nil
	}
	if target == "" || strings.Contains(target, ":") || strings.HasPrefix(target, "@") {
		return nil, false, nil
	}
	sess := q.localAgent(target)
	if sess == nil {
		return nil, false, nil
	}
	if t := q.store.terminals[target]; t != nil && !t.detached {
		return nil, false, nil
	}
	if c.Name == "check" && q.terminalID != target && !c.Has("peek") && !c.Has("all") {
		return nil, true, errors.New("只有收件终端能消费消息，请用 --peek 查看")
	}
	key := terminalOwner(sess.workerCapability)
	data, err := q.store.db.Mailbox(key)
	if err != nil {
		return nil, true, err
	}
	box := &OrchestrationRun{}
	if len(data) > 0 && json.Unmarshal(data, &box.Messages) != nil {
		return nil, true, errors.New("无法读取终端收件箱")
	}
	var result any
	if c.Name == "send" {
		kind := cmp.Or(a["type"], "status")
		if !slices.Contains([]string{"status", "heartbeat", "escalation", "message", "followup"}, kind) {
			return nil, true, errors.New("普通终端仅接收单向消息")
		}
		if c.Has("interrupt") || c.Has("delivery") && a["delivery"] != "queue" {
			return nil, true, errors.New("普通终端仅支持排队收信，不会注入键盘输入")
		}
		if strings.TrimSpace(a["subject"]) == "" || len(a["subject"]) > 1024 || len(a["body"]) > 128<<10 || c.Has("payload") && !json.Valid([]byte(a["payload"])) {
			return nil, true, errors.New("请填写有效的主题、正文和附件数据")
		}
		m := box.mail(cmp.Or(q.terminalID, q.owner), target, kind, a["subject"], a["body"])
		m.Payload = messagePayload(a)
		m.Priority = a["priority"]
		m.ThreadID = a["thread-id"]
		box.Messages[len(box.Messages)-1] = m
		result = Frame{"id": m.ID, "messageId": m.ID, "to": target, "queued": true}
	} else {
		q.run = box
		q.actor = target
		result, err = q.checkMail()
		q.run = nil
		if err != nil {
			return nil, true, err
		}
	}
	if !c.ReadOnly() {
		if len(box.Messages) > 256 {
			box.Messages = slices.DeleteFunc(box.Messages, func(m WorkerMessage) bool { return m.ReadAt != 0 })
		}
		if len(box.Messages) > 1024 {
			return nil, true, errors.New("收件箱已满，请先处理未读消息")
		}
		data, err = json.Marshal(box.Messages)
		if err != nil {
			return nil, true, err
		}
		q.change.Mailbox = &orchestration.Mailbox{Owner: key, Data: data}
	}
	return result, true, nil
}
