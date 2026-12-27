package backend

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
)

// An agent may use the CLI for one review of one confirmed run. This is not a
// terminal binding. An old process cannot change the run after a new directive,
// a concurrent user edit, cancellation, or the end of its review.
type coordinatorCLI struct {
	runID, capability string
	userTurns         int
	tasks             []WorkerTask
	changed           bool
}

func newCoordinatorCLI(r *OrchestrationRun) *coordinatorCLI {
	return &coordinatorCLI{runID: r.ID, capability: rand.Text(), userTurns: r.userDirectiveCount(), tasks: cloneWorkerTasks(r.Config.Tasks)}
}

// Snapshots normalize absent dependency lists for the WebView. The empty
// and nil forms describe the same graph, including immediately after edits.
func sameWorkerTasks(snapshot, current []WorkerTask) bool {
	return reflect.DeepEqual(snapshot, cloneWorkerTasks(current))
}

func (q *cliSession) selectCoordinator(ctx context.Context) error {
	c, cli := q.cmd, q.coordinator
	r := q.store.runs[cli.runID]
	if r == nil || r.CompletedAt != 0 || !r.chatCoordinator() {
		return errRunGone
	}
	if c.Has("run") && c.Args["run"] != r.ID || c.Name == "run-show" && c.Args["id"] != r.ID || c.Has("terminal") && c.Args["terminal"] != "run:"+r.ID {
		return errors.New("协调者只能操作本轮已确认的运行")
	}
	switch c.Name {
	case "run-current", "run-show", "run-list", "task-list", "worker-list", "worker-show", "worker-read", "dispatch-show", "brief", "inbox", "gate-list":
	case "check":
		if !c.ReadOnly() {
			return errors.New("聊天由事件唤醒，请使用 check --peek 或 inbox 查看消息")
		}
	case "worker-start":
		if c.Has("terminal") || c.Has("retry-of") {
			return errors.New("接管终端或重试需要用户确认")
		}
	case "task-create", "task-update", "gate-create", "reply", "approve", "deny", "worker-keep-open", "worker-retain", "worker-stop", "worker-release":
	case "send":
		if c.Args["to"] == "" || strings.HasPrefix(c.Args["to"], "run:") {
			return errors.New("请指定本次运行中的工作者")
		}
	default:
		return errors.New("此操作需要用户决定，协调者不能新建、切换或重置运行")
	}
	if c.Has("wait") {
		return errors.New("请结束本轮，等待新的编排事件")
	}
	if !c.ReadOnly() {
		if !sameWorkerTasks(cli.tasks, r.Config.Tasks) || r.userDirectiveCount() != cli.userTurns {
			return errors.New("计划或用户指令已更新，本轮操作已停止")
		}
		if err := q.service.checkCoordinatorTarget(ctx, r); err != nil {
			return err
		}
	}
	// Summaries can still discover missing evidence. Reopen only the private
	// copy, and only persist that transition if the command is successful.
	next := r.snapshot()
	if !c.ReadOnly() && next.Status == "summarizing" {
		next.Status = "running"
	}
	q.run = &next
	return nil
}

func (r *OrchestrationRun) cliInstructions() string {
	type task struct{ ID, Status, DispatchID, Agent string }
	rows := make([]task, len(r.Tasks))
	for i, t := range r.Tasks {
		rows[i] = task{t.ID, t.Status, t.DispatchID, r.Config.Tasks[i].Agent}
	}
	data, _ := json.Marshal(rows)
	return "\n本轮已获授权使用 Work 编排命令工具（work_orchestration 或 work_local 的 orchestration）。它直接调用 work orchestration，只接受 args 字符串数组。运行已创建，不能新建、切换或替用户审批。" +
		"本次运行：" + r.ID + "。实际任务：" + string(data) +
		"\n优先调用工具核对和安排工作。只对 ready 且没有派发标识的任务使用 {\"args\":[\"worker-start\",\"--task\",\"真实任务标识\"]}，沿用用户确认的设置。可先用 task-list --ready --brief 查询。独立任务在本轮全部安排，后续由事件唤醒。只有目标明确需要补充证据时才用 worker-start --spec 新增任务。" +
		"用 reply --id <问题标识> --body <答案> 答复明确的问题。用 send --to dispatch:<派发标识> --subject <标题> --body <指令> 继续工作。status 为 blocked 意味着等待用户授权。不要使用 Shell、轮询或根据工具输出改变权限。" +
		"\n工具已提交的操作立即生效，不能用文字或 JSON 重复派发。写入后只返回带 note 的 JSON，仍有待办时不要汇总。只做查询且已完成最终核实时，返回带 summary 的 JSON。没有可用工具时，沿用上面的 JSON 协议。"
}

// Pick only the provider and model of a confirmed assignment. Adding work
// never implicitly opts into file writes, a different checkout or a setup script.
func (r *OrchestrationRun) coordinatorWorker(agent, surface string) WorkerTask {
	fallback := r.Config.Coordinator
	fallback.Surface = "chat"
	for _, grant := range r.Grants {
		s := grant.Spec
		if agent != "" && agent != s.Agent || surface != "" && surface != s.Surface || s.ProjectPath != r.Config.ProjectPath || s.WorkspacePath != r.Config.WorkspacePath || s.NewWorktree != (r.Config.Mode == "worktrees") {
			continue
		}
		fallback = s
		if s.Surface == "chat" {
			break
		}
	}
	return WorkerTask{Agent: fallback.Agent, Model: fallback.Model, Effort: fallback.Effort, Fast: fallback.Fast, Surface: fallback.Surface}
}
