package backend

import (
	"context"
	"encoding/json"
	"strings"
)

func probePiCommands(ctx context.Context, cwd string) ([]SlashCommandItem, []SlashSkillItem, bool) {
	cmd := agentCommand(ctx, "pi", cwd, append(piArgs(true), "--no-tools")...)
	var commands []SlashCommandItem
	var skills []SlashSkillItem
	var reported bool
	_ = frames(ctx, cmd, func(enc *json.Encoder) error {
		return enc.Encode(Frame{"id": "1", "type": "get_commands"})
	}, func(line []byte, enc *json.Encoder) (bool, error) {
		var msg struct {
			Type    string `json:"type"`
			Command string `json:"command"`
			ID      any    `json:"id"`
			Success bool   `json:"success"`
			Data    struct {
				Commands []struct {
					Name        string `json:"name"`
					Description string `json:"description"`
					Source      string `json:"source"`
					SourceInfo  struct {
						Scope string `json:"scope"`
						Path  string `json:"path"`
					} `json:"sourceInfo"`
				} `json:"commands"`
			} `json:"data"`
		}
		if json.Unmarshal(line, &msg) != nil {
			return false, nil
		}
		if msg.Type == "extension_ui_request" {
			return false, cancelPiDialog(enc, msg.ID)
		}
		if msg.Type != "response" || msg.Command != "get_commands" {
			return false, nil
		}
		if !msg.Success || msg.Data.Commands == nil {
			return true, nil
		}
		reported = true
		for _, entry := range msg.Data.Commands {
			name := strings.TrimPrefix(strings.TrimSpace(entry.Name), "/")
			if !validSlashName(name) {
				continue
			}
			desc := strings.TrimSpace(entry.Description)
			if entry.Source == "skill" || strings.HasPrefix(name, "skill:") {
				scope := "home"
				switch entry.SourceInfo.Scope {
				case "project", "repo":
					scope = "repo"
				case "builtin", "system":
					scope = "bundled"
				case "plugin", "package":
					scope = "plugin"
				}
				if !strings.HasPrefix(name, "skill:") {
					name = "skill:" + name
				}
				skills = append(skills, SlashSkillItem{
					Name:        name,
					Description: desc,
					Scope:       scope, Reported: true,
					Path: entry.SourceInfo.Path,
				})
				continue
			}
			commands = append(commands, SlashCommandItem{
				Name:        name,
				Description: desc,
				Source:      entry.Source,
			})
		}
		return true, nil
	})
	return commands, skills, reported
}
