package backend

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/egoist/mygo"
)

type WorkspaceDrop struct {
	Token string `json:"token"`
	X     int    `json:"x"`
	Y     int    `json:"y"`
}

var WorkspaceFilesDropped = mygo.NewEvent[WorkspaceDrop]("workspace-files-dropped")

type pendingDrop struct {
	token, project, branch string
	epoch                  uint64
	paths                  []string
	expires                time.Time
}

type explorerAccess struct {
	mu      sync.Mutex
	drops   map[int]pendingDrop
	links   map[explorerLinkKey]explorerLink
	pending map[int]pendingConfirmation
}

func (s *AppService) watchExplorer(window *mygo.Window) {
	a, p := &s.explorer, s.Projects
	id := window.ID()
	window.OnFileDrop(func(event *mygo.FileDropEvent) {
		p.Mu.Lock()
		project := p.WindowPath(id)
		branch := p.knownBranch[project]
		epoch := p.selectionRevision[p.selectionOwner(id)]
		p.Mu.Unlock()
		if project == "" {
			return
		}
		token := a.recordDrop(id, WorkspaceFileScope{Path: project, Branch: branch}, epoch, event.Paths)
		_ = WorkspaceFilesDropped.Emit(window, WorkspaceDrop{Token: token, X: event.X, Y: event.Y})
	})
	reset := func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		delete(a.drops, id)
		if pending, ok := a.pending[id]; ok {
			delete(a.pending, id)
			pending.answer <- false
		}
		for k := range a.links {
			if k.window == id {
				delete(a.links, k)
			}
		}
	}
	window.OnClosed(reset)
	window.Page().OnDOMReady(reset)
}

// Only native drops grant a one-use read. A renderer never supplies source paths.
func RecordWorkspaceDrop(s *AppService, id int, scope WorkspaceFileScope, paths []string) string {
	p := s.Projects
	p.Mu.Lock()
	epoch := p.selectionRevision[p.selectionOwner(id)]
	p.Mu.Unlock()
	return s.explorer.recordDrop(id, scope, epoch, paths)
}

func (a *explorerAccess) recordDrop(id int, scope WorkspaceFileScope, epoch uint64, paths []string) string {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.drops == nil {
		a.drops = make(map[int]pendingDrop)
	}
	token := rand.Text()
	a.drops[id] = pendingDrop{token: token, project: scope.Path, branch: scope.Branch, epoch: epoch, paths: append([]string(nil), paths...), expires: time.Now().Add(30 * time.Second)}
	return token
}

type WorkspaceImportResult struct {
	Imported []string `json:"imported"`
	Failures []string `json:"failures"`
}

func (s *AppService) ImportWorkspaceDrop(ctx context.Context, scope WorkspaceFileScope, dir, token string) (WorkspaceImportResult, error) {
	result := WorkspaceImportResult{Imported: []string{}, Failures: []string{}}
	id := workspaceWindowID(ctx)
	a := &s.explorer
	a.mu.Lock()
	drop, ok := a.drops[id]
	if ok && drop.token == token {
		delete(a.drops, id)
	}
	a.mu.Unlock()
	s.Projects.Mu.Lock()
	epoch := s.Projects.selectionEpoch(ctx)
	s.Projects.Mu.Unlock()
	if !ok || drop.epoch != epoch || drop.token != token || time.Now().After(drop.expires) || drop.project != scope.Path || drop.branch != scope.Branch {
		return result, errors.New("拖入的文件已失效，请重新拖入")
	}
	size := 0
	for _, path := range drop.paths {
		size += len(path)
	}
	if len(drop.paths) > 256 || size > 256<<10 {
		return result, errors.New("拖入的文件过多或路径过长")
	}
	if dir != "" {
		if _, err := validateRelativeGitPath(dir); err != nil {
			return result, err
		}
	}
	for _, source := range drop.paths {
		if ctx.Err() != nil {
			return result, ctx.Err()
		}
		path, err := s.Projects.importOne(ctx, scope, dir, source, epoch)
		if err != nil {
			result.Failures = append(result.Failures, fmt.Sprintf("%s：%s", filepath.Base(source), err))
			if errors.Is(err, errWorkspaceChanged) || errors.Is(err, ErrRemoteBusy) {
				break
			}
		} else {
			result.Imported = append(result.Imported, path)
		}
	}
	return result, nil
}

func importCandidate(name string, directory bool, n int) string {
	if n == 0 {
		return name
	}
	if directory {
		switch strings.ToLower(filepath.Ext(name)) {
		case ".app", ".appiconset", ".bundle", ".colorset", ".framework", ".imageset", ".lproj", ".playground", ".rtfd", ".xcassets", ".xcdatamodeld", ".xcframework", ".xcodeproj", ".xcworkspace":
		default:
			return withCopySuffix(name, "", n)
		}
	}
	return copyCandidate(name, n)
}

func (p *ProjectStore) importOne(ctx context.Context, scope WorkspaceFileScope, dir, source string, epoch uint64) (string, error) {
	if !filepath.IsAbs(source) || !utf8.ValidString(source) || filepath.Clean(source) != source {
		return "", errors.New("拖入的路径无效")
	}
	name := filepath.Base(source)
	if _, err := validateRelativeGitPath(name); err != nil {
		return "", err
	}
	info, err := os.Lstat(source)
	if err != nil {
		return "", err
	}
	if !info.IsDir() && !info.Mode().IsRegular() {
		return "", errors.New("不能导入符号链接或特殊文件")
	}
	p.Mu.Lock()
	if epoch != p.selectionEpoch(ctx) {
		p.Mu.Unlock()
		return "", errWorkspaceChanged
	}
	root, err := p.writableRoot(ctx, scope)
	p.Mu.Unlock()
	if err != nil {
		return "", err
	}
	defer root.Close()
	destination, err := workspaceDirectory(root, dir)
	if err != nil {
		return "", err
	}
	defer destination.Close()
	destInfo, err := destination.Stat()
	if err != nil {
		return "", err
	}
	if info.IsDir() {
		resolved, e := filepath.EvalSymlinks(source)
		if e != nil {
			return "", e
		}
		if rel, e := filepath.Rel(resolved, filepath.Join(root.Name(), dir)); e == nil && filepath.IsLocal(rel) {
			return "", errors.New("不能将文件夹导入自身或子目录")
		}
	}
	base := filepath.FromSlash(dir)
	if base == "" {
		base = "."
	}
	dest, err := root.OpenRoot(base)
	if err != nil {
		return "", err
	}
	defer dest.Close()
	if actual, e := dest.Stat("."); e != nil || !os.SameFile(actual, destInfo) {
		return "", ErrWorkspaceFileStale
	}
	// Stage inside the target filesystem so failures never publish a partial file or tree.
	stage := ".work-import-" + rand.Text()
	if err := dest.Mkdir(stage, 0700); err != nil {
		return "", err
	}
	defer dest.RemoveAll(stage)
	staged, err := dest.OpenRoot(stage)
	if err != nil {
		return "", err
	}
	defer staged.Close()
	if err := copyImportSource(ctx, source, info, staged); err != nil {
		return "", err
	}
	from, err := staged.Open(".")
	if err != nil {
		return "", err
	}
	defer from.Close()
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if epoch != p.selectionEpoch(ctx) {
		return "", errWorkspaceChanged
	}
	current, err := p.writableRoot(ctx, scope)
	if err != nil {
		return "", err
	}
	defer current.Close()
	target, err := workspaceDirectory(current, dir)
	if err != nil {
		return "", err
	}
	defer target.Close()
	if actual, e := target.Stat(); e != nil || !os.SameFile(actual, destInfo) {
		return "", ErrWorkspaceFileStale
	}
	for n := 0; n < 10000; n++ {
		candidate := importCandidate(name, info.IsDir(), n)
		if err := moveExclusive(from, "item", target, candidate); errors.Is(err, os.ErrExist) {
			continue
		} else if err != nil {
			return "", err
		}
		return filepath.ToSlash(filepath.Join(dir, candidate)), nil
	}
	return "", errors.New("找不到可用的文件名")
}

func copyImportSource(ctx context.Context, source string, info os.FileInfo, dest *os.Root) error {
	if !info.IsDir() {
		file, err := os.Open(source)
		if err != nil {
			return err
		}
		defer file.Close()
		return importRegularFile(ctx, file, info, dest, "item")
	}
	src, err := os.OpenRoot(source)
	if err != nil {
		return err
	}
	defer src.Close()
	if actual, e := src.Stat("."); e != nil || !os.SameFile(info, actual) {
		return ErrWorkspaceFileStale
	}
	return fs.WalkDir(src.FS(), ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if path != "." {
			if _, e := validateRelativeGitPath(path); e != nil || !utf8.ValidString(path) {
				return errors.New("不能导入 Git 内部目录或无效路径")
			}
		}
		target := filepath.Join("item", filepath.FromSlash(path))
		stat, err := entry.Info()
		if err != nil {
			return err
		}
		if stat.IsDir() {
			return dest.Mkdir(target, 0777)
		}
		if !stat.Mode().IsRegular() {
			return errors.New("不能导入包含符号链接或特殊文件的目录")
		}
		file, err := src.Open(filepath.FromSlash(path))
		if err != nil {
			return err
		}
		defer file.Close()
		return importRegularFile(ctx, file, stat, dest, target)
	})
}

type contextFileReader struct {
	ctx  context.Context
	file *os.File
}

func (r contextFileReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.file.Read(p)
}

func importRegularFile(ctx context.Context, file *os.File, info os.FileInfo, dest *os.Root, name string) error {
	opened, err := file.Stat()
	if err != nil || !opened.Mode().IsRegular() || !sameFileVersion(opened, info) {
		return ErrWorkspaceFileStale
	}
	copy, err := exclusiveWorkspaceFile(dest, name, info.Mode().Perm(), io.LimitReader(contextFileReader{ctx, file}, info.Size()))
	if err != nil {
		return err
	}
	if after, e := file.Stat(); e != nil || !sameFileVersion(after, info) || copy.Size() != info.Size() {
		return ErrWorkspaceFileStale
	}
	return ctx.Err()
}
