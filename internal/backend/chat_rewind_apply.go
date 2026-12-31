package backend

import (
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// Prepare every replacement before modifying a path. Swap existing files into
// same-directory backups, verifying their bytes again after the rename. Link
// publishes without overwriting a concurrent creator. On failure unwind in
// reverse order, preserving a backup if an external writer won the race.
func restoreChatEdits(root *os.Root, files []ChatRewindFile, edits map[string]rewindEdit) (err error) {
	type change struct {
		path, temp, backup string
		published          bool
	}
	staged := make([]change, len(files))
	defer func() {
		for i := len(staged) - 1; i >= 0; i-- {
			f := staged[i]
			if err != nil && f.published {
				actual, e := readRewindText(root, f.path)
				if e != nil || actual != edits[f.path].before || root.Remove(f.path) != nil {
					err = errors.Join(err, fmt.Errorf("请检查 %s 的最新内容", f.path))
				}
			}
			if f.temp != "" {
				_ = root.Remove(f.temp)
			}
			if f.backup == "" {
				continue
			}
			if err != nil && root.Link(f.backup, f.path) != nil {
				err = errors.Join(err, fmt.Errorf("%s 的原件已保留在 %s", f.path, f.backup))
				continue
			}
			_ = root.Remove(f.backup)
		}
	}()
	for i, row := range files {
		f := &staged[i]
		f.path = row.Path
		// Backups must be restorable without replacing a concurrent writer.
		// Reject filesystems without hard links before moving any originals.
		if edits[f.path].after.exists {
			probe := filepath.ToSlash(filepath.Join(filepath.Dir(f.path), ".work-save-"+rand.Text()))
			if e := root.Link(f.path, probe); e != nil {
				return fmt.Errorf("无法为 %s 准备安全备份：%w", f.path, e)
			}
			if e := root.Remove(probe); e != nil {
				return e
			}
		}
		before := edits[f.path].before
		if !before.exists {
			continue
		}
		dir, e := workspaceDirectory(root, filepath.ToSlash(filepath.Dir(f.path)))
		if e != nil {
			return rewindConflict(f.path)
		}
		dir.Close()
		tmp := filepath.ToSlash(filepath.Join(filepath.Dir(f.path), ".work-save-"+rand.Text()))
		file, e := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if e != nil {
			return fmt.Errorf("无法为 %s 准备恢复文件：%w", f.path, e)
		}
		f.temp = tmp
		_, e = file.WriteString(before.text)
		if e == nil {
			e = file.Chmod(before.mode)
		}
		if e == nil {
			e = file.Sync()
		}
		if closeErr := file.Close(); e == nil {
			e = closeErr
		}
		if e != nil {
			return fmt.Errorf("无法写入 %s 的恢复文件：%w", f.path, e)
		}
	}
	for i := range staged {
		f := &staged[i]
		after := edits[f.path].after
		if actual, e := readRewindText(root, f.path); e != nil || actual != after {
			return rewindConflict(f.path)
		}
		if after.exists {
			backup := filepath.ToSlash(filepath.Join(filepath.Dir(f.path), ".work-save-"+rand.Text()))
			if e := root.Rename(f.path, backup); e != nil {
				return fmt.Errorf("无法备份 %s：%w", f.path, e)
			}
			f.backup = backup
			if actual, e := readRewindText(root, backup); e != nil || actual != after {
				return rewindConflict(f.path)
			}
		}
		if f.temp != "" {
			if actual, e := readRewindText(root, f.temp); e != nil || actual != edits[f.path].before {
				return rewindConflict(f.path)
			}
			if e := root.Link(f.temp, f.path); e != nil {
				return fmt.Errorf("无法恢复 %s：%w", f.path, e)
			}
			f.published = true
		}
	}
	return nil
}
