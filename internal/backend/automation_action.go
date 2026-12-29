package backend

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
)

const workerHandler = "worker.run"
const pluginSurface = "plugin"

var errActionReview = errors.New("请在自动化编辑器重新核对并授权插件动作")

func (c AutomationConfig) background() bool {
	return c.Surface == pluginSurface || c.Surface == buildSurface
}
func (c AutomationConfig) plan() string {
	if c.PluginPlan != "" {
		return c.PluginPlan
	}
	return c.BuildPlan
}

// Only visible, scalar parameters cross the host boundary. No callbacks, prompts,
// workspace authority, session data or hidden execution payloads in the plan.
type actionPlan struct {
	Title  string         `json:"title"`
	Impact string         `json:"impact"`
	Write  *bool          `json:"write"`
	Params map[string]any `json:"params"`
}

func validParams(params map[string]any) bool {
	if params == nil || len(params) > 48 {
		return false
	}
	for k, v := range params {
		if strings.TrimSpace(k) == "" || len(k) > 128 || !actionText(k) || k == "__proto__" || k == "constructor" || k == "prototype" {
			return false
		}
		switch value := v.(type) {
		case bool:
		case string:
			if !actionText(value) {
				return false
			}
		default:
			return false
		}
	}
	return true
}
func parseActionPlan(raw string) (actionPlan, error) {
	var p actionPlan
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.DisallowUnknownFields()
	if len(raw) > 64<<10 || !json.Valid([]byte(raw)) || dec.Decode(&p) != nil || p.Write == nil || !validParams(p.Params) || strings.TrimSpace(p.Title) == "" || !actionText(p.Title) || strings.TrimSpace(p.Impact) == "" || !actionText(p.Impact) {
		return p, errActionReview
	}
	return p, nil
}
func (s *PluginService) PreviewPluginAutomation(ctx context.Context, action, hash, input string) (ActionPreview, error) {
	window, err := s.caller(ctx)
	if err != nil {
		return ActionPreview{}, err
	}
	var params map[string]any
	if len(input) > 64<<10 || json.Unmarshal([]byte(input), &params) != nil || !validParams(params) {
		return ActionPreview{}, errActionReview
	}
	return s.reviewAction(ctx, window, workerHandler, action, hash, input)
}
func (s *AppService) SavePluginAutomation(ctx context.Context, id string, revision int, c AutomationConfig, token string, confirmed, write bool) (Automation, error) {
	if c.PluginPlan == "" || c.BuildPlan != "" {
		return Automation{}, errActionReview
	}
	return s.saveReviewedAction(ctx, id, revision, c, token, confirmed, write)
}
func (s *PluginService) runBackground(ctx context.Context, d AutomationRunDetail) (string, error) {
	c := d.Config
	if c.PluginPlan == "" {
		return s.runBuild(ctx, d)
	}
	p, err := parseActionPlan(c.PluginPlan)
	if err != nil || c.BuildPlan != "" || d.Run.ID == "" {
		return "", errActionReview
	}
	// Resolve defaults again before the execution process can acquire write access.
	preview, err := s.invokeAction(ctx, workerHandler, c.PluginAction, c.PluginHash, "preview", map[string]any{"kind": "preview", "input": p.Params})
	if err != nil {
		return "", err
	}
	current, err := parseActionPlan(string(preview.Plan))
	if err != nil || !reflect.DeepEqual(p, current) {
		return "", errActionReview
	}
	kind := "inspect"
	if *p.Write {
		kind = "run"
	}
	result, err := s.invokeAction(ctx, workerHandler, c.PluginAction, c.PluginHash, kind, map[string]any{"kind": "run", "runId": d.Run.ID, "plan": p})
	if err != nil {
		return "", err
	}
	if result.OK == nil || strings.TrimSpace(result.Message) == "" || !actionText(result.Message) {
		return "", errors.New("插件未返回有效的执行结果")
	}
	if !*result.OK {
		return result.Message, errors.New(result.Message)
	}
	return result.Message, nil
}
