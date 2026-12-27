package backend

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
)

type explorerLinkKey struct {
	window         int
	project, alias string
}

type explorerLink struct {
	version, target string
	link            os.FileInfo
	epoch           uint64
	info            os.FileInfo
}

// Resolve only after the user activates a link. A normal tree read never
// touches its destination, which may live on a protected volume.
func (s *AppService) OpenWorkspaceLink(ctx context.Context, project, alias, version string) (bool, error) {
	if _, err := validateRelativeGitPath(alias); err != nil {
		return false, err
	}
	p := s.Projects
	p.Mu.Lock()
	root, err := p.fileRoot(ctx, project)
	epoch := p.selectionEpoch(ctx)
	p.Mu.Unlock()
	if err != nil {
		return false, err
	}
	defer root.Close()
	parent := filepath.ToSlash(filepath.Dir(alias))
	dir, err := workspaceDirectory(root, parent)
	nested := err != nil
	if nested {
		linked, name, e := s.linkedPath(ctx, project, parent)
		if e != nil || linked == nil {
			return false, err
		}
		defer linked.Close()
		dir, err = workspaceDirectory(linked, name)
		if err != nil {
			return false, err
		}
	}
	dir.Close()
	src := filepath.Join(root.Name(), alias)
	link, err := os.Lstat(src)
	if err != nil || link.Mode()&os.ModeSymlink == 0 || entryVersion(link, src, "") != version {
		return false, ErrWorkspaceFileStale
	}
	target, err := filepath.EvalSymlinks(src)
	if err != nil {
		return false, errors.New("无法打开符号链接目标")
	}
	for part := range strings.SplitSeq(filepath.ToSlash(target), "/") {
		if strings.EqualFold(part, ".git") {
			return false, errors.New("不支持访问 Git 内部文件")
		}
	}
	info, err := os.Lstat(target)
	if err != nil || !info.IsDir() && !info.Mode().IsRegular() {
		return false, errors.New("无法打开符号链接目标")
	}
	if info.IsDir() {
		for path := filepath.Dir(src); ; path = filepath.Dir(path) {
			if ancestor, e := os.Stat(path); e == nil && os.SameFile(ancestor, info) {
				return false, errors.New("无法展开指向上级目录的符号链接")
			}
			if filepath.Dir(path) == path {
				break
			}
		}
	}
	key := explorerLinkKey{workspaceWindowID(ctx), project, alias}
	grant := explorerLink{version: version, target: target, epoch: epoch, info: info, link: link}
	a := &s.explorer
	a.mu.Lock()
	previous, approved := a.links[key]
	a.mu.Unlock()
	same := approved && previous.epoch == epoch && previous.target == target && previous.version == version && os.SameFile(previous.info, info) && os.SameFile(previous.link, link)
	relative, err := filepath.Rel(root.Name(), target)
	if (err != nil || !filepath.IsLocal(relative)) && !same {
		allowed, e := s.confirmWorkspace(ctx, project, "link", target)
		if e != nil || !allowed {
			return false, errors.New("未打开项目外的链接")
		}
	}
	if nested {
		linked, name, e := s.linkedPath(ctx, project, parent)
		if e != nil || linked == nil {
			return false, ErrWorkspaceFileStale
		}
		check, e := workspaceDirectory(linked, name)
		linked.Close()
		if e != nil {
			return false, ErrWorkspaceFileStale
		}
		check.Close()
	}
	// File choosers and confirmations can outlive a rename, project switch or
	// symlink replacement. Check again before recording any access.
	if current, e := os.Lstat(src); e != nil || entryVersion(current, src, "") != version || !os.SameFile(current, link) {
		return false, ErrWorkspaceFileStale
	}
	if now, e := filepath.EvalSymlinks(src); e != nil || now != target {
		return false, ErrWorkspaceFileStale
	}
	if now, e := os.Lstat(target); e != nil || !os.SameFile(now, info) {
		return false, ErrWorkspaceFileStale
	}
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if err := ctx.Err(); err != nil {
		return false, err
	}
	if p.activePath(ctx) != project || p.selectionEpoch(ctx) != epoch {
		return false, errWorkspaceChanged
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.links == nil {
		a.links = make(map[explorerLinkKey]explorerLink)
	}
	for k, old := range a.links {
		if k.window == key.window && (k.project != project || old.epoch != epoch || strings.HasPrefix(k.alias, key.alias+"/") && !same) {
			delete(a.links, k)
		}
	}
	a.links[key] = grant
	return info.IsDir(), nil
}

// Retire the whole branch. A late error must not revoke a newer grant.
func (a *explorerAccess) forgetLink(key explorerLinkKey, grant explorerLink) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if current, ok := a.links[key]; !ok || current.epoch != grant.epoch || current.version != grant.version || current.target != grant.target || !os.SameFile(current.info, grant.info) || !os.SameFile(current.link, grant.link) {
		return
	}
	delete(a.links, key)
	for child := range a.links {
		if child.window == key.window && child.project == key.project && strings.HasPrefix(child.alias, key.alias+"/") {
			delete(a.links, child)
		}
	}
}

// Walk all approved ancestors from the project outward. An unchanged inner
// symlink does not authorize reaching it through a replaced outer directory.
func (s *AppService) linkedPath(ctx context.Context, project, path string) (*os.Root, string, error) {
	if _, err := validateRelativeGitPath(path); err != nil {
		return nil, "", err
	}
	type step struct {
		key   explorerLinkKey
		grant explorerLink
	}
	var chain []step
	a := &s.explorer
	key := explorerLinkKey{workspaceWindowID(ctx), project, path}
	a.mu.Lock()
	for {
		if grant, ok := a.links[key]; ok {
			chain = append(chain, step{key, grant})
		}
		slash := strings.LastIndexByte(key.alias, '/')
		if slash < 0 {
			break
		}
		key.alias = key.alias[:slash]
	}
	a.mu.Unlock()
	if len(chain) == 0 {
		return nil, "", nil
	}
	p := s.Projects
	p.Mu.Lock()
	current, err := p.fileRoot(ctx, project)
	epoch := p.selectionEpoch(ctx)
	p.Mu.Unlock()
	if err != nil {
		return nil, "", err
	}
	defer func() {
		if current != nil {
			current.Close()
		}
	}()
	prefix, name := "", ""
	for i := len(chain) - 1; i >= 0; i-- {
		k, g := chain[i].key, chain[i].grant
		stale := func() (*os.Root, string, error) { a.forgetLink(k, g); return nil, "", ErrWorkspaceFileStale }
		if g.epoch != epoch {
			return stale()
		}
		relative := strings.TrimPrefix(k.alias, prefix)
		parent, err := workspaceDirectory(current, filepath.ToSlash(filepath.Dir(relative)))
		if err != nil {
			return stale()
		}
		parent.Close()
		link, err := current.Lstat(filepath.FromSlash(relative))
		if err != nil {
			return stale()
		}
		if link.Mode()&os.ModeSymlink == 0 {
			// The original path now names an ordinary file or directory. Fall back to
			// normal workspace validation, or the last still-valid read-only parent.
			a.forgetLink(k, g)
			break
		}
		if entryVersion(link, current.Name(), relative) != g.version || !os.SameFile(link, g.link) {
			return stale()
		}
		target, err := filepath.EvalSymlinks(filepath.Join(current.Name(), relative))
		if err != nil || target != g.target {
			return stale()
		}
		base, check := target, "."
		prefix = k.alias + "/"
		name = strings.TrimPrefix(path[len(k.alias):], "/")
		if !g.info.IsDir() {
			if name != "" {
				return nil, "", ErrWorkspaceFileStale
			}
			base, name = filepath.Dir(target), filepath.Base(target)
			check = name
		}
		current.Close()
		current, err = os.OpenRoot(base)
		if err != nil {
			return stale()
		}
		actual, err := current.Lstat(check)
		if err != nil || !os.SameFile(actual, g.info) {
			return stale()
		}
	}
	if prefix == "" {
		return nil, "", nil
	}
	p.Mu.Lock()
	valid := p.activePath(ctx) == project && p.selectionEpoch(ctx) == epoch
	p.Mu.Unlock()
	if !valid {
		return nil, "", errWorkspaceChanged
	}
	if err := ctx.Err(); err != nil {
		return nil, "", err
	}
	granted := current
	current = nil
	return granted, name, nil
}

func (s *AppService) ListLinkedWorkspaceDirectory(ctx context.Context, project, path string) ([]WorkspaceFileEntry, error) {
	root, name, err := s.linkedPath(ctx, project, path)
	if err != nil {
		return nil, err
	}
	if root == nil {
		return nil, errors.New("请先打开符号链接")
	}
	defer root.Close()
	dir, err := workspaceDirectory(root, name)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	return listWorkspaceEntries(ctx, dir, path, "", false)
}
