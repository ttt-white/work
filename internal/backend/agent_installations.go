package backend

import (
	_ "embed"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
)

// Commands and package identities are bundled, never accepted from a WebView.
//
//go:embed assets/data/agent_installations.json
var installationJSON []byte

type agentInstallMethod struct {
	ID, Label, Command, UpdateCommand, Shell, Note, Package, Keg, Kind string
	Platforms                                                          []string
}
type agentInstallation struct {
	Docs, Note string
	Methods    []agentInstallMethod
}

var agentInstallations = func() map[string]agentInstallation {
	var rows map[string]agentInstallation
	if err := json.Unmarshal(installationJSON, &rows); err != nil {
		panic(err)
	}
	return rows
}()

// The selected executable is the installation identity. Installing any one
// method suffices; another manager's unused copy never changes its update plan.
func installationRelease(row *AgentCLI, home, path string) (cliSource, bool) {
	if row.Path == "" {
		return cliSource{}, true
	}
	setup, ok := agentInstallations[row.Agent]
	if !ok {
		return cliSource{}, false
	}
	lower := strings.ToLower(path)
	for _, m := range setup.Methods {
		if m.ID != "brew" {
			continue
		}
		keg := filepath.Base(m.Keg)
		dir := "/Cellar/"
		if m.Kind == "cask" {
			dir = "/Caskroom/"
		}
		if strings.Contains(path, dir+keg+"/") {
			row.InstallMethod, row.UpdateCommand = "brew", "brew upgrade --"+m.Kind+" "+keg
			if m.Kind == "formula" {
				return cliSource{formula: keg}, true
			}
			return cliSource{url: "https://formulae.brew.sh/api/cask/" + keg + ".json"}, true
		}
	}
	// MiniMax's installer owns a private npm prefix, including node_modules.
	// A global npm update would create a second copy instead of updating it.
	if row.Agent == "mcode" {
		root := os.Getenv("MCODE_INSTALL_DIR")
		if !filepath.IsAbs(root) {
			root = filepath.Join(home, ".minimax-code")
		}
		root = strings.ReplaceAll(filepath.ToSlash(root), "\\", "/") + "/"
		target := path
		if runtime.GOOS == "windows" {
			root, target = strings.ToLower(root), strings.ToLower(target)
		}
		if strings.HasPrefix(target, root) {
			return nativeInstallationRelease(row, setup)
		}
	}
	if row.Agent == "grokbuild" && strings.Contains(lower, "/winget/packages/xai.grokbuild_") {
		row.InstallMethod, row.Manual, row.UpdateCommand = "winget", true, "winget upgrade --id xAI.GrokBuild -e"
		return cliSource{}, true
	}
	if row.Agent == "hermes" && strings.Contains(path, "/Cellar/hermes-agent/") {
		row.InstallMethod, row.Manual, row.UpdateCommand = "brew", true, "brew upgrade --formula hermes-agent"
		return cliSource{formula: "hermes-agent"}, true
	}

	for _, m := range setup.Methods {
		if m.Package == "" || !strings.Contains(path, "/node_modules/"+m.Package+"/") {
			continue
		}
		manager := "npm"
		for _, owner := range []struct{ marker, manager string }{{"/.bun/", "bun"}, {"/.pnpm/", "pnpm"}, {"/pnpm/global/", "pnpm"}, {"/yarn/", "yarn"}, {"/.config/yarn/", "yarn"}, {"/.volta/", "volta"}} {
			if strings.Contains(lower, owner.marker) {
				manager = owner.manager
				break
			}
		}
		row.InstallMethod, row.Manual = manager, true
		tag := "latest"
		if row.Agent == "claude" {
			tag = claudeChannel(home)
		}
		pkg := m.Package + "@" + tag
		switch manager {
		case "bun":
			row.UpdateCommand = "bun install -g " + pkg
		case "pnpm":
			row.UpdateCommand = "pnpm add -g " + pkg
		case "yarn":
			row.UpdateCommand = "yarn global add " + pkg
		case "volta":
			row.UpdateCommand = "volta install " + pkg
		default:
			row.UpdateCommand = "npm install -g " + pkg
		}
		return cliSource{url: "https://registry.npmjs.org/" + strings.ReplaceAll(m.Package, "/", "%2f") + "/" + url.PathEscape(tag)}, true
	}
	if strings.Contains(lower, "/node_modules/") {
		row.InstallMethod, row.Manual = "unknown", true
		return cliSource{}, true
	}
	if slices.Contains([]string{"pi", "claude", "codex", "antigravity"}, row.Agent) {
		return cliSource{}, false
	}
	return nativeInstallationRelease(row, setup)
}

func nativeInstallationRelease(row *AgentCLI, setup agentInstallation) (cliSource, bool) {
	row.InstallMethod, row.Manual = "unknown", true
	for _, m := range setup.Methods {
		if !strings.HasPrefix(m.ID, "script") || !slices.Contains(m.Platforms, runtime.GOOS) {
			continue
		}
		row.InstallMethod, row.UpdateCommand = "native", m.UpdateCommand
		// Terminal-dependent native updaters are displayed, never run on detection.
		return cliSource{}, true
	}
	return cliSource{}, true
}
