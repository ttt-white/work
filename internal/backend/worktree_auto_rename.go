package backend

import (
	"context"
	_ "embed"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// Only renderer-confirmed work (never a draft or a replay) reaches the
// generator. Keep text generation separate from the guarded Git write so
// turning off the setting or leaving the workspace cancels the rename.
type WorktreeNameRequest struct {
	WorktreeID         string `json:"worktreeId"`
	Path               string `json:"path"`
	Branch             string `json:"branch"`
	BranchPrefix       string `json:"branchPrefix"`
	BranchPrefixCustom string `json:"branchPrefixCustom"`
	Agent              string `json:"agent"`
	Template           string `json:"template"`
	FirstPrompt        string `json:"firstPrompt"`
	AssistantMessage   string `json:"assistantMessage,omitempty"`
}

type BranchProposal struct {
	Tree    generatedWorktree
	Name    string
	Started time.Time
}

//go:embed assets/prompts/branch-name-prompt.txt
var branchNameTemplate string

func WorktreeNamePrompt(req WorktreeNameRequest) (string, error) {
	first := clippedCommitText(strings.TrimSpace(req.FirstPrompt), 16000)
	reply := clippedCommitText(strings.TrimSpace(req.AssistantMessage), 8000)
	if first == "" || strings.TrimSpace(req.Template) == "" || len(req.Template) > 16000 || strings.ContainsRune(req.Template, 0) {
		return "", errors.New("无法生成分支名称，请检查分支名称命令模板")
	}
	previewReply := reply
	if previewReply == "" {
		previewReply = "（暂无）"
	}
	base := strings.NewReplacer("{firstPrompt}", first, "{assistantMessage}", previewReply).Replace(strings.TrimSpace(branchNameTemplate))
	// Substitute once. Braces in the first message are literal user text.
	if strings.Count(req.Template, "{basePrompt}")+strings.Count(req.Template, "{firstPrompt}")+strings.Count(req.Template, "{assistantMessage}") > 16 {
		return "", errors.New("分支名称命令模板过长")
	}
	return strings.NewReplacer("{basePrompt}", base, "{firstPrompt}", first, "{assistantMessage}", reply).Replace(req.Template), nil
}

var slugBreaks = regexp.MustCompile(`[^a-z0-9\p{Han}]+`)
var creationTier = regexp.MustCompile(`-\d+$`)

func BranchSlug(text, prefix string) string {
	normalize := func(v string) string {
		data := strings.Map(func(r rune) rune {
			if unicode.Is(unicode.Mn, r) {
				return -1
			}
			return unicode.ToLower(r)
		}, norm.NFD.String(v))
		return strings.Trim(slugBreaks.ReplaceAllString(data, "-"), "-")
	}
	slug := normalize(text)
	pref := normalize(prefix)
	if slug == pref {
		return ""
	}
	if pref != "" {
		slug = strings.TrimPrefix(slug, pref+"-")
	}
	words := strings.Split(slug, "-")
	return worktreeSegment(strings.Join(words[:min(4, len(words))], "-"))
}

func (p *ProjectStore) GeneratedTarget(ctx context.Context, id, path, branch string) (generatedWorktree, worktreeRefs, bool) {
	tree, ok := p.GeneratedWorktrees[id]
	if !ok || !tree.Pending || path == "" || p.activePath(ctx) != path || branch != tree.OriginalBranch || !tree.matches(GitWorktree{Path: path, Branch: branch}) {
		return generatedWorktree{}, worktreeRefs{}, false
	}
	leaf := branch[strings.LastIndexByte(branch, '/')+1:]
	if leaf != tree.Label || !slices.Contains(CreaturePool, creationTier.ReplaceAllString(leaf, "")) {
		return generatedWorktree{}, worktreeRefs{}, false
	}
	common, err := gitCommonDir(ctx, path)
	if err != nil {
		return generatedWorktree{}, worktreeRefs{}, false
	}
	dir, err := Git(ctx, path, "rev-parse", "--absolute-git-dir")
	if err != nil {
		return generatedWorktree{}, worktreeRefs{}, false
	}
	dir, err = CanonicalPath(dir)
	if err != nil || dir == common || id != worktreeID(common, dir) {
		return generatedWorktree{}, worktreeRefs{}, false
	}
	if _, err = os.Lstat(filepath.Join(dir, "index.lock")); !errors.Is(err, os.ErrNotExist) {
		return generatedWorktree{}, worktreeRefs{}, false
	}
	if op, err := ReadGitOperation(ctx, path); err != nil || op != nil {
		return generatedWorktree{}, worktreeRefs{}, false
	}
	refs, err := readWorktreeRefs(ctx, path)
	if err != nil || refs.local[foldBranch(branch)] != branch || refs.remote[foldBranch(branch)] != "" {
		return generatedWorktree{}, worktreeRefs{}, false
	}
	// A missing tracking ref still counts as published if merge was configured.
	_, err = Git(ctx, path, "config", "--get", "branch."+branch+".merge")
	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.ExitCode() != 1 {
		return generatedWorktree{}, worktreeRefs{}, false
	}
	current, detached := CurrentBranch(ctx, path)
	return tree, refs, !detached && current == branch && ctx.Err() == nil
}

func (s *AppService) SuggestWorktreeBranch(ctx context.Context, req WorktreeNameRequest) (string, error) {
	p := s.Projects
	p.Mu.Lock()
	previous, exists := p.BranchProposals[req.WorktreeID]
	if exists && time.Since(previous.Started) < 2*time.Minute {
		p.Mu.Unlock()
		return "", nil
	}
	tree, _, ok := p.GeneratedTarget(ctx, req.WorktreeID, req.Path, req.Branch)
	if !ok {
		p.Mu.Unlock()
		return "", nil
	}
	if p.BranchProposals == nil {
		p.BranchProposals = map[string]BranchProposal{}
	}
	proposal := BranchProposal{Tree: tree, Started: time.Now()}
	p.BranchProposals[req.WorktreeID] = proposal
	p.Mu.Unlock()
	defer func() {
		p.Mu.Lock()
		defer p.Mu.Unlock()
		if p.BranchProposals[req.WorktreeID] == proposal {
			delete(p.BranchProposals, req.WorktreeID)
		}
	}()
	prefix, err := workspaceBranchPrefix(ctx, req.Path, req.BranchPrefix, req.BranchPrefixCustom)
	if err != nil {
		return "", err
	}
	prompt, err := WorktreeNamePrompt(req)
	if err != nil {
		return "", err
	}
	args, err := CommitAgentArgs(s, CommitMessageRecipe{Agent: req.Agent})
	if err != nil {
		return "", err
	}
	text, err := RunGitGenerator(s, ctx, req.Agent, args, prompt, "分支名称")
	if err != nil {
		return "", err
	}
	slug := BranchSlug(text, prefix)
	if slug == "" || !ChineseGitText(slug, "分支名称") {
		return "", nil
	}
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if p.BranchProposals[req.WorktreeID] != proposal {
		return "", nil
	}
	current, refs, ok := p.GeneratedTarget(ctx, req.WorktreeID, req.Path, req.Branch)
	if !ok || current != tree {
		return "", nil
	}
	for i := 1; i <= 100; i++ {
		name := tierName(slug, i)
		if prefix != "" {
			name = prefix + "/" + name
		}
		if name == tree.Branch {
			return "", nil
		}
		if refs.taken(name) {
			continue
		}
		if err := validateWorktreeBranch(ctx, req.Path, name); err != nil {
			return "", err
		}
		ready := proposal
		ready.Name = name
		p.BranchProposals[req.WorktreeID] = ready
		return name, nil
	}
	return "", nil
}

func (s *AppService) RenameGeneratedBranch(ctx context.Context, id, proposed string) (Workspace, error) {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	proposal, ok := p.BranchProposals[id]
	if !ok || proposed == "" || proposal.Name != proposed || time.Since(proposal.Started) > 3*time.Minute {
		return Workspace{}, nil
	}
	delete(p.BranchProposals, id)
	old := proposal.Tree
	if err := p.checkOperation(ctx, old.Path); err != nil {
		return Workspace{}, nil
	}
	tree, refs, ok := p.GeneratedTarget(ctx, id, old.Path, old.Branch)
	if !ok || old != tree || refs.taken(proposed) {
		return Workspace{}, nil
	}
	// Pass the expected old ref explicitly. Never rename a different branch
	// if an external checkout lands between the final probe and the command.
	if _, err := Git(ctx, tree.Path, "branch", "-m", "--", tree.Branch, proposed); err != nil {
		return Workspace{}, errors.New("无法自动重命名分支，请检查分支和 Git 状态")
	}
	tree.Pending = false
	tree.Branch = proposed
	label := strings.ReplaceAll(proposed[strings.LastIndexByte(proposed, '/')+1:], "-", " ")
	first, size := utf8.DecodeRuneInString(label)
	tree.Label = string(unicode.ToUpper(first)) + label[size:]
	p.GeneratedWorktrees[id] = tree
	w := p.snapshot(ctx)
	if err := p.SaveSelection(p.Paths, p.Current); err != nil {
		w.GitWarning = "分支已重命名，但工作区名称未能保存"
	}
	return w, nil
}
