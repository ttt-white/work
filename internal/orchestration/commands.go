package orchestration

import (
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
)

const launchFlags = "task spec task-title deps parent display-name agent terminal worktree name model effort repo base-branch setup retry-of keep-open timeout-ms comment for surface allow-edits review-edits ask-permission setup-hash reset-breaker"

var Commands = map[string]string{
	"run-create": "objective repo", "run-current": "", "run-list": "limit cursor", "run-show": "id removed cursor", "run-use": "id takeover-legacy",
	"task-create": "spec task-title display-name deps parent", "task-list": "ready brief status limit cursor", "task-update": "id status result note deps spec",
	"worker-start": launchFlags, "worker-list": "terminal-state limit cursor", "worker-show": "dispatch", "worker-read": "dispatch source cursor limit", "worker-stop": "dispatch", "worker-abandon": "dispatch", "worker-release": "dispatch", "worker-retain": "dispatch", "worker-keep-open": "dispatch",
	"dispatch": "task to inject dry-run return-preamble agent", "dispatch-show": "task preamble", "brief": "dispatch",
	"gate-create": "task question options", "gate-resolve": "id resolution", "gate-list": "task status limit cursor",
	"send": "to subject body type interrupt delivery thread-id payload priority task-id dispatch-id outcome files-modified report-path phase for", "check": "terminal dispatch ack unread peek all types format wait timeout-ms limit cursor", "inbox": "terminal pending-questions limit cursor", "reply": "id body", "ask": "question options wait resume timeout-ms to", "approve": "dispatch prompt reason", "deny": "dispatch prompt reason", "request-show": "request", "reset": "all tasks messages",
}

func (c Command) Has(k string) bool { _, ok := c.Args[k]; return ok }
func (c Command) Validate() error {
	flags, ok := Commands[c.Name]
	if !ok {
		return errors.New("未知命令，请运行 work orchestration --help")
	}
	if c.ID == "" || len(c.ID) > 100 || strings.Trim(c.ID, "-_.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") != "" {
		return errors.New("请求标识无效")
	}
	for k, v := range c.Args {
		if k == "environment" && v == "local" {
			continue
		}
		if slices.Contains([]string{"on", "on-client", "environment", "include-remote", "remote", "item", "chat", "file"}, k) || k == "to" && strings.HasPrefix(v, "bot:") {
			return errors.New("当前版本只支持本机编排，不支持远程主机或 Bot")
		}
		if !slices.Contains(strings.Fields(flags+" run from full"), k) {
			return fmt.Errorf("%s 不支持 --%s", c.Name, k)
		}
		if strings.ContainsRune(v, 0) || len(v) > 512<<10 {
			return fmt.Errorf("无效或过长的 --%s", k)
		}
	}
	for _, group := range [][]string{{"peek", "unread", "all", "ack"}, {"interrupt", "delivery"}, {"resume", "question"}, {"agent", "terminal"}, {"allow-edits", "review-edits", "ask-permission"}, {"spec", "task"}, {"dispatch", "run"}} {
		n := 0
		for _, k := range group {
			if c.Has(k) {
				n++
			}
		}
		if n > 1 && (group[0] != "dispatch" || c.Name == "check") {
			return fmt.Errorf("选项不可同时使用：%s", strings.Join(group, ", "))
		}
	}
	if c.Name == "worker-start" {
		if !c.Has("task") && !c.Has("spec") || c.Has("retry-of") && !c.Has("task") {
			return errors.New("需要 --task 或 --spec，重试仅适用于 --task")
		}
		if c.Has("task") && (c.Has("deps") || c.Has("parent") || c.Has("task-title")) {
			return errors.New("只有新建任务才能指定依赖、父任务或任务标题")
		}
		if c.Has("reset-breaker") && !c.Has("retry-of") {
			return errors.New("解除暂停必须指定 --retry-of")
		}
		if c.Has("terminal") && (c.Has("setup") || c.Has("name") || c.Has("surface") || c.Has("base-branch") || c.Has("allow-edits") || c.Has("review-edits") || c.Has("ask-permission")) {
			return errors.New("已有终端不支持更改启动和授权选项")
		}
		if c.Args["worktree"] != "new-child" && c.Args["worktree"] != "new-top-level" {
			for _, key := range []string{"name", "comment", "display-name", "base-branch", "setup", "repo"} {
				if c.Has(key) {
					return fmt.Errorf("--%s 仅适用于新建工作树", key)
				}
			}
		}
		if len(c.Args["comment"]) > 4096 || len(c.Args["name"]) > 256 || len(c.Args["display-name"]) > 256 {
			return errors.New("工作树名称或备注过长")
		}
		if c.Has("setup-hash") && c.Args["setup"] != "run" {
			return errors.New("--setup-hash 需要指定 --setup run")
		}
		if c.Has("effort") && !c.Has("model") {
			return errors.New("--effort 需要 --model")
		}
	}
	if c.Name == "run-show" && c.Has("cursor") && !c.Has("removed") {
		return errors.New("run-show --cursor 需要 --removed")
	}
	if c.Name == "ask" && (c.Has("resume") == c.Has("question") || c.Has("resume") && (c.Has("options") || c.Has("to"))) {
		return errors.New("请选择 --question 或 --resume")
	}
	if c.Name == "check" && ((c.Has("dispatch") || c.Has("run")) && c.Has("terminal") || c.Has("all") && c.Has("wait")) {
		return errors.New("检查选项互斥")
	}
	if c.Name == "send" && c.Has("outcome") && c.Args["type"] != "worker_done" {
		return errors.New("只有 worker_done 可以报告结果")
	}
	if c.Name == "send" && c.Has("for") && (!strings.HasPrefix(c.Args["to"], "dispatch:") || slices.Contains([]string{"worker_done", "worker_started", "dispatch", "reply", "approval"}, c.Args["type"])) {
		return errors.New("--for 只适用于发给指定派发的普通消息")
	}
	if c.Has("priority") && !slices.Contains([]string{"urgent", "high", "normal"}, c.Args["priority"]) {
		return errors.New("消息优先级应为 urgent、high 或 normal")
	}
	if c.Has("ack") && strings.TrimSpace(c.Args["ack"]) == "" {
		return errors.New("请提供投递标识")
	}
	if c.Name == "gate-list" && c.Has("status") && !slices.Contains([]string{"resolved", "pending", "open"}, c.Args["status"]) {
		return errors.New("无效的关卡状态")
	}
	for _, key := range []string{"timeout-ms", "limit", "cursor"} {
		if c.Has(key) {
			raw := c.Args[key]
			if key == "cursor" && c.Name == "worker-read" {
				if source, position, ok := strings.Cut(raw, ":"); ok && (source == "terminal" || source == "transcript") {
					raw = position
				}
			}
			n, err := strconv.Atoi(raw)
			max := 100
			if key == "cursor" {
				max = 1<<31 - 1
			} else if key == "timeout-ms" {
				max = 1800000
			} else if c.Name == "worker-read" {
				max = 256 << 10
			}
			if err != nil || n < 0 || n == 0 && key != "cursor" || n > max {
				return fmt.Errorf("--%s 超出范围", key)
			}
		}
	}
	return nil
}
func (c Command) Int(k string, fallback int) int {
	if !c.Has(k) {
		return fallback
	}
	raw := c.Args[k]
	if k == "cursor" && c.Name == "worker-read" {
		if _, position, ok := strings.Cut(raw, ":"); ok {
			raw = position
		}
	}
	n, _ := strconv.Atoi(raw)
	return n
}
func (c Command) ReadOnly() bool {
	return strings.HasSuffix(c.Name, "-list") || strings.HasSuffix(c.Name, "-show") || c.Name == "brief" || c.Name == "worker-read" || c.Name == "run-current" || c.Name == "inbox" || c.Has("dry-run") || c.Name == "check" && (c.Has("peek") || c.Has("all")) || c.Name == "ask" && c.Has("resume")
}
