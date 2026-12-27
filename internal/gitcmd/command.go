// Package gitcmd selects the Git launcher without changing the caller's
// working directory, environment or Git options.
package gitcmd

import (
	"context"
	"os/exec"
)

var translated bool

func CommandContext(ctx context.Context, executable string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, executable, args...)
	if translated && cmd.Path == "/usr/bin/git" {
		// Under Rosetta the system shim otherwise tries to load an Intel
		// libxcrun, which Apple silicon Command Line Tools may not ship.
		// Keep the selected toolchain and leave custom Git binaries alone.
		cmd.Args = append([]string{"/usr/bin/arch", "-arm64", cmd.Path}, args...)
		cmd.Path = cmd.Args[0]
	}
	return cmd
}
