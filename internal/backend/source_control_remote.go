package backend

import (
	"context"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

type GitRemoteRequest struct {
	Kind         string `json:"kind"`
	Branch       string `json:"branch"`
	Version      string `json:"version"`
	BaseRef      string `json:"baseRef,omitempty"`
	Message      string `json:"message,omitempty"`
	IndexVersion string `json:"indexVersion,omitempty"`
}
type GitRemoteResult struct {
	Workspace       Workspace `json:"workspace"`
	Committed       bool      `json:"committed"`
	Failure         string    `json:"failure,omitempty"`
	Stage           string    `json:"stage,omitempty"`
	RebasedUpstream string    `json:"rebasedUpstream,omitempty"`
}

var ErrRemoteBusy = errors.New("另一个工作区正在执行 Git 操作，请在完成后重试")
var errRemoteChanged = errors.New("分支、上游或远程配置已变化，请刷新源代码管理后重试")

// Mark the write as active across windows without holding the project lock
// during network I/O. Reads, cancellation, and UI refresh remain available.
func (p *ProjectStore) StartRemote(ctx context.Context, path string) error {
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if p.remotePath != "" {
		return ErrRemoteBusy
	}
	if err := p.checkOperation(ctx, path); err != nil {
		return err
	}
	p.remotePath = path
	return nil
}
func (p *ProjectStore) FinishRemote() { p.Mu.Lock(); p.remotePath = ""; p.Mu.Unlock() }

func (s *AppService) RunGitRemote(ctx context.Context, path string, req GitRemoteRequest) (GitRemoteResult, error) {
	p := s.Projects
	var result GitRemoteResult
	if err := p.StartRemote(ctx, path); err != nil {
		return result, err
	}
	defer p.FinishRemote()
	plan, err := readRemotePlan(ctx, path, req.Branch)
	if err != nil || plan.Version != req.Version {
		return result, errRemoteChanged
	}
	p.Mu.Lock()
	p.matchRemoteRebase(path, &plan)
	p.Mu.Unlock()
	if err := plan.checkAction(ctx, path, req); err != nil {
		return result, err
	}
	kind := strings.TrimPrefix(req.Kind, "commit_")
	if plan.pushBlocked != "" && (kind == "push" || kind == "force_push" || kind == "publish" || kind == "sync") {
		return result, errors.New(plan.pushBlocked)
	}
	if kind != req.Kind {
		if version, err := StagedMessageVersion(ctx, path); err != nil || version != req.IndexVersion || strings.TrimSpace(req.Message) == "" {
			return result, errors.New("已暂存的更改或提交信息已变化，请重新检查")
		}
		if err := commitStaged(ctx, path, req.Message, req.IndexVersion); err != nil {
			result.Stage = "commit"
			result.Failure = err.Error()
		} else {
			result.Committed = true
			// The selected action stays fixed across the commit. A changed upstream
			// cannot silently turn Commit & Push into a force push.
			newPlan, err := readRemotePlan(ctx, path, req.Branch)
			if err != nil || !plan.sameDestination(newPlan) || newPlan.UpstreamOID != plan.UpstreamOID || plan.pushTip != newPlan.pushTip || newPlan.Head == plan.Head {
				result.Stage = "commit_done"
				result.Failure = "已提交更改，远程目标已变化，请刷新后再操作"
			} else {
				plan = newPlan
			}
		}
	}
	if result.Failure == "" {
		result.Stage = kind
		switch kind {
		case "rebase_base":
			result.RebasedUpstream, err = plan.rebaseOnto(ctx, path, req.BaseRef)
		case "pull", "fast_forward":
			err = plan.pull(ctx, path, kind == "fast_forward")
		case "sync":
			err = plan.sync(ctx, path, &result)
		case "push", "publish", "force_push":
			result.Stage = "push"
			err = plan.push(ctx, path, kind == "force_push")
		}
		if err != nil {
			result.Failure = err.Error()
		}
	}
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if path != p.activePath(ctx) {
		return GitRemoteResult{}, errRemoteChanged
	}
	result.Workspace = p.snapshot(ctx)
	if kind == "rebase_base" && result.RebasedUpstream != "" {
		p.recordRemoteRebase(ctx, path, plan.Branch, result.RebasedUpstream, result.Workspace.Operation)
	} else if result.Failure == "" {
		delete(p.remoteRebases, path)
	}
	return result, nil
}
func (a remotePlan) sameDestination(b remotePlan) bool {
	return a.Branch == b.Branch && a.configID == b.configID && a.Upstream == b.Upstream && a.pushRemote == b.pushRemote && a.pushBranch == b.pushBranch
}
func (plan remotePlan) checkAction(ctx context.Context, path string, req GitRemoteRequest) error {
	if op, err := ReadGitOperation(ctx, path); err != nil || op != nil {
		return errors.New("请先完成或中止当前 Git 操作")
	}
	if unmerged, err := Git(ctx, path, "ls-files", "--unmerged", "-z"); err != nil || unmerged != "" {
		return errors.New("请先解决冲突")
	}
	dir, err := Git(ctx, path, "rev-parse", "--absolute-git-dir")
	if err != nil {
		return errRemoteChanged
	}
	if _, err = os.Lstat(filepath.Join(dir, "index.lock")); !os.IsNotExist(err) {
		return errors.New("Git 正在工作，请等待操作完成后重试")
	}
	if plan.SuppressPull && (req.Kind == "sync" || req.Kind == "commit_sync" || req.Kind == "fast_forward" || req.Kind == "push" || (req.Kind == "pull" && !plan.RebasedTwins)) {
		return errors.New("远程分支仍是变基前的版本，请先检查分支差异")
	}
	switch req.Kind {
	case "publish":
		if plan.Upstream != "" {
			return errRemoteChanged
		}
	case "push", "force_push":
	case "commit_push", "commit_force_push", "commit_sync", "sync", "pull", "fast_forward":
		if plan.Upstream == "" {
			return errors.New("请先发布分支")
		}
		if req.Kind == "commit_force_push" && !plan.Equivalent {
			return errRemoteChanged
		}
		if (req.Kind == "sync" || req.Kind == "commit_sync") && (plan.Equivalent || plan.PullFirst) {
			return errors.New("上游包含本地提交的其他版本，请先检查分支差异")
		}
	case "rebase_base":
		if err := plan.rebaseCheck(ctx, path, req.BaseRef); err != nil {
			return err
		}
	default:
		return errors.New("不支持的 Git 操作")
	}
	return ctx.Err()
}

var remoteURLPattern = regexp.MustCompile(`(?i)(?:[a-z][a-z0-9+.-]*://|[\w.-]+@[\w.-]+:)[^\s'"<>]+`)
var remoteSensitive = regexp.MustCompile(`(?i)(authorization|access[_-]?token|private[_-]?token|password|credential|cookie|secret|bearer[ \t]|api[_-]?key)[ :=\t]+.*`)

func RemoteFailure(body string) error {
	lines := []string{}
	for line := range strings.SplitSeq(strings.ToValidUTF8(body, "�"), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "From ") || strings.HasPrefix(line, "To ") || strings.HasPrefix(line, "error: failed to push some refs to ") {
			continue
		}
		line = remoteSensitive.ReplaceAllString(remoteURLPattern.ReplaceAllString(line, "[remote]"), "[redacted]")
		lines = append(lines, line)
	}
	if len(lines) == 0 {
		return errors.New("远程 Git 操作失败，请检查配置和连接")
	}
	return errors.New(clippedCommitText(strings.Join(lines, "\n"), 12000))
}
func remoteCommand(ctx context.Context, path string, args ...string) error {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	cmd := workspaceGitCommand(ctx, path, args...)
	cmd.Env = append(cmd.Env, "GIT_EDITOR=true", "GIT_MERGE_AUTOEDIT=no", "LC_ALL=C")
	output := &cappedWriter{limit: 64 << 10}
	cmd.Stdout = output
	cmd.Stderr = output
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return RemoteFailure(output.buffer.String())
	}
	if strings.Contains(output.buffer.String(), "Applying autostash resulted in conflicts") {
		return errors.New("Git 已完成操作，重新应用本地更改时出现冲突，请检查文件")
	}
	return nil
}
func (plan remotePlan) ensureCurrent(ctx context.Context, path string) error {
	if b, d := CurrentBranch(ctx, path); b != plan.Branch || d {
		return errRemoteChanged
	}
	if head, err := Git(ctx, path, "rev-parse", "--verify", "HEAD"); err != nil || head != plan.Head {
		return errRemoteChanged
	}
	if _, cfg, err := gitRemoteConfig(ctx, path, plan.Branch); err != nil || cfg != plan.configID {
		return errRemoteChanged
	}
	return ctx.Err()
}
func (plan remotePlan) push(ctx context.Context, path string, force bool) error {
	if plan.pushBlocked != "" {
		return errors.New(plan.pushBlocked)
	}
	if !plan.safeTarget(plan.pushRemote, plan.pushBranch) {
		return errRemoteChanged
	}
	if err := plan.ensureCurrent(ctx, path); err != nil {
		return err
	}
	if plan.pushTip != localRemoteTip(ctx, path, plan.pushRemote, plan.pushBranch) {
		return errRemoteChanged
	}
	if err := validateWorktreeBranch(ctx, path, plan.pushBranch); err != nil {
		return errRemoteChanged
	}
	dest := "refs/heads/" + plan.pushBranch
	args := []string{"push", "--no-follow-tags", "--set-upstream"}
	if force || plan.firstPublish {
		// Pin the exact tip that the user saw. A missing tracking ref is a
		// lease for an absent branch, never permission to overwrite an unknown tip.
		args = append(args, "--force-with-lease="+dest+":"+plan.pushTip)
	}
	args = append(args, "--", plan.pushRemote, "refs/heads/"+plan.Branch+":"+dest)
	return remoteCommand(ctx, path, args...)
}
func (plan remotePlan) pull(ctx context.Context, path string, fast bool) error {
	if !plan.safeTarget(plan.remote, plan.remoteBranch) {
		return errRemoteChanged
	}
	if err := plan.ensureCurrent(ctx, path); err != nil {
		return err
	}
	args := []string{"pull", "--no-edit"}
	if fast {
		args = append(args, "--ff-only")
	} else if plan.PullFirst {
		args = append(args, "--no-rebase")
	}
	args = append(args, "--", plan.remote, "refs/heads/"+plan.remoteBranch)
	err := remoteCommand(ctx, path, args...)
	if err != nil && !fast && strings.Contains(err.Error(), "Need to specify how to reconcile divergent branches") {
		if check := plan.ensureCurrent(ctx, path); check != nil {
			return check
		}
		return remoteCommand(ctx, path, "pull", "--no-rebase", "--no-edit", "--", plan.remote, "refs/heads/"+plan.remoteBranch)
	}
	return err
}
func (plan remotePlan) sync(ctx context.Context, path string, result *GitRemoteResult) error {
	if !plan.safeTarget(plan.remote, plan.remoteBranch) {
		return errRemoteChanged
	}
	result.Stage = "fetch"
	if err := remoteCommand(ctx, path, "fetch", "--", plan.remote); err != nil {
		return err
	}
	fresh, err := readRemotePlan(ctx, path, plan.Branch)
	if err != nil || !plan.sameDestination(fresh) || plan.Head != fresh.Head {
		return errRemoteChanged
	}
	if fresh.Equivalent || fresh.PullFirst {
		return errors.New("远程分支包含本地提交的其他版本，请先检查差异")
	}
	if fresh.Behind > 0 {
		result.Stage = "pull"
		if err := fresh.pull(ctx, path, false); err != nil {
			return err
		}
		fresh, err = readRemotePlan(ctx, path, plan.Branch)
		if err != nil || !plan.sameDestination(fresh) || fresh.Behind != 0 {
			return errRemoteChanged
		}
	}
	if fresh.Ahead == 0 {
		return nil
	}
	result.Stage = "push"
	return fresh.push(ctx, path, false)
}
func (plan remotePlan) rebaseCheck(ctx context.Context, path, base string) error {
	remote, branch := remoteBranchParts(base, plan.remotes)
	if !plan.safeTarget(remote, branch) {
		return errors.New("请选择远程基础分支")
	}
	if _, err := ScopeBase(ctx, path, base); err != nil {
		return err
	}
	if !plan.AutoStash {
		if status, err := Git(ctx, path, "status", "--porcelain=v1", "--untracked-files=no", "-z"); err != nil || status != "" {
			return errors.New("请先提交或暂存到贮藏区，然后再变基")
		}
	}
	return plan.ensureCurrent(ctx, path)
}
func (plan remotePlan) rebaseOnto(ctx context.Context, path, base string) (string, error) {
	remote, branch := remoteBranchParts(base, plan.remotes)
	// A private ref isolates the fetched commit from concurrent FETCH_HEAD changes.
	ref := "refs/work/rebase/" + rand.Text()
	defer func() { _, _ = Git(context.Background(), path, "update-ref", "-d", ref) }()
	if err := remoteCommand(ctx, path, "fetch", "--no-tags", "--", remote, "refs/heads/"+branch+":"+ref); err != nil {
		return "", err
	}
	if err := plan.rebaseCheck(ctx, path, base); err != nil {
		return "", err
	}
	target, err := Git(ctx, path, "rev-parse", "--verify", ref+"^{commit}")
	if err != nil {
		return "", errRemoteChanged
	}
	integrated := ""
	if plan.UpstreamOID != "" {
		if _, err := Git(ctx, path, "merge-base", "--is-ancestor", plan.UpstreamOID, plan.Head); err == nil {
			integrated = plan.UpstreamOID
		}
	}
	if _, err = Git(ctx, path, "merge-base", "--is-ancestor", plan.Head, target); err == nil {
		return "", remoteCommand(ctx, path, "merge", "--ff-only", target)
	}
	err = remoteCommand(ctx, path, "rebase", target)
	if err != nil {
		if op, _ := ReadGitOperation(ctx, path); op == nil || op.Kind != "rebase" || op.Branch != plan.Branch {
			return "", err
		}
	}
	return integrated, err
}
