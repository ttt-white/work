//go:build !windows

package hostcontrol

import (
	"context"
	"errors"
	"io"
	"net"
)

var errPlatform = errors.New("无界面主机安装与管理目前仅支持 Windows 10 1809+ / Windows 11 x64")

func IsProcessRunning() (bool, error) { return false, errPlatform }

func listenLocal() (net.Listener, error)          { return nil, errPlatform }
func dialLocal(context.Context) (net.Conn, error) { return nil, errPlatform }
func StartProcess() error                         { return errPlatform }
func AutostartStatus() (bool, error)              { return false, errPlatform }
func SetAutostart(bool) error                     { return errPlatform }
func ReadSecret(io.Reader) (string, error)        { return "", errPlatform }
func RemoveInstallation() error                   { return errPlatform }
