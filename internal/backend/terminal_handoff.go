package backend

import (
	"context"
	"errors"
	"regexp"
	"strconv"
	"strings"
)

// Prompt text never belongs in the launch command, environment or shell history.
// The renderer delivers it only to a newly started interactive agent.
type TerminalHandoffOptions struct {
	Effort string `json:"effort"`
	Fast   bool   `json:"fast"`
}

var cursorVariant = regexp.MustCompile(`-(thinking|low|medium|high|xhigh|extra-high|max|fast)$`)
var agyVariant = regexp.MustCompile(`^(.+)([-:])(none|minimal|low|medium|high|xhigh|max)$`)

func cursorTerminalModel(model, effort string, fast bool) string {
	if model == "default" || model == "auto" {
		return "auto"
	}
	if cursorVariant.MatchString(model) || (effort == "" && !fast) {
		return model
	}
	if strings.HasPrefix(model, "claude-") {
		model += "-thinking"
	}
	if model == "grok-4.5" || model == "grok-4.6" {
		model = "cursor-" + model
	}
	if effort == "extra-high" {
		effort = "xhigh"
	}
	if effort != "" {
		model += "-" + effort
	}
	if fast {
		model += "-fast"
	}
	return model
}

func (s *AppService) terminalHandoffArgs(ctx context.Context, req TerminalStartRequest) ([]string, error) {
	if req.SessionID != "" || req.Command != "" || req.InheritCwdFrom != "" || s.Models == nil || s.Projects == nil {
		return nil, errors.New("终端交接需要在当前工作区打开新的智能体会话")
	}
	s.Projects.Mu.Lock()
	current := s.Projects.activePath(ctx)
	s.Projects.Mu.Unlock()
	if current == "" || req.WorkspacePath != current {
		return nil, errors.New("工作区已切换，请重新交接")
	}
	return s.terminalModelArgs(req)
}
func (s *AppService) terminalModelArgs(req TerminalStartRequest) ([]string, error) {
	effort, fast := req.Handoff.Effort, req.Handoff.Fast
	model, err := s.Models.Lookup(req.Agent, req.Model, effort)
	if err != nil {
		return nil, err
	}
	if fast && !model.Fast {
		return nil, errors.New("该模型不支持快速模式")
	}
	if effort == "default" {
		effort = ""
	}
	id := model.Value
	if !validACPID(id) || strings.HasPrefix(id, "-") || effort != "" && (!validACPID(effort) || strings.HasPrefix(effort, "-")) {
		return nil, errors.New("无效的终端模型选项")
	}
	var args []string
	switch req.Agent {
	case "pi":
		args = []string{"--model", id}
		if effort != "" {
			args = append(args, "--thinking", effort)
		}
	case "claude":
		if id != "default" {
			args = []string{"--model", id}
		}
		if effort != "" {
			args = append(args, "--effort", effort)
		}
		if model.Fast {
			args = append(args, "--settings", `{"fastMode":`+strconv.FormatBool(fast)+"}")
		}
	case "codex":
		args = []string{"-m", id}
		if effort != "" {
			args = append(args, "-c", "model_reasoning_effort="+strconv.Quote(effort))
		}
		if fast && model.FastTier != "" {
			args = append(args, "-c", "service_tier="+strconv.Quote(model.FastTier))
		}
	case "cursor":
		args = []string{"--model", cursorTerminalModel(id, effort, fast)}
	case "opencode":
		if effort != "" {
			if strings.Contains(id, "#") {
				return nil, errors.New("此 OpenCode 模型已指定推理选项")
			}
			id += "#" + effort
		}
		args = []string{"--model", id}
	case "antigravity":
		if parts := agyVariant.FindStringSubmatch(id); parts != nil && effort != "" {
			if parts[2] == "-" && parts[3] != effort {
				id = parts[1]
			} else {
				effort = ""
			}
		}
		args = []string{"--model", id}
		if effort != "" {
			args = append(args, "--effort", effort)
		}
	default:
		return nil, errors.New("不支持此终端智能体")
	}
	return args, nil
}
