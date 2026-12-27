package plugins

import (
	"errors"
	"os"
	"path/filepath"
)

// Publish writes the entire immutable version before the owner switches the
// registry. A failure leaves the current and rollback versions reachable.
func (t *Tree) Publish(root string) error {
	if !digestPattern.MatchString(t.Hash) {
		return errors.New("版本摘要无效")
	}
	if err := os.MkdirAll(root, 0700); err != nil {
		return err
	}
	dir := filepath.Join(root, t.Hash)
	if _, err := os.Lstat(dir); err == nil {
		existing, e := ReadTree(dir, false)
		if e != nil || existing.Hash != t.Hash {
			return errors.New("现有版本的完整性校验失败")
		}
		return nil
	} else if !os.IsNotExist(err) {
		return err
	}
	stage, err := os.MkdirTemp(root, ".install-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	if err = t.materialize(stage); err != nil {
		return err
	}
	written, err := ReadTree(stage, false)
	if err != nil {
		return err
	}
	if written.Hash != t.Hash {
		return errors.New("安装内容校验失败")
	}
	return os.Rename(stage, dir)
}
func RemoveVersion(root, hash string) error {
	if !digestPattern.MatchString(hash) {
		return errors.New("版本摘要无效")
	}
	return os.RemoveAll(filepath.Join(root, hash))
}
func (r Release) Directory(root string) string {
	if !digestPattern.MatchString(r.Manifest.Hash) {
		return ""
	}
	return filepath.Join(root, r.Manifest.Hash)
}
