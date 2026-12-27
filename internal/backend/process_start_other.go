//go:build !windows

package backend

import (
	"context"
	"os/exec"
)

type processJob struct{}

func backgroundCommand(*exec.Cmd) {}

func (*AppService) attachPortOwners(_ context.Context, rows []localListener, _ []workspaceLocation) []localListener {
	return rows
}

func startAgentProcess(cmd *exec.Cmd, _ *ActiveTurn) error { return cmd.Start() }

func startWorkerCommand(cmd *exec.Cmd) error {
	isolateAutomationCommand(cmd)
	return cmd.Start()
}
