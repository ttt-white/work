package backend

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"
)

var errACPPlanUnavailable = errors.New("此智能体无法应用只读计划模式，请切换模式后重试")

type acpChoice struct {
	Value, Name string
	Options     []acpChoice
}

type acpOption struct {
	ID, Type, Category string
	CurrentValue       any
	Options            []acpChoice
}

type acpSession struct {
	SessionID     string
	ConfigOptions []acpOption
	Models        acpModelState
	Modes         struct {
		CurrentModeID  string
		AvailableModes []struct{ ID string }
	}
	commands []acpCommand
}

type acpModelState struct {
	CurrentModelID  string
	AvailableModels []struct {
		ModelID, Name string
		Meta          struct {
			TotalContextTokens      int
			SupportsReasoningEffort bool
			ReasoningEffort         string
			ReasoningEfforts        []json.RawMessage
		} `json:"_meta"`
	}
}

type acpCommand struct {
	Name, Description string
	Input             struct{ Hint string }
}
type acpUpdates struct {
	commands []acpCommand
	config   []acpOption
}

func (o acpOption) choices() []acpChoice {
	var choices []acpChoice
	for _, choice := range o.Options {
		if choice.Options != nil {
			choices = append(choices, choice.Options...)
		} else if choice.Value == "" || validACPID(choice.Value) {
			choices = append(choices, choice)
		}
	}
	return choices
}
func (o acpOption) has(value string) bool {
	return slices.ContainsFunc(o.choices(), func(row acpChoice) bool { return row.Value == value })
}
func (o acpOption) current() string {
	switch v := o.CurrentValue.(type) {
	case string:
		return v
	case bool:
		return strconv.FormatBool(v)
	}
	return ""
}
func acpSelect(options []acpOption, category string) acpOption {
	var found acpOption
	for _, o := range options {
		if !validACPID(o.ID) {
			continue
		}
		if category == "fast" && o.ID == "fast" && (o.Type == "boolean" || o.Type == "select") {
			return o
		}
		// Some clients supply only the standard option ID. Missing a mode
		// selector here could silently retain an auto-approving mode.
		byID := o.ID == category && (category == "model" || category == "mode" && o.Category == "")
		if o.Type != "select" || o.Category != category && !byID {
			continue
		}
		if category != "thought_level" {
			return o
		}
		// Some agents also report a binary thinking switch in this category.
		if found.ID == "" || len(o.choices()) > len(found.choices()) || len(o.choices()) == len(found.choices()) && strings.Contains(o.ID, "effort") && !strings.Contains(found.ID, "effort") {
			found = o
		}
	}
	return found
}
func (s acpSession) modelList() ([]acpChoice, string) {
	if selector := acpSelect(s.ConfigOptions, "model"); selector.ID != "" {
		return selector.choices(), selector.current()
	}
	choices := make([]acpChoice, 0, len(s.Models.AvailableModels))
	for _, item := range s.Models.AvailableModels {
		choices = append(choices, acpChoice{Value: item.ModelID, Name: item.Name})
	}
	return choices, s.Models.CurrentModelID
}
func modelWithOptions(agent string, choice acpChoice, options []acpOption, image bool) Model {
	m := Model{Agent: agent, Value: choice.Value, Label: choice.Name, TextOnly: !image, Efforts: []string{}}
	effort := acpSelect(options, "thought_level")
	for _, entry := range effort.choices() {
		if (validACPID(entry.Value) || agent == "dsh" && entry.Value == "") && !slices.Contains(m.Efforts, entry.Value) {
			m.Efforts = append(m.Efforts, entry.Value)
		}
	}
	if slices.Contains(m.Efforts, effort.current()) {
		m.DefaultEffort = effort.current()
	}
	fast := acpSelect(options, "fast")
	if fast.ID != "" && (fast.Type == "boolean" || (fast.has("false") && fast.has("true"))) {
		m.Fast = true
		m.DefaultFastMode = fast.current() == "true"
	}
	return m
}

func (c *acpClient) setOption(ctx context.Context, option acpOption, value string) error {
	if option.ID == "" || (option.Type == "select" && !option.has(value)) {
		return errors.New("智能体未提供所选配置，请刷新模型列表")
	}
	if option.current() == value {
		return nil
	}
	params := Frame{"sessionId": c.session.SessionID, "configId": option.ID, "value": value}
	if option.Type == "boolean" {
		params["type"] = "boolean"
		params["value"] = value == "true"
	}
	var response struct{ ConfigOptions []acpOption }
	if err := c.request(ctx, "session/set_config_option", params, &response); err != nil {
		return err
	}
	if response.ConfigOptions != nil {
		c.session.ConfigOptions = response.ConfigOptions
	}
	// An update can precede the response. Only a reported matching value
	// confirms the selection. Never send on an unconfirmed fallback model.
	for _, o := range c.session.ConfigOptions {
		if o.ID == option.ID && o.current() == value {
			return nil
		}
	}
	return errors.New("智能体没有应用所选配置，请重新选择")
}

func (c *acpClient) chooseModel(ctx context.Context, value string) error {
	choices, current := c.session.modelList()
	if c.agent == "dsh" {
		value = dshModelID(value, choices)
	}
	if current == value {
		return nil
	}
	if len(choices) > 0 && !slices.ContainsFunc(choices, func(choice acpChoice) bool { return choice.Value == value }) {
		return errors.New("所选模型在当前项目中不可用，请刷新模型列表")
	}
	if selector := acpSelect(c.session.ConfigOptions, "model"); selector.ID != "" {
		return c.setOption(ctx, selector, value)
	}
	if err := c.request(ctx, "session/set_model", Frame{"sessionId": c.session.SessionID, "modelId": value}, nil); err != nil {
		return err
	}
	c.session.Models.CurrentModelID = value
	return nil
}

func (c *acpClient) configure(ctx context.Context, req TurnRequest) error {
	if req.Model != "" {
		if err := c.chooseModel(ctx, req.Model); err != nil {
			return err
		}
	}
	if req.Effort != "" {
		effort := req.Effort
		option := acpSelect(c.session.ConfigOptions, "thought_level")
		if c.agent == "dsh" && effort == "default" {
			effort = ""
		}
		// The host's default choice leaves the provider's native default untouched.
		if effort != "default" || option.has("default") {
			if err := c.setOption(ctx, option, effort); err != nil {
				return err
			}
		}
	}
	fast := acpSelect(c.session.ConfigOptions, "fast")
	if fast.ID != "" || req.Fast {
		if err := c.setOption(ctx, fast, strconv.FormatBool(req.Fast)); err != nil {
			return err
		}
	}
	if err := c.configureMode(ctx, req); err != nil {
		if req.Plan {
			return errACPPlanUnavailable
		}
		if req.PermissionMode != "" {
			return errPermissionUnavailable
		}
		return err
	}
	return nil
}

func (c *acpClient) configureMode(ctx context.Context, req TurnRequest) error {
	if sessionModelAgent(c.agent) && req.PermissionMode == "" {
		req.Plan = true
	}
	if handled, err := c.configureAgentPermission(ctx, req); handled {
		return err
	}
	// Mode and permission requests are separate. OpenCode's normal interaction
	// is build, while agy's default mode prompts instead of approving edits.
	mode := acpSelect(c.session.ConfigOptions, "mode")
	preferred := []string{"read-only", "ask", "default"}
	if sessionModelAgent(c.agent) {
		preferred = append(preferred, "agent", "build", "code")
	}
	if c.agent == "opencode" {
		preferred = append(preferred, "build")
	}
	if req.Plan {
		// Refusing permission callbacks alone cannot restrict tools the agent
		// was already allowed to use in build or agent mode.
		preferred = []string{"plan", "read-only"}
		if strings.HasPrefix(req.Prompt, "/") && !(c.agent == "antigravity" && c.caps.Meta.Antigravity.SystemPrompt.Append) {
			preferred = []string{"plan"}
		}
	} else if req.PermissionMode != "" {
		switch c.agent {
		case "antigravity":
			preferred = []string{"default", "ask"}
			if req.PermissionMode == permissionEdits || req.PermissionMode == permissionAuto {
				preferred = []string{req.PermissionMode}
			}
		case "opencode":
			preferred = []string{"build", "default", "ask"}
		case "cursor":
			preferred = []string{"agent", "default", "ask"}
		}
	}
	for _, target := range preferred {
		if mode.has(target) {
			return c.setOption(ctx, mode, target)
		}
		if mode.ID == "" && slices.ContainsFunc(c.session.Modes.AvailableModes, func(row struct{ ID string }) bool { return row.ID == target }) {
			if c.session.Modes.CurrentModeID == target {
				return nil
			}
			return c.request(ctx, "session/set_mode", Frame{"sessionId": c.session.SessionID, "modeId": target}, nil)
		}
	}
	current := c.session.Modes.CurrentModeID
	if mode.ID != "" {
		current = mode.current()
	}
	if req.PermissionMode == permissionEdits || req.PermissionMode == permissionAuto {
		return errPermissionUnavailable
	}
	if req.Plan || req.PermissionMode != "" {
		// A basic ACP provider can offer just permission callbacks. If it
		// advertises modes, the active mode must agree with the selection.
		noModes := mode.ID == "" && current == "" && len(c.session.Modes.AvailableModes) == 0
		if slices.Contains(preferred, current) || !req.Plan && noModes {
			return nil
		}
		return errPermissionUnavailable
	}
	switch strings.ToLower(current) {
	case "", "default", "ask", "read-only", "plan", "agent":
		return nil
	default:
		return errors.New("当前智能体没有可安全使用的权限模式")
	}
}
