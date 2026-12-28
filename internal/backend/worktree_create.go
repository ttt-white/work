package backend

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

func (s *AppService) CreateWorktree(ctx context.Context, repositoryPath, branch, baseBranch string, status WorkspaceStatus) (GitWorktree, error) {
	req := WorktreeCreation{Name: branch, BranchNameOverride: branch, BaseRef: baseBranch, Status: status}
	return s.createWorktree(ctx, repositoryPath, req, strings.TrimSpace(branch) != "")
}

func (s *AppService) CreateWorkspaceWorktree(ctx context.Context, repositoryPath string, request WorktreeCreation) (GitWorktree, error) {
	return s.createWorktree(ctx, repositoryPath, request, false)
}

func (s *AppService) createWorktree(ctx context.Context, repositoryPath string, request WorktreeCreation, exact bool) (GitWorktree, error) {
	return s.createAtWorktreeBase(ctx, repositoryPath, request, exact, nil)
}
func (s *AppService) createAtWorktreeBase(ctx context.Context, repositoryPath string, request WorktreeCreation, exact bool, plan *graphPlan) (GitWorktree, error) {
	p := s.Projects
	p.createMu.Lock()
	defer p.createMu.Unlock()
	status, baseBranch := request.Status, request.BaseRef
	p.Mu.Lock()
	if p.remotePath != "" {
		p.Mu.Unlock()
		return GitWorktree{}, ErrRemoteBusy
	}
	if status == "" {
		status = p.initialStatus()
	}
	validStatus := hasColumn(p.columns(), status)
	registered := slices.Contains(p.Paths, repositoryPath) && ValidDirectory(repositoryPath)
	p.Mu.Unlock()
	if !validStatus {
		return GitWorktree{}, errors.New("工作树状态无效")
	}
	if strings.TrimSpace(baseBranch) == "" {
		return GitWorktree{}, errors.New("请选择基础分支")
	}
	if !registered {
		return GitWorktree{}, errors.New("请先打开此项目，再创建工作树")
	}
	root, err := worktreeRoot(ctx, repositoryPath)
	if err != nil {
		return GitWorktree{}, err
	}
	if request.ParentID != "" {
		board, err := s.ListWorktrees(ctx, repositoryPath)
		if err != nil {
			return GitWorktree{}, err
		}
		if !slices.ContainsFunc(board.Worktrees, func(tree GitWorktree) bool { return tree.ID == request.ParentID }) {
			return GitWorktree{}, errors.New("父工作树已变化，请刷新后重试")
		}
	}
	if exact {
		if err := validateWorktreeBranch(ctx, root, request.BranchNameOverride); err != nil {
			return GitWorktree{}, err
		}
	}
	// Older clients pass a short local branch name. A qualified selector
	// also disambiguates e.g. a local origin/main from its remote namesake.
	baseRef := baseBranch
	baseOID := baseBranch
	if plan == nil {
		if !strings.HasPrefix(baseRef, "refs/") {
			baseRef = "refs/heads/" + baseRef
		}
		if _, err := ScopeBase(ctx, root, baseRef); err != nil {
			return GitWorktree{}, err
		}
		if sym, err := Git(ctx, root, "symbolic-ref", "--quiet", baseRef); err == nil && sym != "" {
			return GitWorktree{}, errors.New("基础分支名无效")
		}
		baseOID, err = Git(ctx, root, "rev-parse", "--verify", baseRef+"^{commit}")
		if err != nil {
			return GitWorktree{}, errors.New("无法读取基础分支")
		}
	} else if !exact || plan.request.Hash != baseOID || commitObject(ctx, root, baseOID) != nil {
		return GitWorktree{}, errGraphChanged
	}
	container, createdContainer, err := ensureWorktreeContainer(root)
	if err != nil {
		return GitWorktree{}, err
	}
	candidate := worktreeCandidate{branch: request.BranchNameOverride}
	if exact {
		candidate.path = worktreeDestination(container, candidate.branch)
	} else {
		candidate, err = p.worktreeCandidate(ctx, root, container, request)
		if err != nil {
			cleanupWorktreeContainer(container, createdContainer)
			return GitWorktree{}, err
		}
	}
	destination, branch := candidate.path, candidate.branch
	if _, err := os.Lstat(destination); !os.IsNotExist(err) {
		cleanupWorktreeContainer(container, createdContainer)
		return GitWorktree{}, errors.New("工作树目标目录不可用")
	}
	args := []string{"worktree", "add", "-b", branch, "--", destination, baseOID}
	if candidate.checkoutExisting {
		args = []string{"worktree", "add", "--", destination, branch}
	} else if request.ReuseBranch && strings.HasPrefix(baseRef, "refs/remotes/") {
		args = []string{"worktree", "add", "--track", "-b", branch, "--", destination, baseRef}
	}
	if plan != nil {
		p.Mu.Lock()
		if err = p.checkGraphPlan(ctx, *plan); err == nil {
			_, err = gitWithLongTimeout(ctx, root, args...)
		}
		p.Mu.Unlock()
		if errors.Is(err, errGraphChanged) {
			cleanupWorktreeContainer(container, createdContainer)
			return GitWorktree{}, err
		}
	} else {
		_, err = gitWithLongTimeout(ctx, root, args...)
	}
	if err != nil {
		cleanupWorktreeContainer(container, createdContainer)
		if candidate.checkoutExisting {
			return GitWorktree{}, errors.New("无法复用所选分支，请确认它仍存在且未在其他工作树中检出")
		}
		return GitWorktree{}, errors.New("无法创建本地工作树；请检查分支、基础分支和目录冲突")
	}
	board, err := s.ListWorktrees(ctx, repositoryPath)
	if err != nil {
		return GitWorktree{}, fmt.Errorf("工作树已创建，但读取工作树列表失败：%w", err)
	}
	var created *GitWorktree
	canonicalDestination, _ := CanonicalPath(destination)
	for i := range board.Worktrees {
		if board.Worktrees[i].Path == canonicalDestination {
			created = &board.Worktrees[i]
			break
		}
	}
	if created == nil || created.Branch != branch || created.Detached || created.Primary {
		return GitWorktree{}, errors.New("工作树已创建，但无法确认其 Git 身份")
	}
	// Persist even the current default: changing the default later must not
	// change an explicit create-in-lane choice.
	moved, moveErr := s.saveWorktreeStatus(ctx, repositoryPath, []string{created.ID}, status, &candidate)
	if moveErr != nil {
		if removeErr := p.RemoveLinkedWorktree(context.Background(), repositoryPath, *created); removeErr != nil {
			return GitWorktree{}, fmt.Errorf("工作树已创建于 %s，但状态保存失败且无法安全回滚：%w", destination, moveErr)
		}
		if !candidate.checkoutExisting {
			if head, checkErr := Git(context.Background(), root, "rev-parse", "--verify", "refs/heads/"+branch); checkErr != nil || head != baseOID {
				return GitWorktree{}, fmt.Errorf("工作树已移除，分支 %s 已变化，保留分支：%w", branch, moveErr)
			}
			if _, branchErr := Git(context.Background(), root, "branch", "-d", "--", branch); branchErr != nil {
				return GitWorktree{}, fmt.Errorf("工作树已移除，但创建的分支 %s 无法安全清理：%w", branch, branchErr)
			}
		}
		cleanupWorktreeContainer(container, createdContainer)
		return GitWorktree{}, moveErr
	}
	for i := range moved.Worktrees {
		if moved.Worktrees[i].ID == created.ID {
			created = &moved.Worktrees[i]
			break
		}
	}
	return *created, nil
}

func gitWithLongTimeout(ctx context.Context, dir string, args ...string) (string, error) {
	commandContext, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	cmd := workspaceGitCommand(commandContext, dir, args...)
	out, err := cmd.Output()
	return strings.TrimRight(string(out), "\r\n"), err
}

func ensureWorktreeContainer(root string) (string, bool, error) {
	parent := filepath.Dir(root)
	container := filepath.Join(parent, filepath.Base(root)+"-worktrees")
	created := false
	info, err := os.Lstat(container)
	if os.IsNotExist(err) {
		if err := os.Mkdir(container, 0700); err != nil {
			return "", false, errors.New("无法创建工作树目录")
		}
		created = true
		info, err = os.Lstat(container)
	}
	if err != nil || info == nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		cleanupWorktreeContainer(container, created)
		return "", false, errors.New("工作树目标必须是项目旁的普通目录")
	}
	resolvedParent, err := CanonicalPath(parent)
	if err != nil {
		cleanupWorktreeContainer(container, created)
		return "", false, errors.New("项目父目录不可用")
	}
	resolvedContainer, err := CanonicalPath(container)
	if err != nil || filepath.Dir(resolvedContainer) != resolvedParent {
		cleanupWorktreeContainer(container, created)
		return "", false, errors.New("工作树目标目录越出项目父目录")
	}
	return resolvedContainer, created, nil
}

func worktreeDestination(container, branch string) string {
	slug := strings.NewReplacer("/", "-", "\\", "-", ":", "-").Replace(branch)
	slug = strings.Trim(slug, ".-")
	if slug == "" {
		slug = "worktree"
	}
	digest := sha256.Sum256([]byte(branch))
	return filepath.Join(container, slug+"-"+hex.EncodeToString(digest[:6]))
}

func cleanupWorktreeContainer(container string, created bool) {
	if created && container != "" {
		_ = os.Remove(container)
	}
}
