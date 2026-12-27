package backend

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"github.com/egoist/mygo"
)

// Only paths returned by this window's native picker (including its nested
// repository review) may be registered by the browse action. A cancelled or
// stale review never broadens the list of authorized workspace directories.
type projectPicker struct {
	folders map[string]os.FileInfo
	Parent  string
}

type ProjectCandidate struct {
	Path         string   `json:"path"`
	Git          bool     `json:"git"`
	Repositories []string `json:"repositories"`
}

type ProjectLocation struct {
	CreateParent  string `json:"createParent"`
	CloneParent   string `json:"cloneParent"`
	GitAvailable  bool   `json:"gitAvailable"`
	EnclosingRepo string `json:"enclosingRepo"`
}

type ProjectAdmission struct {
	Kind   string   `json:"kind"`
	Paths  []string `json:"paths"`
	Parent string   `json:"parent"`
	Name   string   `json:"name"`
	URL    string   `json:"url"`
}

type ProjectAdmissionResult struct {
	Workspace       Workspace `json:"workspace"`
	Conflict        string    `json:"conflict"`
	SuggestedName   string    `json:"suggestedName"`
	OtherRepository bool      `json:"otherRepository"`
}

func (p *ProjectStore) Picker(id int) *projectPicker {
	if p.pickers == nil {
		p.pickers = make(map[int]*projectPicker)
	}
	if p.pickers[id] == nil {
		p.pickers[id] = &projectPicker{}
	}
	return p.pickers[id]
}

func projectLocation(ctx context.Context, parent string) ProjectLocation {
	var loc ProjectLocation
	if home, err := os.UserHomeDir(); err == nil && filepath.IsAbs(home) {
		loc.CloneParent = filepath.Join(home, appSlug)
		loc.CreateParent = filepath.Join(loc.CloneParent, "projects")
	}
	if parent != "" {
		loc.CreateParent, loc.CloneParent = parent, parent
	}
	_, err := exec.LookPath(gitExecutable())
	loc.GitAvailable = err == nil
	if loc.GitAvailable && loc.CreateParent != "" {
		dir := loc.CreateParent
		for !ValidDirectory(dir) && dir != filepath.Dir(dir) {
			dir = filepath.Dir(dir)
		}
		loc.EnclosingRepo, _ = Git(ctx, dir, "rev-parse", "--show-toplevel")
	}
	return loc
}

// A cancelled parent picker is distinct from choosing the default location.
func (s *AppService) ProjectLocation(ctx context.Context, browse bool) (ProjectLocation, error) {
	if !browse {
		return projectLocation(ctx, ""), nil
	}
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: mygo.CallerWindow(ctx), Title: "选择父文件夹...", ButtonLabel: "选择文件夹", Directory: true})
	if err != nil {
		return ProjectLocation{}, errors.New("无法打开文件夹选择器")
	}
	if len(paths) == 0 {
		return ProjectLocation{}, nil
	}
	s.Projects.Mu.Lock()
	s.Projects.Picker(workspaceWindowID(ctx)).Parent = paths[0]
	s.Projects.Mu.Unlock()
	return projectLocation(ctx, paths[0]), nil
}

func (s *AppService) PickProjectFolders(ctx context.Context) ([]ProjectCandidate, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: mygo.CallerWindow(ctx), Title: "选择项目文件夹", ButtonLabel: "打开项目", Directory: true, Multiple: true})
	if err != nil {
		return nil, errors.New("无法打开文件夹选择器")
	}
	return s.Projects.ReviewFolders(ctx, paths)
}

func (p *ProjectStore) ReviewFolders(ctx context.Context, paths []string) ([]ProjectCandidate, error) {
	id := workspaceWindowID(ctx)
	picked := make(map[string]os.FileInfo)
	candidates := []ProjectCandidate{}
	for _, path := range paths {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if !ValidDirectory(path) {
			return nil, errors.New("项目目录不存在，请重新选择")
		}
		real, err := CanonicalPath(path)
		if err != nil {
			return nil, err
		}
		if _, ok := picked[real]; ok {
			continue
		}
		info, err := os.Stat(real)
		if err != nil {
			return nil, err
		}
		_, err = worktreeRoot(ctx, real)
		candidate := ProjectCandidate{Path: real, Git: err == nil, Repositories: []string{}}
		if candidate.Git || len(paths) == 1 {
			picked[real] = info
		}
		// A batch skips non-Git folders. Each needs its own confirmation.
		if !candidate.Git && len(paths) == 1 {
			for _, repo := range nestedProjectFolders(ctx, real) {
				if stat, e := os.Stat(repo); e == nil && stat.IsDir() {
					picked[repo] = stat
					candidate.Repositories = append(candidate.Repositories, repo)
				}
			}
		}
		candidates = append(candidates, candidate)
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	p.Mu.Lock()
	defer p.Mu.Unlock()
	p.Picker(id).folders = picked
	return candidates, nil
}

// Orca's local admission scan stops at the first repository on each path,
// ignores build output and directory links, and goes at most three levels deep.
func nestedProjectFolders(ctx context.Context, root string) []string {
	type folder struct {
		dir   string
		depth int
		rules []projectIgnoreRule
	}
	pending := []folder{{dir: root}}
	repos := []string{}
	for len(pending) > 0 && len(repos) < 100 && ctx.Err() == nil {
		next := pending[0]
		pending = pending[1:]
		entries, err := os.ReadDir(next.dir)
		if err != nil {
			continue
		}
		rules := projectIgnoreRules(next.dir, next.rules)
		for _, entry := range entries {
			if ctx.Err() != nil || len(repos) >= 100 {
				break
			}
			name := entry.Name()
			if !entry.IsDir() || entry.Type()&os.ModeSymlink != 0 || next.depth > 0 && strings.HasPrefix(name, ".") {
				continue
			}
			switch name {
			case ".git", ".svn", ".hg", ".jj", ".sl", ".repo", "CVS", "node_modules", ".next", "dist", "build", ".cache", "vendor", "__pycache__", ".turbo", ".parcel-cache":
				continue
			}
			child := filepath.Join(next.dir, name)
			if projectIgnored(rules, child) {
				continue
			}
			if _, err := os.Lstat(filepath.Join(child, ".git")); err == nil {
				if _, err := worktreeRoot(ctx, child); err == nil {
					repos = append(repos, child)
					continue
				}
			}
			if next.depth < 2 {
				pending = append(pending, folder{child, next.depth + 1, rules})
			}
		}
	}
	return repos
}

func projectNameValid(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsAny(name, "/\\\x00\r\n") && filepath.IsLocal(name) && filepath.Base(name) == name && !strings.EqualFold(name, ".git")
}

func (s *AppService) AdmitWorkspaceProjects(ctx context.Context, request ProjectAdmission, progress *mygo.Channel[ProjectCloneProgress]) (ProjectAdmissionResult, error) {
	p := s.Projects
	id := workspaceWindowID(ctx)
	var result ProjectAdmissionResult
	p.Mu.Lock()
	picker := *p.Picker(id)
	p.Mu.Unlock()
	var paths []string
	switch request.Kind {
	case "browse":
		if len(request.Paths) == 0 || len(request.Paths) > MaxRecentProjects {
			return result, errors.New("请选择要添加的项目，或减少一次导入的项目数")
		}
		for _, path := range request.Paths {
			before := picker.folders[path]
			after, err := os.Lstat(path)
			if before == nil || err != nil || !after.IsDir() || !os.SameFile(before, after) {
				return result, errors.New("所选文件夹已变化，请重新选择")
			}
			if !slices.Contains(paths, path) {
				paths = append(paths, path)
			}
		}
	case "git", "folder", "clone":
		parent := strings.TrimSpace(request.Parent)
		if !filepath.IsAbs(parent) {
			return result, errors.New("父文件夹必须是绝对路径")
		}
		if request.Kind != "clone" && parent != picker.Parent && parent != projectLocation(ctx, "").CreateParent {
			return result, errors.New("请从文件夹选择器选择父文件夹")
		}
		path, err := p.prepareProject(ctx, request, &result, progress)
		if err != nil || result.Conflict != "" {
			return result, err
		}
		paths = []string{path}
	default:
		return result, errors.New("未知项目类型")
	}
	workspace, err := p.registerProjects(ctx, paths)
	if err == nil && request.Kind == "browse" {
		p.Mu.Lock()
		delete(p.pickers, id)
		p.Mu.Unlock()
	}
	result.Workspace = workspace
	return result, err
}

// Publish the entire batch in one write. Only the first chosen project becomes
// active, and only in the requesting window.
func (p *ProjectStore) registerProjects(ctx context.Context, paths []string) (Workspace, error) {
	if len(paths) == 0 {
		return Workspace{}, errors.New("请选择要添加的项目")
	}
	branches := map[string]string{}
	for _, path := range paths {
		if !ValidDirectory(path) {
			return Workspace{}, errors.New("项目目录不存在，请重新选择")
		}
		branches[path], _ = CurrentBranch(ctx, path)
	}
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if err := ctx.Err(); err != nil {
		return Workspace{}, err
	}
	if p.remotePath != "" {
		return Workspace{}, ErrRemoteBusy
	}
	id := workspaceWindowID(ctx)
	next := []string{}
	for _, path := range paths {
		if !slices.Contains(p.Paths, path) && !slices.Contains(next, path) {
			next = append(next, path)
		}
	}
	next = append(next, p.Paths...)
	if len(next) > MaxRecentProjects {
		return Workspace{}, fmt.Errorf("已达到 %d 个最近项目的上限，请先移除不使用的项目", MaxRecentProjects)
	}
	current := paths[0]
	_, secondary := p.WindowPaths[id]
	if secondary {
		current = p.Current
	}
	previous := p.Dismissed
	if len(previous) > 0 {
		remove := map[string]bool{}
		for _, path := range paths {
			remove[ProjectFingerprint(path)] = true
		}
		p.Dismissed = slices.DeleteFunc(slices.Clone(previous), func(item string) bool { return remove[item] })
	}
	if err := p.SaveSelection(next, current); err != nil {
		p.Dismissed = previous
		return Workspace{}, errors.New("无法保存最近项目，请检查配置目录权限")
	}
	if p.WindowPath(id) != paths[0] {
		p.bumpSelection(id)
	}
	p.Paths, p.Current = next, current
	if secondary {
		p.WindowPaths[id] = paths[0]
	}
	if p.knownBranch == nil {
		p.knownBranch = make(map[string]string)
	}
	for path, branch := range branches {
		p.knownBranch[path] = branch
	}
	return p.selection(ctx, false), nil
}
