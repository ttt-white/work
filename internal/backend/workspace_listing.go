package backend

import (
	"bufio"
	"context"
	"errors"
	"io"
	"iter"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/cases"
	"golang.org/x/text/language"
	"golang.org/x/text/unicode/norm"
)

const (
	maxExplorerFiles        = 100000
	maxExplorerListingBytes = 16 << 20
)

type ExplorerFiles struct {
	Paths     []string `json:"paths"`
	Ignored   []string `json:"ignored"`
	Truncated bool     `json:"truncated"`
}

func workspaceTemporaryName(name string) bool {
	return strings.HasPrefix(name, ".work-save-") || strings.HasPrefix(name, ".work-import-")
}

// Orca's quick-open listing is shared with name search. The tree itself is
// unfiltered, so generated directories remain available for manual browsing.
var explorerGeneratedDirs = []string{
	".git", ".jj", ".next", ".nuxt", ".cache", ".stably", ".vscode", ".idea", ".yarn", ".pnpm-store", ".terraform", ".docker", ".husky", ".npm", ".npm-global", ".gvfs", ".local/share", "node_modules",
}

func explorerGeneratedPath(path string) bool {
	for _, dir := range explorerGeneratedDirs {
		if path == dir || strings.HasSuffix(path, "/"+dir) {
			return true
		}
	}
	return false
}

// The explorer's Find in Folder action emits a single anchored folder/**
// pattern. Pass that prefix to Git before applying the full matcher. For
// other globs and Unicode aliases, let the matcher handle all spellings.
func textSearchDirectory(root *os.Root, include string) string {
	pattern := strings.TrimSpace(include)
	path, ok := strings.CutSuffix(pattern, "/**")
	path = strings.TrimPrefix(path, "./")
	if !ok || path == "" || strings.ContainsAny(path, "\\*?[]{},!") || len(path) != utf8.RuneCountInString(path) || !SearchablePath(path) {
		return ""
	}
	if _, err := validateRelativeGitPath(path); err != nil {
		return ""
	}
	dir, err := workspaceDirectory(root, path)
	if err != nil {
		return ""
	}
	dir.Close()
	return path
}

// Sibling files share a checked directory descriptor. Path components are
// verified once per directory, and file reads never follow an ancestor that
// is swapped out after that verification.
type searchDirectory struct {
	root, current *os.Root
	parent        string
}

func (d *searchDirectory) close() {
	if d.current != nil && d.current != d.root {
		d.current.Close()
	}
	d.current = nil
}

func (d *searchDirectory) file(path string) (*os.Root, string, os.FileInfo) {
	parent, name := filepath.Split(filepath.FromSlash(path))
	if d.current == nil || d.parent != parent {
		d.close()
		d.parent = parent
		if parent == "" {
			d.current = d.root
		} else {
			relative := filepath.ToSlash(filepath.Clean(parent))
			checked, err := workspaceDirectory(d.root, relative)
			if err != nil {
				return nil, "", nil
			}
			info, err := checked.Stat()
			checked.Close()
			if err != nil || !info.IsDir() {
				return nil, "", nil
			}
			child, err := d.root.OpenRoot(filepath.FromSlash(relative))
			if err != nil {
				return nil, "", nil
			}
			actual, err := child.Stat(".")
			if err != nil || !os.SameFile(info, actual) {
				child.Close()
				return nil, "", nil
			}
			d.current = child
		}
	}
	info, err := d.current.Lstat(name)
	if err != nil || !info.Mode().IsRegular() {
		return nil, "", nil
	}
	return d.current, name, info
}

// Keep the matcher local to this scan. The same lowercasing, whitespace
// splitting and composed fallback are used in prepareSearchNames.
type explorerFileFilter struct {
	text *workspaceTextMatcher
	name func(string) bool
}

func (f explorerFileFilter) accepts(path string) bool {
	return (f.text == nil || f.text.accepts(path)) && (f.name == nil || f.name(path))
}

func explorerNameFilter(query string) (explorerFileFilter, error) {
	if len(query) > 2048 || !utf8.ValidString(query) || strings.IndexByte(query, 0) >= 0 {
		return explorerFileFilter{}, errors.New("文件名筛选内容无效或超过 2 KB")
	}
	tokens := strings.FieldsFunc(query, func(r rune) bool { return r == '\ufeff' || r != '\u0085' && unicode.IsSpace(r) })
	if len(tokens) == 0 {
		return explorerFileFilter{}, errors.New("请输入文件名")
	}
	lower := cases.Lower(language.Und)
	composed := make([]string, len(tokens))
	for i, token := range tokens {
		tokens[i] = lower.String(token)
		if len(token) != utf8.RuneCountInString(token) {
			composed[i] = norm.NFC.String(tokens[i])
		}
	}
	return explorerFileFilter{name: func(path string) bool {
		folded := lower.String(path)
		normalized := ""
		for i, token := range tokens {
			if strings.Contains(folded, token) {
				continue
			}
			if composed[i] == "" {
				return false
			}
			if normalized == "" {
				normalized = norm.NFC.String(folded)
			}
			if !strings.Contains(normalized, composed[i]) {
				return false
			}
		}
		return true
	}}, nil
}

// Only an explicit name or text search walks an ordinary folder. Walk in
// batches and bound depth, so even a filtered scan has no unbounded queue.
func explorerDiskListing(ctx context.Context, root *os.Root, relative string, dotfiles bool, filter explorerFileFilter) (ExplorerFiles, error) {
	result := ExplorerFiles{Paths: []string{}, Ignored: []string{}}
	bytes, visited := 0, 0
	var walk func(string) (bool, error)
	walk = func(dir string) (bool, error) {
		if ctx.Err() != nil {
			return false, ctx.Err()
		}
		folder, err := workspaceDirectory(root, dir)
		if err != nil {
			if dir == relative {
				return false, err
			}
			result.Truncated = true
			return true, nil
		}
		defer folder.Close()
		for {
			entries, readErr := folder.ReadDir(256)
			for _, entry := range entries {
				if ctx.Err() != nil {
					return false, ctx.Err()
				}
				visited++
				if filter.name == nil && visited > 2*maxExplorerFiles {
					result.Truncated = true
					return false, nil
				}
				name := entry.Name()
				if !dotfiles && strings.HasPrefix(name, ".") || workspaceTemporaryName(name) || strings.EqualFold(name, ".git") || strings.Contains(name, "\\") || !utf8.ValidString(name) || entry.Type()&os.ModeSymlink != 0 {
					continue
				}
				path := filepath.ToSlash(filepath.Join(dir, name))
				if strings.EqualFold(name, ".jj") || filter.text == nil && explorerGeneratedPath(path) {
					continue
				}
				if entry.IsDir() {
					if strings.Count(path, "/") >= 64 {
						result.Truncated = true
						continue
					}
					if ok, e := walk(path); !ok {
						return false, e
					}
				} else if entry.Type().IsRegular() && filter.accepts(path) {
					bytes += len(path) + 1
					if len(result.Paths) >= maxExplorerFiles || bytes > maxExplorerListingBytes {
						result.Truncated = true
						return false, nil
					}
					result.Paths = append(result.Paths, path)
				}
			}
			if readErr != nil {
				if !errors.Is(readErr, io.EOF) {
					result.Truncated = true
				}
				return true, ctx.Err()
			}
		}
	}
	_, err := walk(relative)
	return result, err
}

var errExplorerListingCapped = errors.New("文件清单已达上限")

// Stop Git immediately when the consumer has enough paths. An initial
// listing is bounded at input too. A filtered scan bounds only the returned
// matches, otherwise a filename beyond the original cutoff stays invisible.
func explorerGitPaths(ctx context.Context, dir string, filtered bool, args ...string) iter.Seq2[string, error] {
	return func(yield func(string, error) bool) {
		ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		cmd := workspaceGitCommand(ctx, dir, args...)
		stdout, err := cmd.StdoutPipe()
		if err != nil {
			yield("", err)
			return
		}
		if err = cmd.Start(); err != nil {
			yield("", err)
			return
		}
		defer func() {
			if cmd.ProcessState == nil {
				cancel()
				_ = stdout.Close()
				_ = cmd.Wait()
			}
		}()
		reader := bufio.NewReaderSize(stdout, 64*1024)
		size := 0
		for {
			row, err := reader.ReadSlice(0)
			if err != nil {
				if err == io.EOF && len(row) == 0 {
					err = cmd.Wait()
				}
				if err != nil {
					yield("", err)
				}
				return
			}
			size += len(row)
			if !filtered && size > maxExplorerListingBytes {
				yield("", errExplorerListingCapped)
				return
			}
			if !yield(string(row[:len(row)-1]), nil) {
				return
			}
		}
	}
}

// Read tracked and untracked paths before ignored paths. A large ignored
// dependency tree should never consume the budget for project source files.
// The index may name deleted entries, sparse paths or a symlink ancestor, so
// only return ordinary files that are still present on disk.
func explorerGitListing(ctx context.Context, root *os.Root, relative string, dotfiles, ignored bool, filter explorerFileFilter) (ExplorerFiles, error) {
	result := ExplorerFiles{Paths: []string{}, Ignored: []string{}}
	text := filter.text
	target := "."
	if relative != "" {
		dir, err := workspaceDirectory(root, relative)
		if err != nil {
			return ExplorerFiles{}, err
		}
		dir.Close()
		target = relative
	}
	listed := make(map[string]bool)
	dir := searchDirectory{root: root}
	defer dir.close()
	pathspec := []string{":(literal)" + target}
	if text == nil {
		for _, name := range explorerGeneratedDirs {
			pathspec = append(pathspec, ":(glob,exclude)**/"+name+"/**", ":(glob,exclude)**/"+name)
		}
	}
	bytes := 0
	for _, ignorePass := range []bool{false, true} {
		if ignorePass && !ignored {
			break
		}
		mode := "--cached"
		if ignorePass {
			mode = "--ignored"
		}
		args := []string{"ls-files", "-z", mode, "--others", "--exclude-standard"}
		if text != nil && ignorePass {
			// --no-empty-directory also hides ignored files under untracked
			// parents on some Git versions, even when they match the include.
			args = append(args, "--directory")
		}
		args = append(append(args, "--"), pathspec...)
		for path, err := range explorerGitPaths(ctx, root.Name(), filter.name != nil, args...) {
			if ctx.Err() != nil {
				return ExplorerFiles{}, ctx.Err()
			}
			if err != nil {
				if errors.Is(err, errExplorerListingCapped) {
					result.Truncated = true
					break
				}
				return ExplorerFiles{}, errors.New("无法读取 Git 文件列表，请刷新后重试")
			}
			if filter.name != nil && !filter.name(path) {
				continue
			}
			if path == "" || listed[path] || !utf8.ValidString(path) || !SearchablePath(strings.TrimSuffix(path, "/")) || relative != "" && !strings.HasPrefix(path, relative+"/") {
				continue
			}
			if !dotfiles && (strings.HasPrefix(path, ".") || strings.Contains(path, "/.")) {
				continue
			}
			if strings.HasSuffix(path, "/") {
				// Only an explicit glob matching the ignored directory itself
				// reopens it. A suffix such as *.ts must not walk node_modules.
				folder := strings.TrimSuffix(path, "/")
				if text == nil || !ignorePass || !text.accepts(folder) {
					continue
				}
				sub, e := explorerDiskListing(ctx, root, folder, true, filter)
				if e != nil || sub.Truncated {
					result.Truncated = true
				}
				for _, child := range sub.Paths {
					if listed[child] {
						continue
					}
					bytes += len(child) + 1
					if len(result.Paths) >= maxExplorerFiles || bytes > maxExplorerListingBytes {
						result.Truncated = true
						return result, nil
					}
					listed[child] = true
					result.Paths = append(result.Paths, child)
				}
				continue
			}
			if text != nil {
				// The text reader checks the same descriptor just before opening.
				if !text.accepts(path) {
					continue
				}
			} else if _, _, info := dir.file(path); info == nil {
				continue
			}
			bytes += len(path) + 1
			if len(result.Paths) >= maxExplorerFiles || bytes > maxExplorerListingBytes {
				result.Truncated = true
				return result, nil
			}
			listed[path] = true
			result.Paths = append(result.Paths, path)
			if ignorePass && text == nil {
				result.Ignored = append(result.Ignored, path)
			}
		}
		if result.Truncated {
			break
		}
	}
	return result, ctx.Err()
}

// ListExplorerFiles returns files actually present in the requested display root,
// including ignored paths when requested. Reuse the listing across query edits.
func (s *AppService) ListExplorerFiles(ctx context.Context, scope WorkspaceFileScope, relative string, dotfiles, ignored bool) (ExplorerFiles, error) {
	return s.listExplorerFiles(ctx, scope, relative, dotfiles, ignored, explorerFileFilter{})
}

// FilterExplorerFiles is the full-workspace fallback for a truncated listing.
func (s *AppService) FilterExplorerFiles(ctx context.Context, scope WorkspaceFileScope, relative string, dotfiles, ignored bool, query string) (ExplorerFiles, error) {
	filter, err := explorerNameFilter(query)
	if err != nil {
		return ExplorerFiles{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	return s.listExplorerFiles(ctx, scope, relative, dotfiles, ignored, filter)
}

func (s *AppService) listExplorerFiles(ctx context.Context, scope WorkspaceFileScope, relative string, dotfiles, ignored bool, filter explorerFileFilter) (ExplorerFiles, error) {
	p := s.Projects
	p.Mu.Lock()
	root, err := p.fileRoot(ctx, scope.Path)
	epoch := p.selectionEpoch(ctx)
	p.Mu.Unlock()
	if err != nil {
		return ExplorerFiles{}, err
	}
	defer root.Close()
	verify := func() bool {
		branch, detached := CurrentBranch(ctx, root.Name())
		return ctx.Err() == nil && branch == scope.Branch && detached == scope.Detached
	}
	if !verify() {
		return ExplorerFiles{}, errWorkspaceChanged
	}
	var result ExplorerFiles
	if scope.Branch != "" {
		result, err = explorerGitListing(ctx, root, relative, dotfiles, ignored, filter)
	} else {
		result, err = explorerDiskListing(ctx, root, relative, dotfiles, filter)
	}
	if err != nil {
		return ExplorerFiles{}, err
	}
	p.Mu.Lock()
	current := p.activePath(ctx) == scope.Path && epoch == p.selectionEpoch(ctx)
	p.Mu.Unlock()
	if !current || !verify() {
		return ExplorerFiles{}, errWorkspaceChanged
	}
	return result, nil
}
