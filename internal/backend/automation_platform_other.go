//go:build !darwin && !linux && !windows

package backend

import (
	"os"
	"os/exec"
)

func lockAutomationOwner(file *os.File) error { return os.ErrInvalid }
func isolateAutomationCommand(cmd *exec.Cmd)  {}
