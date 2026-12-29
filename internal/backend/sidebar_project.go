package backend

import (
	"context"
	"errors"
	"net/url"
	"slices"
)

// A new window may point to a linked checkout which has never been selected.
// Register its verified Git path without selecting it in the calling window.
func (s *AppService) OpenWorktreeWindow(ctx context.Context, repositoryPath, treeID, title string) error {
	path, err := SidebarDirectory(s, ctx, repositoryPath, treeID)
	if err != nil {
		return err
	}
	p := s.Projects
	p.Mu.Lock()
	if !slices.Contains(p.Paths, repositoryPath) {
		p.Mu.Unlock()
		return errors.New("项目已移除")
	}
	if treeID != "" {
		for _, other := range p.Paths {
			if real, e := CanonicalPath(other); e == nil && real == path {
				path = other
				break
			}
		}
	}
	if !slices.Contains(p.Paths, path) {
		if len(p.Paths) >= MaxRecentProjects {
			p.Mu.Unlock()
			return errors.New("最近打开的项目过多，请先移除不使用的项目")
		}
		paths := append(slices.Clone(p.Paths), path)
		if err := p.SaveSelection(paths, p.Current); err != nil {
			p.Mu.Unlock()
			return errors.New("无法保存工作树")
		}
		p.Paths = paths
	}
	p.Mu.Unlock()
	return s.OpenWindow(ctx, title, "?project="+url.QueryEscape(path))
}

// Remove a project from the application only. All registered checkouts under
// this repository leave together. Reject an outdated confirmation instead of
// closing a newly opened checkout or silently leaving an alias behind.
func (s *AppService) RemoveWorkspaceProject(ctx context.Context, repositoryPath string, confirmedPaths []string) (Workspace, error) {
	defer s.trackPluginProjectRemovals()()
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if !slices.Contains(p.Paths, repositoryPath) || !slices.Contains(confirmedPaths, repositoryPath) {
		return Workspace{}, errors.New("项目已变化，请刷新后重试")
	}
	root, rootErr := CanonicalPath(repositoryPath)
	common, gitErr := gitCommonDir(ctx, repositoryPath)
	removed := map[string]bool{}
	var paths []string
	for _, path := range p.Paths {
		same := path == repositoryPath
		if !same && rootErr == nil {
			real, err := CanonicalPath(path)
			same = err == nil && real == root
			if !same && err == nil && gitErr == nil {
				// A registered subfolder is its own project, not another worktree.
				if checkout, e := worktreeRoot(ctx, path); e == nil && checkout == real {
					if other, e := gitCommonDir(ctx, path); e == nil && other == common {
						same = true
					}
				}
			}
		}
		if !same {
			paths = append(paths, path)
			continue
		}
		if !slices.Contains(confirmedPaths, path) {
			return Workspace{}, errors.New("项目工作树已变化，请刷新后重试")
		}
		if p.hasTurnsAt(path) {
			return Workspace{}, errors.New("请先停止此项目中正在运行的对话")
		}
		removed[path] = true
	}
	if len(removed) != len(confirmedPaths) {
		return Workspace{}, errors.New("项目工作树已变化，请刷新后重试")
	}
	if err := ctx.Err(); err != nil {
		return Workspace{}, err
	}
	window := workspaceWindowID(ctx)
	_, secondary := p.WindowPaths[window]
	if secondary && removed[p.Current] {
		return Workspace{}, errors.New("主窗口正在使用此项目")
	}
	for id, path := range p.WindowPaths {
		if id != window && removed[path] {
			return Workspace{}, errors.New("其他窗口正在使用此项目")
		}
	}
	for _, sess := range s.managedTerminals() {
		if removed[sess.Workspace] {
			return Workspace{}, errors.New("请先关闭此项目中的终端")
		}
	}
	next := func(path string) string {
		if !removed[path] {
			return path
		}
		for _, item := range paths {
			if ValidDirectory(item) {
				return item
			}
		}
		return ""
	}
	current := next(p.Current)
	// Auto-register new launch repositories on startup, but do not silently
	// restore one the user has just removed, even through a different alias.
	prior := p.Dismissed
	for path := range removed {
		key := ProjectFingerprint(path)
		if !slices.Contains(p.Dismissed, key) {
			p.Dismissed = append(p.Dismissed, key)
		}
	}
	if err := p.SaveSelection(paths, current); err != nil {
		p.Dismissed = prior
		return Workspace{}, errors.New("无法保存项目列表，请检查配置目录权限")
	}
	if p.Current != current {
		p.bumpSelection(0)
	}
	p.Current, p.Paths = current, paths
	if secondary {
		if removed[p.WindowPaths[window]] {
			p.bumpSelection(window)
		}
		p.WindowPaths[window] = next(p.WindowPaths[window])
	}
	for path := range removed {
		p.forgetProject(path)
	}
	return p.selection(ctx, false), nil
}
