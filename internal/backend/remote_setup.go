package backend

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"

	"ttjl/work/internal/appinfo"
	"ttjl/work/internal/remote"

	"github.com/egoist/mygo"
)

// This is a local CLI operation. It is deliberately not a MyGo binding and
// never accepts a token on the command line or via a deep link.
func InitializeRelayHost(args []string, input io.Reader) error {
	if len(args) != 2 {
		return errors.New("使用方法：Work --init-relay <服务器:端口> <SHA-256 指纹>，密钥由标准输入提供")
	}
	dir, err := appinfo.ConfigDir()
	if err != nil {
		return err
	}
	path := remoteSettingsPath(filepath.Join(dir, "projects.json"), mygo.IsDev())
	return initializeRelayHost(path, args[0], args[1], input)
}

func initializeRelayHost(path, address, pin string, input io.Reader) error {
	if _, err := os.Lstat(path); err == nil {
		return errors.New("已有远程配置，请在 Work → 设置 → 远程主机中修改")
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	// At most 512 bytes of secret plus CRLF. Reject an oversized stream
	// outright instead of silently using a truncated key.
	data, err := io.ReadAll(io.LimitReader(input, 515))
	if err != nil || len(data) >= 515 {
		return errors.New("无法读取中继密钥或输入过长")
	}
	store := &remoteStore{path: path, createOnly: true}
	return remote.ProvisionRelay(context.Background(), store, address, pin, string(data))
}
