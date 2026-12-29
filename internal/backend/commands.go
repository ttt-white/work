package backend

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
)

type SlashCommandItem struct {
	Name            string   `json:"name"`
	Description     string   `json:"description"`
	ArgumentHint    string   `json:"argumentHint,omitempty"`
	Aliases         []string `json:"aliases,omitempty"`
	Source          string   `json:"source,omitempty"`
	Builtin         bool     `json:"builtin,omitempty"`
	KindUnspecified bool     `json:"kindUnspecified,omitempty"`
}

type SlashSkillItem struct {
	Name              string `json:"name"`
	DisplayName       string `json:"displayName,omitempty"`
	Description       string `json:"description"`
	ArgumentHint      string `json:"argumentHint,omitempty"`
	Scope             string `json:"scope"`
	Path              string `json:"path,omitempty"`
	Reported          bool   `json:"reported,omitempty"`
	UnavailableReason string `json:"unavailableReason,omitempty"`
	Mcp               bool   `json:"mcp,omitempty"`
}

type SlashCatalog struct {
	Agent    string             `json:"agent"`
	Commands []SlashCommandItem `json:"commands"`
	Skills   []SlashSkillItem   `json:"skills"`
}

type slashScan struct {
	done   chan struct{}
	result SlashCatalog
	err    error
}

type commandCatalog struct {
	mu      sync.Mutex
	pending map[string]*slashScan
}

func NewCommandCatalog() *commandCatalog {
	return &commandCatalog{pending: make(map[string]*slashScan)}
}

func validSlashName(name string) bool {
	return name != "" && len([]rune(name)) <= 200 && !strings.ContainsAny(name, "/\\") && strings.IndexFunc(name, func(r rune) bool { return unicode.IsControl(r) || unicode.IsSpace(r) }) < 0
}

// Share concurrent probes but never keep a completed scan across picker opens.
// Only provider rows cross the bridge. Host actions depend on the active tab.
func (s *AppService) SlashCommands(ctx context.Context, agent string, workspacePath string) (SlashCatalog, error) {
	agent = strings.ToLower(strings.TrimSpace(agent))
	switch agent {
	case "codex", "pi", "claude", "opencode", "cursor", "antigravity":
	default:
		if _, ok := specFor(agent); !ok {
			return SlashCatalog{}, errors.New("不支持的智能体")
		}
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return SlashCatalog{}, err
	}
	cwd := workspacePath
	if cwd == "" {
		cwd = home
	}
	if !filepath.IsAbs(cwd) || !ValidDirectory(cwd) {
		return SlashCatalog{}, errWorkspaceChanged
	}
	if p := s.Projects; p != nil {
		p.Mu.Lock()
		allowed := slices.Contains(p.Paths, cwd) || p.activePath(ctx) == cwd || (cwd == home && workspacePath == "")
		p.Mu.Unlock()
		if !allowed {
			return SlashCatalog{}, errWorkspaceChanged
		}
	}
	if s.Commands == nil {
		return scanSlashCatalog(ctx, agent, cwd, home)
	}
	pool, key := s.Commands, agent+"\x00"+cwd
	for {
		pool.mu.Lock()
		pending := pool.pending[key]
		if pending == nil {
			pending = &slashScan{done: make(chan struct{})}
			pool.pending[key] = pending
			pool.mu.Unlock()
			pending.result, pending.err = scanSlashCatalog(ctx, agent, cwd, home)
			pool.mu.Lock()
			delete(pool.pending, key)
			close(pending.done)
			pool.mu.Unlock()
			return pending.result, pending.err
		}
		pool.mu.Unlock()
		select {
		case <-ctx.Done():
			return SlashCatalog{}, ctx.Err()
		case <-pending.done:
			if pending.err == nil || ctx.Err() != nil {
				return pending.result, pending.err
			}
			// The pane that started the scan closed first. Retry in this pane's lifetime.
		}
	}
}

func scanSlashCatalog(ctx context.Context, agent, cwd, home string) (SlashCatalog, error) {
	if err := ctx.Err(); err != nil {
		return SlashCatalog{}, err
	}
	timeout := 7 * time.Second
	if agent == "pi" {
		timeout = 10 * time.Second
	}
	probe, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	result := SlashCatalog{Agent: agent}
	switch agent {
	case "codex":
		if rows, ok := probeCodexSkills(probe, cwd, home); ok {
			result.Skills = rows
		} else if ctx.Err() == nil {
			result = DiscoverCodexSlashCatalog(cwd, home)
		}
	case "pi":
		commands, skills, reported := probePiCommands(probe, cwd)
		result.Commands = commands
		if !reported && ctx.Err() == nil {
			skills = ScanSkillRoots(AgentSkillRoots(agent, cwd, home))
			for i := range skills {
				skills[i].Name = "skill:" + strings.TrimPrefix(skills[i].Name, "skill:")
			}
		}
		result.Skills = skills
	case "claude":
		result = discoverClaudeSlashCatalog(probe, cwd, home)
	case "opencode", "cursor", "antigravity":
		result = discoverACPSlashCatalog(probe, agent, cwd, home)
	default:
		result.Skills = ScanSkillRoots(AgentSkillRoots(agent, cwd, home))
	}
	if err := ctx.Err(); err != nil {
		return SlashCatalog{}, err
	}
	if result.Commands == nil {
		result.Commands = []SlashCommandItem{}
	}
	if result.Skills == nil {
		result.Skills = []SlashSkillItem{}
	}
	return result, nil
}
