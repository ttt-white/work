package backend

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

func deletionTargets(req GitGraphAction) []GitHistoryRef {
	if req.Action == "branch-delete" {
		return []GitHistoryRef{{ID: req.Ref, Revision: req.Hash}}
	}
	return req.Branches
}

// Check the whole selection before creating a backup or invoking git branch.
// A single --merged walk also handles large groups sharing the same ancestry.
func prepareBranchDeletion(ctx context.Context, path string, req GitGraphAction, view *GitGraphPreview) error {
	targets := deletionTargets(req)
	wanted := map[string]string{}
	for _, ref := range targets {
		name := historyRefName(ref.ID)
		if len(ref.ID) > 1024 || !validHistoryRef(ref.ID) || !strings.HasPrefix(ref.ID, "refs/heads/") || strings.HasPrefix(name, "-") || name == "HEAD" || !validHistoryObject(ref.Revision) || wanted[ref.ID] != "" || (ref.Name != "" && ref.Name != name) {
			return errors.New("请选择有效且不重复的本地分支")
		}
		if !req.Detached && name == req.Branch {
			return errors.New("不能删除当前分支 " + name)
		}
		wanted[ref.ID] = ref.Revision
	}
	raw, err := gitBounded(ctx, path, 16<<20, "for-each-ref", "--merged="+req.Head, "--format=%(refname)%00%(objectname)%00%(symref)%00%(upstream)", "refs/heads/")
	if err != nil {
		return errors.New("无法检查本地分支合并状态")
	}
	trees, err := Git(ctx, path, "worktree", "list", "--porcelain", "-z")
	if err != nil {
		return errors.New("无法检查工作树占用情况")
	}
	for _, tree := range ParseGitWorktreeList(trees) {
		if wanted["refs/heads/"+tree.Branch] != "" {
			return fmt.Errorf("分支 %s 正由其他工作树使用", tree.Branch)
		}
	}
	for line := range strings.SplitSeq(raw, "\n") {
		f := strings.Split(line, "\x00")
		if len(f) != 4 || wanted[f[0]] == "" {
			continue
		}
		if f[1] != wanted[f[0]] || f[2] != "" {
			return errGraphChanged
		}
		// Mirror branch -d when a configured upstream is present.
		if f[3] != "" {
			if upstream, e := Git(ctx, path, "rev-parse", "--verify", "--end-of-options", f[3]+"^{commit}"); e == nil {
				if _, e = Git(ctx, path, "merge-base", "--is-ancestor", f[1], upstream); e != nil {
					return fmt.Errorf("分支 %s 尚未合入上游 %s", historyRefName(f[0]), historyRefName(f[3]))
				}
			}
		}
		delete(wanted, f[0])
	}
	for _, ref := range targets {
		name := historyRefName(ref.ID)
		if wanted[ref.ID] != "" {
			return fmt.Errorf("分支 %s 尚未合入当前 HEAD 或已发生变化，请刷新后重试", name)
		}
		view.Details = append(view.Details, name+" · "+ref.Revision[:8])
	}
	tip := req.Head
	if len(targets) == 1 {
		tip = targets[0].Revision
		view.Summary = "删除已合入当前 HEAD 的本地分支 " + historyRefName(targets[0].ID)
	} else {
		view.Summary = fmt.Sprintf("删除 %d 个已合入当前 HEAD 的本地分支", len(targets))
	}
	view.Recovery = "work-recovery/" + tip[:8] + "-" + strings.ToLower(view.Token[:8])
	return nil
}

// Git can reject individual branches if another process checks one out after
// preview. Report the actual outcome instead of implying the batch rolled back.
func checkBranchDeletion(ctx context.Context, path string, req GitGraphAction, result GitActionResult, recovery string, failure error) (GitActionResult, error) {
	raw, err := gitBounded(ctx, path, 16<<20, "for-each-ref", "--format=%(refname)", "refs/heads/")
	if err != nil {
		return GitActionResult{}, errors.New("无法核对删除结果，请刷新分支列表" + recovery)
	}
	existing := map[string]bool{}
	for line := range strings.SplitSeq(raw, "\n") {
		existing[line] = true
	}
	var left []string
	targets := deletionTargets(req)
	for _, ref := range targets {
		if existing[ref.ID] {
			left = append(left, historyRefName(ref.ID))
		}
	}
	if len(left) > 0 || failure != nil {
		result.Outcome = "refused"
		result.Message = fmt.Sprintf("已删除 %d/%d 个本地分支，请刷新后核对", len(targets)-len(left), len(targets))
		if len(left) > 0 {
			result.Message += "。未删除 " + strings.Join(left, "、")
		}
	}
	result.Message += recovery
	return result, nil
}
