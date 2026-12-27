package backend

import (
	"context"
	"encoding/hex"
	"errors"
	"strconv"
	"strings"
	"unicode/utf8"
)

// The committed section compares HEAD to its merge base. The header, in
// contrast, measures that base against the working tree in one pass.
type GitComparison struct {
	Base          string        `json:"base"`
	DefaultBase   string        `json:"defaultBase"`
	Head          string        `json:"head"`
	MergeBase     string        `json:"mergeBase"`
	Ahead         int           `json:"ahead"`
	Behind        int           `json:"behind"`
	Entries       []FileChange  `json:"entries"`
	Tracked       []GitPathStat `json:"tracked"`
	BranchHistory bool          `json:"branchHistory"`
}

type GitPathStat struct {
	Path    string `json:"path"`
	Added   int    `json:"added"`
	Removed int    `json:"removed"`
}

func (s *AppService) checkGitWorkspace(ctx context.Context, path string) error {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if path == "" || p.activePath(ctx) != path {
		return errors.New("项目已变更，请刷新后重试")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return nil
}

func ScopeBase(ctx context.Context, path, requested string) (ref string, err error) {
	if requested != "" {
		if !(strings.HasPrefix(requested, "refs/heads/") || strings.HasPrefix(requested, "refs/remotes/")) {
			return "", errors.New("基础引用无效")
		}
		if _, err := Git(ctx, path, "check-ref-format", requested); err != nil {
			return "", errors.New("基础引用无效")
		}
		if _, err := Git(ctx, path, "show-ref", "--verify", "--quiet", requested); err != nil {
			return "", errors.New("基础引用不存在")
		}
		return requested, nil
	}
	raw, err := Git(ctx, path, "for-each-ref", "--format=%(refname)%09%(symref)", "refs/heads/", "refs/remotes/")
	if err != nil {
		return "", errors.New("无法读取基础引用")
	}
	return defaultBaseRef(ctx, path, raw), ctx.Err()
}

// Use the primary checkout for a repository without remotes. A linked
// worktree's own HEAD must not turn its branch into the repository default.
func defaultBaseRef(ctx context.Context, path, raw string) string {
	refs := map[string]bool{}
	origin := ""
	for line := range strings.SplitSeq(raw, "\n") {
		ref, rest, ok := strings.Cut(line, "\t")
		sym, _, _ := strings.Cut(rest, "\t")
		if !ok {
			continue
		}
		if ref == "refs/remotes/origin/HEAD" && strings.HasPrefix(sym, "refs/remotes/origin/") {
			origin = sym
		}
		if sym == "" {
			refs[ref] = true
		}
	}
	for _, ref := range []string{origin, "refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master"} {
		if refs[ref] {
			return ref
		}
	}
	if len(refs) == 0 {
		return ""
	}
	if names, err := Git(ctx, path, "remote"); err != nil || names != "" {
		return ""
	}
	if name, err := Git(ctx, path, "config", "--get", "init.defaultBranch"); err == nil && refs["refs/heads/"+name] {
		return "refs/heads/" + name
	}
	if data, err := Git(ctx, path, "worktree", "list", "--porcelain", "-z"); err == nil {
		if trees := ParseGitWorktreeList(data); len(trees) > 0 && refs["refs/heads/"+trees[0].Branch] {
			return "refs/heads/" + trees[0].Branch
		}
	}
	return ""
}

func compareBaseRef(ctx context.Context, path, requested string, useUpstream bool) (string, string, error) {
	fallback, err := ScopeBase(ctx, path, "")
	if err != nil {
		return "", "", err
	}
	if requested != "" {
		pinned, err := ScopeBase(ctx, path, requested)
		return pinned, fallback, err
	}
	if useUpstream {
		upstream, err := Git(ctx, path, "rev-parse", "--symbolic-full-name", "--verify", "@{upstream}")
		if err == nil && (strings.HasPrefix(upstream, "refs/heads/") || strings.HasPrefix(upstream, "refs/remotes/")) {
			return upstream, fallback, nil
		}
	}
	return fallback, fallback, ctx.Err()
}

func commitObject(ctx context.Context, path, hash string) error {
	if len(hash) != 40 && len(hash) != 64 {
		return errors.New("提交标识无效")
	}
	if _, err := hex.DecodeString(hash); err != nil {
		return errors.New("提交标识无效")
	}
	if typ, err := Git(ctx, path, "cat-file", "-t", hash); err != nil || typ != "commit" {
		return errors.New("提交不存在，请刷新后重试")
	}
	return nil
}

func scopeDiffArgs(commit bool) []string {
	command := "diff"
	if commit {
		command = "show"
	}
	args := []string{"--literal-pathspecs", "-c", "diff.autoRefreshIndex=false", command, "--no-ext-diff", "--no-textconv", "--relative", "--find-renames", "--no-color", "-z"}
	if commit {
		args = append(args, "--format=", "--no-show-signature", "--first-parent", "--diff-merges=first-parent")
	}
	return args
}

func scopeFileList(ctx context.Context, path string, commit bool, revisions ...string) ([]FileChange, error) {
	args := scopeDiffArgs(commit)
	read := func(kind string) (string, error) {
		cmd := append(append(args, kind), revisions...)
		return gitBounded(ctx, path, MaxWorkspaceDiffBytes, append(cmd, "--", ".")...)
	}
	raw, err := read("--name-status")
	if err != nil {
		return nil, err
	}
	entries := []FileChange{}
	if raw == "" {
		return entries, nil
	}
	if !utf8.ValidString(raw) {
		return nil, errors.New("文件名不是 UTF-8 文本")
	}
	nums, err := read("--numstat")
	if err != nil {
		return nil, err
	}
	stats := parseNumstatZ(nums)
	fields := strings.Split(raw, "\x00")
	labels := map[byte]string{'M': "modified", 'A': "added", 'D': "deleted", 'T': "type-changed", 'R': "renamed", 'C': "copied"}
	for len(fields) > 1 {
		label := strings.TrimSpace(fields[0])
		fields = fields[1:]
		if label == "" {
			continue
		}
		entry := FileChange{Path: fields[0], Status: labels[label[0]]}
		fields = fields[1:]
		if entry.Status == "renamed" || entry.Status == "copied" {
			if len(fields) < 2 {
				return nil, errors.New("无法加载文件")
			}
			entry.OldPath, entry.Path = entry.Path, fields[0]
			fields = fields[1:]
		}
		if entry.Path == "" || entry.Status == "" {
			return nil, errors.New("无法加载文件")
		}
		stat := stats[entry.Path]
		entry.Added, entry.Removed = stat.added, stat.removed
		entries = append(entries, entry)
	}
	return entries, nil
}

func (s *AppService) SourceControlComparison(ctx context.Context, path, requested string, compareUpstream bool) (GitComparison, error) {
	out := GitComparison{Entries: []FileChange{}, Tracked: []GitPathStat{}}
	if err := s.checkGitWorkspace(ctx, path); err != nil {
		return out, err
	}
	base, fallback, err := compareBaseRef(ctx, path, requested, compareUpstream)
	out.DefaultBase = fallback
	if err != nil {
		return out, err
	}
	out.Base = base
	head, err := Git(ctx, path, "rev-parse", "--verify", "HEAD")
	if err != nil {
		if ctx.Err() != nil {
			return out, ctx.Err()
		}
		return out, nil
	}
	out.Head = head
	out.MergeBase = head
	if base != "" {
		oid, err := Git(ctx, path, "rev-parse", "--verify", base+"^{commit}")
		if err != nil {
			return out, errors.New("无法读取基础引用")
		}
		current, _ := Git(ctx, path, "symbolic-ref", "--quiet", "HEAD")
		_, remoteBranch, _ := strings.Cut(strings.TrimPrefix(base, "refs/remotes/"), "/")
		out.BranchHistory = base != current && !(strings.HasPrefix(base, "refs/remotes/") && current == "refs/heads/"+remoteBranch)
		if oid != head {
			common, err := Git(ctx, path, "merge-base", oid, head)
			if err != nil {
				return out, errors.New("与 " + strings.TrimPrefix(strings.TrimPrefix(base, "refs/heads/"), "refs/remotes/") + " 没有共同历史记录")
			}
			out.MergeBase = common
			raw, err := Git(ctx, path, "rev-list", "--left-right", "--count", oid+"..."+head, "--")
			counts := strings.Fields(raw)
			if err != nil || len(counts) != 2 {
				return out, errors.New("无法读取分支比较")
			}
			out.Behind, _ = strconv.Atoi(counts[0])
			out.Ahead, _ = strconv.Atoi(counts[1])
			if common != head {
				out.Entries, err = scopeFileList(ctx, path, false, common, head)
				if err != nil {
					return out, err
				}
			}
		}
	}
	raw, err := gitBounded(ctx, path, MaxWorkspaceDiffBytes, append(scopeDiffArgs(false), "--numstat", out.MergeBase, "--", ".")...)
	if err != nil {
		return out, err
	}
	for file, stat := range parseNumstatZ(raw) {
		out.Tracked = append(out.Tracked, GitPathStat{Path: file, Added: stat.added, Removed: stat.removed})
	}
	return out, nil
}

func (s *AppService) SourceControlHistory(ctx context.Context, path, base string) ([]WorkspaceCommit, error) {
	if err := s.checkGitWorkspace(ctx, path); err != nil {
		return nil, err
	}
	if base != "" {
		ref, err := ScopeBase(ctx, path, base)
		if err != nil {
			return nil, err
		}
		base = ref
	}
	head, err := Git(ctx, path, "rev-parse", "--verify", "HEAD^{commit}")
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return []WorkspaceCommit{}, nil
	}
	revisions := []string{head}
	if base != "" {
		revisions = append(revisions, "^"+base)
	}
	rows, _, err := readGitHistory(ctx, path, revisions, 0)
	return rows, err
}

func (s *AppService) CommitFiles(ctx context.Context, path, hash string) ([]FileChange, error) {
	if err := s.checkGitWorkspace(ctx, path); err != nil {
		return nil, err
	}
	if err := commitObject(ctx, path, hash); err != nil {
		return nil, err
	}
	return scopeFileList(ctx, path, true, hash)
}

// Read only the clicked file, even if the combined patch exceeds the viewer's
// size limit. Include the original path so Git can detect a rename.
func (s *AppService) ReadRevisionDiff(ctx context.Context, path, base, hash, file, oldFile string) (WorkspaceDiff, error) {
	if err := s.checkGitWorkspace(ctx, path); err != nil {
		return WorkspaceDiff{}, err
	}
	var args []string
	if base != "" {
		ref, err := ScopeBase(ctx, path, base)
		if err != nil {
			return WorkspaceDiff{}, err
		}
		if hash != "" {
			return WorkspaceDiff{}, errors.New("请选择一个比较范围")
		}
		args = append(patchArgs("diff"), ref+"...HEAD")
	} else {
		if err := commitObject(ctx, path, hash); err != nil {
			return WorkspaceDiff{}, err
		}
		args = append(patchArgs("show"), "--no-show-signature", "--format=", "--first-parent", "--diff-merges=first-parent", hash)
	}
	args = append(args, "--")
	if file == "" {
		args = append(args, ".")
	} else {
		for _, relative := range []string{file, oldFile} {
			if relative == "" {
				continue
			}
			clean, err := validateRelativeGitPath(relative)
			if err != nil {
				return WorkspaceDiff{}, err
			}
			args = append(args, clean)
		}
	}
	patch, err := gitBounded(ctx, path, MaxWorkspaceDiffBytes, args...)
	if err != nil {
		return WorkspaceDiff{}, err
	}
	if !utf8.ValidString(patch) {
		return WorkspaceDiff{}, errors.New("差异不是 UTF-8 文本")
	}
	added, removed := countUnifiedDiffLines(patch)
	return WorkspaceDiff{Path: file, BaseBranch: base, Patch: patch, Added: added, Removed: removed}, nil
}
