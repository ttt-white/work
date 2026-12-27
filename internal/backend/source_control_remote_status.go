package backend

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os/exec"
	"slices"
	"strconv"
	"strings"
)

// Upstream counts describe what would be pushed or pulled. They intentionally
// do not follow the comparison picker, which can point at any other branch.
type GitRemoteStatus struct {
	Version      string `json:"version"`
	Branch       string `json:"branch"`
	Head         string `json:"head"`
	Upstream     string `json:"upstream"`
	UpstreamOID  string `json:"upstreamOid"`
	Ahead        int    `json:"ahead"`
	Behind       int    `json:"behind"`
	Equivalent   bool   `json:"equivalent"`
	PullFirst    bool   `json:"pullFirst"`
	AutoStash    bool   `json:"autoStash"`
	SuppressPull bool   `json:"suppressPull,omitempty"`
	RebasedTwins bool   `json:"rebasedTwins,omitempty"`
}

type remotePlan struct {
	GitRemoteStatus
	remote, remoteBranch            string
	pushRemote, pushBranch, pushTip string
	pushBlocked                     string
	firstPublish                    bool
	configID                        string
	remotes                         []string
}

func (s *AppService) GitRemoteStatus(ctx context.Context, path, branch string) (GitRemoteStatus, error) {
	if err := s.checkGitWorkspace(ctx, path); err != nil {
		return GitRemoteStatus{}, err
	}
	plan, err := readRemotePlan(ctx, path, branch)
	if errors.Is(err, errUnbornBranch) {
		return GitRemoteStatus{Branch: branch}, nil
	}
	if err == nil {
		s.Projects.Mu.Lock()
		s.Projects.matchRemoteRebase(path, &plan)
		s.Projects.Mu.Unlock()
	}
	return plan.GitRemoteStatus, err
}

func gitRemoteConfig(ctx context.Context, path, branch string) (map[string]string, string, error) {
	// Resolve the actual configured transport locally. Never send URLs, user
	// info or arbitrary Git config values to the WebView or an AI prompt.
	data, err := gitBounded(ctx, path, 2<<20, "config", "--null", "--get-regexp", `^(remote\..*\.(url|pushurl|mirror|fetch)|branch\..*\.(remote|pushremote|merge|base|rebase)|remote\.pushdefault|pull\.(rebase|ff)|rebase\.autostash|url\..*\.(insteadof|pushinsteadof))$`)
	var exit *exec.ExitError
	if err != nil && (!errors.As(err, &exit) || exit.ExitCode() != 1) {
		return nil, "", errors.New("无法读取 Git 远程配置")
	}
	config := map[string]string{}
	for row := range strings.SplitSeq(data, "\x00") {
		key, value, ok := strings.Cut(row, "\n")
		if !ok {
			if key == "" {
				continue
			}
			value = "true" // A bare config flag enables mirror or autoStash.
		}
		if strings.HasPrefix(key, "branch.") && !strings.HasPrefix(key, "branch."+branch+".") {
			continue
		}
		if _, seen := config[key]; seen && key == "branch."+branch+".merge" {
			return nil, "", errors.New("当前分支配置了多个上游，请检查 Git 配置")
		}
		config[key] = value
	}
	return config, fmt.Sprintf("%x", sha256.Sum256([]byte(data))), nil
}
func configEnabled(v string) bool {
	switch strings.ToLower(v) {
	case "true", "yes", "on", "1":
		return true
	}
	n, err := strconv.Atoi(v)
	return err == nil && n != 0
}
func remoteBranchParts(ref string, remotes []string) (string, string) {
	full, ok := strings.CutPrefix(ref, "refs/remotes/")
	if !ok {
		return "", ""
	}
	var name string
	for _, r := range remotes {
		if len(r) > len(name) && strings.HasPrefix(full, r+"/") {
			name = r
		}
	}
	if name == "" {
		return "", ""
	}
	return name, strings.TrimPrefix(full, name+"/")
}
func localRemoteTip(ctx context.Context, path, remote, branch string) string {
	if remote == "" || branch == "" || strings.HasPrefix(branch, "-") {
		return ""
	}
	ref := "refs/remotes/" + remote + "/" + branch
	oid, err := Git(ctx, path, "show-ref", "--hash", "--verify", ref)
	if err != nil {
		return ""
	}
	return oid
}
func (plan *remotePlan) safeTarget(remote, branch string) bool {
	return slices.Contains(plan.remotes, remote) && remote != "." && remote != "" && !strings.HasPrefix(remote, "-") && !strings.ContainsAny(remote, ":\n\r\t") && branch != "" && branch != "HEAD" && !strings.HasPrefix(branch, "-")
}
func branchIsBase(base, remote, name string) bool {
	base = strings.TrimSpace(base)
	return base == name || base == "refs/heads/"+name || strings.TrimPrefix(strings.TrimPrefix(base, "refs/"), "remotes/") == remote+"/"+name
}

func localDefaultBranch(ctx context.Context, path, remote, name string) bool {
	if name == "main" || name == "master" {
		return true
	}
	head, _ := Git(ctx, path, "symbolic-ref", "--quiet", "refs/remotes/"+remote+"/HEAD")
	if head == "" && remote != "origin" {
		return localDefaultBranch(ctx, path, "origin", name)
	}
	return head == "refs/remotes/"+remote+"/"+name
}

func (plan *remotePlan) readTargets(ctx context.Context, path string, config map[string]string) {
	b := plan.Branch
	key := "branch." + b + "."
	configured := config[key+"remote"]
	merge, _ := strings.CutPrefix(config[key+"merge"], "refs/heads/")
	if !strings.HasPrefix(config[key+"merge"], "refs/heads/") {
		merge = ""
	}
	// Legacy checkouts can still track origin/main after publishing origin/topic.
	// Keep a contributor's own remote when it tracks a same-named branch.
	origin := localRemoteTip(ctx, path, "origin", b)
	remote, branch := configured, merge
	if origin != "" && (configured == "origin" || configured == "" || (configured != "." && merge != b && !slices.Contains(plan.remotes, configured))) {
		remote, branch = "origin", b
	}
	if plan.safeTarget(remote, branch) {
		if oid := localRemoteTip(ctx, path, remote, branch); oid != "" {
			plan.remote, plan.remoteBranch = remote, branch
			plan.Upstream, plan.UpstreamOID = remote+"/"+branch, oid
		}
	}
	push := config[key+"pushremote"]
	if push == "" {
		push = config["remote.pushdefault"]
	}
	if push == "" {
		push = configured
	}
	if push == "." {
		push = "origin"
	}
	if push == "" {
		push = "origin"
		if len(plan.remotes) == 1 {
			push = plan.remotes[0]
		}
	}
	if !plan.safeTarget(push, b) {
		plan.pushBlocked = "无法确定可用的推送目标，请检查 Git 远程配置"
		return
	}
	target := b
	if merge != "" && push == configured {
		target = merge
	}
	base := config[key+"base"]
	isBase := branchIsBase(base, push, target)
	if isBase || (target != b && (push == "origin" || push == "upstream" || localDefaultBranch(ctx, path, push, target))) {
		// Never redirect a configured fork to another remote just because its
		// tracking ref differs. Only a recognized base allows first publication.
		legacy := push == "origin" && target != b && origin != "" && !branchIsBase(base, "origin", b)
		knownBase := isBase || ((push == "origin" || push == "upstream") && localDefaultBranch(ctx, path, push, target))
		if !knownBase || (!legacy && origin != "") || !plan.safeTarget("origin", b) || localDefaultBranch(ctx, path, "origin", b) || branchIsBase(base, "origin", b) {
			plan.pushBlocked = "所跟踪的分支与推送目标不一致，请检查 Git 上游配置"
			return
		}
		push, target = "origin", b
		plan.firstPublish = !legacy
	}
	// One visible action must not update a mirror or several destinations.
	urls, err := Git(ctx, path, "remote", "get-url", "--push", "--all", push)
	if !plan.safeTarget(push, target) || configEnabled(config["remote."+push+".mirror"]) || err != nil || urls == "" || strings.ContainsAny(urls, "\r\n") {
		plan.pushBlocked = "无法确定唯一的推送目标，请检查 Git 远程配置"
		return
	}
	plan.pushRemote, plan.pushBranch = push, target
	plan.pushTip = localRemoteTip(ctx, path, push, target)
}

var errUnbornBranch = errors.New("当前分支尚无提交")

func readRemotePlan(ctx context.Context, path, branch string) (remotePlan, error) {
	var plan remotePlan
	if current, detached := CurrentBranch(ctx, path); branch == "" || current != branch || detached {
		return plan, errors.New("当前分支已变化，请刷新后重试")
	}
	plan.Branch = branch
	head, err := Git(ctx, path, "rev-parse", "--verify", "HEAD^{commit}")
	if err != nil {
		return plan, errUnbornBranch
	}
	plan.Head = head
	remotes, err := Git(ctx, path, "remote")
	if err != nil {
		return plan, errors.New("无法读取远程仓库")
	}
	if remotes != "" {
		plan.remotes = strings.Split(remotes, "\n")
	}
	config, configID, err := gitRemoteConfig(ctx, path, branch)
	if err != nil {
		return plan, err
	}
	plan.configID = configID
	plan.AutoStash = configEnabled(config["rebase.autostash"])
	plan.readTargets(ctx, path, config)
	if plan.Upstream != "" {
		raw, err := Git(ctx, path, "rev-list", "--left-right", "--count", head+"..."+plan.UpstreamOID, "--")
		nums := strings.Fields(raw)
		if err != nil || len(nums) != 2 {
			return plan, errors.New("无法比较上游分支")
		}
		plan.Ahead, _ = strconv.Atoi(nums[0])
		plan.Behind, _ = strconv.Atoi(nums[1])
		if plan.Ahead > 0 && plan.Behind > 0 {
			equivalent, collision := divergedGitTwins(ctx, path, head, plan.UpstreamOID, plan.Ahead, plan.Behind)
			plan.Equivalent = equivalent && plan.pushRemote == plan.remote && plan.pushBranch == plan.remoteBranch
			plan.PullFirst = collision
		}
	}
	// The renderer cannot supply a destination. The reviewed local refs and
	// remote configuration must still describe the same operation at click time.
	plan.Version = fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join([]string{path, branch, head, configID, plan.Upstream, plan.UpstreamOID, plan.pushRemote, plan.pushBranch, plan.pushTip, plan.pushBlocked}, "\x00"))))
	return plan, ctx.Err()
}

func divergedGitTwins(ctx context.Context, path, head, upstream string, ahead, behind int) (equivalent, collision bool) {
	if ahead+behind > 2000 {
		return false, false
	}
	// patch-id ignores whitespace. Require a second comparison that preserves
	// all added/removed bytes, binary blob IDs and missing-newline markers.
	unmatched, err := Git(ctx, path, "rev-list", "--right-only", "--cherry-pick", "--count", head+"..."+upstream, "--")
	if err != nil || unmatched != "0" {
		return false, false
	}
	left, ok := branchPatches(ctx, path, upstream+".."+head, ahead)
	if !ok {
		return false, false
	}
	right, ok := branchPatches(ctx, path, head+".."+upstream, behind)
	if !ok {
		return false, false
	}
	for signature, count := range right {
		if left[signature] < count {
			return false, true
		}
	}
	return true, false
}
func branchPatches(ctx context.Context, path, interval string, count int) (map[[32]byte]int, bool) {
	raw, err := gitBounded(ctx, path, 8<<20, "log", "--no-merges", "--root", "--no-show-signature", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--full-index", "--binary", "--format=%x00%H", "-p", "--unified=3", "--inter-hunk-context=0", "--diff-algorithm=myers", "--no-indent-heuristic", interval, "--")
	if err != nil || strings.Count(raw, "\x00") != count {
		return nil, false
	}
	result := make(map[[32]byte]int)
	for commit := range strings.SplitSeq(strings.TrimPrefix(raw, "\x00"), "\x00") {
		_, diff, _ := strings.Cut(commit, "\n")
		var normalized strings.Builder
		for line := range strings.SplitSeq(diff, "\n") {
			if line == "" || strings.HasPrefix(line, "@@ ") || strings.HasPrefix(line, "index ") {
				continue
			}
			if line[0] == ' ' {
				line = " " + strings.Join(strings.Fields(line), "")
			}
			normalized.WriteString(line)
			normalized.WriteByte('\n')
		}
		if normalized.Len() == 0 {
			return nil, false
		}
		result[sha256.Sum256([]byte(normalized.String()))]++
	}
	return result, true
}

// A rebase can leave old copies of the rewritten commits on the upstream.
// Only a rebase started here (including a matching Continue) may suppress
// Pull, and only until the upstream tip or old-copy count changes.
type remoteRebase struct {
	branch, upstream, head, stop string
	behind                       int
}

// Caller holds projectStore.mu. Re-read local refs after the last rebase step.
func (p *ProjectStore) recordRemoteRebase(ctx context.Context, path, branch, upstream string, op *GitOperation) {
	delete(p.remoteRebases, path)
	marker := remoteRebase{branch: branch, upstream: upstream}
	if op != nil {
		if op.Kind != "rebase" || op.Branch != branch || op.Identity == "" {
			return
		}
		marker.stop = op.Identity
	} else {
		plan, err := readRemotePlan(ctx, path, branch)
		if err != nil || plan.UpstreamOID != upstream || plan.Ahead == 0 || plan.Behind == 0 || plan.remote != plan.pushRemote || plan.remoteBranch != plan.pushBranch {
			return
		}
		marker.head, marker.behind = plan.Head, plan.Behind
	}
	if p.remoteRebases == nil {
		p.remoteRebases = make(map[string]remoteRebase)
	}
	p.remoteRebases[path] = marker
}

func (p *ProjectStore) matchRemoteRebase(path string, plan *remotePlan) {
	marker, ok := p.remoteRebases[path]
	if !ok || marker.stop != "" {
		return
	}
	if marker.branch != plan.Branch || marker.upstream != plan.UpstreamOID || marker.behind != plan.Behind || plan.Ahead == 0 || plan.remote != plan.pushRemote || plan.remoteBranch != plan.pushBranch {
		delete(p.remoteRebases, path)
		return
	}
	plan.SuppressPull = true
	plan.RebasedTwins = plan.PullFirst && marker.head == plan.Head
}
