package backend

import (
	"context"
	_ "embed"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
)

//go:embed assets/data/agent_specs.json
var agentSpecsJSON []byte

type agentSpec struct {
	ResumeFlag     string   `json:"resumeFlag"`
	ModelFlag      string   `json:"modelFlag"`
	ID             string   `json:"id"`
	Label          string   `json:"label"`
	CLI            string   `json:"cli"`
	TerminalArgs   []string `json:"terminalArgs"`
	Aliases        []string `json:"aliases"`
	ChatCommand    string   `json:"chatCommand"`
	ChatArgs       []string `json:"chatArgs"`
	MinimumVersion string   `json:"minimumVersion"`
	ModelDiscovery string   `json:"modelDiscovery"`
	HomeEnv        string   `json:"homeEnv"`
	HomeDir        string   `json:"homeDir"`
	Permissions    []string `json:"permissions"`
	VersionArgs    []string `json:"versionArgs"`
	Docs           string   `json:"docs"`
}

var agentSpecs = func() []agentSpec {
	var specs []agentSpec
	if err := json.Unmarshal(agentSpecsJSON, &specs); err != nil {
		panic(err)
	}
	return specs
}()

func specFor(agent string) (agentSpec, bool) {
	for _, spec := range agentSpecs {
		if spec.ID == agent {
			return spec, true
		}
	}
	return agentSpec{}, false
}
func sessionModelAgent(agent string) bool {
	spec, ok := specFor(agent)
	return ok && spec.ModelDiscovery == "session"
}
func acpAgent(agent string) bool {
	spec, ok := specFor(agent)
	return agent == "cursor" || ok && spec.ChatCommand != ""
}
func agentHome(agent, home string) string {
	spec, ok := specFor(agent)
	if !ok {
		return home
	}
	base := filepath.Join(home, filepath.FromSlash(spec.HomeDir))
	if agent == "hermes" && runtime.GOOS == "windows" {
		if local := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(local) {
			candidate := filepath.Join(local, "hermes")
			if info, err := os.Stat(candidate); err == nil && info.IsDir() {
				base = candidate
			} else if _, err := os.Stat(base); os.IsNotExist(err) {
				base = candidate
			}
		}
	}
	if agent == "omp" {
		config := ".omp"
		if value := os.Getenv("PI_CONFIG_DIR"); value != "" && filepath.IsLocal(value) {
			config = value
		}
		base = filepath.Join(home, config, "agent")
		profile, explicit := os.LookupEnv("OMP_PROFILE")
		if !explicit {
			profile = os.Getenv("PI_PROFILE")
		}
		profile = strings.TrimSpace(profile)
		if profile != "" && profile != "default" {
			if validOmpProfile(profile) {
				return filepath.Join(home, config, "profiles", profile, "agent")
			}
			return base
		}
		// Explicit default overrides both the inherited profile and its home.
		if explicit && profile == "default" {
			return base
		}
	}
	if spec.HomeEnv != "" {
		base = skillConfigDir(spec.HomeEnv, base)
	}
	if agent == "hermes" {
		return hermesProfileHome(base)
	}
	return base
}
func terminalBinary(ctx context.Context, agent, cwd string) string {
	spec, ok := specFor(agent)
	if !ok {
		if agent == "cursor" {
			return "cursor-agent"
		}
		return agent
	}
	for _, name := range append([]string{spec.CLI}, spec.Aliases...) {
		if agentCommand(ctx, name, cwd).Path != "" {
			return name
		}
	}
	return spec.CLI
}
func supportsPermission(agent, mode string) bool {
	spec, ok := specFor(agent)
	return ok && slices.Contains(spec.Permissions, mode)
}

func hermesProfileHome(base string) string {
	if filepath.Base(filepath.Dir(base)) == "profiles" {
		return base
	}
	raw, err := os.ReadFile(filepath.Join(base, "active_profile"))
	if err != nil {
		return base
	}
	name := strings.ToLower(strings.TrimSpace(strings.TrimPrefix(string(raw), "\ufeff")))
	if name == "" || name == "default" || !regexp.MustCompile("^[a-z0-9_][a-z0-9_.-]*$").MatchString(name) {
		return base
	}
	profile := filepath.Join(base, "profiles", name)
	if info, err := os.Stat(profile); err == nil && info.IsDir() {
		return profile
	}
	return base
}

func validOmpProfile(profile string) bool {
	return regexp.MustCompile("^[a-z0-9][a-z0-9._-]{0,63}$").MatchString(profile) && !strings.HasSuffix(profile, ".") && !regexp.MustCompile("(?i)^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])([.].*)?$").MatchString(profile)
}
func chatBinary(ctx context.Context, agent, cwd string) string {
	if spec, ok := specFor(agent); ok && spec.ChatCommand == spec.CLI {
		return terminalBinary(ctx, agent, cwd)
	}
	return agentBinary(agent)
}
