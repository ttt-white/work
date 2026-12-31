package backend

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// Orca's two shared marine-creature lists, in suggestion order.
//
//go:embed assets/data/worktree_names.txt
var worktreeNames string
var CreaturePool = strings.Fields(worktreeNames)

// Retain spent cwd names even after external removal. Agent history may
// still be associated with that directory. Compact only complete tiers.
type RetiredWorktreeNames struct {
	Exhausted int      `json:"exhausted,omitempty"`
	Names     []string `json:"names,omitempty"`
}

func tierName(name string, tier int) string {
	if tier <= 1 {
		return name
	}
	return name + "-" + strconv.Itoa(tier)
}
func (r RetiredWorktreeNames) Spend(name string) RetiredWorktreeNames {
	r.Names = append(slices.Clone(r.Names), name)
	if len(r.Names) < len(CreaturePool) {
		return r
	}
	taken := make(map[string]bool, len(r.Names))
	for _, n := range r.Names {
		taken[n] = true
	}
	for len(taken) >= len(CreaturePool) {
		for _, n := range CreaturePool {
			if !taken[tierName(n, r.Exhausted+1)] {
				return r
			}
		}
		r.Exhausted++
		for _, n := range CreaturePool {
			delete(taken, tierName(n, r.Exhausted))
		}
		r.Names = slices.DeleteFunc(r.Names, func(n string) bool { return !taken[n] })
	}
	return r
}

func SuggestedWorkspaceName(retired RetiredWorktreeNames, live []string, pick func(int) int) (string, int, map[string]bool) {
	used := make(map[string]bool, len(retired.Names)+len(live))
	for _, name := range retired.Names {
		used[strings.ToLower(name)] = true
	}
	for _, path := range live {
		path = strings.TrimRight(path, "/\\")
		used[strings.ToLower(strings.TrimSpace(path[strings.LastIndexAny(path, "/\\")+1:]))] = true
	}
	choices := make([]string, 0, len(CreaturePool))
	for tier := min(max(0, retired.Exhausted), 999999) + 1; ; tier++ {
		for _, name := range CreaturePool {
			if !used[tierName(name, tier)] {
				choices = append(choices, name)
			}
		}
		if len(choices) > 0 {
			return choices[pick(len(choices))], tier, used
		}
	}
}

var gitUserToken = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,254}$`)
var gitUserDigits = regexp.MustCompile(`^[0-9]+\+`)

func WorkspaceGitUsername(ctx context.Context, root string) string {
	raw, err := Git(ctx, root, "config", "--null", "--get-regexp", `^(github\.user|user\.username|user\.name)$`)
	if err != nil {
		return ""
	}
	values := map[string]string{}
	for row := range strings.SplitSeq(raw, "\x00") {
		k, v, ok := strings.Cut(row, "\n")
		if ok {
			values[k] = strings.TrimSpace(v)
		}
	}
	for _, k := range []string{"github.user", "user.username", "user.name"} {
		v := values[k]
		if k != "user.name" {
			v, _, _ = strings.Cut(v, "@")
			v = gitUserDigits.ReplaceAllString(v, "")
		}
		if gitUserToken.MatchString(v) && ValidWorktreePrefix(v) {
			return v
		}
	}
	return ""
}

func ValidWorktreePrefix(value string) bool {
	if strings.HasPrefix(value, "-") || strings.ContainsAny(value, "~^:?*[\\") || strings.Contains(value, "..") || strings.Contains(value, "@{") {
		return false
	}
	for _, c := range value {
		if c <= 32 || c == 127 {
			return false
		}
	}
	for part := range strings.SplitSeq(value, "/") {
		if strings.HasPrefix(part, ".") || strings.HasSuffix(part, ".lock") || (runtime.GOOS == "windows" && strings.HasSuffix(part, ".")) {
			return false
		}
	}
	return true
}

func workspaceBranchPrefix(ctx context.Context, root, strategy, custom string) (string, error) {
	switch strategy {
	case "", "git-username":
		return WorkspaceGitUsername(ctx, root), nil
	case "none":
		return "", nil
	case "custom":
		prefix := strings.Join(strings.FieldsFunc(strings.TrimSpace(custom), func(c rune) bool { return c == '/' }), "/")
		if ValidWorktreePrefix(prefix) {
			return prefix, nil
		}
	}
	return "", errors.New("分支前缀含有 Git 不允许的字符，请在设置的 Git 页面中修改")
}

// The workspace folder is a single path component. A branch may have
// several components, and an explicit branch override is validated verbatim.
func worktreeSegment(raw string) string {
	var out []rune
	var prev rune
	for _, ch := range norm.NFC.String(raw) {
		switch {
		case unicode.IsLetter(ch), unicode.IsNumber(ch), ch == '_':
		case ch == '.':
			if prev == '.' {
				continue
			}
		case unicode.IsMark(ch) && !unicode.Is(unicode.Variation_Selector, ch):
			if prev == 0 || prev == '_' || prev == '.' || prev == '-' {
				continue
			}
		default:
			if prev == '-' {
				continue
			}
			ch = '-'
		}
		out = append(out, ch)
		prev = ch
	}
	v := strings.Trim(string(out), "-.")
	if len(v) > 240 {
		i := 240
		for !utf8.RuneStart(v[i]) {
			i--
		}
		v = strings.TrimRight(v[:i], "-.")
	}
	if runtime.GOOS == "windows" && v != "" && !filepath.IsLocal(v) {
		v = "_" + v
	}
	return v
}
func WorktreeBranchSegments(name string) string {
	parts := []string{}
	for raw := range strings.SplitSeq(name, "/") {
		if segment := worktreeSegment(raw); segment != "" {
			if strings.HasSuffix(segment, ".lock") {
				segment = strings.TrimSuffix(strings.TrimSuffix(segment, ".lock"), "-") + "-lock"
			}
			parts = append(parts, segment)
		}
	}
	return strings.Join(parts, "/")
}

func validateWorktreeBranch(ctx context.Context, root, branch string) error {
	if branch != "" && !strings.HasPrefix(branch, "-") && !strings.Contains(branch, "@{") && branch != "HEAD" {
		if checked, err := Git(ctx, root, "check-ref-format", "--branch", branch); err == nil && checked == branch {
			return nil
		}
	}
	return errors.New("新分支名无效")
}

func foldBranch(name string) string { return strings.ToLower(norm.NFC.String(name)) }

type worktreeRefs struct {
	local, remote map[string]string
	parents       map[string]bool
}

func readWorktreeRefs(ctx context.Context, root string) (worktreeRefs, error) {
	refs := worktreeRefs{map[string]string{}, map[string]string{}, map[string]bool{}}
	raw, err := Git(ctx, root, "for-each-ref", "--format=%(refname)", "refs/heads/", "refs/remotes/")
	if err != nil {
		return refs, errors.New("无法确认本地和远程跟踪分支")
	}
	for line := range strings.SplitSeq(raw, "\n") {
		ref, local := strings.CutPrefix(line, "refs/heads/")
		if local {
			refs.local[foldBranch(ref)] = ref
		} else {
			_, remote, ok := strings.Cut(strings.TrimPrefix(line, "refs/remotes/"), "/")
			if !ok {
				continue
			}
			ref = remote
			refs.remote[foldBranch(ref)] = ref
		}
		for i := strings.LastIndexByte(ref, '/'); i > 0; i = strings.LastIndexByte(ref, '/') {
			ref = ref[:i]
			refs.parents[foldBranch(ref)] = true
		}
	}
	return refs, nil
}
func (refs worktreeRefs) taken(name string) bool {
	folded := foldBranch(name)
	return refs.local[folded] != "" || refs.remote[folded] != "" || refs.parents[folded]
}
func (refs worktreeRefs) flatten(name string) string {
	for i := 0; i < len(name); i++ {
		if name[i] != '/' {
			continue
		}
		if key := foldBranch(name[:i]); refs.local[key] != "" || refs.remote[key] != "" {
			name = name[:i] + "-" + name[i+1:]
		}
	}
	return name
}

type WorktreeCreation struct {
	Name               string          `json:"name"`
	BranchNameOverride string          `json:"branchNameOverride,omitempty"`
	ReuseBranch        bool            `json:"reuseBranch,omitempty"`
	BranchPrefix       string          `json:"branchPrefix,omitempty"`
	BranchPrefixCustom string          `json:"branchPrefixCustom,omitempty"`
	BaseRef            string          `json:"baseRef"`
	Status             WorkspaceStatus `json:"status"`
	ParentID           string          `json:"parentId,omitempty"`
}

type worktreeCandidate struct {
	path, branch, generatedName, poolKey string
	checkoutExisting                     bool
}

func (p *ProjectStore) worktreeCandidate(ctx context.Context, root, container string, req WorktreeCreation) (worktreeCandidate, error) {
	var result worktreeCandidate
	refs, err := readWorktreeRefs(ctx, root)
	if err != nil {
		return result, err
	}
	name := strings.TrimSpace(req.Name)
	override := strings.TrimSpace(req.BranchNameOverride)
	generated := name == "" && override == ""
	if name == "" {
		name = override
	}
	dir, branch := worktreeSegment(name), WorktreeBranchSegments(name)
	tier := 1
	var used map[string]bool
	if generated {
		result.poolKey = ProjectFingerprint(container)
		p.Mu.Lock()
		live := slices.Clone(p.Paths)
		for _, trees := range p.listedWorktrees {
			for _, tree := range trees {
				live = append(live, tree.root)
			}
		}
		retired := p.retiredNames[result.poolKey]
		p.Mu.Unlock()
		dir, tier, used = SuggestedWorkspaceName(retired, live, rand.IntN)
		branch = dir
	} else if dir == "" {
		return result, errors.New("工作树名称无效")
	}
	if override != "" {
		branch = override
	}
	if req.ReuseBranch {
		local, ok := strings.CutPrefix(req.BaseRef, "refs/heads/")
		if !ok {
			_, local, ok = strings.Cut(strings.TrimPrefix(req.BaseRef, "refs/remotes/"), "/")
			ok = ok && strings.HasPrefix(req.BaseRef, "refs/remotes/")
		}
		if !ok || local == "" || local != override {
			return result, errors.New("请选择要复用的分支")
		}
		existing := refs.local[foldBranch(local)]
		if existing != "" && existing != local {
			return result, errors.New("本地分支大小写与所选分支不一致，请重新选择")
		}
		if existing == "" && !strings.HasPrefix(req.BaseRef, "refs/remotes/") {
			return result, errors.New("所选分支已不存在")
		}
		result.checkoutExisting = existing != ""
	}
	if override == "" {
		prefix, err := workspaceBranchPrefix(ctx, root, req.BranchPrefix, req.BranchPrefixCustom)
		if err != nil {
			return result, err
		}
		if prefix != "" {
			branch = prefix + "/" + branch
		}
	}
	if err := validateWorktreeBranch(ctx, root, branch); err != nil {
		return result, err
	}
	for n := tier; n < tier+100; n++ {
		slug := tierName(dir, n)
		if used[slug] {
			continue
		}
		dst := filepath.Join(container, slug)
		if _, err := os.Lstat(dst); err == nil {
			continue
		} else if !os.IsNotExist(err) {
			return result, errors.New("无法检查工作树目标目录")
		}
		candidate := branch
		if !req.ReuseBranch {
			candidate = refs.flatten(tierName(branch, n))
			if refs.taken(candidate) {
				continue
			}
		}
		if err := validateWorktreeBranch(ctx, root, candidate); err != nil {
			return result, err
		}
		result.path = dst
		result.branch = candidate
		if generated {
			result.generatedName = slug
		}
		return result, nil
	}
	return result, fmt.Errorf("找不到可用的工作树名称，请修改 %q 后重试", dir)
}

// Only this app's successful blank-name creations are eligible for a later
// automatic rename. A matching word or a reused Git admin path is insufficient.
type generatedWorktree struct {
	OriginalBranch string `json:"originalBranch"`
	MarkerID       string `json:"markerId"`
	Path           string `json:"path"`
	Branch         string `json:"branch"`
	Label          string `json:"label"`
	MarkerTime     int64  `json:"markerTime"`
	Pending        bool   `json:"pending"`
}

func newGeneratedWorktree(tree GitWorktree, label string) (generatedWorktree, error) {
	marker, err := os.Lstat(filepath.Join(tree.Path, ".git"))
	if err != nil || !marker.Mode().IsRegular() {
		return generatedWorktree{}, errors.New("无法确认新工作树身份")
	}
	return generatedWorktree{OriginalBranch: tree.Branch, MarkerID: pathFileID(marker, tree.Path, ".git"), Path: tree.Path, Branch: tree.Branch, Label: label, MarkerTime: marker.ModTime().UnixNano(), Pending: true}, nil
}
func (g generatedWorktree) matches(tree GitWorktree) bool {
	if tree.Primary || tree.Detached || tree.Path != g.Path || tree.Branch != g.Branch || g.Label == "" {
		return false
	}
	marker, err := os.Lstat(filepath.Join(tree.Path, ".git"))
	return err == nil && marker.Mode().IsRegular() && pathFileID(marker, tree.Path, ".git") == g.MarkerID && marker.ModTime().UnixNano() == g.MarkerTime
}
