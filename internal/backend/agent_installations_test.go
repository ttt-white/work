package backend

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestInstallationRegistry(t *testing.T) {
	for _, spec := range agentSpecs {
		setup, ok := agentInstallations[spec.ID]
		if !ok || !strings.HasPrefix(setup.Docs, "https://") {
			t.Fatal(spec.ID, setup)
		}
		for _, m := range setup.Methods {
			if m.ID == "" || m.Command == "" || m.UpdateCommand == "" || len(m.Platforms) == 0 {
				t.Fatal(spec.ID, m)
			}
		}
	}
	if _, ok := agentInstallations["workbuddy"]; ok {
		t.Fatal("desktop integration")
	}
}

func TestInstallationUpdatesFollowResolvedOwner(t *testing.T) {
	for _, tc := range []struct{ agent, path, method, command, feed string }{
		{"gemini", "/opt/homebrew/Cellar/gemini-cli/1.0.0/bin/gemini", "brew", "brew upgrade --formula gemini-cli", "gemini-cli"},
		{"omp", "/custom/Cellar/omp/19.0.0/bin/omp", "brew", "brew upgrade --formula omp", "omp"},
		{"codebuddy", "/usr/local/Cellar/codebuddy-code/2.2.0/bin/codebuddy", "brew", "brew upgrade --formula codebuddy-code", "codebuddy-code"},
		{"gemini", "/usr/local/lib/node_modules/@google/gemini-cli/dist/index.js", "npm", "npm install -g @google/gemini-cli@latest", "@google%2fgemini-cli/latest"},
		{"dsh", `C:\Users\example\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\bin\cli.js`, "npm", "npm install -g @deepseek-ai/dsh@latest", "@deepseek-ai%2fdsh/latest"},
		{"omp", "/home/u/.bun/install/global/node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js", "bun", "bun install -g @oh-my-pi/pi-coding-agent@latest", "@oh-my-pi%2fpi-coding-agent/latest"},
		{"codex", "/home/u/.local/share/pnpm/global/5/node_modules/@openai/codex/bin/codex.js", "pnpm", "pnpm add -g @openai/codex@latest", "@openai%2fcodex/latest"},
		{"gemini", "/global/node_modules/@private/cli/index.js", "unknown", "", ""},
	} {
		row := AgentCLI{Agent: tc.agent, Path: tc.path, Version: "19.0.0"}
		source := cliRelease(&row, t.TempDir())
		if row.InstallMethod != tc.method || row.UpdateCommand != tc.command || !strings.HasSuffix(source.url, tc.feed) && source.formula != tc.feed {
			t.Errorf("%s: %+v %+v", tc.path, row, source)
		}
	}
}

func TestAnyInstallationIsEnoughAndPATHSelectsUpdater(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX symlink fixtures")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("PATH", home)
	brew := filepath.Join(home, "Cellar", "gemini-cli", "1.0.0", "bin", "gemini")
	npm := filepath.Join(home, "lib", "node_modules", "@google", "gemini-cli", "cli.js")
	for _, path := range []string{brew, npm} {
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("#!/bin/sh\necho 1.0.0\n"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	command := filepath.Join(home, "gemini")
	for _, tc := range []struct{ path, method string }{{brew, "brew"}, {npm, "npm"}} {
		_ = os.Remove(command)
		if err := os.Symlink(tc.path, command); err != nil {
			t.Fatal(err)
		}
		row := inspectCLI(context.Background(), "gemini", home, false)
		if row.Path == "" || row.Version != "1.0.0" || row.InstallMethod != tc.method {
			t.Fatal(row)
		}
	}
}

func TestCLIVersionSubcommandIsNotAnInstallPath(t *testing.T) {
	native := &exec.Cmd{Path: "/local/hermes.exe", Args: []string{"hermes.exe", "acp", "--version"}}
	if got := cliEntryPath(native); got != native.Path {
		t.Fatal(got)
	}
	shim := &exec.Cmd{Path: "/program/node.exe", Args: []string{"node.exe", "/npm/node_modules/@google/gemini-cli/cli.js", "--version"}}
	if got := cliEntryPath(shim); got != shim.Args[1] {
		t.Fatal(got)
	}
}

func TestInstallerPrivateNpmPrefixStaysNative(t *testing.T) {
	t.Setenv("MCODE_INSTALL_DIR", "")
	home := t.TempDir()
	row := AgentCLI{Agent: "mcode", Path: filepath.Join(home, ".minimax-code", "releases", "1.0.0", "lib", "node_modules", "@minimax-ai", "mcode", "cli.js")}
	cliRelease(&row, home)
	if row.InstallMethod != "native" || strings.HasPrefix(row.UpdateCommand, "npm ") || row.UpdateCommand == "" {
		t.Fatal(row)
	}
}
