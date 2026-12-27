package backend

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// A confirmation belongs to one paused operation, even when the same commit
// is picked again or the worktree is linked to a different checkout.
type GitOperation struct {
	Kind        string `json:"kind"`
	Identity    string `json:"identity"`
	Branch      string `json:"branch"`
	CanContinue bool   `json:"canContinue"`
}

type GitCommitAction struct {
	Action   string `json:"action"`
	Hash     string `json:"hash"`
	Name     string `json:"name"`
	Head     string `json:"head"`
	Branch   string `json:"branch"`
	Detached bool   `json:"detached"`
}
type GitActionResult struct {
	Workspace Workspace `json:"workspace"`
	Outcome   string    `json:"outcome"`
	Message   string    `json:"message"`
}

func gitMarker(dir, name string) string {
	path := filepath.Join(dir, name)
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return ""
	}
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, 4096))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(raw))
}

func ReadGitOperation(ctx context.Context, path string) (*GitOperation, error) {
	dir, err := Git(ctx, path, "rev-parse", "--absolute-git-dir")
	if err != nil || dir == "" {
		return nil, errors.New("无法确认 Git 操作状态")
	}
	for _, pair := range [][2]string{{"MERGE_HEAD", "merge"}, {"rebase-merge", "rebase"}, {"rebase-apply", "rebase"}, {"CHERRY_PICK_HEAD", "cherry-pick"}, {"REVERT_HEAD", "revert"}, {"sequencer", "sequencer"}} {
		marker, kind := pair[0], pair[1]
		info, err := os.Lstat(filepath.Join(dir, marker))
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil || info.Mode()&os.ModeSymlink != 0 {
			return nil, errors.New("无法确认正在进行的 Git 操作")
		}
		op := &GitOperation{Kind: kind, CanContinue: true}
		head, _ := Git(ctx, path, "rev-parse", "--verify", "HEAD")
		step := ""
		if kind == "rebase" {
			if _, err := os.Lstat(filepath.Join(dir, marker, "applying")); err == nil {
				return &GitOperation{Kind: "git am"}, nil
			}
			step = gitMarker(dir, marker+"/msgnum") + ":" + gitMarker(dir, marker+"/next") + ":" + gitMarker(dir, "REBASE_HEAD")
			marker += "/head-name"
			op.Branch = strings.TrimPrefix(gitMarker(dir, marker), "refs/heads/")
		} else if kind == "sequencer" {
			step = gitMarker(dir, "sequencer/todo")
			command, _, _ := strings.Cut(step, " ")
			switch command {
			case "pick", "p":
				op.Kind = "cherry-pick"
			case "revert":
				op.Kind = "revert"
			default:
				return &GitOperation{Kind: kind}, nil
			}
			op.CanContinue = gitMarker(dir, "sequencer/abort-safety") != head
			marker = "sequencer/head"
		}
		signature, err := os.Lstat(filepath.Join(dir, marker))
		if err == nil && signature.Mode().IsRegular() {
			id := pathFileID(signature, dir, marker)
			if id == "" && signature.ModTime().Nanosecond() == 0 {
				return op, nil
			}
			key := fmt.Sprintf("%s\x00%s\x00%s\x00%s\x00%d\x00%s\x00%s", dir, marker, id, head, signature.ModTime().UnixNano(), gitMarker(dir, marker), step)
			op.Identity = fmt.Sprintf("%x", sha256.Sum256([]byte(key)))
		}
		return op, nil
	}
	return nil, nil
}

func gitOperationCommand(ctx context.Context, path string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	cmd := workspaceGitCommand(ctx, path, args...)
	cmd.Env = append(cmd.Env, "GIT_EDITOR=true", "LC_ALL=C")
	out := &cappedWriter{limit: 64 << 10}
	cmd.Stdout = out
	cmd.Stderr = out
	err := cmd.Run()
	return out.buffer.String(), err
}

func (p *ProjectStore) checkOperation(ctx context.Context, path string) error {
	if p.remotePath != "" {
		return ErrRemoteBusy
	}
	if path == "" || p.activePath(ctx) != path || p.hasTurnsAt(path) {
		return errors.New("项目已变更或对话仍在运行，请刷新后重试")
	}
	if _, err := os.Lstat(filepath.Join(path, ".git")); err != nil {
		return errors.New("请在 Git 工作树根目录执行操作")
	}
	if prefix, err := Git(ctx, path, "rev-parse", "--show-prefix"); err != nil || prefix != "" {
		return errors.New("请在 Git 工作树根目录执行操作")
	}
	return ctx.Err()
}

func (s *AppService) ApplyCommitAction(ctx context.Context, path string, req GitCommitAction) (GitActionResult, error) {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	var result GitActionResult
	if err := p.checkOperation(ctx, path); err != nil {
		return result, err
	}
	if err := commitObject(ctx, path, req.Hash); err != nil {
		return result, err
	}
	branch, detached := CurrentBranch(ctx, path)
	before, _ := Git(ctx, path, "rev-parse", "--verify", "HEAD")
	if req.Head != before || branch != req.Branch || detached != req.Detached || branch == "" {
		return result, errors.New("当前分支或提交已变化，请刷新后重试")
	}
	if req.Action == "create-branch" {
		name := req.Name
		if name == "" || name == "@" || name == "HEAD" || strings.HasPrefix(name, "-") || !validHistoryRef("refs/heads/"+name) {
			return result, errors.New("此分支名称无效。请选择其他名称")
		}
		if _, err := Git(ctx, path, "check-ref-format", "--branch", name); err != nil {
			return result, errors.New("此分支名称无效。请选择其他名称")
		}
		if _, err := Git(ctx, path, "branch", "--no-track", "--", name, req.Hash+"^{commit}"); err != nil {
			return result, errors.New("无法创建分支，请检查分支名是否已存在")
		}
		return GitActionResult{Workspace: p.snapshot(ctx), Outcome: "landed", Message: fmt.Sprintf("已在 %s 创建 %s", req.Hash[:7], name)}, nil
	}
	if op, err := ReadGitOperation(ctx, path); err != nil {
		return result, err
	} else if op != nil {
		return result, fmt.Errorf("请先完成或中止正在进行的 %s，然后重试", op.Kind)
	}
	switch req.Action {
	case "checkout", "checkout-branch":
		status, err := Git(ctx, path, "status", "--porcelain", "--untracked-files=normal")
		if err != nil || status != "" {
			return result, errors.New("请先提交更改或将其存入 stash，然后重试")
		}
		args := []string{"switch", "--no-guess", "--no-overwrite-ignore"}
		if req.Action == "checkout" {
			args = append(args, "--detach", "--", req.Hash)
		} else {
			if !validHistoryRef(req.Name) || strings.HasPrefix(req.Name, "refs/tags/") {
				return result, errors.New("分支引用无效")
			}
			if id, err := Git(ctx, path, "rev-parse", "--verify", req.Name+"^{commit}"); err != nil || id != req.Hash {
				return result, errors.New("分支已变化，请刷新后重试")
			}
			if strings.HasPrefix(req.Name, "refs/remotes/") {
				args = append(args, "--track", "--", req.Name)
			} else {
				name := historyRefName(req.Name)
				if name == "-" || name == "HEAD" {
					return result, errors.New("分支引用无效")
				}
				args = append(args, "--", name)
			}
		}
		if _, err := Git(ctx, path, args...); err != nil {
			return result, errors.New("切换失败，请检查分支是否重名、被其他工作树占用或存在文件冲突")
		}
		return operationLanded(p, ctx, req.Hash, false), nil
	case "cherry-pick", "revert":
		raw, err := gitBounded(ctx, path, historyMemoryLimit, "cat-file", "-p", req.Hash)
		if err != nil {
			return result, errors.New("无法读取提交")
		}
		header, _, _ := strings.Cut(raw, "\n\n")
		parents := strings.Count(header, "\nparent ")
		if parents > 1 {
			return result, errors.New("无法在此处拣选或撤销合并提交")
		}
		if parents > 0 && req.Action == "revert" {
			if parent, err := Git(ctx, path, "rev-parse", "--verify", req.Hash+"^1"); err != nil || parent == "" {
				return result, errors.New("浅克隆缺少父提交，请先获取更多历史记录")
			}
		}
		return p.runGitOperation(ctx, path, req.Action, req.Hash, before)
	default:
		return result, errors.New("提交操作无效")
	}
}

func operationLanded(p *ProjectStore, ctx context.Context, head string, warning bool) GitActionResult {
	w := p.snapshot(ctx)
	label := w.Branch
	if w.Detached {
		label = "分离的 HEAD"
	}
	message := fmt.Sprintf("当前位于%s上的%s", label, head[:7])
	if warning {
		message = "操作已完成，但 Git 报告了问题。" + message
	}
	return GitActionResult{Workspace: w, Outcome: "landed", Message: message}
}

func (s *AppService) RecoverGitOperation(ctx context.Context, path, kind, identity, action string) (GitActionResult, error) {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	var result GitActionResult
	if err := p.checkOperation(ctx, path); err != nil {
		return result, err
	}
	if (kind != "cherry-pick" && kind != "revert" && kind != "rebase" && kind != "merge") || (action != "abort" && action != "continue") {
		return result, errors.New("无效的 Git 操作")
	}
	before, _ := Git(ctx, path, "rev-parse", "--verify", "HEAD")
	if action == "continue" {
		if unresolved, err := Git(ctx, path, "ls-files", "--unmerged", "-z"); err != nil || unresolved != "" {
			return result, errors.New("请先解决所有冲突")
		}
	}
	op, err := ReadGitOperation(ctx, path)
	if err != nil || op == nil || op.Kind != kind || identity == "" || op.Identity != identity {
		return result, errors.New("正在进行的操作已变化，请刷新源代码管理后重试")
	}
	if action == "continue" && !op.CanContinue {
		return result, errors.New("当前步骤尚未应用，请中止或在终端中完成操作")
	}
	result, err = p.runGitOperation(ctx, path, kind, "--"+action, before)
	if marker, ok := p.remoteRebases[path]; ok && kind == "rebase" && marker.stop == identity && marker.branch == op.Branch && err == nil {
		if result.Outcome == "aborted" {
			delete(p.remoteRebases, path)
		} else if action == "continue" {
			p.recordRemoteRebase(ctx, path, marker.branch, marker.upstream, result.Workspace.Operation)
		}
	}
	return result, err
}

func (p *ProjectStore) runGitOperation(ctx context.Context, path, kind, target, before string) (GitActionResult, error) {
	args := []string{kind, target}
	if !strings.HasPrefix(target, "--") {
		args = []string{kind, "--no-edit", target}
	}
	output, failure := gitOperationCommand(ctx, path, args...)
	if ctx.Err() != nil {
		return GitActionResult{}, ctx.Err()
	}
	after, _ := Git(ctx, path, "rev-parse", "--verify", "HEAD")
	op, err := ReadGitOperation(ctx, path)
	if err != nil {
		return GitActionResult{}, err
	}
	if target == "--abort" && failure == nil && op == nil {
		return GitActionResult{Workspace: p.snapshot(ctx), Outcome: "aborted"}, nil
	}
	if target != "--abort" && op != nil && op.Kind == kind {
		if unmerged, err := Git(ctx, path, "ls-files", "--unmerged", "-z"); err == nil && unmerged != "" {
			return GitActionResult{Workspace: p.snapshot(ctx), Outcome: "conflicted", Message: "请在源代码管理中解决冲突，然后继续或中止操作"}, nil
		}
	}
	if op == nil && (failure == nil || after != before && target != "--abort") && validHistoryObject(after) {
		return operationLanded(p, ctx, after, failure != nil), nil
	}
	if failure != nil && target != "--abort" && (kind == "cherry-pick" || kind == "revert") && before == after && (op == nil || op.Kind == kind) {
		empty := strings.Contains(output, "nothing to commit") || strings.Contains(output, "nothing added to commit") || strings.Contains(output, "no changes added to commit") || strings.Contains(output, "is now empty")
		// Never skip a paused step with an unresolved index or unstaged resolution.
		if empty && cleanOperationIndex(ctx, path) {
			if op != nil {
				if !op.CanContinue {
					return GitActionResult{}, errors.New("当前步骤尚未应用，请在终端中检查操作")
				}
				if _, err := gitOperationCommand(ctx, path, kind, "--skip"); err != nil {
					return GitActionResult{}, errors.New("无法跳过空提交，请检查工作区状态")
				}
			}
			message := "已应用，没有可拣选的更改"
			if kind == "revert" {
				message = "无需还原，更改已撤销"
			}
			return GitActionResult{Workspace: p.snapshot(ctx), Outcome: "empty", Message: message}, nil
		}
	}
	message := "无法完成操作。请刷新源代码管理后重试"
	if strings.Contains(output, "would be overwritten") || strings.Contains(output, "local changes") {
		message = "请先提交更改或将其存入 stash，然后重试"
	}
	return GitActionResult{Workspace: p.snapshot(ctx), Outcome: "refused", Message: message}, nil
}

func cleanOperationIndex(ctx context.Context, path string) bool {
	if unresolved, err := Git(ctx, path, "ls-files", "--unmerged", "-z"); err != nil || unresolved != "" {
		return false
	}
	if _, err := Git(ctx, path, "diff-index", "--cached", "--quiet", "--ignore-submodules=none", "HEAD", "--"); err != nil {
		return false
	}
	_, err := Git(ctx, path, "diff-files", "--quiet", "--ignore-submodules=none", "--")
	return err == nil
}
