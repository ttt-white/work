//go:build !darwin && !linux && !windows

package backend

import (
	"context"
	"errors"
)

func localListeners(context.Context) ([]localListener, error) {
	return nil, errors.New("此平台暂时无法读取本机端口")
}
func stopLocalService(context.Context, *AppService, WorkspacePort) error {
	return errors.New("此平台暂时无法停止工作区进程")
}
