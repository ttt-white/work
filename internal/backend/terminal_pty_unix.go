//go:build !windows

package backend

import (
	"os"
	"os/exec"
	"strings"

	"github.com/creack/pty"
)

type terminalDevice struct{ *os.File }

func terminalDirectoryHint(*PTYSession) string { return "" }

func openTerminal(cmd *exec.Cmd, _ string, cols, rows uint16) (*terminalDevice, error) {
	file, err := pty.StartWithSize(cmd, &pty.Winsize{Cols: cols, Rows: rows})
	if err != nil {
		return nil, err
	}
	return &terminalDevice{file}, nil
}
func (d *terminalDevice) resize(cols, rows uint16) error {
	return pty.Setsize(d.File, &pty.Winsize{Cols: cols, Rows: rows})
}
func (*terminalDevice) wait(cmd *exec.Cmd) { _ = cmd.Wait() }
func interactiveShellArgs(_, command string) []string {
	if command != "" {
		return []string{"-lc", command}
	}
	return []string{"-l"}
}

func defaultInteractiveShell() string {
	if sh := strings.TrimSpace(os.Getenv("SHELL")); sh != "" {
		if _, err := os.Stat(sh); err == nil {
			return sh
		}
	}
	for _, candidate := range []string{"/bin/zsh", "/bin/bash", "/bin/sh"} {
		if _, err := os.Stat(candidate); err == nil {
			return candidate
		}
	}
	return "sh"
}
