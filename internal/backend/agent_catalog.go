package backend

import (
	"context"
	"errors"
	"fmt"
	"golang.org/x/mod/semver"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type AgentAvailability struct {
	Agent   string `json:"agent"`
	State   string `json:"state"`
	Chat    bool   `json:"chat"`
	Problem string `json:"problem,omitempty"`
}
type AgentSessionRef struct {
	Agent     string `json:"agent"`
	ID        string `json:"id"`
	Workspace string `json:"workspace"`
	Profile   string `json:"profile"`
}
type AgentSessionModels struct {
	Agent   string  `json:"agent"`
	Models  []Model `json:"models"`
	Current string  `json:"current"`
}

func (r *AgentSessionRef) validate(agent, workspace string) error {
	home, err := os.UserHomeDir()
	if err != nil || r.Agent != agent || !validACPID(r.ID) || strings.HasPrefix(r.ID, "-") || filepath.Clean(r.Workspace) != filepath.Clean(workspace) || r.Profile != agentHome(agent, home) {
		return errors.New("智能体会话所属的工作区或配置已变化，请新建聊天")
	}
	return nil
}
func agentVersion(ctx context.Context, spec agentSpec, cwd string) string {
	ctx, stop := context.WithTimeout(ctx, 4*time.Second)
	defer stop()
	args := append([]string{}, spec.VersionArgs...)
	args = append(args, "--version")
	// VersionArgs contains the subcommand, not a second version switch.
	if len(spec.VersionArgs) > 0 && spec.VersionArgs[len(spec.VersionArgs)-1] == "--version" {
		args = spec.VersionArgs
	}
	cmd := agentCommand(ctx, chatBinary(ctx, spec.ID, cwd), cwd, args...)
	if cmd.Path == "" {
		return ""
	}
	out := &cappedWriter{limit: 16 << 10}
	diagnostic := &cappedWriter{limit: 16 << 10}
	cmd.Stdout, cmd.Stderr = out, diagnostic
	cmd.Env = append(cmd.Env, "NO_COLOR=1", "DISABLE_AUTOUPDATER=1", "KIMI_CODE_NO_AUTO_UPDATE=1")
	if cmd.Run() != nil || out.exceeded || diagnostic.exceeded {
		return ""
	}
	text := out.buffer.String()
	if strings.TrimSpace(text) == "" {
		text = diagnostic.buffer.String()
	}
	return parseCLIVersion(text)
}
func checkACPVersion(ctx context.Context, spec agentSpec, cwd string) (string, error) {
	if spec.MinimumVersion == "" {
		return "", nil
	}
	version := agentVersion(ctx, spec, cwd)
	if version == "" {
		return "", fmt.Errorf("无法确认 %s 聊天引擎版本，请检查官方 CLI 安装", spec.Label)
	}
	if semver.Compare("v"+version, "v"+spec.MinimumVersion) < 0 {
		return version, fmt.Errorf("%s 原生聊天需要 CLI %s 或更高版本，当前为 %s；仍可使用 CLI 入口", spec.Label, spec.MinimumVersion, version)
	}
	return version, nil
}
func agentAvailability(ctx context.Context, spec agentSpec, home string) AgentAvailability {
	row := AgentAvailability{Agent: spec.ID, State: "missing"}
	if spec.ModelDiscovery == "none" {
		row.State = "cli-only"
		return row
	}
	if spec.ChatCommand == "" {
		return row
	}
	if agentCommand(ctx, chatBinary(ctx, spec.ID, home), home).Path == "" {
		return row
	}
	if _, err := checkACPVersion(ctx, spec, home); err != nil {
		row.State, row.Problem = "version", err.Error()
		return row
	}
	row.Chat, row.State = true, "session"
	return row
}
func (c *acpClient) publishSession(ctx context.Context, workspace string) error {
	// Stateless ACP peers still receive the visible transcript on the next turn.
	if !c.caps.LoadSession && c.caps.SessionCapabilities.Resume == nil && c.agent != "dsh" {
		return c.publishModels(ctx)
	}
	sink, ok := ctx.Value(approvalSinkKey{}).(approvalSink)
	if !ok {
		return nil
	}
	profile := c.profile
	if profile == "" {
		home, _ := os.UserHomeDir()
		profile = agentHome(c.agent, home)
	}
	ref := &AgentSessionRef{Agent: c.agent, ID: c.session.SessionID, Workspace: workspace, Profile: profile}
	if err := sink.send(TurnUpdate{Session: ref}); err != nil {
		return err
	}
	return c.publishModels(ctx)
}
func (c *acpClient) publishModels(ctx context.Context) error {
	sink, ok := ctx.Value(approvalSinkKey{}).(approvalSink)
	if !ok {
		return nil
	}
	choices, current := c.session.modelList()
	models := make([]Model, 0, len(choices))
	for _, choice := range choices {
		if !validACPID(choice.Value) {
			continue
		}
		model := modelWithOptions(c.agent, choice, nil, c.caps.PromptCapabilities.Image)
		if choice.Value == current {
			model = modelWithOptions(c.agent, choice, c.session.ConfigOptions, c.caps.PromptCapabilities.Image)
			model.Default = true
		}
		if c.agent == "dsh" {
			for i, v := range model.Efforts {
				if v == "" {
					model.Efforts[i] = "default"
				}
			}
			if model.DefaultEffort == "" {
				model.DefaultEffort = "default"
			}
		}
		if c.agent == "grokbuild" {
			grokModelMetadata(&model, c.session.Models)
		}
		if model.Label == "" {
			model.Label = choice.Value
		}
		models = append(models, model)
	}
	return sink.send(TurnUpdate{Models: &AgentSessionModels{Agent: c.agent, Models: models, Current: current}})
}
