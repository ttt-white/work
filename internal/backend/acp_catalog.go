package backend

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"time"
	"unicode"
)

// Never create a disposable session in an agent's persistent history when
// there is no deletion capability. A scan has no prompt or authentication.
func probeACPSession(ctx context.Context, agent, cwd string, read func(*acpClient)) {
	if sessionModelAgent(agent) && agent != "opencode" && agent != "dsh" {
		return
	}
	c, err := startACP(ctx, agent, cwd, true, "")
	if err != nil {
		return
	}
	defer c.close()
	if c.caps.SessionCapabilities.Delete == nil && c.temporary == "" {
		return
	}
	if c.open(ctx, cwd, "") != nil {
		return
	}
	if c.caps.SessionCapabilities.Delete != nil {
		defer func() {
			cleanup, stop := context.WithTimeout(context.WithoutCancel(ctx), 700*time.Millisecond)
			defer stop()
			_ = c.request(cleanup, "session/delete", Frame{"sessionId": c.session.SessionID}, nil)
		}()
	}
	read(c)
}

func ListACPModels(ctx context.Context, agent, home string) []Model {
	// Both listings operate outside the user's project. In particular Cursor
	// keeps each session it creates, but supports a session-free model request.
	if agent == "cursor" {
		c, err := startACP(ctx, agent, home, true, "")
		if err != nil {
			return nil
		}
		defer c.close()
		var list struct {
			Models []struct {
				Value, Name   string
				ConfigOptions []acpOption
			}
		}
		if c.request(ctx, "cursor/list_available_models", Frame{}, &list) != nil {
			return nil
		}
		var result []Model
		for _, item := range list.Models {
			if validACPID(item.Value) {
				result = append(result, modelWithOptions(agent, acpChoice{Value: item.Value, Name: item.Name}, item.ConfigOptions, c.caps.PromptCapabilities.Image))
			}
		}
		return result
	}
	if agent == "opencode" {
		if models := listOpenCodeV1(ctx, home); len(models) != 0 {
			return models
		}
	}
	var result []Model
	probeACPSession(ctx, agent, home, func(c *acpClient) {
		choices, current := c.session.modelList()
		// A model change can replace the entire effort menu. Only inspect a
		// disposable session, with a shared budget for large remote catalogs.
		probe, done := context.WithTimeout(ctx, 2*time.Second)
		defer done()
		initial := c.session.ConfigOptions
		canProbe := acpSelect(initial, "model").ID != ""
		for _, choice := range choices {
			if !validACPID(choice.Value) {
				continue
			}
			model := Model{Agent: agent, Value: choice.Value, Label: choice.Name, TextOnly: !c.caps.PromptCapabilities.Image, Efforts: []string{}}
			// The active model's reasoning options do not describe other models.
			if choice.Value == current {
				model = modelWithOptions(agent, choice, initial, c.caps.PromptCapabilities.Image)
				model.Default = true
			} else if canProbe && probe.Err() == nil && c.chooseModel(probe, choice.Value) == nil {
				if selected := acpSelect(c.session.ConfigOptions, "model"); selected.current() == choice.Value {
					model = modelWithOptions(agent, choice, c.session.ConfigOptions, c.caps.PromptCapabilities.Image)
				}
			}
			result = append(result, model)
		}
	})
	return result
}

func listOpenCodeV1(ctx context.Context, home string) []Model {
	// OpenCode 2 no longer accepts --verbose. Older versions report a model
	// per line followed by a pretty-printed JSON object with variant metadata.
	probe, stop := context.WithTimeout(ctx, 4*time.Second)
	defer stop()
	var output cappedWriter
	output.limit = 1024
	cmd := agentCommand(probe, "opencode", home, "--version")
	cmd.Stdout = &output
	if cmd.Run() != nil || !strings.HasPrefix(strings.TrimPrefix(strings.TrimSpace(output.buffer.String()), "v"), "1.") {
		return nil
	}
	output = cappedWriter{limit: 12 << 20}
	cmd = agentCommand(probe, "opencode", home, "models", "--verbose")
	cmd.Stdout = &output
	if cmd.Run() != nil || output.exceeded {
		return nil
	}
	var models []Model
	rows := strings.Split(strings.ReplaceAll(output.buffer.String(), "\r\n", "\n"), "\n")
	for i := 0; i < len(rows); i++ {
		id := strings.TrimSpace(rows[i])
		provider, name, ok := strings.Cut(id, "/")
		if !ok || provider == "" || name == "" || !validACPID(id) || strings.HasPrefix(id, "{") || strings.IndexFunc(id, unicode.IsSpace) >= 0 {
			continue
		}
		m := Model{Agent: "opencode", Value: id, Label: id, Efforts: []string{}}
		if i+1 < len(rows) && strings.HasPrefix(rows[i+1], "{") {
			start := i + 1
			i = start
			if !strings.HasSuffix(strings.TrimSpace(rows[start]), "}") {
				for i+1 < len(rows) && strings.TrimRight(rows[i], " ") != "}" {
					i++
				}
			}
			var meta struct {
				Name         string
				Variants     map[string]json.RawMessage
				Limit        struct{ Context int }
				Modalities   struct{ Input []string }
				Capabilities struct{ Input struct{ Image *bool } }
			}
			if json.Unmarshal([]byte(strings.Join(rows[start:i+1], "\n")), &meta) == nil {
				if meta.Name != "" {
					m.Label = provider + "/" + meta.Name
				}
				if meta.Limit.Context > 0 {
					m.ContextWindow = meta.Limit.Context
				}
				m.TextOnly = meta.Modalities.Input != nil && !slices.Contains(meta.Modalities.Input, "image")
				if image := meta.Capabilities.Input.Image; image != nil {
					m.TextOnly = !*image
				}
				for key := range meta.Variants {
					if validACPID(key) && key != "default" {
						m.Efforts = append(m.Efforts, key)
					}
				}
				slices.Sort(m.Efforts)
				if len(m.Efforts) > 0 {
					m.Efforts = append(m.Efforts, "default")
					m.DefaultEffort = "default"
				}
			}
		}
		models = append(models, m)
	}
	return models
}

func discoverACPSlashCatalog(ctx context.Context, agent, cwd, home string) SlashCatalog {
	result := SlashCatalog{Agent: agent, Skills: ScanSkillRoots(AgentSkillRoots(agent, cwd, home))}
	if agentCommand(ctx, agentBinary(agent), cwd).Path == "" {
		return result
	}
	var commands []acpCommand
	probeACPSession(ctx, agent, cwd, func(c *acpClient) {
		wait, cancel := context.WithTimeout(ctx, 2200*time.Millisecond)
		defer cancel()
		for c.session.commands == nil && wait.Err() == nil {
			if _, err := c.receive(wait); err != nil {
				return
			}
		}
		commands = c.session.commands
	})
	return appendACPCommands(result, commands)
}

func appendACPCommands(result SlashCatalog, commands []acpCommand) SlashCatalog {
	agent := result.Agent
	seen := make(map[string]bool)
	for _, command := range commands {
		if len(seen) >= 1024 {
			break
		}
		name := strings.TrimPrefix(strings.TrimSpace(command.Name), "/")
		if !validSlashName(name) || seen[name] || agent == "antigravity" && strings.EqualFold(name, "logout") {
			continue
		}
		seen[name] = true
		desc := truncateRunes(strings.TrimSpace(command.Description), 1000)
		hint := truncateRunes(strings.TrimSpace(command.Input.Hint), 200)
		if agent == "cursor" {
			if text, scope, ok := cursorSkill(desc); ok {
				result.Skills = slices.DeleteFunc(result.Skills, func(skill SlashSkillItem) bool { return skill.Name == name })
				result.Skills = append(result.Skills, SlashSkillItem{Name: name, Description: text, ArgumentHint: hint, Scope: scope, Reported: true})
				continue
			}
		}
		result.Commands = append(result.Commands, SlashCommandItem{Name: name, Description: desc, ArgumentHint: hint, Source: agent})
	}
	return result
}

func cursorSkill(description string) (string, string, bool) {
	for _, tag := range []struct{ suffix, scope string }{{"(project skill)", "repo"}, {"(user skill)", "home"}, {"(builtin skill)", "bundled"}, {"(skill)", ""}} {
		if text, ok := strings.CutSuffix(description, tag.suffix); ok {
			return strings.TrimSpace(text), tag.scope, true
		}
	}
	return "", "", false
}
