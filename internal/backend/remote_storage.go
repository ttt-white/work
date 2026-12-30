package backend

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
)

// Remote credentials stay in the user's local profile. Never read or migrate
// the old keychain-backed file: even an attempted read can open a system prompt.
type remoteStore struct {
	path       string
	createOnly bool
	fresh      bool
}

func (s *remoteStore) Load() ([]byte, error) {
	if s.path == "" {
		return nil, errors.New("无法访问应用配置目录")
	}
	info, err := os.Lstat(s.path)
	if errors.Is(err, os.ErrNotExist) {
		s.fresh = true
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("远程配置必须是本机普通文件")
	}
	f, err := os.Open(s.path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !os.SameFile(info, opened) {
		return nil, errors.New("远程配置已更改，请重试")
	}
	// Windows inherits the user profile's ACL; Unix also enforces mode 0600.
	if runtime.GOOS != "windows" {
		if err := f.Chmod(0600); err != nil {
			return nil, err
		}
	}
	raw, err := io.ReadAll(f)
	if err != nil {
		return nil, err
	}
	if !json.Valid(raw) {
		return nil, errors.New("远程配置已损坏，已停止共享")
	}
	s.fresh = false
	return raw, nil
}

func (s *remoteStore) Save(data []byte) error {
	if s.path == "" {
		return errors.New("无法访问应用配置目录")
	}
	if !json.Valid(data) {
		return errors.New("远程配置无效，未保存")
	}
	dir := filepath.Dir(s.path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	if err := os.Chmod(dir, 0700); err != nil {
		return err
	}
	// Publish a complete 0600 file atomically. First use must not replace an
	// identity another process created after Load reported an absent file.
	publish := os.Rename
	if s.createOnly || s.fresh {
		publish = os.Link
	}
	if err := publishAppSettings(s.path, data, publish); err != nil {
		return err
	}
	s.fresh = false
	return nil
}
