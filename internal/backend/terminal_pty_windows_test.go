package backend

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Exercise real input, a Unicode working directory, resize, process exit and
// the final drain. Requires a Windows host with ConPTY, not a mocked PTY.
func TestWindowsConPTY(t *testing.T) {
	root := filepath.Join(t.TempDir(), "中文 工作区")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	for _, shell := range []string{"cmd.exe", defaultInteractiveShell()} {
		t.Run(filepath.Base(shell), func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
			defer cancel()
			cmd := agentCommand(ctx, shell, root, interactiveShellArgs(shell, "")...)
			p, err := startPTY(cmd, TerminalStartRequest{}, root, 100, 30, 0, "fixture", nil)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(p.closePTY)
			if err = p.ptmx.resize(120, 35); err != nil {
				t.Fatal(err)
			}
			command := "echo %CD%\\ok\rexit\r"
			if !strings.EqualFold(filepath.Base(shell), "cmd.exe") {
				command = "Write-Output ((Get-Location).Path + '\\ok')\rexit\r"
			}
			if _, err = p.ptmx.Write([]byte(command)); err != nil {
				t.Fatal(err)
			}
			select {
			case <-p.Done:
			case <-ctx.Done():
				t.Fatal("ConPTY did not drain after exit")
			}
			p.Mu.Lock()
			defer p.Mu.Unlock()
			if !strings.Contains(string(p.ScrollbackLocked()), "中文 工作区\\ok") {
				t.Fatalf("unexpected shell output: %q", p.ScrollbackLocked())
			}
		})
	}
}
