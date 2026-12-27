package backend

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const MaxWorkspaceDiffBytes = 2 << 20

type WorkspaceDiff struct {
	ReviewVersion string `json:"reviewVersion,omitempty"`
	Path          string `json:"path"`
	BaseBranch    string `json:"baseBranch"`
	Staged        bool   `json:"staged"`
	Patch         string `json:"patch"`
	Added         int    `json:"added"`
	Removed       int    `json:"removed"`
}

type cappedWriter struct {
	buffer   bytes.Buffer
	limit    int
	exceeded bool
}

func (w *cappedWriter) Write(data []byte) (int, error) {
	remaining := w.limit - w.buffer.Len()
	if remaining <= 0 {
		w.exceeded = true
		return len(data), nil
	}
	if len(data) > remaining {
		w.exceeded = true
		_, _ = w.buffer.Write(data[:remaining])
		return len(data), nil
	}
	_, _ = w.buffer.Write(data)
	return len(data), nil
}

func gitBounded(ctx context.Context, dir string, limit int, args ...string) (string, error) {
	commandContext, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := workspaceGitCommand(commandContext, dir, args...)
	writer := &cappedWriter{limit: limit}
	cmd.Stdout = writer
	if err := cmd.Run(); err != nil {
		return writer.buffer.String(), err
	}
	if writer.exceeded {
		return writer.buffer.String(), errors.New("差异内容超过 2 MB，暂不支持预览")
	}
	return writer.buffer.String(), nil
}

func countUnifiedDiffLines(patch string) (added, removed int) {
	inHunk := false
	for line := range strings.SplitSeq(patch, "\n") {
		switch {
		case strings.HasPrefix(line, "diff --git "):
			inHunk = false
		case strings.HasPrefix(line, "@@ "):
			inHunk = true
		case inHunk && strings.HasPrefix(line, "+"):
			added++
		case inHunk && strings.HasPrefix(line, "-"):
			removed++
		}
	}
	return added, removed
}

func quoteUnifiedDiffPath(prefix, relativePath string) string {
	path := prefix + filepath.ToSlash(relativePath)
	if strings.ContainsAny(path, "\n\r\t\\\"") {
		return strconv.Quote(path)
	}
	return path
}

// Git only records the owner's execute bit on regular files. A repository
// configured to ignore modes adds a new file with the default mode.
func newFileMode(ctx context.Context, root, path string) string {
	info, err := os.Lstat(filepath.Join(root, path))
	if err != nil || !info.Mode().IsRegular() {
		return ""
	}
	if info.Mode()&0100 == 0 {
		return "100644"
	}
	value, err := Git(ctx, root, "config", "--bool", "--get", "core.filemode")
	if err != nil {
		var exit *exec.ExitError
		if !errors.As(err, &exit) || exit.ExitCode() != 1 {
			return ""
		}
	}
	if value == "false" {
		return "100644"
	}
	return "100755"
}

func untrackedDiff(relativePath, content, mode string) string {
	lines := strings.Split(content, "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	var patch strings.Builder
	patch.WriteString("diff --git " + quoteUnifiedDiffPath("a/", relativePath) + " " + quoteUnifiedDiffPath("b/", relativePath) + "\n")
	if mode != "" {
		patch.WriteString("new file mode " + mode + "\n")
	}
	patch.WriteString("--- /dev/null\n+++ " + quoteUnifiedDiffPath("b/", relativePath) + "\n")
	patch.WriteString(fmt.Sprintf("@@ -0,0 +1,%d @@\n", len(lines)))
	for _, line := range lines {
		patch.WriteByte('+')
		patch.WriteString(line)
		patch.WriteByte('\n')
	}
	if content != "" && !strings.HasSuffix(content, "\n") {
		patch.WriteString("\\ No newline at end of file\n")
	}
	return patch.String()
}

func (s *AppService) ReadWorkspaceDiff(ctx context.Context, projectPath, relativePath string, staged bool) (WorkspaceDiff, error) {
	clean, err := validateRelativeGitPath(relativePath)
	if err != nil {
		return WorkspaceDiff{}, err
	}
	p := s.Projects
	p.Mu.Lock()
	active := p.activePath(ctx) == projectPath && projectPath != ""
	p.Mu.Unlock()
	if !active {
		return WorkspaceDiff{}, errors.New("项目已变更，请刷新后重试")
	}
	changes, err := WorkspaceChanges(ctx, projectPath)
	if err != nil {
		return WorkspaceDiff{}, err
	}
	var selected *FileChange
	for i, c := range changes {
		if c.Staged == staged && c.Path == clean {
			selected = &changes[i]
			break
		}
	}
	if selected == nil {
		return WorkspaceDiff{}, errors.New("文件没有可查看的工作区差异")
	}
	// Bind the proof to the exact patch shown, not to a later refresh.
	var before string
	if selected.Conflict == "" {
		before, err = diffVersion(ctx, projectPath, *selected)
		if err != nil {
			return WorkspaceDiff{}, err
		}
	}
	finish := func(diff WorkspaceDiff) (WorkspaceDiff, error) {
		if before != "" {
			after, err := diffVersion(ctx, projectPath, *selected)
			if err != nil || before != after {
				return WorkspaceDiff{}, errReviewChanged
			}
			diff.ReviewVersion = before
		}
		return diff, nil
	}
	if selected.Status == "untracked" {
		content, readErr := s.ReadFile(ctx, projectPath, clean)
		if readErr != nil {
			return WorkspaceDiff{}, readErr
		}
		patch := untrackedDiff(clean, content, newFileMode(ctx, projectPath, clean))
		if len(patch) > MaxWorkspaceDiffBytes {
			return WorkspaceDiff{}, errors.New("差异内容超过 2 MB，暂不支持预览")
		}
		added, _ := countUnifiedDiffLines(patch)
		return finish(WorkspaceDiff{Path: clean, Patch: patch, Added: added})
	}
	args := patchArgs("diff")
	if selected.Status == "conflicted" {
		if selected.Conflict == "DU" || selected.Conflict == "UA" {
			args = append(args, "--theirs")
		} else {
			args = append(args, "--ours")
		}
	}
	if staged {
		args = append(args, "--cached")
	}
	args = append(args, "--", clean)
	if selected.Status == "renamed" && selected.OldPath != "" {
		args = append(args, selected.OldPath)
	}
	patch, err := gitBounded(ctx, projectPath, MaxWorkspaceDiffBytes, args...)
	if err != nil {
		return WorkspaceDiff{}, err
	}
	if !utf8.ValidString(patch) {
		return WorkspaceDiff{}, errors.New("差异不是 UTF-8 文本")
	}
	if patch == "" {
		return WorkspaceDiff{}, errors.New("文件没有可查看的工作区差异")
	}
	added, removed := countUnifiedDiffLines(patch)
	return finish(WorkspaceDiff{Path: clean, Staged: staged, Patch: patch, Added: added, Removed: removed})
}

func (s *AppService) ReadBranchDiff(ctx context.Context, projectPath, baseBranch string) (WorkspaceDiff, error) {
	p := s.Projects
	p.Mu.Lock()
	active := p.activePath(ctx) == projectPath && projectPath != ""
	p.Mu.Unlock()
	if !active {
		return WorkspaceDiff{}, errors.New("项目已变更，请刷新后重试")
	}
	if strings.TrimSpace(baseBranch) == "" || strings.TrimSpace(baseBranch) != baseBranch {
		return WorkspaceDiff{}, errors.New("基础分支名无效")
	}
	if _, err := Git(ctx, projectPath, "check-ref-format", "--branch", baseBranch); err != nil {
		return WorkspaceDiff{}, errors.New("基础分支名无效")
	}
	if _, err := Git(ctx, projectPath, "show-ref", "--verify", "--quiet", "refs/heads/"+baseBranch); err != nil {
		return WorkspaceDiff{}, errors.New("基础分支不存在或不是本地分支")
	}
	patch, err := gitBounded(ctx, projectPath, MaxWorkspaceDiffBytes, append(patchArgs("diff"), "refs/heads/"+baseBranch+"...HEAD", "--", ".")...)
	if err != nil {
		return WorkspaceDiff{}, err
	}
	if !utf8.ValidString(patch) {
		return WorkspaceDiff{}, errors.New("差异不是 UTF-8 文本")
	}
	if patch == "" {
		return WorkspaceDiff{}, errors.New("当前分支与基础分支没有可查看的差异")
	}
	added, removed := countUnifiedDiffLines(patch)
	return WorkspaceDiff{Path: baseBranch + "...HEAD", BaseBranch: baseBranch, Patch: patch, Added: added, Removed: removed}, nil
}

// Use explicit prefixes and literal path arguments so the viewer does not depend on user diff settings.
func patchArgs(command string) []string {
	return []string{"--literal-pathspecs", "-c", "core.quotePath=false", command, "--no-ext-diff", "--no-textconv", "--relative", "--no-color", "--unified=3", "--src-prefix=a/", "--dst-prefix=b/", "--find-renames"}
}

func (s *AppService) ReadCommitDiff(ctx context.Context, projectPath, hash string) (WorkspaceDiff, error) {
	diff, err := s.ReadRevisionDiff(ctx, projectPath, "", hash, "", "")
	if err == nil {
		diff.Path = hash
	}
	return diff, err
}

// ReadEditorBase returns the last committed text for the editor's Changes
// view. The renderer compares it with the live draft, without staging it or
// writing a temporary copy of the draft to the worktree.
func (s *AppService) ReadEditorBase(ctx context.Context, root, path string) (string, error) {
	clean, err := validateRelativeGitPath(path)
	if err != nil {
		return "", err
	}
	if err = s.checkGitWorkspace(ctx, root); err != nil {
		return "", err
	}
	branch, _ := CurrentBranch(ctx, root)
	if branch == "" {
		return "", errors.New("当前工作区没有 Git 存储库")
	}
	head, err := Git(ctx, root, "rev-parse", "--verify", "HEAD^{commit}")
	if err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		// A repository without its first commit has no file baseline.
		if _, symErr := Git(ctx, root, "symbolic-ref", "--quiet", "HEAD"); symErr == nil {
			if _, refErr := Git(ctx, root, "show-ref", "--verify", "--quiet", "refs/heads/"+branch); refErr != nil && ctx.Err() == nil {
				return "", nil
			}
		}
		return "", errors.New("无法读取当前提交")
	}
	return readEditorBlob(ctx, root, head, clean)
}

func readEditorBlob(ctx context.Context, root, head, clean string) (string, error) {
	// Resolve a literal tree entry before reading a blob. A path must never
	// become an arbitrary Git revision, pattern, tree or submodule.
	raw, err := gitBounded(ctx, root, 64<<10, "--literal-pathspecs", "ls-tree", "-z", head, "--", clean)
	if err != nil {
		return "", err
	}
	if raw == "" {
		return "", nil
	}
	header, listed, ok := strings.Cut(strings.TrimSuffix(raw, "\x00"), "\t")
	fields := strings.Fields(header)
	if !ok || listed != clean || len(fields) != 3 || fields[1] != "blob" || (fields[0] != "100644" && fields[0] != "100755") {
		return "", errors.New("只能比较普通文件")
	}
	text, err := gitBounded(ctx, root, MaxWorkspaceDiffBytes, "cat-file", "blob", fields[2])
	if err != nil {
		return "", err
	}
	if !utf8.ValidString(text) || strings.IndexByte(text, 0) >= 0 {
		return "", errors.New("此文件的提交版本不是 UTF-8 文本")
	}
	return text, nil
}
