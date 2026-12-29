package backend

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/egoist/mygo"
)

// A dialog can outlive the branch and even the project that opened it.
type WorkspaceFileScope struct {
	Path     string `json:"path"`
	Branch   string `json:"branch"`
	Detached bool   `json:"detached"`
}

type WorkspaceFileEntry struct {
	Identity  string `json:"identity,omitempty"`
	Path      string `json:"path"`
	Directory bool   `json:"directory"`
	Symlink   bool   `json:"symlink"`
	Linked    bool   `json:"linked,omitempty"`
	Ignored   bool   `json:"ignored"`
	Version   string `json:"version"`
}

type WorkspaceFileAction struct {
	Kind       string `json:"kind"`
	Path       string `json:"path"`
	Target     string `json:"target,omitempty"`
	Version    string `json:"version,omitempty"`
	UndoCreate bool   `json:"undoCreate,omitempty"`
}

type WorkspaceFileResult struct {
	Path      string `json:"path"`
	Version   string `json:"version"`
	RestoreID string `json:"restoreId,omitempty"`
	Cancelled bool   `json:"cancelled,omitempty"`
}

type trashedWorkspaceItem struct {
	id              string
	owner           int
	scope           WorkspaceFileScope
	path, trashPath string
	info            os.FileInfo
}

var ErrWorkspaceFileStale = errors.New("文件已变更或被移除，请刷新后重试")
var errWorkspaceChanged = errors.New("工作区或分支已变化，请刷新后重试")

func sameFileVersion(a, b os.FileInfo) bool {
	return os.SameFile(a, b) && a.Size() == b.Size() && a.Mode() == b.Mode() && a.ModTime().Equal(b.ModTime())
}

func versionWithID(info os.FileInfo, id string) string {
	return fmt.Sprintf("%s.%x.%x.%x", id, info.Size(), info.ModTime().UnixNano(), info.Mode())
}

func entryVersion(info os.FileInfo, dir, name string) string {
	return versionWithID(info, pathFileID(info, dir, name))
}

// Caller holds the project lock when validating mutations. Slow directory reads
// retain their own handle so unrelated windows can navigate while they run.
func (p *ProjectStore) fileRoot(ctx context.Context, path string) (*os.Root, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if path == "" || p.activePath(ctx) != path || !slices.Contains(p.Paths, path) {
		return nil, errWorkspaceChanged
	}
	dir, err := filepath.EvalSymlinks(path)
	if err != nil {
		return nil, errWorkspaceChanged
	}
	return os.OpenRoot(dir)
}

func (p *ProjectStore) writableRoot(ctx context.Context, scope WorkspaceFileScope) (*os.Root, error) {
	if p.remotePath != "" {
		return nil, ErrRemoteBusy
	}
	root, err := p.fileRoot(ctx, scope.Path)
	if err != nil {
		return nil, err
	}
	if p.hasTurnsAt(scope.Path) {
		root.Close()
		return nil, errors.New("请先停止当前对话，再修改文件")
	}
	branch, detached := CurrentBranch(ctx, root.Name())
	if ctx.Err() != nil || branch != scope.Branch || detached != scope.Detached {
		root.Close()
		return nil, errWorkspaceChanged
	}
	return root, nil
}

// Ordinary listings and mutations never follow a link. Explicitly opened
// links have their own read-only listing rooted at the approved destination.
func workspaceDirectory(root *os.Root, relative string) (*os.File, error) {
	if relative == "" {
		relative = "."
	}
	if relative != "." {
		if _, err := validateRelativeGitPath(relative); err != nil {
			return nil, err
		}
		prefix := ""
		for part := range strings.SplitSeq(relative, "/") {
			prefix = filepath.Join(prefix, part)
			info, err := root.Lstat(prefix)
			if err != nil {
				return nil, err
			}
			if !info.IsDir() {
				return nil, errors.New("请选择项目内的目录，不支持符号链接")
			}
		}
	}
	return root.Open(filepath.FromSlash(relative))
}

func (s *AppService) ListWorkspaceDirectory(ctx context.Context, projectPath, relative string) ([]WorkspaceFileEntry, error) {
	return s.readWorkspaceDirectory(ctx, projectPath, relative, nil)
}

// StreamWorkspaceDirectory bounds WebView messages. The final count lets the
// explorer publish only complete listings, including empty directories.
func (s *AppService) StreamWorkspaceDirectory(ctx context.Context, projectPath, relative string, out *mygo.Channel[[]WorkspaceFileEntry]) (int, error) {
	rows, err := s.ListWorkspaceDirectory(ctx, projectPath, relative)
	if err != nil {
		return 0, err
	}
	const chunkSize = 512
	if len(rows) > chunkSize {
		// File system order can be random. Give the WebView long sorted runs
		// to reduce expensive locale comparisons. It still owns numeric order.
		slices.SortFunc(rows, func(a, b WorkspaceFileEntry) int {
			if a.Directory != b.Directory {
				if a.Directory {
					return -1
				}
				return 1
			}
			return strings.Compare(a.Path, b.Path)
		})
	}
	for part := range slices.Chunk(rows, chunkSize) {
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		if err := out.Send(part); err != nil {
			return 0, err
		}
	}
	return len(rows), ctx.Err()
}

// ReadWorkspaceDirectoryEntries returns just the direct children affected by
// a small watch batch. Missing paths have been removed. Use the same on-disk
// spelling, link policy and version checks as a full directory listing.
func (s *AppService) ReadWorkspaceDirectoryEntries(ctx context.Context, projectPath, relative string, paths []string) ([]WorkspaceFileEntry, error) {
	if len(paths) == 0 || len(paths) > 64 {
		return nil, errors.New("请选择 1 到 64 个目录项")
	}
	wanted := make(map[string]bool, len(paths))
	for _, path := range paths {
		parent, name := filepath.Split(filepath.FromSlash(path))
		if _, err := validateRelativeGitPath(path); err != nil || !utf8.ValidString(path) || strings.TrimSuffix(filepath.ToSlash(parent), "/") != relative {
			return nil, errors.New("文件不在指定目录中")
		}
		wanted[name] = true
	}
	return s.readWorkspaceDirectory(ctx, projectPath, relative, wanted)
}

func (s *AppService) readWorkspaceDirectory(ctx context.Context, projectPath, relative string, wanted map[string]bool) ([]WorkspaceFileEntry, error) {
	p := s.Projects
	p.Mu.Lock()
	root, err := p.fileRoot(ctx, projectPath)
	gitRepo := p.knownBranch[projectPath] != ""
	p.Mu.Unlock()
	if err != nil {
		return nil, err
	}
	defer root.Close()
	dir, err := workspaceDirectory(root, relative)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	return readDirectoryEntries(ctx, dir, relative, root.Name(), gitRepo, wanted)
}

func listWorkspaceEntries(ctx context.Context, dir *os.File, relative, project string, gitRepo bool) ([]WorkspaceFileEntry, error) {
	return readDirectoryEntries(ctx, dir, relative, project, gitRepo, nil)
}

func readDirectoryEntries(ctx context.Context, dir *os.File, relative, project string, gitRepo bool, wanted map[string]bool) ([]WorkspaceFileEntry, error) {
	if project != "" && !gitRepo {
		_, err := os.Lstat(filepath.Join(project, ".git"))
		gitRepo = err == nil
	}
	capacity := 128
	if wanted != nil {
		capacity = len(wanted)
	}
	rows := make([]WorkspaceFileEntry, 0, capacity)
	var names strings.Builder
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		children, readErr := dir.ReadDir(512)
		for _, child := range children {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if (wanted != nil && !wanted[child.Name()]) || workspaceTemporaryName(child.Name()) {
				continue
			}
			path := filepath.ToSlash(filepath.Join(relative, child.Name()))
			if _, err := validateRelativeGitPath(path); err != nil || !utf8.ValidString(path) {
				continue
			}
			info, err := child.Info()
			if err != nil {
				if wanted != nil && !errors.Is(err, os.ErrNotExist) {
					return nil, err
				}
				continue
			}
			id := pathFileID(info, dir.Name(), child.Name())
			row := WorkspaceFileEntry{Path: path, Directory: info.IsDir(), Symlink: info.Mode()&os.ModeSymlink != 0, Linked: project == "", Version: versionWithID(info, id)}
			if !row.Symlink && !row.Directory && !info.Mode().IsRegular() {
				continue
			}
			if row.Directory {
				row.Identity = id
			}
			if gitRepo {
				names.WriteString(path)
				names.WriteByte(0)
			}
			rows = append(rows, row)
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			return nil, readErr
		}
		// Use the spelling returned by ReadDir even on case-insensitive volumes.
		if wanted != nil && len(rows) == len(wanted) {
			break
		}
	}
	if gitRepo && len(rows) > 0 {
		ignored := workspaceIgnoredEntries(ctx, project, relative, names.String(), len(rows))
		for i := range rows {
			rows[i].Ignored = ignored[rows[i].Path]
		}
	}
	return rows, ctx.Err()
}

// check-ignore normally matches each input path against the index. In wide
// directories, ask Git for the ignore rules first, then exclude tracked paths
// in a single pass. Keep the single-command path for small listings.
func workspaceIgnoredEntries(ctx context.Context, project, relative, names string, count int) map[string]bool {
	const batchThreshold = 64
	check := func(input string, skipIndex bool) string {
		args := []string{"check-ignore", "--stdin", "-z"}
		if skipIndex {
			args = append(args, "--no-index")
		}
		output, err := GitWithInput(ctx, project, strings.NewReader(input), args...)
		if err != nil {
			return ""
		}
		return output
	}
	batch := count > batchThreshold
	matches := check(names, batch)
	if matches == "" {
		return nil
	}
	// When only a handful match, let Git verify those directly instead of
	// streaming every tracked path below a potentially large repository root.
	if batch && strings.Count(matches, "\x00") <= batchThreshold {
		matches = check(matches, false)
		if matches == "" {
			return nil
		}
		batch = false
	}
	ignored := make(map[string]bool)
	for name := range strings.SplitSeq(strings.TrimSuffix(matches, "\x00"), "\x00") {
		ignored[name] = true
	}
	if batch {
		target, prefix := ".", ""
		if relative != "" {
			target, prefix = relative, relative+"/"
		}
		// A tracked descendant also protects its immediate parent from being
		// hidden. Read only the index, never descend into folders on disk.
		for path, err := range explorerGitPaths(ctx, project, true, "ls-files", "-z", "--cached", "--", ":(literal)"+target) {
			if err != nil {
				return nil
			}
			name, _, _ := strings.Cut(strings.TrimPrefix(path, prefix), "/")
			delete(ignored, prefix+name)
			if len(ignored) == 0 {
				break
			}
		}
	}
	return ignored
}

func workspaceItem(root *os.Root, path string) (os.FileInfo, error) {
	if _, err := validateRelativeGitPath(path); err != nil {
		return nil, err
	}
	dir, err := workspaceDirectory(root, filepath.ToSlash(filepath.Dir(path)))
	if err != nil {
		return nil, err
	}
	dir.Close()
	info, err := root.Lstat(filepath.FromSlash(path))
	if err != nil {
		return nil, err
	}
	if !info.IsDir() && !info.Mode().IsRegular() {
		return nil, errors.New("不支持操作符号链接或特殊文件")
	}
	return info, nil
}

func (s *AppService) RevealWorkspaceItem(ctx context.Context, projectPath, path string) error {
	paths, err := s.workspaceItemPaths(ctx, projectPath, []string{path})
	if err != nil {
		return err
	}
	return mygo.Shell.RevealItem(paths[0])
}

func (s *AppService) CopyWorkspaceItems(ctx context.Context, projectPath string, paths []string) error {
	absolute, err := s.workspaceItemPaths(ctx, projectPath, paths)
	if err != nil {
		return err
	}
	return mygo.Clipboard.WriteFiles(absolute...)
}

func (s *AppService) workspaceItemPaths(ctx context.Context, projectPath string, paths []string) ([]string, error) {
	if len(paths) == 0 || len(paths) > 4096 {
		return nil, errors.New("请选择文件")
	}
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	root, err := p.fileRoot(ctx, projectPath)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	absolute := make([]string, 0, len(paths))
	for _, path := range paths {
		if _, err := workspaceItem(root, path); err != nil {
			return nil, err
		}
		absolute = append(absolute, filepath.Join(root.Name(), path))
	}
	return absolute, nil
}

type WorkspaceFolderReview struct {
	Path    string `json:"path"`
	Version string `json:"version"`
	Git     bool   `json:"git"`
}

func (s *AppService) ReviewWorkspaceFolder(ctx context.Context, projectPath, path string) (WorkspaceFolderReview, error) {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	return p.reviewFolder(ctx, projectPath, path)
}
func (p *ProjectStore) reviewFolder(ctx context.Context, projectPath, path string) (WorkspaceFolderReview, error) {
	root, err := p.fileRoot(ctx, projectPath)
	if err != nil {
		return WorkspaceFolderReview{}, err
	}
	defer root.Close()
	info, err := workspaceItem(root, path)
	if err != nil || !info.IsDir() {
		return WorkspaceFolderReview{}, errors.New("请选择项目内的文件夹")
	}
	target := filepath.Join(root.Name(), path)
	_, gitErr := worktreeRoot(ctx, target)
	return WorkspaceFolderReview{Path: path, Version: fmt.Sprintf("%x.%s", p.selectionEpoch(ctx), entryVersion(info, root.Name(), path)), Git: gitErr == nil}, ctx.Err()
}
func (s *AppService) AddWorkspaceFolder(ctx context.Context, projectPath string, review WorkspaceFolderReview) (Workspace, error) {
	defer s.trackPluginProjectRemovals()()
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	current, err := p.reviewFolder(ctx, projectPath, review.Path)
	if err != nil {
		return Workspace{}, err
	}
	if current != review {
		return Workspace{}, ErrWorkspaceFileStale
	}
	if err := p.SelectPath(workspaceWindowID(ctx), filepath.Join(projectPath, review.Path)); err != nil {
		return Workspace{}, err
	}
	return p.selection(ctx, false), nil
}

func copyCandidate(name string, n int) string {
	ext := filepath.Ext(name)
	if ext == name {
		ext = ""
	}
	return withCopySuffix(name, ext, n)
}

func withCopySuffix(name, ext string, n int) string {
	stem := strings.TrimSuffix(name, ext)
	suffix := " copy"
	if n > 1 {
		suffix = fmt.Sprintf(" copy %d", n)
	}
	for len(stem+suffix+ext) > 255 && len(stem) > 0 {
		_, size := utf8.DecodeLastRuneInString(stem)
		stem = stem[:len(stem)-size]
	}
	if stem == "" && ext != "" {
		return withCopySuffix(name, "", n)
	}
	return stem + suffix + ext
}

func exclusiveWorkspaceFile(root *os.Root, path string, mode os.FileMode, r io.Reader) (os.FileInfo, error) {
	f, err := root.OpenFile(filepath.FromSlash(path), os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return nil, err
	}
	_, err = io.Copy(f, r)
	info, statErr := f.Stat()
	closeErr := f.Close()
	if err = errors.Join(err, statErr, closeErr); err != nil {
		if actual, e := root.Lstat(path); e == nil && info != nil && os.SameFile(actual, info) {
			_ = root.Remove(path)
		}
		return nil, err
	}
	return info, nil
}

func duplicateWorkspaceFile(root *os.Root, path, target string, info os.FileInfo) (string, error) {
	if !info.Mode().IsRegular() {
		return "", errors.New("请选择普通文件")
	}
	source, err := root.Open(path)
	if err != nil {
		return "", err
	}
	defer source.Close()
	if actual, err := source.Stat(); err != nil || !os.SameFile(info, actual) {
		return "", ErrWorkspaceFileStale
	}
	dir, err := workspaceDirectory(root, target)
	if err != nil {
		return "", err
	}
	dir.Close()
	name := filepath.Base(path)
	for i := 0; i < 10000; i++ {
		candidate := name
		if i > 0 {
			candidate = copyCandidate(name, i)
		}
		out := filepath.ToSlash(filepath.Join(target, candidate))
		if _, err := validateRelativeGitPath(out); err != nil {
			return "", err
		}
		_, err := exclusiveWorkspaceFile(root, out, info.Mode().Perm(), source)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		return out, err
	}
	return "", errors.New("找不到可用的文件名")
}

func moveWorkspaceItem(root *os.Root, path, target string) error {
	if _, err := validateRelativeGitPath(target); err != nil {
		return err
	}
	if target == path || strings.HasPrefix(target, path+"/") {
		return errors.New("无法将文件夹移入自身")
	}
	from, err := workspaceDirectory(root, filepath.ToSlash(filepath.Dir(path)))
	if err != nil {
		return err
	}
	defer from.Close()
	to, err := workspaceDirectory(root, filepath.ToSlash(filepath.Dir(target)))
	if err != nil {
		return err
	}
	defer to.Close()
	return moveExclusive(from, filepath.Base(path), to, filepath.Base(target))
}

// SaveWorkspaceDraftBeforeTrash checks both the selected item and the draft's
// original text. Atomic replacement changes the version of the file and its
// parent directory, so the next save or trash must use the updated version.
func (s *AppService) SaveWorkspaceDraftBeforeTrash(ctx context.Context, scope WorkspaceFileScope, action WorkspaceFileAction, path, expected, content string) (string, error) {
	if action.Kind != "trash" || action.UndoCreate || (path != action.Path && !strings.HasPrefix(path, action.Path+"/")) {
		return "", ErrWorkspaceFileStale
	}
	if _, err := validateRelativeGitPath(path); err != nil {
		return "", err
	}
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	root, err := p.writableRoot(ctx, scope)
	if err != nil {
		return "", err
	}
	defer root.Close()
	before, err := workspaceItem(root, action.Path)
	if err != nil || entryVersion(before, root.Name(), action.Path) != action.Version {
		return "", ErrWorkspaceFileStale
	}
	var saved os.FileInfo
	identity, err := automationIdentity(scope.Path, scope.Path)
	if err != nil {
		return "", err
	}
	if err := s.saveWorkspaceTextLocked(ctx, scope.Path, path, expected, content, &saved, &EditorScope{scope, identity}); err != nil {
		return "", err
	}
	after, err := workspaceItem(root, action.Path)
	if err != nil {
		return "", err
	}
	if before.IsDir() {
		if !os.SameFile(before, after) {
			return "", ErrWorkspaceFileStale
		}
	} else if saved == nil || !sameFileVersion(saved, after) {
		return "", ErrWorkspaceFileStale
	}
	return entryVersion(after, root.Name(), action.Path), nil
}

func (s *AppService) EditWorkspaceItem(ctx context.Context, scope WorkspaceFileScope, action WorkspaceFileAction) (WorkspaceFileResult, error) {
	s.Projects.Mu.Lock()
	epoch := s.Projects.selectionEpoch(ctx)
	s.Projects.Mu.Unlock()
	result, err := editWorkspaceItem(s, ctx, scope, action, mygo.Shell.TrashItemResult, &epoch)
	if !errors.Is(err, errTrashUnavailable) || action.UndoCreate || ctx.Err() != nil || mygo.CallerWindow(ctx) == nil {
		return result, err
	}
	// A permanent retry is bound to the failed action. Repeat all identity
	// and project checks after the user explicitly accepts in this WebView.
	accepted, err := s.confirmWorkspace(ctx, scope.Path, "delete", action.Path)
	if err != nil {
		return result, err
	}
	if !accepted {
		return WorkspaceFileResult{Cancelled: true}, nil
	}
	return editWorkspaceItem(s, ctx, scope, action, nil, &epoch)
}

var errTrashUnavailable = errors.New("无法移到废纸篓")

func EditWorkspaceItem(s *AppService, ctx context.Context, scope WorkspaceFileScope, action WorkspaceFileAction, trash func(string) (string, error)) (WorkspaceFileResult, error) {
	if trash == nil {
		return WorkspaceFileResult{}, errTrashUnavailable
	}
	return editWorkspaceItem(s, ctx, scope, action, trash, nil)
}

func editWorkspaceItem(s *AppService, ctx context.Context, scope WorkspaceFileScope, action WorkspaceFileAction, trash func(string) (string, error), epoch *uint64) (WorkspaceFileResult, error) {
	var result WorkspaceFileResult
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if epoch != nil && p.selectionEpoch(ctx) != *epoch {
		return result, errWorkspaceChanged
	}
	root, err := p.writableRoot(ctx, scope)
	if err != nil {
		return result, err
	}
	defer root.Close()
	path, err := validateRelativeGitPath(action.Path)
	if err != nil {
		return result, err
	}
	if action.Kind == "create-file" || action.Kind == "create-folder" {
		if err := createWorkspaceParents(root, path); err != nil {
			return result, err
		}
	}
	parent, err := workspaceDirectory(root, filepath.ToSlash(filepath.Dir(path)))
	if err != nil {
		return result, err
	}
	defer parent.Close()
	switch action.Kind {
	case "create-file":
		_, err = exclusiveWorkspaceFile(root, path, 0666, strings.NewReader(initialWorkspaceContent(path)))
	case "create-folder":
		err = root.Mkdir(path, 0777)
	case "restore":
		at := slices.IndexFunc(p.trash, func(row trashedWorkspaceItem) bool {
			return row.id == action.Version && row.owner == workspaceWindowID(ctx) && row.scope == scope && row.path == path
		})
		if at < 0 {
			return result, errors.New("此项已无法撤销")
		}
		row := p.trash[at]
		info, e := os.Lstat(row.trashPath)
		if e != nil || !sameFileVersion(info, row.info) {
			return result, ErrWorkspaceFileStale
		}
		err = restoreTrashedItem(row.trashPath, parent, filepath.Base(path))
		if err == nil {
			p.trash = slices.Delete(p.trash, at, at+1)
		}
	case "move", "duplicate", "trash":
		info, e := workspaceItem(root, path)
		if e != nil {
			return result, e
		}
		if action.Version == "" || entryVersion(info, root.Name(), path) != action.Version {
			return result, ErrWorkspaceFileStale
		}
		if info.IsDir() {
			if _, e := root.Lstat(filepath.Join(path, ".git")); !errors.Is(e, os.ErrNotExist) {
				return result, errors.New("不支持移动或删除嵌套仓库")
			}
			for _, project := range p.Paths {
				if rel, e := filepath.Rel(filepath.Join(root.Name(), path), project); e == nil && filepath.IsLocal(rel) {
					return result, errors.New("文件夹中有已打开的项目")
				}
			}
		}
		switch action.Kind {
		case "move":
			err = moveWorkspaceItem(root, path, action.Target)
			path = action.Target
		case "duplicate":
			path, err = duplicateWorkspaceFile(root, path, action.Target, info)
		case "trash":
			if action.UndoCreate && !pristineWorkspaceItem(root, path, info) {
				return result, ErrWorkspaceFileStale
			}
			if trash == nil {
				return WorkspaceFileResult{Path: path}, root.RemoveAll(filepath.FromSlash(path))
			}
			owner := workspaceWindowID(ctx)
			// Native trash runs on the UI thread. Do not keep the project mutex while
			// waiting for it (a window close callback can also need this mutex).
			p.Mu.Unlock()
			moved, e := trash(filepath.Join(root.Name(), path))
			p.Mu.Lock()
			if e != nil {
				return result, fmt.Errorf("%w：%w", errTrashUnavailable, e)
			}
			result.Path = path
			if actual, e := os.Lstat(moved); e == nil && os.SameFile(info, actual) {
				result.RestoreID = rand.Text()
				p.trash = append(p.trash, trashedWorkspaceItem{result.RestoreID, owner, scope, path, moved, actual})
				if len(p.trash) > 100 {
					p.trash = slices.Delete(p.trash, 0, len(p.trash)-100)
				}
			}
			return result, nil
		}
	default:
		return result, errors.New("未知的文件操作")
	}
	if errors.Is(err, os.ErrExist) {
		return result, errors.New("已存在同名文件或文件夹")
	}
	if err != nil {
		return result, err
	}
	result.Path = path
	if info, e := root.Lstat(path); e == nil {
		result.Version = entryVersion(info, root.Name(), path)
	}
	return result, nil
}
