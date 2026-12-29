package backend

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

type WorkspaceStatus string

const (
	WorkspaceStatusTodo        = "todo"
	WorkspaceStatusInProgress  = "in-progress"
	WorkspaceStatusInReview    = "in-review"
	WorkspaceStatusCompleted   = "completed"
	maxWorkspaceBoardWorktrees = 200
	maxWorkspaceStatusMove     = 100
)

type GitWorktree struct {
	GeneratedBranch bool            `json:"generatedBranch,omitempty"`
	ID              string          `json:"id"`
	RemovalKey      string          `json:"removalKey"`
	Path            string          `json:"path"`
	Name            string          `json:"name"`
	Branch          string          `json:"branch"`
	Detached        bool            `json:"detached"`
	Dirty           bool            `json:"dirty"`
	Locked          bool            `json:"locked"`
	Current         bool            `json:"current"`
	Primary         bool            `json:"primary"`
	Status          WorkspaceStatus `json:"status"`
}

type WorkspaceBoard struct {
	GitUsername    string        `json:"gitUsername,omitempty"`
	RepositoryPath string        `json:"repositoryPath"`
	RootPath       string        `json:"rootPath"`
	Worktrees      []GitWorktree `json:"worktrees"`
	Branches       []Branch      `json:"branches"`
	DefaultBase    string        `json:"defaultBase,omitempty"`
	Truncated      bool          `json:"truncated"`
}

type gitWorktreeEntry struct {
	Path     string
	Branch   string
	Detached bool
	bare     bool
	Locked   bool
	Prunable bool
}

func ParseGitWorktreeList(raw string) []gitWorktreeEntry {
	entries := make([]gitWorktreeEntry, 0)
	var current *gitWorktreeEntry
	flush := func() {
		if current != nil && current.Path != "" {
			entries = append(entries, *current)
		}
		current = nil
	}
	for token := range strings.SplitSeq(raw, "\x00") {
		if token == "" {
			continue
		}
		if path, ok := strings.CutPrefix(token, "worktree "); ok {
			flush()
			current = &gitWorktreeEntry{Path: path}
			continue
		}
		if current == nil {
			continue
		}
		switch {
		case strings.HasPrefix(token, "branch "):
			current.Branch = strings.TrimPrefix(token, "branch refs/heads/")
		case token == "detached":
			current.Detached = true
		case token == "bare":
			current.bare = true
		case token == "locked" || strings.HasPrefix(token, "locked "):
			current.Locked = true
		case token == "prunable" || strings.HasPrefix(token, "prunable "):
			current.Prunable = true
		}
	}
	flush()
	return entries
}

func CanonicalPath(path string) (string, error) {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	return filepath.Abs(resolved)
}

// Git walks up to a parent repository when launched in a subdirectory. A
// folder selection is not permission to register or modify that parent.
func worktreeRoot(ctx context.Context, path string) (string, error) {
	root, err := CanonicalPath(path)
	if err != nil {
		return "", errors.New("项目目录已不可用，请重新选择项目")
	}
	top, err := Git(ctx, root, "rev-parse", "--show-toplevel")
	// Git for Windows returns a forward-slash path and may normalize the
	// drive letter. Compare the actual directories, never just a prefix.
	if err != nil || !sameRepositoryRoot(root, top) {
		return "", errors.New("请打开 Git 仓库根目录以管理工作树")
	}
	return root, nil
}

func sameRepositoryRoot(root, top string) bool {
	if !filepath.IsAbs(top) {
		return false
	}
	top = filepath.Clean(top)
	if root == top {
		return true
	}
	a, err := os.Stat(root)
	if err != nil {
		return false
	}
	b, err := os.Stat(top)
	return err == nil && a.IsDir() && os.SameFile(a, b)
}

func gitCommonDir(ctx context.Context, path string) (string, error) {
	common, err := Git(ctx, path, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err != nil {
		return "", err
	}
	if !filepath.IsAbs(common) {
		common = filepath.Join(path, common)
	}
	return CanonicalPath(common)
}

func worktreeID(commonDir, gitDir string) string {
	digest := sha256.Sum256([]byte(commonDir + "\x00" + gitDir))
	return hex.EncodeToString(digest[:])
}

// Status follows a worktree across branch changes. A destructive confirmation
// must not: Git can even reuse the same admin directory after remove + add.
// Keep the two file identities in memory only, separate from the stable ID.
type worktreeInstance struct {
	path, branch, key string
	detached          bool
	marker, head      string
}

// Caller holds p.mu. Missing or unexpected metadata disables removal, not listing.
func (p *ProjectStore) removalKey(tree GitWorktree, gitDir string) string {
	if tree.Primary || tree.Branch == "" {
		return ""
	}
	marker, err := os.Lstat(filepath.Join(tree.Path, ".git"))
	if err != nil || !marker.Mode().IsRegular() {
		return ""
	}
	head, err := os.Lstat(filepath.Join(gitDir, "HEAD"))
	if err != nil || !head.Mode().IsRegular() {
		return ""
	}
	// Windows may defer resolving os.Lstat's file index until SameFile is
	// called. Capture both identities now, before a path can be reused.
	markerID, headID := pathFileID(marker, tree.Path, ".git"), pathFileID(head, gitDir, "HEAD")
	if markerID == "" || headID == "" {
		return ""
	}
	markerVersion, headVersion := versionWithID(marker, markerID), versionWithID(head, headID)
	old := p.worktreeInstances[tree.ID]
	if tree.Path == old.path && tree.Branch == old.branch && tree.Detached == old.detached && old.marker == markerVersion && old.head == headVersion {
		return old.key
	}
	if p.worktreeInstances == nil {
		p.worktreeInstances = make(map[string]worktreeInstance)
	}
	// Eviction can only invalidate an old confirmation, never authorize one.
	if len(p.worktreeInstances) >= MaxRecentProjects*maxWorkspaceBoardWorktrees {
		for id := range p.worktreeInstances {
			delete(p.worktreeInstances, id)
			break
		}
	}
	key := rand.Text()
	p.worktreeInstances[tree.ID] = worktreeInstance{path: tree.Path, branch: tree.Branch, detached: tree.Detached, key: key, marker: markerVersion, head: headVersion}
	return key
}

func (s *AppService) ListWorktrees(ctx context.Context, repositoryPath string) (WorkspaceBoard, error) {
	return s.boardReads.do(ctx, repositoryPath, func(task context.Context) (WorkspaceBoard, error) { return ReadWorktrees(s, task, repositoryPath, "") })
}

// A selection only needs a fresh membership check. Do not collect branches,
// dirty state or removal keys for every checkout on the navigation path.
func ReadWorktrees(s *AppService, ctx context.Context, repositoryPath, selectID string) (WorkspaceBoard, error) {
	return readWorktreeDetails(s, ctx, repositoryPath, selectID, false)
}
func readWorktreeDetails(s *AppService, ctx context.Context, repositoryPath, selectID string, details bool) (WorkspaceBoard, error) {
	p := s.Projects
	p.Mu.Lock()
	registered := slices.Contains(p.Paths, repositoryPath) && ValidDirectory(repositoryPath)
	selectedPaths := make(map[string]struct{}, len(p.WindowPaths)+1)
	if p.Current != "" {
		selectedPaths[p.Current] = struct{}{}
	}
	for _, path := range p.WindowPaths {
		if path != "" {
			selectedPaths[path] = struct{}{}
		}
	}
	p.Mu.Unlock()
	if !registered {
		return WorkspaceBoard{}, errors.New("请先打开此项目，再查看工作树")
	}
	if err := ctx.Err(); err != nil {
		return WorkspaceBoard{}, err
	}
	root, err := worktreeRoot(ctx, repositoryPath)
	if err != nil {
		return WorkspaceBoard{}, err
	}
	commonDir, err := gitCommonDir(ctx, root)
	if err != nil {
		return WorkspaceBoard{}, errors.New("无法读取 Git 工作树，请刷新后重试")
	}
	raw, err := Git(ctx, root, "worktree", "list", "--porcelain", "-z")
	if err != nil {
		return WorkspaceBoard{}, errors.New("无法读取 Git 工作树，请刷新后重试")
	}
	entries := ParseGitWorktreeList(raw)
	refs := Workspace{Path: root, Branches: []Branch{}}
	board := WorkspaceBoard{RepositoryPath: repositoryPath, RootPath: root, Worktrees: []GitWorktree{}, Branches: refs.Branches}
	if selectID == "" {
		rawRefs := readWorkspaceBranches(ctx, &refs)
		board.Branches = refs.Branches
		board.GitUsername = WorkspaceGitUsername(ctx, root)
		board.DefaultBase = defaultBaseRef(ctx, root, rawRefs)
	}
	p.Mu.Lock()
	initialStatus := p.initialStatus()
	statuses := make(map[string]WorkspaceStatus, len(p.WorktreeStatuses))
	for id, status := range p.WorktreeStatuses {
		statuses[id] = status
	}
	p.Mu.Unlock()
	selectedCanonical := make(map[string]struct{}, len(selectedPaths))
	for path := range selectedPaths {
		if canonical, err := CanonicalPath(path); err == nil {
			selectedCanonical[canonical] = struct{}{}
		}
	}
	if len(entries) > maxWorkspaceBoardWorktrees {
		board.Truncated = true
		entries = entries[:maxWorkspaceBoardWorktrees]
	}
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return WorkspaceBoard{}, err
		}
		if entry.bare || entry.Prunable || !filepath.IsAbs(entry.Path) || !ValidDirectory(entry.Path) {
			continue
		}
		path, err := CanonicalPath(entry.Path)
		if err != nil {
			continue
		}
		gitDir, err := Git(ctx, path, "rev-parse", "--absolute-git-dir")
		if err != nil {
			continue
		}
		gitDir, err = CanonicalPath(gitDir)
		if err != nil {
			continue
		}
		id := worktreeID(commonDir, gitDir)
		if selectID != "" && id != selectID {
			continue
		}
		if selectID != "" && !details {
			if id == selectID {
				// SelectWorktree revalidates the root, common directory and ID
				// under the project lock before it registers the checkout.
				board.Worktrees = append(board.Worktrees, GitWorktree{ID: id, Path: path, Primary: gitDir == commonDir})
				break
			}
			continue
		}
		entryCommon, err := gitCommonDir(ctx, path)
		if err != nil || entryCommon != commonDir {
			continue
		}
		status, err := Git(ctx, path, "status", "--porcelain=v1", "-z", "--untracked-files=normal")
		if err != nil {
			return WorkspaceBoard{}, errors.New("无法确认工作树状态，请刷新后重试")
		}
		workspaceStatus := statuses[id]
		if workspaceStatus == "" {
			workspaceStatus = initialStatus
		}
		branch := entry.Branch
		if entry.Detached {
			branch, _ = CurrentBranch(ctx, path)
		}
		name := branch
		if name == "" {
			name = filepath.Base(path)
		}
		_, selected := selectedCanonical[path]
		tree := GitWorktree{
			ID:       id,
			Path:     path,
			Name:     name,
			Branch:   branch,
			Detached: entry.Detached,
			Dirty:    status != "",
			Locked:   entry.Locked,
			Current:  selected,
			Primary:  gitDir == commonDir,
			Status:   workspaceStatus,
		}
		p.Mu.Lock()
		tree.RemovalKey = p.removalKey(tree, gitDir)
		if generated, ok := p.GeneratedWorktrees[id]; ok && generated.matches(tree) {
			tree.GeneratedBranch = generated.Pending
			tree.Name = generated.Label
		}
		p.Mu.Unlock()
		board.Worktrees = append(board.Worktrees, tree)
	}
	if err := ctx.Err(); err != nil {
		return WorkspaceBoard{}, err
	}
	if selectID == "" {
		p.Mu.Lock()
		if slices.Contains(p.Paths, repositoryPath) {
			if p.listedWorktrees == nil {
				p.listedWorktrees = make(map[string][]workspaceLocation)
			}
			var listed []workspaceLocation
			for _, tree := range board.Worktrees {
				listed = append(listed, workspaceLocation{root: tree.Path, workspace: tree.Path, repository: repositoryPath, worktreeID: tree.ID})
			}
			p.listedWorktrees[repositoryPath] = listed
		}
		p.Mu.Unlock()
	}
	return board, nil
}

// SelectWorktree resolves a listed ID again rather than trusting a path from
// the renderer. Reuse a registered spelling (including symlinks) and never
// check out a branch to navigate between worktrees.
func (s *AppService) SelectWorktree(ctx context.Context, repositoryPath, id string) (Workspace, error) {
	return s.SelectWorktreeAtBranch(ctx, repositoryPath, id, "")
}

// The graph's branch badge may have gone stale since the last catalog scan.
func (s *AppService) SelectWorktreeAtBranch(ctx context.Context, repositoryPath, id, branch string) (Workspace, error) {
	defer s.trackPluginProjectRemovals()()
	if len(id) != sha256.Size*2 {
		return Workspace{}, errors.New("工作树标识无效，请刷新后重试")
	}
	board, err := ReadWorktrees(s, ctx, repositoryPath, id)
	if err != nil {
		return Workspace{}, err
	}
	for _, tree := range board.Worktrees {
		if tree.ID != id {
			continue
		}
		p := s.Projects
		p.Mu.Lock()
		defer p.Mu.Unlock()
		if !slices.Contains(p.Paths, repositoryPath) || !matchesWorktree(ctx, repositoryPath, tree) {
			break
		}
		if branch != "" {
			actual, detached := CurrentBranch(ctx, tree.Path)
			if detached || actual != branch {
				return Workspace{}, errors.New("此分支已不再在其他工作区中打开")
			}
		}
		path := tree.Path
		for _, existing := range p.Paths {
			if canonical, err := CanonicalPath(existing); err == nil && canonical == path {
				path = existing
				break
			}
		}
		if err := ctx.Err(); err != nil {
			return Workspace{}, err
		}
		if err := p.SelectPath(workspaceWindowID(ctx), path); err != nil {
			return Workspace{}, err
		}
		return p.selection(ctx, false), nil
	}
	return Workspace{}, errors.New("工作树已变化，请刷新后重试")
}

func matchesWorktree(ctx context.Context, repositoryPath string, tree GitWorktree) bool {
	root, err := worktreeRoot(ctx, repositoryPath)
	if err != nil {
		return false
	}
	common, err := gitCommonDir(ctx, root)
	if err != nil {
		return false
	}
	path, err := worktreeRoot(ctx, tree.Path)
	if err != nil || path != tree.Path {
		return false
	}
	targetCommon, err := gitCommonDir(ctx, path)
	if err != nil || targetCommon != common {
		return false
	}
	gitDir, err := Git(ctx, path, "rev-parse", "--absolute-git-dir")
	if err != nil {
		return false
	}
	gitDir, err = CanonicalPath(gitDir)
	return err == nil && worktreeID(common, gitDir) == tree.ID && tree.Primary == (common == gitDir)
}

func (s *AppService) MoveWorktrees(ctx context.Context, repositoryPath string, ids []string, status WorkspaceStatus) (WorkspaceBoard, error) {
	return s.saveWorktreeStatus(ctx, repositoryPath, ids, status, nil)
}

func (s *AppService) saveWorktreeStatus(ctx context.Context, repositoryPath string, ids []string, status WorkspaceStatus, created *worktreeCandidate) (WorkspaceBoard, error) {
	if !hasColumn(s.WorkspaceColumns(), status) {
		return WorkspaceBoard{}, errors.New("工作树状态无效")
	}
	if len(ids) > maxWorkspaceStatusMove {
		return WorkspaceBoard{}, errors.New("一次最多移动 100 个工作树")
	}
	board, err := s.ListWorktrees(ctx, repositoryPath)
	if err != nil {
		return WorkspaceBoard{}, err
	}
	if len(ids) == 0 {
		return board, nil
	}
	available := make(map[string]struct{}, len(board.Worktrees))
	for _, worktree := range board.Worktrees {
		available[worktree.ID] = struct{}{}
	}
	seen := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		if _, ok := available[id]; !ok {
			return WorkspaceBoard{}, errors.New("工作树已变化，请刷新后重试")
		}
		if _, ok := seen[id]; ok {
			return WorkspaceBoard{}, errors.New("工作树列表包含重复项")
		}
		seen[id] = struct{}{}
	}
	if err := ctx.Err(); err != nil {
		return WorkspaceBoard{}, err
	}
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if !slices.Contains(p.Paths, repositoryPath) || !ValidDirectory(repositoryPath) {
		return WorkspaceBoard{}, errors.New("项目已关闭，请刷新后重试")
	}
	if !hasColumn(p.columns(), status) {
		return WorkspaceBoard{}, errors.New("看板状态已变化，请刷新后重试")
	}
	if p.WorktreeStatuses == nil {
		p.WorktreeStatuses = make(map[string]WorkspaceStatus)
	}
	var rollbackNames func()
	if created != nil && created.generatedName != "" {
		var found bool
		for i := range board.Worktrees {
			tree := &board.Worktrees[i]
			if tree.ID == ids[0] && tree.Path == created.path && tree.Branch == created.branch && !tree.Detached && !tree.Primary {
				reg, err := newGeneratedWorktree(*tree, created.generatedName)
				if err != nil {
					return WorkspaceBoard{}, err
				}
				if p.retiredNames == nil {
					p.retiredNames = map[string]RetiredWorktreeNames{}
				}
				if p.GeneratedWorktrees == nil {
					p.GeneratedWorktrees = map[string]generatedWorktree{}
				}
				priorNames, hadNames := p.retiredNames[created.poolKey]
				priorTree, hadTree := p.GeneratedWorktrees[tree.ID]
				p.retiredNames[created.poolKey] = priorNames.Spend(created.generatedName)
				p.GeneratedWorktrees[tree.ID] = reg
				rollbackNames = func() {
					if hadNames {
						p.retiredNames[created.poolKey] = priorNames
					} else {
						delete(p.retiredNames, created.poolKey)
					}
					if hadTree {
						p.GeneratedWorktrees[tree.ID] = priorTree
					} else {
						delete(p.GeneratedWorktrees, tree.ID)
					}
				}
				tree.GeneratedBranch = true
				tree.Name = reg.Label
				found = true
				break
			}
		}
		if !found {
			return WorkspaceBoard{}, errors.New("工作树已变化，请刷新后重试")
		}
	}
	previous := make(map[string]WorkspaceStatus, len(ids))
	for _, id := range ids {
		previous[id] = p.WorktreeStatuses[id]
		p.WorktreeStatuses[id] = status
	}
	if err := p.SaveSelection(p.Paths, p.Current); err != nil {
		if rollbackNames != nil {
			rollbackNames()
		}
		for id, old := range previous {
			if old == "" {
				delete(p.WorktreeStatuses, id)
			} else {
				p.WorktreeStatuses[id] = old
			}
		}
		return WorkspaceBoard{}, errors.New("无法保存工作树状态，请检查配置目录权限")
	}
	for i := range board.Worktrees {
		if _, ok := seen[board.Worktrees[i].ID]; ok {
			board.Worktrees[i].Status = status
		}
	}
	return board, nil
}

func (s *AppService) RemoveWorktree(ctx context.Context, repositoryPath, id, removalKey string) (WorkspaceBoard, error) {
	defer s.trackPluginProjectRemovals()()
	board, err := s.ListWorktrees(ctx, repositoryPath)
	if err != nil {
		return WorkspaceBoard{}, err
	}
	var target *GitWorktree
	for i := range board.Worktrees {
		if board.Worktrees[i].ID == id {
			target = &board.Worktrees[i]
			break
		}
	}
	if target == nil || target.RemovalKey != removalKey {
		return WorkspaceBoard{}, errors.New("工作树已变化，请刷新后重试")
	}
	root, err := CanonicalPath(repositoryPath)
	if err != nil {
		return WorkspaceBoard{}, errors.New("项目目录已不可用，请重新选择项目")
	}
	if target.Primary || target.Current || target.Path == root {
		return WorkspaceBoard{}, errors.New("不能移除当前项目工作树")
	}
	if target.Locked {
		return WorkspaceBoard{}, errors.New("工作树已锁定，请先解除锁定后重试")
	}
	if target.Dirty {
		return WorkspaceBoard{}, errors.New("工作树有未提交的更改，请先提交或自行备份后重试")
	}
	for _, session := range s.managedTerminals() {
		if insideWorktree(session.Workspace, target.Path) {
			return WorkspaceBoard{}, errors.New("工作树仍有运行中的终端，请先关闭")
		}
	}
	if reason := s.worktreeLife(ctx, *target).Block; reason != "" {
		return WorkspaceBoard{}, errors.New(reason)
	}
	if err := s.Projects.RemoveLinkedWorktree(ctx, repositoryPath, *target); err != nil {
		return WorkspaceBoard{}, err
	}
	return s.ListWorktrees(ctx, repositoryPath)
}

func insideWorktree(path, root string) bool {
	if path == "" {
		return false
	}
	canonical, err := CanonicalPath(path)
	if err != nil {
		canonical = filepath.Clean(path)
	}
	rel, err := filepath.Rel(root, canonical)
	return err == nil && filepath.IsLocal(rel)
}

func (p *ProjectStore) RemoveLinkedWorktree(ctx context.Context, repositoryPath string, target GitWorktree) error {
	// Keep selection, window registration and writes out of the final check
	// and removal. ListWorktrees is a snapshot, not a deletion permit.
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if p.remotePath != "" {
		return ErrRemoteBusy
	}
	if target.Primary || !slices.Contains(p.Paths, repositoryPath) || !matchesWorktree(ctx, repositoryPath, target) || p.hasTurnsAt(target.Path) {
		return errors.New("工作树身份已变化或对话仍在运行，请刷新后重试")
	}
	for _, selected := range p.WindowPaths {
		if insideWorktree(selected, target.Path) {
			return errors.New("不能移除窗口正在使用的工作树")
		}
	}
	if insideWorktree(p.Current, target.Path) {
		return errors.New("不能移除窗口正在使用的工作树")
	}
	paths := make([]string, 0, len(p.Paths))
	for _, path := range p.Paths {
		if insideWorktree(path, target.Path) {
			if path == repositoryPath {
				return errors.New("不能移除窗口正在使用的工作树")
			}
			continue
		}
		paths = append(paths, path)
	}
	// git worktree remove can erase ignored files without --force. They may
	// be the user's only copy of local data, so do not remove them either.
	status, err := Git(ctx, target.Path, "status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignored=matching")
	if err != nil || status != "" {
		return errors.New("工作树有未提交或被忽略的文件，或无法确认状态；未移除")
	}
	if target.Detached {
		ref, err := Git(ctx, target.Path, "for-each-ref", "--contains=HEAD", "--count=1", "--format=%(refname)", "refs/heads", "refs/tags")
		if err != nil || ref == "" {
			return errors.New("无法确认分离提交已由本地分支或标签保留；未移除工作树")
		}
	}
	branch, detached := CurrentBranch(ctx, target.Path)
	gitDir, err := Git(ctx, target.Path, "rev-parse", "--absolute-git-dir")
	if err != nil || target.RemovalKey == "" || branch != target.Branch || detached != target.Detached || p.removalKey(target, gitDir) != target.RemovalKey {
		return errors.New("工作树已变化，请刷新后重试")
	}
	if _, err := gitWithLongTimeout(ctx, repositoryPath, "worktree", "remove", "--", target.Path); err != nil {
		return errors.New("无法安全移除工作树；Git 检测到状态或文件冲突")
	}
	for _, path := range p.Paths {
		if !slices.Contains(paths, path) {
			p.forgetProject(path)
		}
	}
	delete(p.worktreeInstances, target.ID)
	_, wasGenerated := p.GeneratedWorktrees[target.ID]
	delete(p.GeneratedWorktrees, target.ID)
	delete(p.BranchProposals, target.ID)
	_, hadStatus := p.WorktreeStatuses[target.ID]
	if len(paths) == len(p.Paths) && !hadStatus && !wasGenerated {
		return nil
	}
	p.Paths = paths
	delete(p.WorktreeStatuses, target.ID)
	if err := p.SaveSelection(paths, p.Current); err != nil {
		return errors.New("工作树已移除，但未能保存项目列表；请刷新")
	}
	return nil
}
