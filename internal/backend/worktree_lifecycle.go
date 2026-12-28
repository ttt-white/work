package backend

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type CleanupTarget struct {
	Repository string `json:"repository"`
	ID         string `json:"id"`
	RemovalKey string `json:"removalKey"`
}
type WorktreeLife struct {
	Created  int64  `json:"created"`
	LastTask int64  `json:"lastTask"`
	Task     string `json:"task"`
	Tasks    int    `json:"tasks"`
	Active   bool   `json:"active"`
	Ahead    int    `json:"ahead"`
	Block    string `json:"block"`
}

func (s *AppService) worktreeLife(ctx context.Context, tree GitWorktree) WorktreeLife {
	life := WorktreeLife{Ahead: -1}
	block := func(reason string) {
		if life.Block == "" {
			life.Block = reason
		}
	}
	if tree.Primary || tree.Current || tree.Locked || tree.RemovalKey == "" {
		block("工作树正在使用、锁定或无法确认身份")
	}
	if tree.Dirty {
		block("存在未提交文件")
	}
	if info, err := os.Lstat(filepath.Join(tree.Path, ".git")); err == nil {
		life.Created = info.ModTime().UnixMilli()
	}
	if status, err := Git(ctx, tree.Path, "status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignored=matching"); err != nil {
		block("无法确认工作树状态")
	} else if status != "" {
		block("存在未提交或被忽略的文件")
	}
	if tree.Detached {
		if ref, err := Git(ctx, tree.Path, "for-each-ref", "--contains=HEAD", "--count=1", "--format=%(refname)", "refs/heads", "refs/tags"); err != nil || ref == "" {
			block("分离提交未由本地分支或标签保留")
		}
	} else if count, err := Git(ctx, tree.Path, "rev-list", "--count", "@{upstream}..HEAD"); err == nil {
		if n, e := strconv.Atoi(strings.TrimSpace(count)); e == nil {
			life.Ahead = n
			if n > 0 {
				block("存在未推送的提交")
			}
		}
	}
	for _, term := range s.managedTerminals() {
		if insideWorktree(term.Workspace, tree.Path) {
			block("存在运行中的终端")
		}
	}
	p := s.Projects
	p.Mu.Lock()
	if p.hasTurnsAt(tree.Path) {
		block("对话仍在运行")
	}
	for _, path := range p.WindowPaths {
		if insideWorktree(path, tree.Path) {
			block("窗口正在使用此工作树")
		}
	}
	if insideWorktree(p.Current, tree.Path) {
		block("窗口正在使用此工作树")
	}
	p.Mu.Unlock()
	if p.File != "" {
		runs, err := s.ListOrchestrations()
		if err != nil {
			block("无法确认编排任务状态")
		}
		for _, run := range runs {
			match := insideWorktree(run.ProjectPath, tree.Path)
			for _, link := range run.Trees {
				match = match || link.ID == tree.ID
			}
			if !match {
				continue
			}
			life.Tasks++
			if stamp := max(run.CreatedAt, run.CompletedAt); stamp >= life.LastTask {
				life.Task = run.Goal
				life.LastTask = stamp
			}
			if run.CompletedAt == 0 || run.Active > 0 {
				life.Active = true
				block("编排任务仍在进行")
			}
		}
	}
	return life
}

// Preflight is read-only. Removal always resolves the identity again.
func (s *AppService) PreflightWorktrees(ctx context.Context, targets []CleanupTarget) error {
	if len(targets) == 0 {
		return errors.New("请先选择工作树")
	}
	seen := map[string]bool{}
	var issues []string
	for _, target := range targets {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		board, err := readWorktreeDetails(s, ctx, target.Repository, target.ID, true)
		if err != nil || len(board.Worktrees) != 1 || target.ID == "" || seen[target.ID] || board.Worktrees[0].ID != target.ID || target.RemovalKey == "" || board.Worktrees[0].RemovalKey != target.RemovalKey {
			issues = append(issues, "工作树已变化或重复，请刷新后重试")
			continue
		}
		seen[target.ID] = true
		tree := board.Worktrees[0]
		if reason := s.worktreeLife(ctx, tree).Block; reason != "" {
			issues = append(issues, tree.Name+" · "+reason)
		}
	}
	if len(issues) > 0 {
		return errors.New(strings.Join(issues, "\n"))
	}
	return ctx.Err()
}
