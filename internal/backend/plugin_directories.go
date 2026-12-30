package backend

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"

	"github.com/egoist/mygo"
)

const (
	pluginDirectorySelect = "directory.select"
	pluginDirectoryList   = "directory.list"
	pluginDirectoryRemove = "directory.remove"
)

// These directories belong to one plugin and never enter the Work project list.
// Identity pins prevent a replacement at the same path from inheriting a grant.
type pluginDirectory struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Path      string `json:"path"`
	Available bool   `json:"available"`
}

func canReadDirectories(i PluginInstall) bool {
	return i.Trusted && i.Current.Manifest.Execution == "trusted-worker" && i.has("storage:own")
}

func directoryRows(i PluginInstall) []pluginDirectory {
	rows := slices.Clone(i.Directories)
	if rows == nil {
		rows = []pluginDirectory{}
	}
	for n := range rows {
		id, err := automationIdentity(rows[n].Path, rows[n].Path)
		rows[n].Available = err == nil && id == rows[n].ID
	}
	return rows
}

// paths only comes from the native picker; iframe and Worker parameters cannot add paths.
func (s *PluginService) addDirectoriesLocked(i PluginInstall, paths []string) (bool, error) {
	rows := slices.Clone(i.Directories)
	for _, path := range paths {
		root, err := CanonicalPath(path)
		if err != nil || root == filepath.Dir(root) {
			return false, errors.New("请选择可读取的文档目录")
		}
		id, err := automationIdentity(root, root)
		if err != nil {
			return false, errors.New("目录不可用，请检查系统文件权限")
		}
		rows = slices.DeleteFunc(rows, func(row pluginDirectory) bool { return row.Path == root && row.ID != id })
		if !slices.ContainsFunc(rows, func(row pluginDirectory) bool { return row.ID == id }) {
			rows = append(rows, pluginDirectory{ID: id, Name: filepath.Base(root), Path: root})
		}
	}
	if len(rows) > 32 {
		return false, errors.New("最多关联 32 个文档目录")
	}
	if slices.Equal(rows, i.Directories) {
		return false, nil
	}
	i.Directories = rows
	db := s.nextLocked()
	db.Installed[i.Current.Manifest.Key] = i
	return true, s.commitLocked(db, i.Current.Manifest.Key, "已关联文档目录", false)
}

func (s *PluginService) directoryCall(ctx context.Context, scope pluginScope, ref PluginRef, surface, instance, method string, params json.RawMessage) (any, error) {
	check := func() (PluginInstall, error) {
		i, err := s.currentLocked(ref.Key, ref.Hash, true)
		f, ok := s.frames[instance]
		if err != nil || !ok || f.react || f.storageField != "" || f.chatProvider != "" || f.scope != scope || f.surface != surface || f.key != ref.Key || f.hash != ref.Hash || s.scope(scope.window) != scope || !isPanelSurface(surface) || !canReadDirectories(i) || ctx.Err() != nil {
			return PluginInstall{}, errPluginChanged
		}
		return i, nil
	}
	s.mu.Lock()
	i, err := check()
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	var paths []string
	if method == pluginDirectorySelect {
		paths, err = mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: mygo.CallerWindow(ctx), Title: "为「" + i.Current.Manifest.Name + "」关联文档目录", Message: "允许此插件读取所选目录。目录不会加入 Work 项目，可在插件中移除。", Directory: true, Multiple: true, ButtonLabel: "关联目录"})
		if err != nil {
			return nil, err
		}
		if len(paths) == 0 {
			return map[string]bool{"changed": false}, nil
		}
	}
	s.mu.Lock()
	i, err = check()
	if err != nil {
		s.mu.Unlock()
		return nil, err
	}
	changed, restart := false, false
	if method == pluginDirectorySelect {
		changed, err = s.addDirectoriesLocked(i, paths)
	} else if method == pluginDirectoryRemove {
		var p struct{ ID string }
		if json.Unmarshal(params, &p) != nil || p.ID == "" {
			s.mu.Unlock()
			return nil, errors.New("目录标识无效")
		}
		rows := slices.DeleteFunc(slices.Clone(i.Directories), func(row pluginDirectory) bool { return row.ID == p.ID })
		changed = len(rows) != len(i.Directories)
		if changed {
			restart = s.workers[ref.Key] != nil
			i.Directories = rows
			db := s.nextLocked()
			db.Installed[ref.Key] = i
			err = s.commitLocked(db, ref.Key, "已移除文档目录", true)
		}
	}
	if err == nil && changed {
		for id, frame := range s.frames {
			if frame.key == ref.Key {
				s.closeModelLocked(id)
				s.sendFrameLocked(id, "directory.linksChanged", Frame{})
			}
		}
	}
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	if restart {
		if err = s.startWorker(ctx, scope.window, ref, "", mygo.CallerWindow(ctx)); err != nil {
			return nil, err
		}
	}
	return map[string]bool{"changed": changed}, nil
}
