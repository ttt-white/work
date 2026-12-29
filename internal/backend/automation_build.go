package backend

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
)

const buildHandler = "build.pipeline"
const buildSurface = "build"

var errBuildReview = errors.New("请在自动化编辑器中重新核对并授权流水线")

// BuildPlan is a value snapshot. No pointers in AutomationConfig: pending recovery
// compares the entire config by value before it can resume a scheduled occurrence.
type buildPlan struct {
	Mode  string
	Draft struct {
		Target struct{ Kind, Key string }
		Values map[string]any
	}
	Job, Source, Title, Fingerprint, Impact string
	Branch, Tag                             string
	Components, Images                      []string
	Params                                  map[string]any
	Deploy                                  *bool
}

func parseBuildPlan(raw string) (buildPlan, error) {
	var p buildPlan
	if len(raw) > 64<<10 || !json.Valid([]byte(raw)) {
		return p, errBuildReview
	}
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&p) != nil || p.Deploy == nil || p.Mode != "build" && p.Mode != "inspect" || p.Draft.Target.Kind != "product" && p.Draft.Target.Kind != "project" || p.Params == nil || p.Draft.Values == nil || len(p.Components) > 48 || len(p.Images) > 48 {
		return p, errBuildReview
	}
	if p.Mode == "inspect" && (*p.Deploy || len(p.Params) != 0 || len(p.Draft.Values) != 0) {
		return p, errBuildReview
	}
	if hash, err := hex.DecodeString(p.Fingerprint); err != nil || len(hash) != 32 {
		return p, errBuildReview
	}
	for _, v := range []string{p.Job, p.Source, p.Title, p.Impact, p.Draft.Target.Key} {
		if v == "" || !actionText(v) {
			return p, errBuildReview
		}
	}
	for _, v := range append(append([]string{p.Branch, p.Tag}, p.Components...), p.Images...) {
		if !actionText(v) {
			return p, errBuildReview
		}
	}
	for _, fields := range []map[string]any{p.Params, p.Draft.Values} {
		if len(fields) > 48 {
			return p, errBuildReview
		}
		for k, v := range fields {
			if k == "" || !actionText(k) {
				return p, errBuildReview
			}
			switch t := v.(type) {
			case string:
				if !actionText(t) {
					return p, errBuildReview
				}
			case bool:
			default:
				return p, errBuildReview
			}
		}
	}
	return p, nil
}

type BuildPreset struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func (s *PluginService) ListBuildPresets(ctx context.Context, action, hash string) ([]BuildPreset, error) {
	if _, err := s.caller(ctx); err != nil {
		return nil, err
	}
	out, err := s.invokeAction(ctx, buildHandler, action, hash, "presets", map[string]any{"kind": "presets"})
	if err != nil {
		return nil, err
	}
	if out.Presets == nil || len(out.Presets) > 40 {
		return nil, errBuildReview
	}
	for _, p := range out.Presets {
		if !validAutomationID(p.ID) || p.Name == "" || !actionText(p.Name) {
			return nil, errBuildReview
		}
	}
	return out.Presets, nil
}

func (s *PluginService) PreviewAutomationBuild(ctx context.Context, action, hash, input string) (ActionPreview, error) {
	window, err := s.caller(ctx)
	if err != nil {
		return ActionPreview{}, err
	}
	return s.previewBuild(ctx, window, action, hash, input)
}
func (s *PluginService) previewBuild(ctx context.Context, window int, action, hash, input string) (ActionPreview, error) {
	if len(input) > 64<<10 || !json.Valid([]byte(input)) {
		return ActionPreview{}, errBuildReview
	}
	return s.reviewAction(ctx, window, buildHandler, action, hash, input)
}

// The ordinary SaveAutomation and Worker proposals cannot supply a build grant.
func (s *AppService) SaveBuildAutomation(ctx context.Context, id string, revision int, c AutomationConfig, token string, confirmed, deploy bool) (Automation, error) {
	if c.PluginPlan != "" {
		return Automation{}, errActionReview
	}
	return s.saveReviewedAction(ctx, id, revision, c, token, confirmed, deploy)
}
func (s *PluginService) runBuild(ctx context.Context, d AutomationRunDetail) (string, error) {
	c := d.Config
	plan, err := parseBuildPlan(c.BuildPlan)
	if err != nil {
		return "", err
	}
	kind := "run"
	if plan.Mode == "inspect" {
		kind = "inspect"
	}
	out, err := s.invokeAction(ctx, buildHandler, c.PluginAction, c.PluginHash, kind, map[string]any{"kind": "run", "plan": json.RawMessage(c.BuildPlan), "runId": d.Run.ID})
	if err != nil {
		return "", err
	}
	if out.OK == nil || out.Message == "" || !actionText(out.Message) {
		return "", errors.New("未能确认执行结果，请核对构建中心和 Jenkins")
	}
	if !*out.OK {
		return out.Message, errors.New(out.Message)
	}
	return out.Message, nil
}
