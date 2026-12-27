//go:build !darwin && !linux && !windows

package backend

import (
	"context"
	"errors"
)

func physicalMemory() int64                                                    { return 0 }
func processDirectories(context.Context, []int, ...*PTYSession) map[int]string { return nil }
func (*AppService) desktopProcesses(context.Context, ...*PTYSession) (map[int]ObservedProcess, error) {
	return nil, errors.New("当前平台不支持进程采样")
}
func foregroundPID(*PTYSession) int   { return 0 }
func hangupTerminal(*PTYSession) bool { return false }
