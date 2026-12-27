package backend

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"unicode"
)

func (s *SlashSkillItem) applyInterface(display, short, fallback string) {
	if name := strings.TrimSpace(display); name != s.Name {
		s.DisplayName = name
	}
	if text := strings.TrimSpace(short); text != "" {
		s.Description = text
	} else if text := strings.TrimSpace(fallback); text != "" {
		s.Description = text
	}
}

type codexSkillReport struct {
	Data []struct {
		Cwd    string
		Skills []struct {
			Name, Path, Description, ShortDescription, Scope string
			Enabled                                          *bool
			Interface                                        struct{ DisplayName, ShortDescription string }
		}
	}
}

func requestCodexSkills(enc *json.Encoder, cwd string) error {
	return enc.Encode(Frame{"id": 5, "method": "skills/list", "params": Frame{"cwds": []string{cwd}, "forceReload": true}})
}

// An empty list for this folder is authoritative. A missing entry (or a
// legacy server) is different and allows the local scan to take over.
func (r codexSkillReport) rows(cwd, home string) ([]SlashSkillItem, bool) {
	for _, entry := range r.Data {
		if entry.Cwd != cwd || entry.Skills == nil {
			continue
		}
		var out []SlashSkillItem
		seen := map[string]bool{}
		for _, sk := range entry.Skills {
			if sk.Enabled != nil && !*sk.Enabled || !validSlashName(sk.Name) || !filepath.IsAbs(sk.Path) || strings.IndexFunc(sk.Path, unicode.IsControl) >= 0 || seen[sk.Path] {
				continue
			}
			seen[sk.Path] = true
			item := SlashSkillItem{Name: sk.Name, Path: sk.Path, Reported: true, Description: strings.TrimSpace(sk.Description), Scope: codexSkillScope(cwd, home, sk.Path, sk.Scope)}
			item.applyInterface(sk.Interface.DisplayName, sk.Interface.ShortDescription, sk.ShortDescription)
			out = append(out, item)
		}
		return out, true
	}
	return nil, false
}

func codexSkillScope(cwd, home, path, scope string) string {
	within := func(root string) bool {
		rel, err := filepath.Rel(root, path)
		return err == nil && filepath.IsLocal(rel)
	}
	switch {
	case within(filepath.Join(codexHome(home), "plugins", "cache")):
		return "plugin"
	case within(filepath.Join(codexHome(home), "skills", ".system")):
		return "bundled"
	case within(filepath.Join(cwd, ".agents", "skills")) || within(filepath.Join(cwd, ".codex", "skills")):
		return "repo"
	case within(filepath.Join(home, ".agents", "skills")) || within(filepath.Join(codexHome(home), "skills")):
		return "home"
	}
	switch scope {
	case "system", "bundled", "builtin":
		return "bundled"
	case "repo", "project":
		return "repo"
	case "home", "user":
		return "home"
	case "plugin":
		return "plugin"
	}
	return ""
}

func probeCodexSkills(ctx context.Context, cwd, home string) ([]SlashSkillItem, bool) {
	cmd := agentCommand(ctx, "codex", home, "app-server")
	var result codexSkillReport
	initialized := false
	_ = frames(ctx, cmd, func(enc *json.Encoder) error {
		return enc.Encode(Frame{"id": 1, "method": "initialize", "params": Frame{"clientInfo": Frame{"name": appSlug, "version": appVersion()}}})
	}, func(line []byte, enc *json.Encoder) (bool, error) {
		var msg struct {
			ID     int
			Method string
			Error  *CodexFailure
			Result codexSkillReport
		}
		if json.Unmarshal(line, &msg) != nil || msg.Method != "" {
			return false, nil
		}
		if !initialized && msg.ID == 1 {
			if msg.Error != nil {
				return true, nil
			}
			if err := enc.Encode(Frame{"method": "initialized"}); err != nil {
				return true, err
			}
			initialized = true
			return false, requestCodexSkills(enc, cwd)
		}
		if initialized && msg.ID == 5 {
			if msg.Error == nil {
				result = msg.Result
			}
			return true, nil
		}
		return false, nil
	})
	return result.rows(cwd, home)
}

func DiscoverCodexSlashCatalog(cwd, home string) SlashCatalog {
	skills := ScanSkillRoots(AgentSkillRoots("codex", cwd, home))
	return SlashCatalog{Agent: "codex", Skills: append(skills, scanCodexPluginSkills(home)...)}
}

func selectedCodexSkills(req TurnRequest, loaded []SlashSkillItem) []Frame {
	available := make(map[string]string, len(loaded))
	for _, skill := range loaded {
		available[skill.Path] = skill.Name
	}
	var refs []Frame
	for _, pick := range req.Skills {
		if pick.Name == "" || available[pick.Path] != pick.Name {
			continue
		}
		token := "$" + pick.Name
		for rest := req.Prompt; ; {
			_, after, found := strings.Cut(rest, token)
			if !found {
				break
			}
			if len(after) == 0 || !strings.ContainsRune("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_:-", rune(after[0])) {
				refs = append(refs, Frame{"type": "skill", "name": pick.Name, "path": pick.Path})
				delete(available, pick.Path)
				break
			}
			rest = after
		}
	}
	return refs
}
