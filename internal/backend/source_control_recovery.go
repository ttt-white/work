package backend

import (
	"context"
	"errors"
	"os"
	"path/filepath"
)

// Recovery dialogs can outlive a refresh, or another process can replace the
// index while one is open. Match both the staged content and the paused run.
type GitRecoveryTarget struct {
	Branch       string `json:"branch"`
	Detached     bool   `json:"detached"`
	IndexVersion string `json:"indexVersion"`
	Operation    string `json:"operation"`
	Identity     string `json:"identity"`
	Action       string `json:"action"`
}

func (s *AppService) CheckGitRecovery(ctx context.Context, path string, target GitRecoveryTarget) error {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if err := p.checkOperation(ctx, path); err != nil {
		return err
	}
	changed := errors.New("Git 状态已变化，请刷新源代码管理后重试")
	branch, detached := CurrentBranch(ctx, path)
	if branch == "" || branch != target.Branch || detached != target.Detached || target.IndexVersion == "" {
		return changed
	}
	dir, err := Git(ctx, path, "rev-parse", "--absolute-git-dir")
	if err != nil || dir == "" {
		return changed
	}
	if _, err := os.Lstat(filepath.Join(dir, "index.lock")); !errors.Is(err, os.ErrNotExist) {
		return errors.New("Git 正在工作，请等待操作完成后重试")
	}
	op, err := ReadGitOperation(ctx, path)
	if err != nil {
		return err
	}
	if op != nil {
		if op.Identity == "" || op.Identity != target.Identity || op.Kind != target.Operation {
			return changed
		}
	} else if target.Identity != "" || target.Operation != "" {
		return changed
	}
	unmerged, err := Git(ctx, path, "ls-files", "--unmerged", "-z")
	if err != nil {
		return changed
	}
	switch target.Action {
	case "resolveConflicts":
		if unmerged == "" {
			return changed
		}
	case "fixCommitFailure":
		if op != nil || unmerged != "" {
			return changed
		}
		if staged, err := Git(ctx, path, "diff", "--cached", "--name-only", "--no-ext-diff", "-z"); err != nil || staged == "" {
			return changed
		}
	default:
		return changed
	}
	if version, err := StagedMessageVersion(ctx, path); err != nil || version != target.IndexVersion {
		return changed
	}
	return ctx.Err()
}
