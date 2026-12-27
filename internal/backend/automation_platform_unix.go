//go:build darwin || linux

package backend

import (
	"golang.org/x/sys/unix"
	"os"
	"os/exec"
	"syscall"
)

func lockAutomationOwner(file *os.File) error {
	return unix.Flock(int(file.Fd()), unix.LOCK_EX|unix.LOCK_NB)
}
func isolateAutomationCommand(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	// CommandContext normally only kills the shell, leaving a timed-out
	// precheck's pipeline running long after the schedule moved on.
	cmd.Cancel = func() error { return unix.Kill(-cmd.Process.Pid, unix.SIGKILL) }
}
