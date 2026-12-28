package backend

import (
	"context"
	"errors"
	"os/exec"
	"strings"
	"time"
)

type GitCommitComparison struct {
	Left      string       `json:"left"`
	Right     string       `json:"right"`
	Base      string       `json:"base"`
	MergeBase string       `json:"mergeBase"`
	Entries   []FileChange `json:"entries"`
	Added     int          `json:"added"`
	Removed   int          `json:"removed"`
}

// Accept only unambiguous selectors. Never let user input become an option,
// a pathspec or an arbitrary revision expression.
func graphRevision(ctx context.Context, path, selector string) (string, error) {
	if validHistoryObject(selector) {
		return strings.ToLower(selector), commitObject(ctx, path, selector)
	}
	if selector != "HEAD" && !validHistoryRef(selector) {
		return "", errors.New("请选择 HEAD、完整提交哈希或分支和标签引用")
	}
	id, err := Git(ctx, path, "rev-parse", "--verify", "--end-of-options", selector+"^{commit}")
	if err != nil || !validHistoryObject(id) {
		return "", errors.New("找不到提交，请重新选择版本")
	}
	return id, nil
}

func (s *AppService) CompareGitCommits(ctx context.Context, path, left, right string, common bool) (GitCommitComparison, error) {
	out := GitCommitComparison{Entries: []FileChange{}}
	if err := s.checkGitWorkspace(ctx, path); err != nil {
		return out, err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var err error
	if out.Left, err = graphRevision(ctx, path, left); err != nil {
		return out, err
	}
	if left == right {
		out.Right = out.Left
	} else if out.Right, err = graphRevision(ctx, path, right); err != nil {
		return out, err
	}
	out.Base = out.Left
	// Without a common ancestor the direct diff remains useful (orphan and shallow branches).
	out.MergeBase, err = Git(ctx, path, "merge-base", out.Left, out.Right)
	if err != nil {
		var exit *exec.ExitError
		if ctx.Err() != nil || !errors.As(err, &exit) || exit.ExitCode() != 1 {
			return out, errors.New("无法读取共同祖先")
		}
		out.MergeBase = ""
	}
	if common && out.MergeBase != "" {
		out.Base = out.MergeBase
	}
	if out.Base == out.Right {
		return out, nil
	}
	out.Entries, err = scopeFileList(ctx, path, false, out.Base, out.Right)
	if err != nil {
		return out, err
	}
	for _, f := range out.Entries {
		out.Added += f.Added
		out.Removed += f.Removed
	}
	return out, nil
}
