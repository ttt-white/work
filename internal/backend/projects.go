package backend

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"ttjl/work/internal/appinfo"
	"ttjl/work/internal/gitcmd"

	"github.com/egoist/mygo"
)

type Project struct {
	Path   string `json:"path"`
	Name   string `json:"name"`
	Branch string `json:"branch"`
}

type Branch struct {
	Name   string `json:"name"`
	Remote bool   `json:"remote"`
}

type FileChange struct {
	ReviewVersion string `json:"reviewVersion,omitempty"`
	OldPath       string `json:"oldPath,omitempty"`
	Conflict      string `json:"conflict,omitempty"`
	Path          string `json:"path"`
	Status        string `json:"status"`
	Staged        bool   `json:"staged"`
	Added         int    `json:"added"`
	Removed       int    `json:"removed"`
}

type Workspace struct {
	LineStatsPending    bool          `json:"lineStatsPending,omitempty"`
	IsSparse            bool          `json:"isSparse,omitempty"`
	SparseDirectories   []string      `json:"sparseDirectories,omitempty"`
	GeneratedWorktreeID string        `json:"generatedWorktreeId,omitempty"`
	RenamedFrom         string        `json:"renamedFrom,omitempty"`
	IndexVersion        string        `json:"indexVersion,omitempty"`
	BranchVersion       string        `json:"branchVersion,omitempty"`
	Operation           *GitOperation `json:"operation,omitempty"`
	Path                string        `json:"path"`
	Recent              []Project     `json:"recent"`
	Branch              string        `json:"branch"`
	Detached            bool          `json:"detached"`
	Branches            []Branch      `json:"branches"`
	Files               []string      `json:"files"`
	Changes             []FileChange  `json:"changes"`
	GitWarning          string        `json:"gitWarning"`
}

// Only previously chosen directories and the launch repository can be used by the WebView.
const MaxRecentProjects = 20

type SavedProjects struct {
	GitHub             map[string]*githubSubscription  `json:"github,omitempty"`
	RetiredNames       map[string]RetiredWorktreeNames `json:"retiredNames,omitempty"`
	GeneratedWorktrees map[string]generatedWorktree    `json:"generatedWorktrees,omitempty"`
	Dismissed          []string                        `json:"dismissed,omitempty"`
	Paths              []string                        `json:"paths"`
	Current            string                          `json:"current"`
	WorktreeStatuses   map[string]WorkspaceStatus      `json:"worktreeStatuses,omitempty"`
	WorkspaceColumns   []WorkspaceColumn               `json:"workspaceColumns,omitempty"`
	DefaultStatus      WorkspaceStatus                 `json:"defaultStatus,omitempty"`
}

type ProjectStore struct {
	graphPlans         map[int]graphPlan // One outstanding Git graph confirmation per window, guarded by Mu.
	github             map[string]*githubSubscription
	githubMerging      map[githubPullKey]bool
	githubWake         chan struct{}
	remotePath         string
	remoteRebases      map[string]remoteRebase
	BranchProposals    map[string]BranchProposal
	createMu           sync.Mutex // Serialize worktree name selection and path claims across windows.
	retiredNames       map[string]RetiredWorktreeNames
	GeneratedWorktrees map[string]generatedWorktree
	pickers            map[int]*projectPicker
	preparing          map[string]bool
	Dismissed          []string // Fingerprints of explicitly removed directories, never registrations.
	blanks             map[string]blankDocument
	trash              []trashedWorkspaceItem
	Mu                 sync.Mutex
	File               string
	Paths              []string
	Current            string // Primary window's persisted selection.
	selectionRevision  map[int]uint64
	WindowPaths        map[int]string // Secondary windows share recents, not selection.
	knownBranch        map[string]string
	WorktreeStatuses   map[string]WorkspaceStatus
	listedWorktrees    map[string][]workspaceLocation
	worktreeInstances  map[string]worktreeInstance // In-memory removal guards, not persisted status IDs.
	workspaceColumns   []WorkspaceColumn
	defaultStatus      WorkspaceStatus
	Turns              map[string]int // Running turns per checkout, guarded by Mu.
	chatHandoffs       map[chatOwner]*chatHandoff
	chatRewinds        []*chatCheckpoint        // Recent local edit checkpoints, never persisted or sent to a provider.
	rewindActive       map[*chatCheckpoint]bool // False when another turn may have touched the same files.
}

func ProjectFingerprint(path string) string {
	if resolved, err := CanonicalPath(path); err == nil {
		path = resolved
	}
	digest := sha256.Sum256([]byte(filepath.Clean(path)))
	return hex.EncodeToString(digest[:])
}

func NewProjectStore() *ProjectStore {
	dir, _ := appinfo.ConfigDir()
	return newProjectStore(dir, true)
}

// Explicit profiles keep the headless host independent of desktop settings.
func newProjectStore(dir string, launchProject bool) *ProjectStore {
	p := &ProjectStore{WorktreeStatuses: make(map[string]WorkspaceStatus)}
	if dir != "" {
		p.File = filepath.Join(dir, "projects.json")
		data, _ := os.ReadFile(p.File)
		var saved SavedProjects
		if json.Unmarshal(data, &saved) != nil {
			// Older versions encoded the active project as the first path.
			_ = json.Unmarshal(data, &saved.Paths)
		}
		p.Dismissed = saved.Dismissed
		p.retiredNames = saved.RetiredNames
		p.GeneratedWorktrees = saved.GeneratedWorktrees
		if validColumns(saved.WorkspaceColumns) {
			p.workspaceColumns = saved.WorkspaceColumns
			p.defaultStatus = saved.DefaultStatus
		}
		for id, status := range saved.WorktreeStatuses {
			if len(id) == 64 && hasColumn(p.columns(), status) {
				p.WorktreeStatuses[id] = status
			}
		}
		for _, path := range saved.Paths {
			if len(p.Paths) == MaxRecentProjects {
				break
			}
			if ValidDirectory(path) && !slices.Contains(p.Paths, path) {
				p.Paths = append(p.Paths, path)
			}
		}
		p.github = registeredGitHub(saved.GitHub, p.Paths)
		if slices.Contains(p.Paths, saved.Current) {
			p.Current = saved.Current
		}
	}
	if cwd, err := os.Getwd(); launchProject && err == nil && len(p.Paths) < MaxRecentProjects && !slices.Contains(p.Dismissed, ProjectFingerprint(cwd)) {
		if _, err := os.Stat(filepath.Join(cwd, ".git")); err == nil && !slices.Contains(p.Paths, cwd) {
			p.Paths = append(p.Paths, cwd)
		}
	}
	if p.Current == "" && len(p.Paths) > 0 {
		p.Current = p.Paths[0]
	}
	return p
}

func ValidDirectory(path string) bool {
	info, err := os.Stat(path)
	return filepath.IsAbs(path) && err == nil && info.IsDir()
}

type remoteWindowKey struct{}

func workspaceWindowID(ctx context.Context) int {
	if c, ok := ctx.Value(executionCallerKey{}).(executionCaller); ok {
		return c.window
	}
	if id, ok := ctx.Value(remoteWindowKey{}).(int); ok && id < -1 {
		return id
	}
	if caller := mygo.CallerWindow(ctx); caller != nil {
		return caller.ID()
	}
	return 0
}

// These selection helpers run under p.mu. Calls without a MyGo window use
// the same persisted selection as the main window.
func (p *ProjectStore) activePath(ctx context.Context) string {
	return p.WindowPath(workspaceWindowID(ctx))
}

func (p *ProjectStore) WindowPath(windowID int) string {
	if path, secondary := p.WindowPaths[windowID]; secondary {
		return path
	}
	return p.Current
}

func (p *ProjectStore) hasSelection(path string) bool {
	if p.Current == path {
		return true
	}
	for _, selected := range p.WindowPaths {
		if selected == path {
			return true
		}
	}
	return false
}

func (p *ProjectStore) selectionOwner(id int) int {
	if _, secondary := p.WindowPaths[id]; secondary {
		return id
	}
	return 0
}
func (p *ProjectStore) bumpSelection(id int) {
	if p.selectionRevision == nil {
		p.selectionRevision = make(map[int]uint64)
	}
	p.selectionRevision[p.selectionOwner(id)]++
}
func (p *ProjectStore) selectionEpoch(ctx context.Context) uint64 {
	return p.selectionRevision[p.selectionOwner(workspaceWindowID(ctx))]
}

func (p *ProjectStore) SelectPath(windowID int, path string) error {
	if !ValidDirectory(path) {
		return errors.New("项目目录不存在，请重新选择")
	}
	if p.remotePath != "" {
		return ErrRemoteBusy
	}
	if path == p.WindowPath(windowID) {
		return nil
	}
	paths := p.Paths
	var evicted string
	if !slices.Contains(paths, path) {
		// Only registration inserts a row; don't revoke the authorization
		// of an open workspace in another window when recents reach the cap.
		if len(paths) >= MaxRecentProjects {
			idx := len(paths) - 1
			for idx >= 0 && (p.hasSelection(paths[idx]) || p.hasTurnsAt(paths[idx])) {
				idx--
			}
			if idx < 0 {
				return errors.New("打开的项目过多，请先关闭不使用的项目窗口")
			}
			evicted = paths[idx]
			paths = slices.Delete(slices.Clone(paths), idx, idx+1)
		}
		paths = append([]string{path}, paths...)
	}
	_, secondary := p.WindowPaths[windowID]
	current := p.Current
	if !secondary {
		current = path
	}
	priorDismissals := p.Dismissed
	if len(p.Dismissed) > 0 && !slices.Contains(p.Paths, path) {
		id := ProjectFingerprint(path)
		p.Dismissed = slices.DeleteFunc(slices.Clone(p.Dismissed), func(item string) bool { return id == item })
	}
	if (current != p.Current || len(paths) != len(p.Paths) || evicted != "") && p.SaveSelection(paths, current) != nil {
		p.Dismissed = priorDismissals
		return errors.New("无法保存最近项目，请检查配置目录权限")
	}
	if evicted != "" {
		p.forgetProject(evicted)
	}
	p.bumpSelection(windowID)
	p.Paths, p.Current = paths, current
	if secondary {
		p.WindowPaths[windowID] = path
	}
	return nil
}

func (p *ProjectStore) SaveSelection(paths []string, current string) error {
	if p.File == "" {
		return nil
	}
	data, err := json.Marshal(SavedProjects{
		GitHub:       registeredGitHub(p.github, paths),
		RetiredNames: p.retiredNames, GeneratedWorktrees: p.GeneratedWorktrees,
		Paths: paths, Current: current, WorktreeStatuses: p.WorktreeStatuses, Dismissed: p.Dismissed,
		WorkspaceColumns: p.workspaceColumns, DefaultStatus: p.defaultStatus,
	})
	if err != nil {
		return err
	}
	return writeAppSettings(p.File, data)
}

func writeAppSettings(path string, data []byte) error {
	return publishAppSettings(path, data, os.Rename)
}

// The caller chooses atomic replacement (Rename) or exclusive creation (Link).
func publishAppSettings(path string, data []byte, publish func(string, string) error) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".settings-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return publish(f.Name(), path)
}

func (s *AppService) ChooseProject(ctx context.Context) (Workspace, error) {
	defer s.trackPluginProjectRemovals()()
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: mygo.CallerWindow(ctx), Title: "选择项目文件夹", ButtonLabel: "打开项目", Directory: true})
	if err != nil {
		return Workspace{}, errors.New("无法打开文件夹选择器")
	}
	if len(paths) == 0 {
		return Workspace{}, nil
	}
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if err := p.SelectPath(workspaceWindowID(ctx), paths[0]); err != nil {
		return Workspace{}, err
	}
	return p.selection(ctx, false), nil
}

// SelectWorkspace confirms the active folder and its refs without walking its files.
// Reopening a known folder does not change its position in the list.
func (s *AppService) SelectWorkspace(ctx context.Context, path string) (Workspace, error) {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if path != "" {
		if !slices.Contains(p.Paths, path) {
			return Workspace{}, errors.New("请从文件夹选择器打开此项目")
		}
		if err := p.SelectPath(workspaceWindowID(ctx), path); err != nil {
			return Workspace{}, err
		}
	}
	// An empty path restores the last selection. The details request supplies
	// branch lists and changed files after the window becomes interactive.
	return p.selection(ctx, path == ""), nil
}

// SelectWorkspaceAtRef restores a history location without checking out a branch.
// A folder whose HEAD no longer matches the history entry must not become active.
func (s *AppService) SelectWorkspaceAtRef(ctx context.Context, path, branch string, detached bool) (Workspace, error) {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if !slices.Contains(p.Paths, path) || !ValidDirectory(path) {
		return Workspace{}, errors.New("历史位置的项目已不可用")
	}
	actual, isDetached := CurrentBranch(ctx, path)
	if err := ctx.Err(); err != nil {
		return Workspace{}, err
	}
	if branch != actual || detached != isDetached {
		return Workspace{}, errors.New("历史位置的分支已改变，请先手动切换到对应分支")
	}
	if err := p.SelectPath(workspaceWindowID(ctx), path); err != nil {
		return Workspace{}, err
	}
	return p.selectionWithRef(ctx, actual, isDetached, false), nil
}

// Workspace provides a full snapshot, including inactive branch labels on startup.
func (s *AppService) Workspace(ctx context.Context, path string) (Workspace, error) {
	p := s.Projects
	p.Mu.Lock()
	if path != "" {
		if !slices.Contains(p.Paths, path) {
			p.Mu.Unlock()
			return Workspace{}, errors.New("请从文件夹选择器打开此项目")
		}
		if err := p.SelectPath(workspaceWindowID(ctx), path); err != nil {
			p.Mu.Unlock()
			return Workspace{}, err
		}
	}
	w := p.selection(ctx, false)
	p.Mu.Unlock()
	// Refresh unrelated rows without holding the workspace lock. A concurrent
	// selection's newer branch for a row wins over this initial observation.
	for i := range w.Recent {
		row := &w.Recent[i]
		if row.Path == w.Path || ctx.Err() != nil {
			continue
		}
		branch, _ := CurrentBranch(ctx, row.Path)
		p.Mu.Lock()
		if slices.Contains(p.Paths, row.Path) && ctx.Err() == nil {
			if p.Current == row.Path || p.knownBranch[row.Path] != row.Branch {
				branch = p.knownBranch[row.Path]
			} else {
				p.knownBranch[row.Path] = branch
			}
			row.Branch = branch
		}
		p.Mu.Unlock()
	}
	readWorkspaceDetails(ctx, &w)
	return w, nil
}

// WorkspaceDetails loads the files and Git status of a confirmed selection.
// Its I/O must not block switching to another workspace.
func (s *AppService) WorkspaceDetails(ctx context.Context, path, branch string, detached bool) (Workspace, error) {
	p := s.Projects
	active := func() bool {
		p.Mu.Lock()
		defer p.Mu.Unlock()
		return path != "" && p.activePath(ctx) == path && slices.Contains(p.Paths, path)
	}
	changed := errors.New("工作区或分支已变化，请刷新后重试")
	if !active() {
		return Workspace{}, changed
	}
	actual, isDetached := CurrentBranch(ctx, path)
	if actual != branch || isDetached != detached {
		return Workspace{}, changed
	}
	w := Workspace{Path: path, Branch: branch, Detached: detached, Files: []string{}, Changes: []FileChange{}}
	// Only discover unobserved branch labels. Explicit Workspace refreshes
	// continue to re-check all registered projects.
	p.Mu.Lock()
	var missing []string
	for _, other := range p.Paths {
		if _, ok := p.knownBranch[other]; !ok && other != path {
			missing = append(missing, other)
		}
	}
	p.Mu.Unlock()
	var labels sync.WaitGroup
	if len(missing) > 0 {
		labels.Go(func() {
			for _, other := range missing {
				if ctx.Err() != nil {
					return
				}
				branch, _ := CurrentBranch(ctx, other)
				p.Mu.Lock()
				if p.knownBranch == nil {
					p.knownBranch = map[string]string{}
				}
				if _, ok := p.knownBranch[other]; !ok && slices.Contains(p.Paths, other) && ctx.Err() == nil {
					p.knownBranch[other] = branch
				}
				p.Mu.Unlock()
			}
		})
	}
	// Other clients expect a complete snapshot. Only local desktop windows
	// have a second request tied to the visibility of the change list.
	_, remote := ctx.Value(remoteWindowKey{}).(int)
	deferStats := mygo.CallerWindow(ctx) != nil && !remote
	readWorkspaceSnapshot(ctx, &w, deferStats)
	labels.Wait()
	p.Mu.Lock()
	for _, other := range p.Paths {
		w.Recent = append(w.Recent, Project{Path: other, Name: filepath.Base(other), Branch: p.knownBranch[other]})
	}
	p.Mu.Unlock()
	if err := ctx.Err(); err != nil {
		return Workspace{}, err
	}
	if actual, isDetached := CurrentBranch(ctx, path); actual != branch || isDetached != detached || !active() {
		return Workspace{}, changed
	}
	return w, nil
}

func Git(ctx context.Context, dir string, args ...string) (string, error) {
	return GitWithInput(ctx, dir, nil, args...)
}

func GitWithInput(ctx context.Context, dir string, stdin io.Reader, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := workspaceGitCommand(ctx, dir, args...)
	cmd.Stdin = stdin
	out, err := cmd.Output()
	value := strings.TrimRight(string(out), "\r\n")
	// Normalize only single absolute filesystem results. NUL-delimited Git
	// paths, refs, diffs and user content keep the original separators.
	if runtime.GOOS == "windows" && err == nil && len(args) > 1 && args[0] == "rev-parse" && filepath.IsAbs(value) {
		switch args[len(args)-1] {
		case "--show-toplevel", "--absolute-git-dir", "--git-common-dir":
			value = filepath.Clean(value)
		}
	}
	return value, err
}

func workspaceGitCommand(ctx context.Context, dir string, args ...string) *exec.Cmd {
	cmd := gitcmd.CommandContext(ctx, gitExecutable(), append([]string{"--no-optional-locks", "-c", "core.hooksPath=" + os.DevNull, "-c", "core.fsmonitor=false"}, args...)...)
	backgroundCommand(cmd)
	cmd.Dir = dir
	for _, pair := range os.Environ() {
		if !strings.HasPrefix(pair, "GIT_") && !(runtime.GOOS == "windows" && len(pair) >= 4 && strings.EqualFold(pair[:4], "GIT_")) {
			cmd.Env = append(cmd.Env, pair)
		}
	}
	cmd.Env = append(cmd.Env, "GIT_TERMINAL_PROMPT=0")
	return cmd
}

func CurrentBranch(ctx context.Context, path string) (string, bool) {
	// A plain folder can be inside a Git project. Do not surface the parent's
	// branch or offer a checkout of its files as a folder-project action.
	if _, err := os.Lstat(filepath.Join(path, ".git")); err != nil {
		return "", false
	}
	if name, err := Git(ctx, path, "symbolic-ref", "--quiet", "HEAD"); err == nil {
		return strings.TrimPrefix(name, "refs/heads/"), false
	}
	if hash, err := Git(ctx, path, "rev-parse", "--short", "HEAD"); err == nil {
		return hash, true
	}
	return "", false
}

func (p *ProjectStore) selection(ctx context.Context, afterCheckout bool) Workspace {
	path := p.activePath(ctx)
	var branch string
	var detached bool
	if path != "" {
		branch, detached = CurrentBranch(ctx, path)
	}
	return p.selectionWithRef(ctx, branch, detached, afterCheckout)
}

func (p *ProjectStore) selectionWithRef(ctx context.Context, branch string, detached, afterCheckout bool) Workspace {
	w := Workspace{Path: p.activePath(ctx), Branch: branch, Detached: detached, Recent: []Project{}, Branches: []Branch{}, Files: []string{}, Changes: []FileChange{}}
	if p.knownBranch == nil {
		p.knownBranch = make(map[string]string)
	}
	if w.Path != "" && ctx.Err() == nil {
		p.knownBranch[w.Path] = branch
	}
	for _, path := range p.Paths {
		w.Recent = append(w.Recent, Project{Path: path, Name: filepath.Base(path), Branch: p.knownBranch[path]})
	}
	if w.Path == "" {
		return w
	}
	if w.Branch == "" {
		w.GitWarning = "非 Git 项目"
		if _, err := exec.LookPath(gitExecutable()); err != nil {
			w.GitWarning = "未安装 Git"
		} else if _, err := os.Stat(filepath.Join(w.Path, ".git")); err == nil {
			w.GitWarning = "无法读取 Git 仓库"
		}
		return w
	}
	for id, generated := range p.GeneratedWorktrees {
		if generated.matches(GitWorktree{Path: w.Path, Branch: branch, Detached: detached}) {
			if generated.Pending {
				w.GeneratedWorktreeID = id
			} else {
				w.RenamedFrom = generated.OriginalBranch
			}
			break
		}
	}
	if !afterCheckout {
		readWorkspaceBranches(ctx, &w)
	}
	return w
}

func readWorkspaceBranches(ctx context.Context, w *Workspace) string {
	// Commit dates rank branches; equal dates fall back to ref name, never HEAD.
	refs, err := Git(ctx, w.Path, "for-each-ref", "--sort=refname", "--sort=-committerdate", "--format=%(refname)%09%(symref)%09%(objectname)", "refs/heads", "refs/remotes")
	if err != nil {
		w.GitWarning = "无法读取 Git 分支"
	}
	// Include ref targets in the version without transferring every object
	// name to the WebView. Same-branch commits and fetches also invalidate Git Graph.
	version := sha256.Sum256([]byte(refs))
	w.BranchVersion = hex.EncodeToString(version[:])
	for line := range strings.SplitSeq(refs, "\n") {
		ref, rest, ok := strings.Cut(line, "\t")
		sym, _, _ := strings.Cut(rest, "\t")
		if !ok || sym != "" {
			continue
		}
		name, remote := strings.CutPrefix(ref, "refs/remotes/")
		if !remote {
			name = strings.TrimPrefix(ref, "refs/heads/")
		}
		w.Branches = append(w.Branches, Branch{Name: name, Remote: remote})
	}
	return refs
}

func readWorkspaceDetails(ctx context.Context, w *Workspace) {
	readWorkspaceSnapshot(ctx, w, false)
}

func readWorkspaceSnapshot(ctx context.Context, w *Workspace, deferStats bool) {
	if w.Path == "" {
		return
	}
	if w.Branch == "" {
		// Do not recursively walk arbitrary folders, e.g. the user's home.
		entries, _ := os.ReadDir(w.Path)
		for _, entry := range entries {
			if !entry.IsDir() && !strings.HasPrefix(entry.Name(), ".") {
				w.Files = append(w.Files, entry.Name())
			}
		}
		return
	}
	if len(w.Branches) == 0 {
		w.Branches = []Branch{}
		readWorkspaceBranches(ctx, w)
	}
	// Git invocations are read-only (no optional index locks) and independent.
	path := w.Path
	var files string
	var operation *GitOperation
	var wg sync.WaitGroup
	wg.Go(func() { operation, _ = ReadGitOperation(ctx, path) })
	wg.Go(func() { w.IsSparse, w.SparseDirectories = explorerSparseDirectories(ctx, path) })
	wg.Go(func() {
		files, _ = Git(ctx, path, "ls-files", "-z", "--deduplicate", "--cached", "--others", "--exclude-standard", "--", ".")
	})
	if changes, err := WorkspaceChanges(ctx, path); err == nil {
		w.Changes = changes
		workspaceReview(ctx, w)
		w.LineStatsPending = deferStats && len(changes) > 0
		if !w.LineStatsPending {
			PopulateChangeLineStats(ctx, path, w.Changes)
		}
	} else {
		w.GitWarning = err.Error()
	}
	wg.Wait()
	if operation != nil && operation.Kind != "git am" && operation.Kind != "sequencer" {
		if latest, err := ReadGitOperation(ctx, path); err == nil && latest != nil && *latest == *operation {
			w.Operation = operation
		}
	}
	for name := range strings.SplitSeq(files, "\x00") {
		if w.IsSparse && name != "" {
			if _, err := os.Lstat(filepath.Join(path, name)); err != nil {
				continue
			}
		}
		if name != "" {
			w.Files = append(w.Files, name)
		}
		if len(w.Files) >= 30000 {
			break
		}
	}
}

func (p *ProjectStore) snapshot(ctx context.Context) Workspace {
	w := p.selection(ctx, false)
	readWorkspaceDetails(ctx, &w)
	return w
}

type lineStat struct {
	added   int
	removed int
}

func parseNumstatZ(raw string) map[string]lineStat {
	stats := map[string]lineStat{}
	tokens := strings.Split(raw, "\x00")
	for i := 0; i < len(tokens); i++ {
		entry := tokens[i]
		if entry == "" {
			continue
		}
		parts := strings.SplitN(entry, "\t", 3)
		if len(parts) < 3 {
			continue
		}
		added := parseSmallInt(parts[0])
		removed := parseSmallInt(parts[1])
		path := parts[2]
		if path == "" && i+2 < len(tokens) {
			// Rename format in -z numstat: "<add>\t<del>\t\0<old>\0<new>"
			i += 2
			path = tokens[i]
		}
		if path != "" {
			stats[path] = lineStat{added: added, removed: removed}
		}
	}
	return stats
}

func parseSmallInt(s string) int {
	if s == "" || s == "-" {
		return 0
	}
	n := 0
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c < '0' || c > '9' {
			return 0
		}
		n = n*10 + int(c-'0')
		if n > 999999 {
			return 999999
		}
	}
	return n
}

func countTextLines(absPath string) int {
	info, err := os.Lstat(absPath)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 || info.Size() > 2<<20 {
		return 0
	}
	file, err := os.Open(absPath)
	if err != nil {
		return 0
	}
	defer file.Close()
	if check, err := file.Stat(); err != nil || !os.SameFile(info, check) {
		return 0
	}
	data := make([]byte, info.Size())
	if _, err = io.ReadFull(file, data); err != nil || bytes.IndexByte(data, 0) >= 0 || !utf8.Valid(data) {
		return 0
	}
	if end, err := file.Stat(); err != nil || end.Size() != info.Size() || !end.ModTime().Equal(info.ModTime()) {
		return 0
	}
	lines := bytes.Count(data, []byte{'\n'})
	if len(data) > 0 && data[len(data)-1] != '\n' {
		lines++
	}
	return lines
}

// WorkspaceChangeStats never accepts filenames from the renderer. Re-check the
// selected workspace at both ends and only enrich an unchanged list in the UI.
func (s *AppService) WorkspaceChangeStats(ctx context.Context, path, branch string, detached bool) ([]FileChange, error) {
	p := s.Projects
	current := func() (uint64, bool) {
		p.Mu.Lock()
		defer p.Mu.Unlock()
		return p.selectionEpoch(ctx), path != "" && branch != "" && p.activePath(ctx) == path && slices.Contains(p.Paths, path)
	}
	changed := errors.New("工作区或分支已变化，请刷新后重试")
	revision, ok := current()
	if !ok {
		return nil, changed
	}
	if actual, det := CurrentBranch(ctx, path); actual != branch || det != detached {
		return nil, changed
	}
	changes, err := WorkspaceChanges(ctx, path)
	if err != nil {
		return nil, err
	}
	PopulateChangeLineStats(ctx, path, changes)
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if actual, det := CurrentBranch(ctx, path); actual != branch || det != detached {
		return nil, changed
	}
	if now, ok := current(); !ok || now != revision {
		return nil, changed
	}
	return changes, nil
}

func PopulateChangeLineStats(ctx context.Context, root string, changes []FileChange) {
	if len(changes) == 0 {
		return
	}
	var unstagedStats, stagedStats map[string]lineStat
	if slices.ContainsFunc(changes, func(c FileChange) bool { return !c.Staged && c.Status != "untracked" }) {
		if raw, err := Git(ctx, root, "diff", "--relative", "--numstat", "-z"); err == nil {
			unstagedStats = parseNumstatZ(raw)
		}
	}
	if slices.ContainsFunc(changes, func(c FileChange) bool { return c.Staged }) {
		if raw, err := Git(ctx, root, "diff", "--relative", "--cached", "--numstat", "-z"); err == nil {
			stagedStats = parseNumstatZ(raw)
		}
	}
	for i := range changes {
		c := &changes[i]
		if c.Staged {
			if st, ok := stagedStats[c.Path]; ok {
				c.Added, c.Removed = st.added, st.removed
			}
			continue
		}
		if st, ok := unstagedStats[c.Path]; ok {
			c.Added, c.Removed = st.added, st.removed
			continue
		}
		if c.Status == "untracked" && ctx.Err() == nil {
			c.Added = countTextLines(filepath.Join(root, filepath.FromSlash(c.Path)))
		}
	}
}

// Porcelain v1 emits paths relative to the repository root even when a subfolder is open.
func WorkspaceChanges(ctx context.Context, dir string) ([]FileChange, error) {
	prefix, err := Git(ctx, dir, "rev-parse", "--show-prefix")
	if err != nil {
		return nil, errors.New("无法读取 Git 工作区")
	}
	raw, err := Git(ctx, dir, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ".")
	if err != nil {
		return nil, errors.New("无法读取 Git 更改，请刷新后重试")
	}
	changes := parseChanges(raw)
	result := changes[:0]
	for _, change := range changes {
		path, ok := strings.CutPrefix(change.Path, prefix)
		if !ok || path == "" {
			continue
		}
		change.Path = path
		if change.OldPath != "" {
			if old, inside := strings.CutPrefix(change.OldPath, prefix); inside {
				change.OldPath = old
			} else {
				change.OldPath = ""
			}
		}
		result = append(result, change)
	}
	return result, nil
}

func parseChanges(raw string) []FileChange {
	changes := []FileChange{}
	tokens := strings.Split(raw, "\x00")
	for i := 0; i < len(tokens); i++ {
		entry := tokens[i]
		if len(entry) < 4 || entry[2] != ' ' {
			continue
		}
		xy, path := entry[:2], entry[3:]
		switch xy {
		case "!!":
			continue
		case "??":
			changes = append(changes, FileChange{Path: path, Status: "untracked"})
			continue
		case "DD", "AU", "UD", "UA", "DU", "AA", "UU":
			changes = append(changes, FileChange{Path: path, Status: "conflicted", Conflict: xy})
			continue
		}
		// A partially staged file is present in both lists, with independent stats and actions.
		for column := 0; column < 2; column++ {
			change := FileChange{Path: path, Staged: column == 0}
			switch xy[column] {
			case ' ':
				continue
			case 'A':
				change.Status = "added"
			case 'D':
				change.Status = "deleted"
			case 'R', 'C':
				change.Status = "renamed"
				if xy[column] == 'C' {
					change.Status = "copied"
				}
				if i+1 < len(tokens) {
					i++
					change.OldPath = tokens[i]
				}
			case 'T':
				change.Status = "type-changed"
			default:
				change.Status = "modified"
			}
			changes = append(changes, change)
		}
	}
	return changes
}

func (s *AppService) projectFileRoot(ctx context.Context, projectPath, relativePath string) (*os.Root, string, error) {
	if ctx.Err() != nil {
		return nil, "", errors.New("读取已取消")
	}
	if relativePath == "" || strings.ContainsRune(relativePath, 0) || strings.Contains(relativePath, "\\") || filepath.IsAbs(relativePath) {
		return nil, "", errors.New("文件路径无效")
	}
	clean := filepath.Clean(filepath.FromSlash(relativePath))
	if clean == "." || clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) || filepath.IsAbs(clean) || filepath.VolumeName(clean) != "" {
		return nil, "", errors.New("文件路径无效")
	}
	for _, segment := range strings.Split(filepath.ToSlash(clean), "/") {
		if strings.EqualFold(segment, ".git") {
			return nil, "", errors.New("不支持读取 Git 内部文件")
		}
	}
	p := s.Projects
	p.Mu.Lock()
	allowed := slices.Contains(p.Paths, projectPath) && ValidDirectory(projectPath)
	p.Mu.Unlock()
	if !allowed {
		return nil, "", errors.New("请先打开此项目，再读取文件")
	}
	root, err := filepath.EvalSymlinks(projectPath)
	if err != nil {
		return nil, "", errors.New("项目目录已不可用，请重新选择项目")
	}
	resolved, err := filepath.EvalSymlinks(filepath.Join(root, clean))
	if err != nil {
		if os.IsNotExist(err) {
			return nil, "", errors.New("文件不存在或已被删除")
		}
		return nil, "", errors.New("无法读取文件，请检查权限后重试")
	}
	rel, err := filepath.Rel(root, resolved)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return nil, "", errors.New("文件路径超出项目目录")
	}
	if _, err := validateRelativeGitPath(filepath.ToSlash(rel)); err != nil {
		return nil, "", err
	}
	dir, err := os.OpenRoot(root)
	if err != nil {
		return nil, "", errors.New("项目目录已不可用，请重新选择项目")
	}
	return dir, rel, nil
}

func (s *AppService) ReadFile(ctx context.Context, projectPath, relativePath string) (string, error) {
	dir, rel, err := s.projectFileRoot(ctx, projectPath, relativePath)
	if err != nil {
		return "", err
	}
	defer dir.Close()
	return readWorkspaceText(ctx, dir, rel)
}

// WriteFile replaces one previously selected UTF-8 text file atomically.
// expected is the original text returned to the editor; never overwrite a known conflict.
func (s *AppService) WriteFile(ctx context.Context, projectPath, relativePath, expected, content string) error {
	_, err := s.SaveWorkspaceText(ctx, projectPath, relativePath, expected, content)
	return err
}

// The returned identity associates a coalesced save + rename notification with
// the exact file we wrote, even before the next directory listing is produced.
func (s *AppService) SaveWorkspaceText(ctx context.Context, projectPath, relativePath, expected, content string) (string, error) {
	return s.saveEditor(ctx, projectPath, relativePath, expected, content, nil)
}

func (s *AppService) saveEditor(ctx context.Context, projectPath, relativePath, expected, content string, scope *EditorScope) (string, error) {
	s.Projects.Mu.Lock()
	defer s.Projects.Mu.Unlock()
	var saved os.FileInfo
	err := s.saveWorkspaceTextLocked(ctx, projectPath, relativePath, expected, content, &saved, scope)
	if err != nil || saved == nil {
		return "", err
	}
	id := pathFileID(saved, projectPath, relativePath)
	if id == "" {
		return "", nil
	}
	return versionWithID(saved, id), nil
}

func (s *AppService) saveWorkspaceTextLocked(ctx context.Context, projectPath, relativePath, expected, content string, saved *os.FileInfo, scope *EditorScope) error {
	if err := ctx.Err(); err != nil {
		return errors.New("保存已取消")
	}
	if relativePath == "" || strings.ContainsRune(relativePath, 0) || strings.Contains(relativePath, "\\") || filepath.IsAbs(relativePath) {
		return errors.New("文件路径无效")
	}
	clean := filepath.Clean(filepath.FromSlash(relativePath))
	if runtime.GOOS == "windows" && !validWindowsRelativePath(clean) {
		return errors.New("Windows 文件名或路径无效")
	}
	if clean == "." || clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) || filepath.IsAbs(clean) || filepath.VolumeName(clean) != "" {
		return errors.New("文件路径无效")
	}
	for _, segment := range strings.Split(filepath.ToSlash(clean), "/") {
		if strings.EqualFold(segment, ".git") {
			return errors.New("不支持写入 Git 内部文件")
		}
	}
	if len(expected) > 2<<20 || len(content) > 2<<20 {
		return errors.New("文件过大（超过 2 MB），暂不支持保存")
	}
	if !utf8.ValidString(content) || strings.ContainsRune(content, 0) {
		return errors.New("只支持 UTF-8 文本文件")
	}

	p := s.Projects
	if !slices.Contains(p.Paths, projectPath) || !ValidDirectory(projectPath) {
		return errors.New("请先打开此项目，再保存文件")
	}
	if p.remotePath != "" {
		return ErrRemoteBusy
	}
	if p.hasTurnsAt(projectPath) {
		return errors.New("对话正在运行，请结束后再保存文件")
	}
	canonical, err := filepath.EvalSymlinks(projectPath)
	if err != nil {
		return errors.New("项目目录已不可用，请重新选择项目")
	}
	resolved, err := filepath.EvalSymlinks(filepath.Join(canonical, clean))
	if err != nil {
		return errors.New("文件不存在或无法访问，请检查权限后重试")
	}
	if resolved != filepath.Join(canonical, clean) {
		return errors.New("暂不支持保存符号链接指向的文件")
	}
	root, err := os.OpenRoot(canonical)
	if err != nil {
		return errors.New("无法打开项目目录")
	}
	defer root.Close()
	if err = scope.check(ctx, root); err != nil {
		return err
	}
	conflict := errors.New("磁盘文件已变更；未覆盖磁盘文件，编辑内容已保留")
	readOriginal := func() (os.FileInfo, error) {
		info, err := root.Lstat(clean)
		if err != nil || !info.Mode().IsRegular() || info.Size() > 2<<20 {
			return nil, conflict
		}
		f, err := root.Open(clean)
		if err != nil {
			return nil, conflict
		}
		defer f.Close()
		opened, err := f.Stat()
		if err != nil || !os.SameFile(info, opened) {
			return nil, conflict
		}
		data, err := io.ReadAll(io.LimitReader(f, (2<<20)+1))
		if err != nil || len(data) > 2<<20 || bytes.IndexByte(data, 0) >= 0 || !utf8.Valid(data) || string(data) != expected {
			return nil, conflict
		}
		return opened, nil
	}
	info, err := readOriginal()
	if err != nil {
		return err
	}
	tmp := filepath.Join(filepath.Dir(clean), ".work-save-"+rand.Text())
	f, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return errors.New("无法创建临时文件，请检查项目目录权限")
	}
	defer root.Remove(tmp)
	defer f.Close()
	if _, err := f.WriteString(content); err != nil {
		return errors.New("写入临时文件失败")
	}
	if err := f.Chmod(info.Mode().Perm()); err != nil {
		return errors.New("无法保留文件权限")
	}
	if err := f.Sync(); err != nil {
		return errors.New("写入临时文件失败")
	}
	if *saved, err = f.Stat(); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return errors.New("写入临时文件失败")
	}
	if current, err := readOriginal(); err != nil || !os.SameFile(info, current) || current.Mode() != info.Mode() {
		return conflict
	}
	if err := ctx.Err(); err != nil {
		return errors.New("保存已取消")
	}
	if err = scope.check(ctx, root); err != nil {
		return err
	}
	if err := root.Rename(tmp, clean); err != nil {
		return errors.New("替换文件失败，请关闭占用文件的程序并检查文件权限后重试")
	}
	if runtime.GOOS == "windows" {
		// Windows finalizes LastWriteTime when the writer closes. Only report
		// the resulting version when the path still names the file we saved.
		actual, e := root.Lstat(clean)
		if e != nil || !os.SameFile(*saved, actual) {
			return conflict
		}
		*saved = actual
	}
	return nil
}

func (s *AppService) SwitchBranch(ctx context.Context, path, previous, name, kind string) (Workspace, error) {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if p.remotePath != "" {
		return Workspace{}, ErrRemoteBusy
	}
	if path == "" || p.activePath(ctx) != path || p.hasTurnsAt(path) {
		return Workspace{}, errors.New("项目已变更或对话仍在运行，请刷新后重试")
	}
	if name == "" || strings.HasPrefix(name, "-") || strings.Contains(name, "@{") || name == "HEAD" {
		return Workspace{}, errors.New("分支名无效")
	}
	// Porcelain v2 gives both HEAD and dirty state in one Git invocation.
	status, err := Git(ctx, path, "status", "--porcelain=v2", "--branch", "--untracked-files=normal")
	if err != nil {
		return Workspace{}, errors.New("无法确认工作区状态，请刷新后重试")
	}
	var head string
	dirty := false
	for line := range strings.SplitSeq(status, "\n") {
		if branch, ok := strings.CutPrefix(line, "# branch.head "); ok {
			head = branch
		} else if line != "" && !strings.HasPrefix(line, "# ") {
			dirty = true
		}
	}
	if head == "(detached)" {
		head, _ = CurrentBranch(ctx, path)
	}
	if head == "" || head != previous {
		return Workspace{}, errors.New("当前分支已变化，请刷新后重试")
	}
	// Creating a branch at the current HEAD keeps the index and working tree intact. A checkout of another tip may replace them.
	if dirty && kind != "create" {
		return Workspace{}, errors.New("工作区有未提交的更改或状态无法确认。请先检查更改，提交或用 git stash 保存后再切换。")
	}
	args := []string{"switch", "--no-guess", "--no-overwrite-ignore"}
	switch kind {
	case "create":
		if _, err := Git(ctx, path, "check-ref-format", "--branch", name); err != nil {
			return Workspace{}, errors.New("分支名无效")
		}
		args = append(args, "-c", name)
	case "local", "remote":
		ref := "refs/heads/" + name
		if kind == "remote" {
			ref = "refs/remotes/" + name
		}
		if _, err := Git(ctx, path, "show-ref", "--verify", "--quiet", ref); err != nil {
			return Workspace{}, errors.New("分支不存在，请刷新后重试")
		}
		if kind == "remote" {
			args = append(args, "--track", "--", ref)
		} else {
			args = append(args, "--", name)
		}
	default:
		return Workspace{}, errors.New("未知分支操作")
	}
	if _, err := Git(ctx, path, args...); err != nil {
		return Workspace{}, errors.New("切换失败，请检查分支是否重名、被其他工作树占用或存在文件冲突")
	}
	return p.selection(ctx, true), nil
}

func validWindowsRelativePath(name string) bool {
	if !filepath.IsLocal(name) || strings.IndexFunc(name, func(r rune) bool { return r < 32 }) >= 0 {
		return false
	}
	for part := range strings.SplitSeq(filepath.ToSlash(name), "/") {
		if strings.HasSuffix(part, ".") || strings.HasSuffix(part, " ") || strings.ContainsAny(part, `<>:"|?*`) {
			return false
		}
	}
	return true
}

func validateRelativeGitPath(relativePath string) (string, error) {
	if relativePath == "" || strings.ContainsRune(relativePath, 0) || strings.Contains(relativePath, "\\") || filepath.IsAbs(relativePath) {
		return "", errors.New("文件路径无效")
	}
	clean := filepath.ToSlash(filepath.Clean(filepath.FromSlash(relativePath)))
	if runtime.GOOS == "windows" && !validWindowsRelativePath(clean) {
		return "", errors.New("Windows 文件名或路径无效")
	}
	if clean != relativePath || clean == "." || clean == ".." || strings.HasPrefix(clean, "../") || strings.HasPrefix(clean, "/") || filepath.VolumeName(clean) != "" {
		return "", errors.New("文件路径无效")
	}
	for _, segment := range strings.Split(clean, "/") {
		if strings.EqualFold(segment, ".git") {
			return "", errors.New("不支持操作 Git 内部文件")
		}
	}
	return clean, nil
}

func (s *AppService) StageChange(ctx context.Context, path, relativePath string, stage bool, reviewVersion string) (Workspace, error) {
	return s.stageChanges(ctx, path, []GitStageEntry{{Path: relativePath, ReviewVersion: reviewVersion}}, stage, false)
}
func (s *AppService) StageSelectedChanges(ctx context.Context, path string, entries []GitStageEntry, stage bool) (Workspace, error) {
	return s.stageChanges(ctx, path, entries, stage, false)
}
func (s *AppService) StageAllChanges(ctx context.Context, path string, stage bool, entries []GitStageEntry) (Workspace, error) {
	return s.stageChanges(ctx, path, entries, stage, true)
}
func (s *AppService) stageChanges(ctx context.Context, path string, entries []GitStageEntry, stage, all bool) (Workspace, error) {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if p.remotePath != "" {
		return Workspace{}, ErrRemoteBusy
	}
	if path == "" || p.activePath(ctx) != path {
		return Workspace{}, errors.New("项目已变更，请刷新后重试")
	}
	if len(entries) == 0 {
		return Workspace{}, errors.New("请先选择更改")
	}
	expected := make(map[string]string, len(entries))
	for _, e := range entries {
		if e.ReviewVersion == "" || expected[e.Path] != "" {
			return Workspace{}, errReviewChanged
		}
		expected[e.Path] = e.ReviewVersion
	}
	err := withReviewedIndex(ctx, path, true, func(index string) error {
		root, err := os.OpenRoot(path)
		if err != nil {
			return errReviewChanged
		}
		defer root.Close()
		var intentToAdd []string
		check := func() ([]string, error) {
			intentToAdd = nil
			base, err := StagedMessageVersion(ctx, path)
			if err != nil {
				return nil, errReviewChanged
			}
			changes, err := WorkspaceChanges(ctx, path)
			if err != nil {
				return nil, err
			}
			var paths []string
			matched := 0
			for _, c := range changes {
				if c.Staged == stage || c.Status == "conflicted" {
					continue
				}
				proof, ok := expected[c.Path]
				if !ok && !all {
					continue
				}
				version, err := changeVersion(ctx, root, base, c)
				if err != nil || version != proof {
					return nil, errReviewChanged
				}
				matched++
				if stage && c.Status == "added" {
					// An unstaged A is a git add -N placeholder. Its object
					// already equals the staged blob for an empty file.
					intentToAdd = append(intentToAdd, c.Path)
				}
				paths = append(paths, c.Path)
				if c.Status == "renamed" && c.OldPath != "" {
					if _, err := validateRelativeGitPath(c.OldPath); err != nil {
						return nil, err
					}
					paths = append(paths, c.OldPath)
				}
			}
			if matched != len(entries) {
				return nil, errReviewChanged
			}
			return paths, nil
		}
		paths, err := check()
		if err != nil {
			return err
		}
		before, err := reviewedEntries(ctx, path, index, paths)
		if err != nil {
			return err
		}
		for _, name := range intentToAdd {
			delete(before, name)
		}
		if err := updateGitIndexAt(ctx, path, index, paths, stage); err != nil {
			return err
		}
		if err := verifyReviewedIndex(ctx, path, index, paths, before, stage); err != nil {
			return err
		}
		// Git filters can be slow. Reject a concurrent save while building the index.
		_, err = check()
		return err
	})
	if err != nil {
		return Workspace{}, err
	}
	return p.snapshot(ctx), nil
}

func updateGitIndex(ctx context.Context, path string, paths []string, stage bool) error {
	return updateGitIndexAt(ctx, path, "", paths, stage)
}
func updateGitIndexAt(ctx context.Context, path, index string, paths []string, stage bool) error {
	args := []string{"--literal-pathspecs", "add", "-A", "--"}
	if !stage {
		args = []string{"--literal-pathspecs", "restore", "--staged", "--"}
		if _, err := Git(ctx, path, "rev-parse", "--verify", "HEAD"); err != nil {
			// Without HEAD the index is the only copy of a staged version. Keep the worktree intact.
			args = []string{"--literal-pathspecs", "rm", "--cached", "-f", "--"}
		}
	}
	if err := runWithIndex(ctx, path, index, append(args, paths...)...); err != nil {
		if !stage {
			return errors.New("取消暂存失败，请刷新后重试")
		}
		return errors.New("暂存更改失败，请刷新后重试")
	}
	return nil
}

func (s *AppService) CommitChanges(ctx context.Context, path, message, indexVersion string) (Workspace, error) {
	trimmed := strings.TrimSpace(message)
	if trimmed == "" {
		return Workspace{}, errors.New("请输入提交说明")
	}
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if p.remotePath != "" {
		return Workspace{}, ErrRemoteBusy
	}
	if path == "" || p.activePath(ctx) != path {
		return Workspace{}, errors.New("项目已变更，请刷新后重试")
	}
	if err := commitStaged(ctx, path, trimmed, indexVersion); err != nil {
		return Workspace{}, err
	}
	return p.snapshot(ctx), nil
}

func commitStaged(ctx context.Context, path, message, indexVersion string) error {
	trimmed := strings.TrimSpace(message)
	if trimmed == "" {
		return errors.New("请输入提交说明")
	}
	err := withReviewedIndex(ctx, path, false, func(index string) error {
		if unresolved, err := Git(ctx, path, "ls-files", "--unmerged", "-z"); err != nil || unresolved != "" {
			return errors.New("请先解决冲突，再提交更改")
		}
		if operation, err := ReadGitOperation(ctx, path); err != nil || operation != nil {
			return errors.New("请先完成或中止正在进行的 Git 操作")
		}
		staged, err := Git(ctx, path, "diff", "--cached", "--name-only", "--relative", "-z")
		if err != nil || staged == "" {
			return errors.New("没有可提交的已暂存更改")
		}
		if prefix, err := Git(ctx, path, "rev-parse", "--show-prefix"); err != nil || prefix != "" {
			// A plain commit would also include staged changes elsewhere in the repository.
			return errors.New("请在仓库根目录检查全部已暂存更改后再提交")
		}
		if version, err := StagedMessageVersion(ctx, path); err != nil || indexVersion == "" || version != indexVersion {
			return errReviewChanged
		}
		return runWithIndex(ctx, path, index, "commit", "-m", trimmed)
	})
	if err != nil {
		// Cmd.Output keeps a bounded prefix and suffix of stderr, including
		// Git's explanation of signing, author or index errors.
		var failed *exec.ExitError
		if errors.As(err, &failed) {
			if output := strings.TrimSpace(strings.ToValidUTF8(string(failed.Stderr), "�")); output != "" {
				return errors.New(output)
			}
		}
		if failed == nil {
			return err
		}
		return errors.New("提交失败，请检查 Git 用户配置或工作区状态")
	}
	return nil
}
