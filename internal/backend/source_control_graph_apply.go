package backend

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

func (p *ProjectStore) checkGraphPlan(ctx context.Context, plan graphPlan) error {
	if time.Since(plan.created) > 5*time.Minute {
		return errGraphChanged
	}
	fresh := graphPlan{path: plan.path, request: plan.request, preview: GitGraphPreview{Token: plan.preview.Token, Details: []string{}}}
	if err := p.prepareGraphPlan(ctx, &fresh); err != nil {
		return err
	}
	if fresh.identity != plan.identity || fresh.preview.Summary != plan.preview.Summary || fresh.preview.Recovery != plan.preview.Recovery || !slices.Equal(fresh.preview.Details, plan.preview.Details) {
		return errGraphChanged
	}
	return nil
}

// A preview is single-use and tied to the caller's window. No write accepts
// a new action or new arguments from the client after confirmation.
func (s *AppService) ApplyGitGraphAction(ctx context.Context, path, token string) (GitActionResult, error) {
	p := s.Projects
	p.Mu.Lock()
	id := workspaceWindowID(ctx)
	plan, ok := p.graphPlans[id]
	if !ok || token == "" || plan.preview.Token != token || path != plan.path {
		p.Mu.Unlock()
		return GitActionResult{}, errGraphChanged
	}
	delete(p.graphPlans, id)
	req := plan.request
	if req.Action == "worktree" {
		p.Mu.Unlock()
		request := WorktreeCreation{Name: req.Name, BranchNameOverride: req.Name, BaseRef: req.Hash}
		tree, err := s.createAtWorktreeBase(ctx, req.Repository, request, true, &plan)
		if err != nil {
			return GitActionResult{}, err
		}
		if tip, err := Git(ctx, tree.Path, "rev-parse", "--verify", "HEAD"); err != nil || tip != req.Hash {
			return GitActionResult{}, errors.New("工作树已创建，请检查目标提交")
		}
		p.Mu.Lock()
		defer p.Mu.Unlock()
		return GitActionResult{Workspace: p.snapshot(ctx), Outcome: "landed", Message: "已创建工作树 " + tree.Path}, nil
	}
	if err := p.checkGraphPlan(ctx, plan); err != nil {
		p.Mu.Unlock()
		return GitActionResult{}, err
	}
	if isRemoteDeletion(req.Action) {
		// Keep workspace writes excluded without blocking unrelated UI reads on network I/O.
		p.remotePath = path
		p.Mu.Unlock()
		defer p.FinishRemote()
		return p.deleteRemoteBranches(ctx, plan)
	}
	defer p.Mu.Unlock()
	if plan.preview.Recovery != "" {
		tip := req.Head
		if req.Action == "branch-delete" || req.Action == "branches-delete" && len(req.Branches) == 1 {
			tip = deletionTargets(req)[0].Revision
		}
		if _, err := Git(ctx, path, "branch", "--no-track", "--", plan.preview.Recovery, tip); err != nil {
			return GitActionResult{}, errors.New("无法创建恢复分支，未执行操作")
		}
	}
	args := []string{}
	switch req.Action {
	case "tag":
		args = []string{"-c", "tag.gpgSign=false", "tag", "--no-sign"}
		if strings.TrimSpace(req.Message) != "" {
			args = append(args, "-a", "-m", req.Message)
		}
		args = append(args, "--", req.Name, req.Hash)
	case "recover-branch":
		args = []string{"branch", "--no-track", "--", req.Name, req.Hash}
	case "branch-rename":
		args = []string{"branch", "-m", "--", historyRefName(req.Ref), req.Name}
	case "branch-delete", "branches-delete":
		args = []string{"branch", "-d", "--"}
		for _, ref := range deletionTargets(req) {
			args = append(args, historyRefName(ref.ID))
		}
	case "merge":
		args = []string{"merge", "--no-edit", "--no-autostash", "--no-overwrite-ignore", req.Hash}
	case "rebase":
		args = []string{"rebase", "--no-autostash", "--no-update-refs", req.Hash}
	case "pick-many":
		args = []string{"cherry-pick", "--no-edit"}
		for _, step := range req.Steps {
			args = append(args, step.Hash)
		}
	case "stash-push":
		args = []string{"stash", "push"}
		if req.Message != "" {
			args = append(args, "-m", req.Message)
		}
	case "stash-apply":
		args = []string{"stash", "apply", req.Hash}
	case "stash-drop":
		args = []string{"stash", "drop", req.Ref}
	case "bisect-start":
		args = []string{"bisect", "start", "--no-checkout", req.Head, req.Hash}
	case "bisect-good", "bisect-bad", "bisect-skip":
		args = []string{"bisect", strings.TrimPrefix(req.Action, "bisect-"), req.Hash}
	case "bisect-reset":
		args = []string{"bisect", "reset"}
	case "rebase-edit":
	default:
		return GitActionResult{}, errors.New("不支持的图谱操作")
	}
	var output string
	var failure error
	if req.Action == "rebase-edit" {
		output, failure = applyGraphRebase(ctx, path, req)
	} else {
		output, failure = gitOperationCommand(ctx, path, args...)
	}
	if ctx.Err() != nil {
		return GitActionResult{}, ctx.Err()
	}
	result := GitActionResult{Workspace: p.snapshot(ctx), Outcome: "landed", Message: "已完成 · " + plan.preview.Summary}
	recovery := ""
	if plan.preview.Recovery != "" {
		recovery = "。恢复分支 " + plan.preview.Recovery
	}
	op, err := ReadGitOperation(ctx, path)
	if err != nil {
		return GitActionResult{}, err
	}
	unresolved, err := Git(ctx, path, "ls-files", "--unmerged", "-z")
	if err != nil {
		return GitActionResult{}, err
	}
	if op != nil || unresolved != "" {
		result.Outcome = "conflicted"
		result.Message = "操作已暂停，请在源代码管理中处理冲突，然后继续或中止" + recovery
		if req.Action == "stash-apply" {
			result.Message = "应用储藏时有冲突，原储藏已保留。请在源代码管理中解决冲突并暂存"
		}
		return result, nil
	}
	if req.Action == "branch-delete" || req.Action == "branches-delete" {
		return checkBranchDeletion(ctx, path, req, result, recovery, failure)
	}
	if failure != nil {
		result.Outcome = "refused"
		result.Message = "未能完成操作，请检查仓库状态" + recovery
		// Expose a short Git diagnostic without dumping an entire patch or log.
		if line, _, _ := strings.Cut(strings.TrimSpace(output), "\n"); line != "" && len(line) <= 256 {
			result.Message += " · " + line
		}
		return result, nil
	}
	after, err := Git(ctx, path, "rev-parse", "--verify", "HEAD")
	if err != nil || !validHistoryObject(after) {
		return GitActionResult{}, errors.New("操作已执行，但无法核对 HEAD" + recovery)
	}
	verified := true
	switch req.Action {
	case "tag":
		tip, _ := graphRevision(ctx, path, "refs/tags/"+req.Name)
		verified = tip == req.Hash
	case "branch-rename", "recover-branch":
		tip, _ := graphRevision(ctx, path, "refs/heads/"+req.Name)
		verified = tip == req.Hash
	case "merge", "rebase", "rebase-edit":
		_, err := Git(ctx, path, "merge-base", "--is-ancestor", req.Hash, after)
		verified = err == nil && result.Workspace.Branch == req.Branch
	case "pick-many":
		verified = after != req.Head && result.Workspace.Branch == req.Branch
	case "stash-push":
		verified = cleanOperationIndex(ctx, path)
	case "bisect-start", "bisect-good", "bisect-bad", "bisect-skip", "bisect-reset":
		state, err := graphBisectStatus(ctx, path)
		verified = err == nil && state.Active == (req.Action != "bisect-reset") && after == req.Head
		if state.FirstBad != "" {
			result.Message = "首个异常提交 " + state.FirstBad[:8]
		} else if state.Current != "" {
			result.Message = "请检查候选提交 " + state.Current[:8]
		}
	}
	if !verified {
		result.Outcome = "refused"
		result.Message = "操作已执行，但结果与预览不符，请核对仓库状态"
	}
	result.Message += recovery
	return result, nil
}

// Prepare reworded objects with the same tree, author and parent. Messages
// travel over stdin only. The sequence editor receives only validated actions
// and full object IDs, never a command string supplied by the client.
func graphReword(ctx context.Context, path string, step GitGraphStep) (string, error) {
	raw, err := Git(ctx, path, "show", "-s", "--no-show-signature", "--format=%T%x00%P%x00%an%x00%ae%x00%aI", step.Hash, "--")
	f := strings.Split(raw, "\x00")
	if err != nil || len(f) != 5 || !validHistoryObject(f[0]) || !validHistoryObject(f[1]) {
		return "", errors.New("无法读取原提交")
	}
	cmd := workspaceGitCommand(ctx, path, "commit-tree", f[0], "-p", f[1], "-F", "-")
	cmd.Env = append(cmd.Env, "GIT_AUTHOR_NAME="+f[2], "GIT_AUTHOR_EMAIL="+f[3], "GIT_AUTHOR_DATE="+f[4])
	cmd.Stdin = strings.NewReader(step.Message + "\n")
	out, err := cmd.Output()
	id := strings.TrimSpace(string(out))
	if err != nil || !validHistoryObject(id) {
		return "", errors.New("无法生成新的提交信息")
	}
	return id, nil
}
func applyGraphRebase(ctx context.Context, path string, req GitGraphAction) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	dir, err := os.MkdirTemp("", "work-git-plan-*")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	todo := filepath.Join(dir, "todo")
	var content strings.Builder
	for _, step := range req.Steps {
		action, hash := step.Action, step.Hash
		if action == "reword" {
			action = "pick"
			hash, err = graphReword(ctx, path, step)
			if err != nil {
				return "", err
			}
		}
		if action != "squash" && action != "pick" || !validHistoryObject(hash) {
			return "", errors.New("变基步骤无效")
		}
		fmt.Fprintln(&content, action, hash)
	}
	if err := os.WriteFile(todo, []byte(content.String()), 0600); err != nil {
		return "", err
	}
	cmd := workspaceGitCommand(ctx, path, "-c", "rebase.missingCommitsCheck=ignore", "rebase", "--interactive", "--force-rebase", "--no-rebase-merges", "--no-autostash", "--no-autosquash", "--no-update-refs", "--empty=keep", req.Hash)
	cmd.Env = append(cmd.Env, "GIT_EDITOR=true", "LC_ALL=C", "WORK_GRAPH_TODO="+filepath.ToSlash(todo), `GIT_SEQUENCE_EDITOR=sh -c 'cat "$WORK_GRAPH_TODO" > "$1"' work-graph`)
	out := &cappedWriter{limit: 64 << 10}
	cmd.Stdout = out
	cmd.Stderr = out
	err = cmd.Run()
	return out.buffer.String(), err
}
