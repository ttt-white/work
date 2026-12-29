package backend

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"strings"
)

const (
	permissionWorkerWrite = "worker-workspace-write"
	permissionAsk         = "ask"
	permissionEdits       = "accept-edits"
	permissionAuto        = "auto"
	permissionFull        = "full-access"
	maxApprovalDetail     = 256 << 10
)

var errPermissionUnavailable = errors.New("当前智能体无法应用所选权限，请切换权限或更新命令行工具后重试")

// An absent mode retains the restricted tool set of older clients and background
// jobs. Explicit chat modes never combine with those callers' edit flag.
func (r *TurnRequest) resolvePermissions(background bool) error {
	if r.Plan {
		r.PermissionMode, r.AllowEdits = "", false
		return nil
	}
	if background {
		r.PermissionMode = ""
	}
	if r.PermissionMode == "" {
		return nil
	}
	r.AllowEdits = false
	if supportsPermission(r.Agent, r.PermissionMode) {
		return nil
	}
	// Pi can run its full tool set, but cannot ask for approval per operation.
	if r.Agent == "pi" && r.PermissionMode == permissionFull {
		return nil
	}
	switch r.PermissionMode {
	case permissionAsk, permissionFull:
		switch r.Agent {
		case "claude", "codex", "antigravity", "cursor", "opencode":
			return nil
		}
	case permissionEdits:
		if r.Agent == "claude" || r.Agent == "antigravity" {
			return nil
		}
	case permissionAuto:
		if r.Agent == "claude" || r.Agent == "antigravity" || r.Agent == "codex" {
			return nil
		}
	}
	return errPermissionUnavailable
}

// The request and decision travel separately from assistant text. The UI only
// returns a one-use ID and a decision. Tool input stays with the provider.
type TurnApproval struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Detail string `json:"detail"`
}

type pendingApproval struct {
	ctx      context.Context
	id       string
	decision chan bool
}

type approvalSinkKey struct{}
type approvalSink struct {
	app  *AppService
	send func(TurnUpdate) error
}

// Display multiline commands and patches as text without hiding other tool
// arguments. The provider still receives the original, unmodified input.
func approvalToolDetail(input json.RawMessage) string {
	var args map[string]json.RawMessage
	if len(input) > maxApprovalDetail || json.Unmarshal(input, &args) != nil || args == nil {
		return string(input)
	}
	for _, key := range []string{"command", "diff"} {
		var text string
		if json.Unmarshal(args[key], &text) != nil || strings.TrimSpace(text) == "" {
			continue
		}
		delete(args, key)
		if len(args) == 0 {
			return text
		}
		extra, _ := json.Marshal(args)
		return text + "\n" + string(extra)
	}
	return string(input)
}

func requestTurnApproval(ctx context.Context, title, detail string) bool {
	if worker, ok := ctx.Value(workerApprovalKey{}).(workerApprovalSink); ok {
		if ctx.Err() != nil || strings.TrimSpace(title) == "" || len(title) > 1024 || len(detail) > maxApprovalDetail || strings.ContainsRune(title+detail, 0) {
			return false
		}
		return worker.request(ctx, strings.TrimSpace(title+"\n"+detail))
	}
	sink, ok := ctx.Value(approvalSinkKey{}).(approvalSink)
	turn, _ := ctx.Value(TurnProcessKey{}).(*ActiveTurn)
	if !ok || turn == nil || ctx.Err() != nil || strings.TrimSpace(title) == "" || len(title) > 1024 || len(detail) > maxApprovalDetail {
		return false
	}
	pending := &pendingApproval{ctx: ctx, id: rand.Text(), decision: make(chan bool, 1)}
	activity := &sink.app.activity
	activity.mu.Lock()
	if turn.approval != nil || turn.Interrupted.Load() {
		activity.mu.Unlock()
		return false
	}
	turn.approval = pending
	activity.mu.Unlock()
	sink.app.pluginAgentChanged(turn, "waiting")
	defer func() {
		activity.mu.Lock()
		if turn.approval == pending {
			turn.approval = nil
		}
		activity.mu.Unlock()
		sink.app.pluginAgentChanged(turn, "working")
		_ = sink.send(TurnUpdate{ApprovalResolved: pending.id})
	}()
	if err := sink.send(TurnUpdate{Approval: &TurnApproval{ID: pending.id, Title: title, Detail: detail}}); err != nil {
		return false
	}
	select {
	case allow := <-pending.decision:
		return allow && ctx.Err() == nil && !turn.Interrupted.Load()
	case <-ctx.Done():
		return false
	}
}

// ResolveTurnApproval accepts a single answer from the requesting window or remote owner.
func (s *AppService) ResolveTurnApproval(ctx context.Context, id string, allow bool) error {
	owner := workspaceWindowID(ctx)
	s.activity.mu.Lock()
	defer s.activity.mu.Unlock()
	for _, turn := range s.activity.turns {
		if turn.windowID == owner && turn.resolveApprovalLocked(id, allow) {
			return nil
		}
	}
	return errors.New("这条批准请求已失效或属于其他窗口")
}

// Both the original window and an explicitly delegated device consume the
// same one-shot decision under desktopActivity.mu.
func (turn *ActiveTurn) resolveApprovalLocked(id string, allow bool) bool {
	p := turn.approval
	if p == nil || p.id != id || p.ctx.Err() != nil || turn.Interrupted.Load() {
		return false
	}
	turn.approval = nil
	p.decision <- allow
	return true
}
