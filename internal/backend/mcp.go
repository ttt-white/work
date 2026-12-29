package backend

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"github.com/BurntSushi/toml"
	"github.com/tidwall/jsonc"
	"go.yaml.in/yaml/v3"
)

type McpServerEntry struct {
	Name       string `json:"name"`
	Source     string `json:"source"`
	Status     string `json:"status"`
	Enabled    bool   `json:"enabled"`
	CanToggle  bool   `json:"canToggle"`
	ConfigPath string `json:"configPath"`
	Transport  string `json:"transport"`
}

type McpServerCatalog struct {
	Warning       string           `json:"warning,omitempty"`
	Agent         string           `json:"agent"`
	ReportsStatus bool             `json:"reportsStatus"`
	ConfigPath    string           `json:"configPath"`
	Servers       []McpServerEntry `json:"servers"`
}

func (s *AppService) mcpHome(ctx context.Context, workspacePath string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if workspacePath != "" && s.Projects != nil {
		p := s.Projects
		p.Mu.Lock()
		allowed := slices.Contains(p.Paths, workspacePath) || p.activePath(ctx) == workspacePath
		p.Mu.Unlock()
		if !allowed {
			return "", errWorkspaceChanged
		}
	}
	return os.UserHomeDir()
}

func (s *AppService) McpServers(ctx context.Context, workspacePath, agent string) (McpServerCatalog, error) {
	home, err := s.mcpHome(ctx, workspacePath)
	if err != nil {
		return McpServerCatalog{}, err
	}
	return DiscoverMCPServers(home, workspacePath, agent), nil
}

func (s *AppService) ToggleMcpServer(ctx context.Context, workspacePath, agent, name string, enabled bool) (McpServerCatalog, error) {
	home, err := s.mcpHome(ctx, workspacePath)
	if err != nil {
		return McpServerCatalog{}, err
	}
	if err := ToggleLocalMCPServer(home, workspacePath, agent, name, enabled); err != nil {
		return McpServerCatalog{}, err
	}
	return DiscoverMCPServers(home, workspacePath, agent), nil
}

type mcpFile struct {
	path, source string
	editable     bool
}

func mcpLocations(home, project, agent string) []mcpFile {
	var files []mcpFile
	user := func(path string, editable bool) {
		if filepath.IsAbs(path) {
			files = append(files, mcpFile{filepath.Clean(path), "user", editable})
		}
	}
	local := func(path string) {
		if project != "" && filepath.IsLocal(path) {
			files = append(files, mcpFile{filepath.Join(project, path), "project", false})
		}
	}
	switch agent {
	case "pi":
		base := skillConfigDir("PI_CODING_AGENT_DIR", filepath.Join(home, ".pi", "agent"))
		user(filepath.Join(base, "mcp-adapter.json"), false)
		user(filepath.Join(base, "mcp.json"), true)
		local(".pi/mcp.json")
	case "codex":
		user(filepath.Join(skillConfigDir("CODEX_HOME", filepath.Join(home, ".codex")), "config.toml"), false)
		local(".codex/config.toml")
	case "claude":
		dir := skillConfigDir("CLAUDE_CONFIG_DIR", filepath.Join(home, ".claude"))
		legacy := filepath.Join(dir, ".config.json")
		if info, err := os.Stat(legacy); err == nil && info.Mode().IsRegular() {
			user(legacy, false)
		} else {
			filename := ".claude.json"
			if os.Getenv("CLAUDE_CODE_CUSTOM_OAUTH_URL") != "" {
				filename = ".claude-custom-oauth.json"
			}
			user(filepath.Join(skillConfigDir("CLAUDE_CONFIG_DIR", home), filename), false)
		}
		local(".mcp.json")
	case "cursor":
		user(filepath.Join(skillConfigDir("CURSOR_CONFIG_DIR", filepath.Join(home, ".cursor")), "mcp.json"), true)
		local(".cursor/mcp.json")
	case "antigravity":
		user(filepath.Join(home, ".gemini", "config", "mcp_config.json"), false)
	case "gemini":
		user(filepath.Join(agentHome(agent, home), ".gemini", "settings.json"), false)
		local(".gemini/settings.json")
	case "hermes":
		user(filepath.Join(agentHome(agent, home), "config.yaml"), false)
	case "grokbuild", "stepcode":
		user(filepath.Join(agentHome(agent, home), "config.toml"), false)
	case "kimi", "mcode":
		user(filepath.Join(agentHome(agent, home), "mcp.json"), false)
	case "copilot":
		user(filepath.Join(agentHome(agent, home), "mcp-config.json"), false)
	case "omp":
		user(filepath.Join(agentHome(agent, home), "mcp.json"), false)
		user(filepath.Join(agentHome(agent, home), ".mcp.json"), false)
		local(".omp/mcp.json")
		local(".omp/.mcp.json")
	case "codebuddy":
		base := skillConfigDir("CODEBUDDY_CONFIG_DIR", home)
		candidates := []string{filepath.Join(agentHome(agent, home), ".mcp.json"), filepath.Join(agentHome(agent, home), "mcp.json"), filepath.Join(base, ".codebuddy.json")}
		for i, path := range candidates {
			if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
				user(path, false)
				break
			} else if i == len(candidates)-1 {
				user(candidates[0], false)
			}
		}
		local(".mcp.json")
	case "qoder", "qoder-cn":
		user(filepath.Join(agentHome(agent, home), "settings.json"), false)
	case "zcode":
		user(filepath.Join(agentHome(agent, home), "cli", "config.json"), false)
	case "opencode":
		xdg := skillConfigDir("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
		dir := strings.TrimSpace(os.Getenv("OPENCODE_CONFIG_DIR"))
		if dir == "" {
			dir = filepath.Join(xdg, "opencode")
		}
		override := func(path string) {
			if filepath.IsAbs(path) {
				user(path, false)
			} else {
				local(path)
			}
		}
		names := []string{"opencode.json", "opencode.jsonc"}
		for _, name := range names {
			override(filepath.Join(dir, name))
		}
		if path := strings.TrimSpace(os.Getenv("OPENCODE_CONFIG")); path != "" {
			override(path)
		}
		for _, folder := range []string{"", ".opencode"} {
			for _, name := range names {
				local(filepath.Join(folder, name))
			}
		}
	}
	return files
}

const maxMcpConfigBytes = 4 << 20

func readMcpConfig(path string) ([]byte, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > maxMcpConfigBytes {
		return nil, errors.New("MCP 配置需要是 4 MB 以内的普通文件")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxMcpConfigBytes+1))
	if len(data) > maxMcpConfigBytes {
		return nil, errors.New("MCP 配置超过 4 MB")
	}
	return data, err
}

func objectAt(root map[string]any, keys ...string) map[string]any {
	for _, key := range keys {
		root, _ = root[key].(map[string]any)
	}
	return root
}

func parseMcpConfig(file mcpFile, data []byte, agent, project string) ([]McpServerEntry, error) {
	data = bytes.TrimPrefix(data, []byte{0xef, 0xbb, 0xbf})
	var root map[string]any
	var servers map[string]any
	if agent == "hermes" {
		if err := yaml.Unmarshal(data, &root); err != nil {
			return nil, err
		}
		servers = objectAt(root, "mcp_servers")
	} else if agent == "codex" || agent == "grokbuild" || agent == "stepcode" {
		if err := toml.Unmarshal(data, &root); err != nil {
			return nil, err
		}
		servers = objectAt(root, "mcp_servers")
	} else {
		// Read JSONC without ever rewriting comments as plain JSON.
		if !json.Valid(data) {
			file.editable = false
			data = jsonc.ToJSON(data)
			if len(bytes.TrimSpace(data)) == 0 {
				return nil, nil
			}
		}
		if err := json.Unmarshal(data, &root); err != nil {
			return nil, err
		}
		servers = objectAt(root, "mcpServers")
		if agent == "zcode" {
			servers = objectAt(root, "mcp", "servers")
		}
		if agent == "opencode" {
			servers = objectAt(root, "mcp")
			if nested := objectAt(servers, "servers"); nested != nil {
				if _, v1 := nested["type"].(string); !v1 {
					servers = nested
				}
			}
		}
	}
	entries := parseMcpServerMap(servers, file.source, file.path, file.editable)
	if agent == "claude" && file.source == "user" && project != "" {
		config := objectAt(root, "projects", project)
		entries = append(entries, parseMcpServerMap(objectAt(config, "mcpServers"), "project", file.path, false)...)
		disabled, _ := config["disabledMcpServers"].([]any)
		for i := range entries {
			for _, name := range disabled {
				if name == entries[i].Name {
					entries[i].Enabled = false
					entries[i].Status = "disabled"
				}
			}
		}
	}
	return entries, nil
}

func DiscoverMCPServers(home, workspacePath, agent string) McpServerCatalog {
	agent = strings.ToLower(strings.TrimSpace(agent))
	if agent == "" {
		agent = "pi"
	}
	cat := McpServerCatalog{Agent: agent, Servers: []McpServerEntry{}}
	byKey := map[string]McpServerEntry{}
	var fallback string
	// Later config files override earlier entries only within the same scope.
	// Never return config contents, commands, headers or parser diagnostics.
	for _, file := range mcpLocations(home, workspacePath, agent) {
		if file.source == "user" && (fallback == "" || file.editable) {
			fallback = file.path
		}
		data, err := readMcpConfig(file.path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			cat.Warning = "无法读取 MCP 配置，请检查文件权限和大小"
			continue
		}
		if file.source == "user" {
			cat.ConfigPath = file.path
		}
		if info, err := os.Lstat(file.path); err != nil || !info.Mode().IsRegular() {
			file.editable = false
		}
		entries, err := parseMcpConfig(file, data, agent, workspacePath)
		if err != nil {
			cat.Warning = "MCP 配置格式有误，请检查 " + filepath.Base(file.path)
			continue
		}
		for _, entry := range entries {
			key := entry.Source + "::" + entry.Name
			if prev, ok := byKey[key]; ok && agent == "pi" && entry.CanToggle && prev.Transport == "http" {
				entry.Transport = prev.Transport
			}
			byKey[key] = entry
		}
	}
	if cat.ConfigPath == "" {
		cat.ConfigPath = fallback
	}
	for _, e := range byKey {
		cat.Servers = append(cat.Servers, e)
	}
	slices.SortFunc(cat.Servers, func(a, b McpServerEntry) int {
		if a.Source != b.Source {
			return strings.Compare(a.Source, b.Source)
		}
		if order := strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)); order != 0 {
			return order
		}
		return strings.Compare(a.Name, b.Name)
	})
	return cat
}

func parseMcpServerMap(raw map[string]any, source, configPath string, canToggle bool) []McpServerEntry {
	if len(raw) == 0 {
		return nil
	}
	out := make([]McpServerEntry, 0, len(raw))
	for name, val := range raw {
		cfg, ok := val.(map[string]any)
		if !ok || strings.TrimSpace(name) == "" {
			continue
		}
		enabled := true
		if v, exists := cfg["enabled"].(bool); exists {
			enabled = v
		}
		if v, exists := cfg["disabled"].(bool); exists && v {
			enabled = false
		}
		status := "unreported"
		if !enabled {
			status = "disabled"
		}
		transport := "stdio"
		for _, field := range []string{"url", "serverUrl", "httpUrl"} {
			if u, ok := cfg[field].(string); ok && strings.TrimSpace(u) != "" {
				transport = "http"
			}
		}
		if cfg["type"] == "sse" || cfg["transport"] == "sse" {
			transport = "sse"
		}
		out = append(out, McpServerEntry{
			Name:       name,
			Source:     source,
			Status:     status,
			Enabled:    enabled,
			CanToggle:  canToggle,
			ConfigPath: configPath,
			Transport:  transport,
		})
	}
	return out
}

// Serialise concurrent changes from different panes. Only update a known
// user server in a plain JSON file, preserving unrelated settings and numbers.
var mcpWriteMu sync.Mutex

func ToggleLocalMCPServer(home, workspacePath, agent, name string, enabled bool) error {
	mcpWriteMu.Lock()
	defer mcpWriteMu.Unlock()
	var target string
	for _, file := range mcpLocations(home, workspacePath, strings.ToLower(strings.TrimSpace(agent))) {
		if file.editable && file.source == "user" {
			target = file.path
			break
		}
	}
	if target == "" || strings.TrimSpace(name) == "" {
		return errors.New("该 MCP 配置由智能体管理")
	}
	info, err := os.Lstat(target)
	if err != nil || !info.Mode().IsRegular() {
		return errors.New("MCP 配置不可写，请重新扫描")
	}
	data, err := readMcpConfig(target)
	if err != nil {
		return err
	}
	body := bytes.TrimPrefix(data, []byte{0xef, 0xbb, 0xbf})
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.UseNumber()
	var root map[string]any
	if !json.Valid(body) || dec.Decode(&root) != nil {
		return errors.New("仅支持在普通 JSON 配置中切换 MCP 服务器")
	}
	entry := objectAt(root, "mcpServers", name)
	if entry == nil {
		return errors.New("MCP 服务器已变更，请重新扫描")
	}
	entry["enabled"] = enabled
	delete(entry, "disabled")
	formatted, err := json.MarshalIndent(root, "", "  ")
	if err != nil {
		return err
	}
	formatted = append(append(bytes.Clone(data[:len(data)-len(body)]), formatted...), '\n')
	if len(formatted) > maxMcpConfigBytes {
		return errors.New("MCP 配置超过 4 MB")
	}
	current, err := readMcpConfig(target)
	if err != nil || !bytes.Equal(current, data) {
		return errors.New("MCP 配置已变更，请重新扫描")
	}
	return writeAppSettings(target, formatted)
}
