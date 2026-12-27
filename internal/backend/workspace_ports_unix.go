//go:build darwin || linux

package backend

import (
	"context"
	"errors"
	"os"
	"syscall"
)

func stopLocalService(_ context.Context, _ *AppService, row WorkspacePort) error {
	pid, identity := row.PID, row.Identity
	if pid <= 1 || pid == os.Getpid() || pid == os.Getppid() || identity == "" {
		return errors.New("不能停止此进程")
	}
	process, err := os.FindProcess(pid)
	if err != nil {
		return errors.New("进程已退出")
	}
	defer process.Release()
	if localProcessIdentity(pid) != identity {
		return errors.New("服务进程已发生变化，未停止进程")
	}
	if err := process.Signal(syscall.SIGTERM); err != nil {
		return errors.New("无法停止该工作区进程")
	}
	return nil
}
