package backend

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/egoist/mygo"
)

// ReviewGitChanges and ApplyGitChanges bind the confirmation to the same index and disk versions.
// A stale confirmation must never discard edits made while the dialog was visible.
type GitChangeAction struct {
	Operation string       `json:"operation"`
	Entries   []FileChange `json:"entries"`
}

type reviewedChanges struct {
	version string
	restore []string
	trash   []string
	stage   []string
	unstage []string
}

func reviewGitChanges(ctx context.Context, root string, action GitChangeAction) (reviewedChanges, error) {
	var plan reviewedChanges
	if len(action.Entries) == 0 {
		return plan, errors.New("没有选中文件")
	}
	changes, err := WorkspaceChanges(ctx, root)
	if err != nil {
		return plan, err
	}
	type fileKey struct {
		path   string
		staged bool
	}
	byPath := make(map[fileKey]FileChange, len(changes))
	for _, row := range changes {
		byPath[fileKey{row.Path, row.Staged}] = row
	}
	dir, err := filepath.EvalSymlinks(root)
	if err != nil {
		return plan, err
	}
	h := sha256.New()
	head, _ := Git(ctx, root, "rev-parse", "--verify", "HEAD")
	fmt.Fprintf(h, "%q %q %q\n", dir, head, action.Operation)
	// Reset may remove assume-unchanged or skip-worktree. Capture those flags
	// before changing the index, even when status shows only a staged change.
	kept := map[string]bool{}
	if action.Operation == "discard" {
		var staged []string
		for _, entry := range action.Entries {
			if entry.Staged {
				path, err := validateRelativeGitPath(entry.Path)
				if err != nil {
					return plan, err
				}
				staged = append(staged, path)
			}
		}
		if len(staged) > 0 {
			flags, err := Git(ctx, root, append([]string{"--literal-pathspecs", "ls-files", "-v", "-z", "--"}, staged...)...)
			if err != nil {
				return plan, errors.New("无法核对索引标记，请刷新后重试")
			}
			io.WriteString(h, flags)
			for row := range strings.SplitSeq(flags, "\x00") {
				if len(row) > 2 && (row[0] == 'S' || row[0] >= 'a' && row[0] <= 'z') {
					kept[row[2:]] = true
				}
			}
		}
	}
	var indexPaths []string
	seen := map[string]bool{}
	for _, entry := range action.Entries {
		if err := ctx.Err(); err != nil {
			return plan, err
		}
		path, err := validateRelativeGitPath(entry.Path)
		if err != nil {
			return plan, err
		}
		current, ok := byPath[fileKey{path, entry.Staged}]
		if seen[path] || !ok || current.Status != entry.Status || current.Conflict != entry.Conflict || current.OldPath != entry.OldPath {
			return plan, errors.New("文件状态已变化，请刷新后重试")
		}
		seen[path] = true
		absolute := filepath.Join(dir, filepath.FromSlash(path))
		if real, err := filepath.EvalSymlinks(filepath.Dir(absolute)); err != nil || real != filepath.Dir(absolute) {
			return plan, errors.New("文件夹不可用或为符号链接，请刷新后重试")
		}
		info, err := os.Lstat(absolute)
		missing := errors.Is(err, os.ErrNotExist)
		if !missing && (err != nil || !info.Mode().IsRegular()) {
			return plan, errors.New("此操作只支持工作区内的普通文件")
		}
		indexPaths = append(indexPaths, path)
		fmt.Fprintf(h, "%q %t %q %q %t\n", path, entry.Staged, current.Status, current.Conflict, missing)
		if !missing {
			file, err := os.Open(absolute)
			if err != nil {
				return plan, err
			}
			fmt.Fprintf(h, "%d %d %d\n", info.Size(), info.Mode(), info.ModTime().UnixNano())
			n, readErr := io.Copy(h, contextFileReader{ctx, file})
			file.Close()
			if readErr != nil || n != info.Size() {
				return plan, errors.New("文件读取失败，请刷新后重试")
			}
		}
		switch action.Operation {
		case "discard":
			if entry.Conflict != "" || entry.Status == "conflicted" {
				return plan, errors.New("请先解决冲突")
			}
			if entry.Staged {
				plan.unstage = append(plan.unstage, path)
				if entry.Status == "renamed" && entry.OldPath != "" {
					if _, err := validateRelativeGitPath(entry.OldPath); err != nil {
						return plan, err
					}
					if _, err := os.Lstat(filepath.Join(dir, entry.OldPath)); !os.IsNotExist(err) {
						return plan, errors.New("原文件路径已有内容，无法安全还原重命名")
					}
					plan.unstage = append(plan.unstage, entry.OldPath)
					plan.restore = append(plan.restore, entry.OldPath)
					indexPaths = append(indexPaths, entry.OldPath)
				}
				// If the worktree differs, unstage only. Its newer contents must survive.
				if _, partial := byPath[fileKey{path, false}]; partial || kept[path] {
					continue
				}
			}
			switch entry.Status {
			case "untracked", "added", "copied", "renamed":
				if !entry.Staged && entry.Status != "untracked" {
					plan.unstage = append(plan.unstage, path)
				}
				if !missing {
					plan.trash = append(plan.trash, absolute)
				}
			default:
				plan.restore = append(plan.restore, path)
			}
		case "resolve", "keep-file", "keep-deletion":
			if len(action.Entries) != 1 || entry.Staged || entry.Conflict == "" || entry.Status != "conflicted" {
				return plan, errors.New("当前文件没有待解决的冲突")
			}
			deleteConflict := entry.Conflict == "DU" || entry.Conflict == "UD"
			if action.Operation == "keep-deletion" {
				if !missing && !deleteConflict {
					return plan, errors.New("当前冲突不支持保留删除")
				}
				if !missing {
					plan.trash = append(plan.trash, absolute)
				}
			} else if missing || (action.Operation == "keep-file") != deleteConflict {
				return plan, errors.New("请选择与当前冲突匹配的处理方式")
			}
			plan.stage = append(plan.stage, path)
		default:
			return plan, errors.New("未知更改操作")
		}
	}
	index, err := Git(ctx, root, append([]string{"--literal-pathspecs", "ls-files", "--stage", "-z", "--"}, indexPaths...)...)
	if err != nil {
		return plan, err
	}
	if slices.ContainsFunc(strings.Split(index, "\x00"), func(row string) bool { return strings.HasPrefix(row, "160000 ") }) {
		return plan, errors.New("请在子模块中处理其更改")
	}
	io.WriteString(h, index)
	plan.version = hex.EncodeToString(h.Sum(nil))
	return plan, nil
}

func (s *AppService) ReviewGitChanges(ctx context.Context, projectPath string, action GitChangeAction) (string, error) {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if projectPath == "" || p.activePath(ctx) != projectPath {
		return "", errors.New("项目已变更，请刷新后重试")
	}
	plan, err := reviewGitChanges(ctx, projectPath, action)
	return plan.version, err
}

func (s *AppService) ApplyGitChanges(ctx context.Context, projectPath string, action GitChangeAction, version string) (Workspace, error) {
	return ApplyGitChanges(s, ctx, projectPath, action, version, mygo.Shell.TrashItem)
}

func ApplyGitChanges(s *AppService, ctx context.Context, projectPath string, action GitChangeAction, version string, trash func(string) error) (Workspace, error) {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if projectPath == "" || p.activePath(ctx) != projectPath {
		return Workspace{}, errors.New("项目已变更，请刷新后重试")
	}
	if p.remotePath != "" {
		return Workspace{}, ErrRemoteBusy
	}
	if p.hasTurnsAt(projectPath) {
		return Workspace{}, errors.New("请等对话完成后再更改磁盘文件")
	}
	plan, err := reviewGitChanges(ctx, projectPath, action)
	if err != nil {
		return Workspace{}, err
	}
	if version == "" || plan.version != version {
		return Workspace{}, errors.New("文件在确认期间已变更，请刷新后重新检查")
	}
	if err := ctx.Err(); err != nil {
		return Workspace{}, err
	}
	if len(plan.unstage) > 0 {
		if err := updateGitIndex(ctx, projectPath, plan.unstage, false); err != nil {
			return Workspace{}, err
		}
	}
	for _, file := range plan.trash {
		if err := trash(file); err != nil {
			return Workspace{}, fmt.Errorf("移至废纸篓失败，请刷新并检查更改：%w", err)
		}
	}
	if len(plan.restore) > 0 {
		if _, err := Git(ctx, projectPath, append([]string{"--literal-pathspecs", "restore", "--worktree", "--"}, plan.restore...)...); err != nil {
			return Workspace{}, errors.New("还原失败，请刷新并检查更改")
		}
	}
	if len(plan.stage) > 0 {
		if err := updateGitIndex(ctx, projectPath, plan.stage, true); err != nil {
			return Workspace{}, err
		}
	}
	return p.snapshot(ctx), nil
}
