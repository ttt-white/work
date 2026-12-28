package backend

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type AcceptanceFile struct {
	Path     string `json:"path"`
	Added    int    `json:"added"`
	Removed  int    `json:"removed"`
	Binary   bool   `json:"binary"`
	Existing bool   `json:"existing"`
}

type acceptanceTree struct {
	Head     string
	Branch   string
	Detached bool
	Tree     string
	Index    string
	Dirty    []string
}

func (t acceptanceTree) version() string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%s\x00%s\x00%t\x00%s\x00%s", t.Head, t.Branch, t.Detached, t.Tree, t.Index))))
}

// Only the private index and object store are writable. The real repository
// supplies committed blobs as alternates. No refs, stash or worktree changes.
type acceptanceGit struct{ dir, objects, alternate, index string }

func openAcceptanceGit(ctx context.Context, dir, profile string) (acceptanceGit, func(), error) {
	var g acceptanceGit
	if _, err := os.Lstat(filepath.Join(dir, ".git")); err != nil {
		return g, nil, errors.New("此任务没有可验证的 Git 工作树")
	}
	obj, err := Git(ctx, dir, "rev-parse", "--path-format=absolute", "--git-path", "objects")
	if err != nil || !filepath.IsAbs(obj) {
		return g, nil, errAutomationTarget
	}
	store := filepath.Join(profile, "objects")
	if err = os.MkdirAll(store, 0700); err != nil {
		return g, nil, err
	}
	tmp, err := os.MkdirTemp(profile, "snapshot-")
	if err != nil {
		return g, nil, err
	}
	return acceptanceGit{dir, store, strconv.Quote(obj), filepath.Join(tmp, "index")}, func() { _ = os.RemoveAll(tmp) }, nil
}
func (g acceptanceGit) run(ctx context.Context, limit int, args ...string) (string, bool, error) {
	cmd := workspaceGitCommand(ctx, g.dir, append([]string{"-c", "core.splitIndex=false", "-c", "core.untrackedCache=false", "-c", "core.quotePath=false"}, args...)...)
	cmd.Env = append(cmd.Env, "GIT_INDEX_FILE="+g.index, "GIT_OBJECT_DIRECTORY="+g.objects, "GIT_ALTERNATE_OBJECT_DIRECTORIES="+g.alternate)
	output := &cappedWriter{limit: limit}
	cmd.Stdout = output
	if err := cmd.Run(); err != nil {
		return "", false, fmt.Errorf("Git %s 无法读取工作区，请检查仓库状态后重试：%w", args[0], err)
	}
	return output.buffer.String(), output.exceeded, nil
}
func (g acceptanceGit) snapshot(ctx context.Context) (acceptanceTree, error) {
	var t acceptanceTree
	t.Branch, t.Detached = CurrentBranch(ctx, g.dir)
	if t.Branch == "" {
		return t, errAutomationTarget
	}
	t.Head, _ = Git(ctx, g.dir, "rev-parse", "--verify", "HEAD")
	status, err := gitBounded(ctx, g.dir, 4<<20, "status", "--porcelain=v1", "--no-renames", "--untracked-files=all", "-z")
	if err != nil {
		return t, err
	}
	for p := range strings.SplitSeq(status, "\x00") {
		if len(p) > 3 {
			t.Dirty = append(t.Dirty, p[3:])
		}
	}
	index, err := gitBounded(ctx, g.dir, 8<<20, "diff", "--cached", "--raw", "--no-abbrev", "--no-renames", "-z")
	if err != nil {
		return t, err
	}
	t.Index = fmt.Sprintf("%x", sha256.Sum256([]byte(index)))
	if status == "" && t.Head != "" {
		t.Tree, err = Git(ctx, g.dir, "rev-parse", t.Head+"^{tree}")
		return t, err
	}
	base := t.Head
	if base == "" {
		base = "--empty"
	}
	if _, _, err = g.run(ctx, 0, "read-tree", base); err != nil {
		return t, err
	}
	if _, _, err = g.run(ctx, 0, "add", "--all", "--", ":/"); err != nil {
		return t, err
	}
	tree, _, err := g.run(ctx, 100, "write-tree")
	t.Tree = strings.TrimSpace(tree)
	if err == nil && t.Tree == "" {
		err = errors.New("无法记录工作区快照")
	}
	return t, err
}
func (g acceptanceGit) difference(ctx context.Context, base, now acceptanceTree) ([]AcceptanceFile, string, bool, error) {
	existing := map[string]bool{}
	for _, path := range base.Dirty {
		existing[path] = true
	}
	args := []string{"diff", "--no-ext-diff", "--no-textconv", "--no-renames", base.Tree, now.Tree}
	stats, large, err := g.run(ctx, 2<<20, append(args, "--numstat", "-z", "--")...)
	if err != nil {
		return nil, "", false, err
	}
	if large {
		return nil, "", false, errors.New("变更文件列表过长，无法完整核对")
	}
	files := []AcceptanceFile{}
	for line := range strings.SplitSeq(stats, "\x00") {
		p := strings.SplitN(line, "\t", 3)
		if len(p) != 3 {
			continue
		}
		a, _ := strconv.Atoi(p[0])
		d, _ := strconv.Atoi(p[1])
		files = append(files, AcceptanceFile{p[2], a, d, p[0] == "-", existing[p[2]]})
	}
	patch, cut, err := g.run(ctx, MaxWorkspaceDiffBytes, append(args, "--patch", "--")...)
	return files, strings.ToValidUTF8(patch, "�"), cut, err
}

func (s *AppService) captureAcceptance(parent context.Context, id, dispatch string, env workerEnvironment) {
	if !validAutomationID(id) || !validAutomationID(dispatch) {
		return
	}
	ctx, cancel := context.WithTimeout(parent, 20*time.Second)
	defer cancel()
	path := s.orchestration.orchestrationFile("acceptance", id, dispatch)
	b := acceptanceBaseline{Version: 1, Identity: env.target.identity, Path: env.target.path, Project: env.target.project}
	g, closeGit, err := openAcceptanceGit(ctx, b.Path, path)
	if err == nil {
		defer closeGit()
		b.Base, err = g.snapshot(ctx)
		if err == nil && b.Base.Branch != env.branch {
			err = errAutomationTarget
		}
	}
	if err != nil {
		b.Error = err.Error()
	}
	_ = saveAcceptance(filepath.Join(path, "base.json"), b)
}

type AcceptanceDiff struct {
	Files     []AcceptanceFile `json:"files"`
	Patch     string           `json:"patch"`
	Truncated bool             `json:"truncated"`
}

// Freeze the delivered diff before downstream workers start in this checkout.
func (s *AppService) finishAcceptance(id, dispatch string) {
	if !validAutomationID(id) || !validAutomationID(dispatch) {
		return
	}
	path := s.orchestration.orchestrationFile("acceptance", id, dispatch)
	var b acceptanceBaseline
	if readAcceptance(filepath.Join(path, "base.json"), &b) != nil || b.Error != "" {
		return
	}
	ctx, cancel := context.WithTimeout(s.orchestration.lifetime, 20*time.Second)
	defer cancel()
	git, closeGit, err := openAcceptanceGit(ctx, b.Path, path)
	if err != nil {
		return
	}
	defer closeGit()
	now, err := git.snapshot(ctx)
	if err != nil {
		return
	}
	b.Delivered = now
	files, patch, cut, err := git.difference(ctx, b.Base, now)
	if err == nil {
		_ = saveAcceptance(filepath.Join(path, "delivery.json"), AcceptanceDiff{files, patch, cut})
	}
	_ = saveAcceptance(filepath.Join(path, "base.json"), b)
}
