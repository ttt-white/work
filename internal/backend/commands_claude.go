package backend

import (
	"context"
	"encoding/json"
	"io/fs"
	"path/filepath"
	"slices"
	"strings"
)

func probeClaudeCommands(ctx context.Context, cwd string) []SlashCommandItem {
	args := append(claudeArgs(true), "--settings", `{"disableAllHooks":true}`)
	cmd := agentCommand(ctx, "claude", cwd, args...)
	var out []SlashCommandItem
	_ = frames(ctx, cmd, func(enc *json.Encoder) error {
		return enc.Encode(Frame{
			"type":       "control_request",
			"request_id": "work-init",
			"request":    Frame{"subtype": "initialize"},
		})
	}, func(line []byte, _ *json.Encoder) (bool, error) {
		var msg struct {
			Type     string
			Response struct {
				Subtype   string
				RequestID string `json:"request_id"`
				Response  struct {
					Commands []struct {
						Name         string   `json:"name"`
						Description  string   `json:"description"`
						ArgumentHint string   `json:"argumentHint"`
						Aliases      []string `json:"aliases"`
						Builtin      bool     `json:"builtin"`
					} `json:"commands"`
				} `json:"response"`
			}
		}
		if json.Unmarshal(line, &msg) != nil || msg.Type != "control_response" || msg.Response.RequestID != "work-init" {
			return false, nil
		}
		if msg.Response.Subtype != "success" {
			return true, nil
		}
		if msg.Response.Response.Commands != nil {
			out = []SlashCommandItem{}
		}
		for _, c := range msg.Response.Response.Commands {
			if len(out) >= 1024 {
				break
			}
			c.Name = strings.TrimPrefix(strings.TrimSpace(c.Name), "/")
			if !validSlashName(c.Name) || strings.HasPrefix(c.Name, "__") {
				continue
			}
			out = append(out, SlashCommandItem{
				Name:         strings.TrimPrefix(c.Name, "/"),
				Description:  strings.TrimSpace(c.Description),
				ArgumentHint: strings.TrimSpace(c.ArgumentHint),
				Aliases:      c.Aliases,
				Source:       "claude", Builtin: c.Builtin, KindUnspecified: !c.Builtin,
			})
		}
		return true, nil
	})
	return out
}

func scanMarkdownCommands(root string) []SlashCommandItem {
	if root == "" {
		return nil
	}
	var results []SlashCommandItem
	_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if !strings.HasSuffix(strings.ToLower(d.Name()), ".md") {
			return nil
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return nil
		}
		base := strings.TrimSuffix(filepath.ToSlash(rel), ".md")
		name := strings.ReplaceAll(base, "/", ":")
		if !validSlashName(name) {
			return nil
		}
		meta := readSkillMetadata(path, true)
		if meta.UserInvocable != nil && !*meta.UserInvocable {
			return nil
		}
		results = append(results, SlashCommandItem{
			Name:        name,
			Description: meta.Description, ArgumentHint: meta.ArgumentHint,
			Source: "custom",
		})
		return nil
	})
	return results
}

func discoverClaudeSlashCatalog(ctx context.Context, cwd, home string) SlashCatalog {
	live := probeClaudeCommands(ctx, cwd)
	result := SlashCatalog{Agent: "claude", Skills: ScanSkillRoots(AgentSkillRoots("claude", cwd, home))}
	if live == nil {
		for _, dir := range []string{filepath.Join(cwd, ".claude"), skillConfigDir("CLAUDE_CONFIG_DIR", filepath.Join(home, ".claude"))} {
			live = append(live, scanMarkdownCommands(filepath.Join(dir, "commands"))...)
		}
	} else {
		// Initialize sends descriptors before the session identifies their kind.
		// Keep disk details only for skills accepted by the running agent.
		loaded := map[string]bool{}
		for _, item := range live {
			if item.KindUnspecified {
				loaded[item.Name] = true
				for _, alias := range item.Aliases {
					loaded[alias] = true
				}
			}
		}
		result.Skills = slices.DeleteFunc(result.Skills, func(skill SlashSkillItem) bool { return !loaded[skill.Name] })
	}
	seen := map[string]int{}
	for _, item := range live {
		if i, ok := seen[item.Name]; ok {
			row := &result.Commands[i]
			row.Builtin = row.Builtin && item.Builtin
			row.KindUnspecified = row.KindUnspecified || item.KindUnspecified
			if row.Description == "" {
				row.Description = item.Description
			}
			if row.ArgumentHint == "" {
				row.ArgumentHint = item.ArgumentHint
			}
			continue
		}
		seen[item.Name] = len(result.Commands)
		result.Commands = append(result.Commands, item)
	}
	return result
}
