package backend

import (
	"bufio"
	"bytes"
	"io"
	"os"
	"path/filepath"
	"strings"

	"go.yaml.in/yaml/v3"
)

type skillRootSpec struct {
	dir   string
	scope string
	codex bool
}

func skillConfigDir(key, fallback string) string {
	if value := os.Getenv(key); filepath.IsAbs(value) {
		return filepath.Clean(value)
	}
	return fallback
}

// The cross-agent roots contain regular skills only. Never import another
// agent's bundled skills, plugins, or a relocated private configuration.
func AgentSkillRoots(agent, cwd, home string) []skillRootSpec {
	var roots []skillRootSpec
	add := func(scope string, segments ...string) {
		roots = append(roots, skillRootSpec{dir: filepath.Join(segments...), scope: scope, codex: agent == "codex"})
	}
	both := func(name string) { add("repo", cwd, name, "skills"); add("home", home, name, "skills") }
	if agent != "claude" {
		both(".agents")
	}
	switch agent {
	case "codex":
		add("repo", cwd, ".codex", "skills")
		add("home", codexHome(home), "skills")
		add("bundled", codexHome(home), "skills", ".system")
	case "claude":
		add("repo", cwd, ".claude", "skills")
		add("home", skillConfigDir("CLAUDE_CONFIG_DIR", filepath.Join(home, ".claude")), "skills")
	case "pi":
		add("home", skillConfigDir("PI_CODING_AGENT_DIR", filepath.Join(home, ".pi", "agent")), "skills")
	case "opencode":
		add("repo", cwd, ".opencode", "skills")
		add("home", skillConfigDir("XDG_CONFIG_HOME", filepath.Join(home, ".config")), "opencode", "skills")
		if config := skillConfigDir("OPENCODE_CONFIG_DIR", ""); config != "" {
			add("home", config, "skills")
		}
		both(".claude")
	case "cursor":
		both(".cursor")
		add("bundled", home, ".cursor", "skills-cursor")
		both(".claude")
		both(".codex")
		both(".grok")
	case "dsh", "hermes", "kimi", "copilot", "omp", "grokbuild", "codebuddy", "qoder", "qoder-cn", "mcode", "zcode", "openclaw":
		add("home", agentHome(agent, home), "skills")
		if spec, ok := specFor(agent); ok && spec.HomeDir != "" {
			add("repo", cwd, strings.Split(spec.HomeDir, "/")[0], "skills")
		}
	case "stepcode":
		add("home", agentHome(agent, home), "agent", "skills")
		add("repo", cwd, ".stepcode", "skills")
	case "gemini":
		add("home", agentHome(agent, home), ".gemini", "skills")
		add("repo", cwd, ".gemini", "skills")
	case "antigravity":
		add("home", home, ".gemini", "config", "skills")
		add("home", home, ".gemini", "antigravity-cli", "skills")
		add("home", home, ".gemini", "skills")
	}
	return roots
}

type skillMetadata struct {
	Name          string `yaml:"name"`
	Description   string `yaml:"description"`
	ArgumentHint  string `yaml:"argument-hint"`
	UserInvocable *bool  `yaml:"user-invocable"`
	Metadata      struct {
		Short string `yaml:"short-description"`
	} `yaml:"metadata"`
	Interface struct {
		Display string `yaml:"display_name"`
		Short   string `yaml:"short_description"`
	} `yaml:"interface"`
}

// Read only a bounded front matter block, never interpret the Markdown body
// or a special file as picker metadata. OpenAI interface files are plain YAML.
func readSkillMetadata(path string, frontmatter bool) skillMetadata {
	var meta skillMetadata
	if info, err := os.Stat(path); err != nil || !info.Mode().IsRegular() {
		return meta
	}
	f, err := os.Open(path)
	if err != nil {
		return meta
	}
	defer f.Close()
	const limit = 128 << 10
	r := io.LimitReader(f, limit+1)
	var raw []byte
	if frontmatter {
		scanner := bufio.NewScanner(r)
		scanner.Buffer(nil, limit)
		if !scanner.Scan() || strings.TrimSpace(strings.TrimPrefix(scanner.Text(), "\ufeff")) != "---" {
			return meta
		}
		var body bytes.Buffer
		for scanner.Scan() {
			line := scanner.Text()
			if strings.TrimRight(line, " \t") == "---" {
				raw = body.Bytes()
				break
			}
			body.WriteString(line)
			body.WriteByte('\n')
		}
	} else if raw, err = io.ReadAll(r); err != nil || len(raw) > limit {
		return meta
	}
	if len(raw) > 0 {
		_ = yaml.Unmarshal(raw, &meta)
	}
	return meta
}

func ScanSkillRoots(roots []skillRootSpec) []SlashSkillItem {
	var skills []SlashSkillItem
	seen := map[string]bool{}
	for _, root := range roots {
		maxDepth := 4
		if root.scope == "plugin" {
			maxDepth = 9
		}
		visited := map[string]bool{}
		var visit func(string, int)
		visit = func(dir string, depth int) {
			real, err := filepath.EvalSymlinks(dir)
			if err != nil || visited[real] {
				return
			}
			visited[real] = true
			path := filepath.Join(dir, "SKILL.md")
			if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
				canonical, err := filepath.EvalSymlinks(path)
				if err == nil && !seen[canonical] {
					seen[canonical] = true
					meta := readSkillMetadata(path, true)
					name := strings.TrimSpace(meta.Name)
					if !validSlashName(name) {
						name = filepath.Base(dir)
					}
					if validSlashName(name) && (meta.UserInvocable == nil || *meta.UserInvocable) {
						item := SlashSkillItem{Name: name, Scope: root.scope, Path: path, Description: strings.TrimSpace(meta.Description), ArgumentHint: strings.TrimSpace(meta.ArgumentHint)}
						if root.codex {
							ui := readSkillMetadata(filepath.Join(dir, "agents", "openai.yaml"), false).Interface
							item.applyInterface(ui.Display, ui.Short, meta.Metadata.Short)
						}
						skills = append(skills, item)
					}
				}
				if root.codex {
					return
				}
			}
			if depth >= maxDepth {
				return
			}
			entries, _ := os.ReadDir(dir)
			for _, entry := range entries {
				name := entry.Name()
				if name == ".system" || name == ".staging" || name == ".trash" || (strings.HasPrefix(name, ".") && (root.codex || strings.Contains(name, ".orca-"))) {
					continue
				}
				if entry.IsDir() || entry.Type()&os.ModeSymlink != 0 {
					visit(filepath.Join(dir, name), depth+1)
				}
			}
		}
		visit(root.dir, 0)
	}
	return skills
}
