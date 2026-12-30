package backend

import (
	"path/filepath"
	"slices"
	"testing"
)

func TestWindowsAgentCommandLocations(t *testing.T) {
	for _, install := range []string{"native", "winget-user", "winget-machine", "npm", "stale-npm"} {
		t.Run(install, func(t *testing.T) {
			root := t.TempDir()
			home := filepath.Join(root, "User Home")
			roaming := filepath.Join(home, "AppData", "Roaming")
			local := filepath.Join(home, "AppData", "Local")
			programs := filepath.Join(root, "Program Files")
			path := filepath.Join(root, "inherited")
			t.Setenv("USERPROFILE", home)
			t.Setenv("APPDATA", roaming)
			t.Setenv("LOCALAPPDATA", local)
			t.Setenv("ProgramFiles", programs)
			t.Setenv("PATH", path)
			t.Setenv("PATHEXT", ".COM;.EXE;.BAT;.CMD")
			args := []string{"--version", `space & "quotes" %PATH%`}
			wantArgs := args
			want := filepath.Join(home, ".local", "bin", "claude.exe")
			switch install {
			case "winget-user":
				want = filepath.Join(local, "Microsoft", "WinGet", "Links", "claude.exe")
			case "winget-machine":
				want = filepath.Join(programs, "WinGet", "Links", "claude.exe")
			case "npm":
				shim := filepath.Join(roaming, "npm", "claude.cmd")
				script := filepath.Join(filepath.Dir(shim), "node_modules", "@anthropic-ai", "claude-code", "cli.js")
				writeCommandFixture(t, shim, `@"%dp0%\node_modules\@anthropic-ai\claude-code\cli.js" %*`)
				writeCommandFixture(t, script, "// fixture")
				want = filepath.Join(programs, "nodejs", "node.exe")
				wantArgs = append([]string{script}, args...)
			case "stale-npm":
				// A broken shim on the inherited PATH must not hide a native CLI.
				writeCommandFixture(t, filepath.Join(path, "claude.cmd"), `@"%dp0%\missing.js" %*`)
			}
			writeCommandFixture(t, want, "fixture")
			cmd := agentCommand(t.Context(), "claude", home, args...)
			if cmd.Path != want || !slices.Equal(cmd.Args[1:], wantArgs) {
				t.Fatalf("resolved %q %q, want %q %q", cmd.Path, cmd.Args, want, wantArgs)
			}
		})
	}
}
