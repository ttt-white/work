package backend

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"go.yaml.in/yaml/v3"
	"golang.org/x/mod/semver"
)

var ompEnvPattern = regexp.MustCompile("\\$\\{([^}:]+)(?::-([^}]*))?\\}")

func ompExpand(value any, env map[string]string) any {
	switch v := value.(type) {
	case string:
		return ompEnvPattern.ReplaceAllStringFunc(v, func(match string) string {
			parts := ompEnvPattern.FindStringSubmatch(match)
			found, ok := env[parts[1]]
			fallback := strings.Contains(match, ":-")
			if ok && (!fallback || found != "") {
				return found
			}
			if fallback {
				return parts[2]
			}
			return match
		})
	case []any:
		for i, item := range v {
			v[i] = ompExpand(item, env)
		}
		return v
	case map[string]any:
		for k, item := range v {
			v[k] = ompExpand(item, env)
		}
		return v
	}
	return value
}
func ompStrings(value any) []string {
	var out []string
	if list, ok := value.([]any); ok {
		for _, item := range list {
			if s, ok := item.(string); ok {
				out = append(out, s)
			}
		}
	}
	return out
}
func ompJSON(path string) map[string]any {
	raw, err := readMcpConfig(path)
	if err != nil {
		return nil
	}
	var value map[string]any
	_ = json.Unmarshal(raw, &value)
	return value
}
func ompDisabled(value any) bool {
	if enabled, ok := value.(bool); ok {
		return !enabled
	}
	text, _ := value.(string)
	return strings.EqualFold(text, "false") || text == "0"
}
func ompPairs(value any) []Frame {
	pairs := []Frame{}
	if record, ok := value.(map[string]any); ok {
		for name, raw := range record {
			if value, ok := raw.(string); ok {
				pairs = append(pairs, Frame{"name": name, "value": value})
			}
		}
	}
	return pairs
}

// ACP skips OMP's native MCP loader; retain its opt-outs, precedence and profile.
func readOmpMCP(home, cwd, version string) []Frame {
	if version == "" || semver.Compare("v"+version, "v18.12.6") < 0 {
		return nil
	}
	dir := agentHome("omp", home)
	settings := map[string]any{}
	for _, name := range []string{"config.yml", "config.yaml"} {
		raw, err := readMcpConfig(filepath.Join(dir, name))
		if os.IsNotExist(err) {
			continue
		}
		if err != nil || yaml.Unmarshal(raw, &settings) != nil {
			return nil
		}
		break
	}
	if slices.Contains(ompStrings(settings["disabledProviders"]), "native") {
		return nil
	}
	disabledExtensions := ompStrings(settings["disabledExtensions"])
	config := objectAt(settings, "mcp")
	projectEnabled, exists := config["enableProjectConfig"]
	if !exists {
		projectEnabled = settings["mcp.enableProjectConfig"]
	}
	allowed := ompStrings(config["allowedServers"])
	if config["allowedServers"] == nil {
		allowed = ompStrings(settings["mcp.allowedServers"])
	}
	user := ompJSON(filepath.Join(dir, "mcp.json"))
	disabled, forced := ompStrings(user["disabledServers"]), ompStrings(user["enabledServers"])
	files := []map[string]any{}
	if projectEnabled != false {
		files = append(files, ompJSON(filepath.Join(cwd, ".omp", "mcp.json")), ompJSON(filepath.Join(cwd, ".omp", ".mcp.json")))
	}
	files = append(files, user, ompJSON(filepath.Join(dir, ".mcp.json")))
	env := map[string]string{}
	for _, pair := range os.Environ() {
		k, v, _ := strings.Cut(pair, "=")
		env[k] = v
	}
	env["PI_CODING_AGENT_DIR"] = dir
	claimed := map[string]bool{"work_local": true}
	var servers []Frame
	for _, file := range files {
		for name, raw := range objectAt(file, "mcpServers") {
			if len(allowed) > 0 && !slices.Contains(allowed, name) || claimed[name] || slices.Contains(disabledExtensions, "mcp:"+name) {
				continue
			}
			claimed[name] = true
			entry, _ := ompExpand(raw, env).(map[string]any)
			if slices.Contains(disabled, name) || ompDisabled(entry["enabled"]) && !slices.Contains(forced, name) || entry["cwd"] != nil {
				continue
			}
			kind, _ := entry["type"].(string)
			command, _ := entry["command"].(string)
			url, _ := entry["url"].(string)
			if command != "" && (kind == "" || kind == "stdio") {
				servers = append(servers, Frame{"name": name, "command": command, "args": ompStrings(entry["args"]), "env": ompPairs(entry["env"])})
			} else if url != "" && (kind == "" || kind == "http" || kind == "sse") {
				if kind == "" {
					kind = "http"
				}
				servers = append(servers, Frame{"name": name, "type": kind, "url": url, "headers": ompPairs(entry["headers"])})
			}
		}
	}
	return servers
}
