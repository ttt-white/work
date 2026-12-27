package backend

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
)

type codexPluginRef struct {
	name        string
	marketplace string
}

func parseEnabledCodexPlugins(configPath string) []codexPluginRef {
	raw, err := os.ReadFile(configPath)
	if err != nil {
		return nil
	}
	var results []codexPluginRef
	var current *codexPluginRef
	currentEnabled := false
	flush := func() {
		if current != nil && currentEnabled {
			results = append(results, *current)
		}
		current = nil
		currentEnabled = false
	}
	for _, rawLine := range strings.Split(string(raw), "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			flush()
			header := strings.TrimSpace(line[1 : len(line)-1])
			if strings.HasPrefix(header, "plugins.") {
				spec := strings.TrimSpace(strings.TrimPrefix(header, "plugins."))
				spec = strings.Trim(spec, `"'`)
				if name, marketplace, ok := strings.Cut(spec, "@"); ok && name != "" && marketplace != "" {
					current = &codexPluginRef{name: name, marketplace: marketplace}
				}
			}
			continue
		}
		if current != nil {
			k, v, ok := strings.Cut(line, "=")
			if ok && strings.TrimSpace(k) == "enabled" {
				val := strings.TrimSpace(v)
				if idx := strings.Index(val, "#"); idx >= 0 {
					val = strings.TrimSpace(val[:idx])
				}
				currentEnabled = strings.EqualFold(val, "true")
			}
		}
	}
	flush()
	return results
}

func scanCodexPluginSkills(home string) []SlashSkillItem {
	if home == "" {
		return nil
	}
	cacheRoot := filepath.Join(codexHome(home), "plugins", "cache")
	if fi, err := os.Stat(cacheRoot); err != nil || !fi.IsDir() {
		return nil
	}
	enabled := parseEnabledCodexPlugins(filepath.Join(codexHome(home), "config.toml"))
	if len(enabled) == 0 {
		return nil
	}
	var out []SlashSkillItem
	seen := map[string]bool{}
	for _, ref := range enabled {
		if !filepath.IsLocal(ref.marketplace) || !filepath.IsLocal(ref.name) || strings.ContainsAny(ref.marketplace+ref.name, "/\\") {
			continue
		}
		pluginDir := filepath.Join(cacheRoot, ref.marketplace, ref.name)
		versions, err := os.ReadDir(pluginDir)
		if err != nil || len(versions) == 0 {
			continue
		}
		// Pick the latest version directory (lexicographically descending by name, skipping dotfiles).
		var versionNames []string
		for _, entry := range versions {
			if !strings.HasPrefix(entry.Name(), ".") && entry.IsDir() {
				versionNames = append(versionNames, entry.Name())
			}
		}
		if len(versionNames) == 0 {
			continue
		}
		slices.Sort(versionNames)
		latestDir := filepath.Join(pluginDir, versionNames[len(versionNames)-1])
		skillsDir := filepath.Join(latestDir, "skills")
		scanned := ScanSkillRoots([]skillRootSpec{{dir: skillsDir, scope: "plugin", codex: true}})
		for _, sk := range scanned {
			qualified := ref.name + ":" + sk.Name
			key := strings.ToLower(qualified)
			if seen[key] {
				continue
			}
			seen[key] = true
			sk.Name = qualified
			sk.Scope = "plugin"
			out = append(out, sk)
		}
	}
	return out
}
