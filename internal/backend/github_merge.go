package backend

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Keep the user's selection fixed while the menu and confirmation are open.
// Resolve the immutable PR node from the connected project's private snapshot.
type GitHubMergeTarget struct {
	Path           string `json:"path"`
	Repository     string `json:"repository"`
	Number         int    `json:"number"`
	Viewer         string `json:"viewer"`
	Head           string `json:"head"`
	HeadRepository string `json:"headRepository"`
	HeadSHA        string `json:"headSha"`
	Base           string `json:"base"`
}

type GitHubMergeOptions struct {
	Methods          []string `json:"methods"`
	Checks           string   `json:"checks"`
	KeepBranchReason string   `json:"keepBranchReason"`
}

type GitHubMergeResult struct {
	BranchDeleted bool   `json:"branchDeleted"`
	BranchWarning string `json:"branchWarning"`
}

type githubPullKey struct {
	repository string
	number     int
}

var (
	githubHeadSHA          = regexp.MustCompile(`^[0-9a-f]{40}$`)
	errGitHubPullChanged   = errors.New("PR 的提交、分支或状态已变化，请刷新后重新确认")
	errGitHubViewerChanged = errors.New("GitHub 登录账号已变化，请刷新后重新确认")
	errGitHubMergeDenied   = errors.New("当前 GitHub 账号没有此仓库的合并权限")
	errGitHubMergeMethod   = errors.New("此分支不支持所选合并方式，请重新选择")
	errGitHubMergeRejected = errors.New("GitHub 拒绝了合并，请检查分支规则、审查和检查结果")
	errGitHubMergeUnknown  = errors.New("暂时无法确认合并结果，请先刷新或前往 GitHub 核对 PR 状态")
	errGitHubMergeQueue    = errors.New("目标分支使用合并队列，请前往 GitHub 排队合并")
	errGitHubMerging       = errors.New("此 PR 正在合并，请勿重复提交")
)

// Query policy only for the selected PR. The inbox stays cheap and readable
// even on servers without support for the newer branch rules fields.
const githubMergeQuery = `query WorkMergeOptions($owner: String!, $name: String!, $number: Int!) {
 viewer { login }
 repository(owner: $owner, name: $name) {
  nameWithOwner viewerPermission viewerDefaultMergeMethod defaultBranchRef { name }
  mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
  pullRequest(number: $number) {
   id number state isDraft headRefName headRefOid baseRefName isCrossRepository
   headRepository { nameWithOwner }
   reviewDecision mergeable mergeStateStatus canBeRebased isMergeQueueEnabled
   statusCheckRollup { state }
   baseRef {
    refUpdateRule { requiresLinearHistory }
    rules(first: 100) {
     pageInfo { hasNextPage }
     nodes { type parameters { ... on PullRequestParameters { allowedMergeMethods } } }
    }
   }
  }
 }
}`

// Use the node ID (not just owner/repo + number) and let GitHub enforce the
// expected commit atomically. This mutation cannot enable auto-merge or queue.
const githubMergeMutation = `mutation WorkMerge($id: ID!, $head: GitObjectID!, $method: PullRequestMergeMethod!) {
 mergePullRequest(input: {pullRequestId: $id, expectedHeadOid: $head, mergeMethod: $method}) {
  pullRequest { id number merged updatedAt }
 }
}`

type githubMergeRepository struct {
	NameWithOwner, ViewerPermission, ViewerDefaultMergeMethod  string
	DefaultBranchRef                                           struct{ Name string }
	MergeCommitAllowed, SquashMergeAllowed, RebaseMergeAllowed bool
	PullRequest                                                struct {
		ID, State, HeadRefName, HeadRefOid, BaseRefName string
		IsCrossRepository                               bool
		HeadRepository                                  struct{ NameWithOwner string }
		Number                                          int
		ReviewDecision, Mergeable, MergeStateStatus     string
		IsDraft, CanBeRebased, IsMergeQueueEnabled      bool
		StatusCheckRollup                               struct{ State string }
		BaseRef                                         *struct {
			RefUpdateRule struct{ RequiresLinearHistory bool }
			Rules         struct {
				PageInfo struct{ HasNextPage bool }
				Nodes    []struct {
					Type       string
					Parameters struct{ AllowedMergeMethods []string }
				}
			}
		}
	}
}

func (repo githubMergeRepository) options() (GitHubMergeOptions, error) {
	var opts GitHubMergeOptions
	pr := repo.PullRequest
	switch {
	case repo.ViewerPermission != "ADMIN" && repo.ViewerPermission != "MAINTAIN" && repo.ViewerPermission != "WRITE":
		return opts, errGitHubMergeDenied
	case pr.State != "OPEN" || pr.IsDraft || pr.BaseRef == nil:
		return opts, errGitHubPullChanged
	case pr.IsMergeQueueEnabled:
		return opts, errGitHubMergeQueue
	case pr.Mergeable == "CONFLICTING" || pr.MergeStateStatus == "DIRTY":
		return opts, errors.New("分支存在冲突，请解决冲突后再合并")
	case pr.ReviewDecision == "REVIEW_REQUIRED":
		return opts, errors.New("此 PR 还需要审查批准")
	case pr.ReviewDecision == "CHANGES_REQUESTED":
		return opts, errors.New("审查者要求修改，请处理后再合并")
	case pr.MergeStateStatus == "BEHIND":
		return opts, errors.New("来源分支落后于目标分支，请先更新分支")
	case pr.MergeStateStatus == "BLOCKED":
		return opts, errors.New("尚未满足目标分支的合并要求，请前往 GitHub 查看详情")
	case pr.Mergeable != "MERGEABLE" || !slices.Contains([]string{"CLEAN", "HAS_HOOKS", "UNSTABLE"}, pr.MergeStateStatus):
		return opts, errors.New("GitHub 尚未确定此 PR 能否合并，请稍后重试")
	case pr.BaseRef.Rules.PageInfo.HasNextPage:
		return opts, errors.New("此分支规则较多，请前往 GitHub 核对后合并")
	}
	allowed := map[string]bool{
		"MERGE":  repo.MergeCommitAllowed && !pr.BaseRef.RefUpdateRule.RequiresLinearHistory,
		"SQUASH": repo.SquashMergeAllowed,
		"REBASE": repo.RebaseMergeAllowed && pr.CanBeRebased,
	}
	for _, rule := range pr.BaseRef.Rules.Nodes {
		switch rule.Type {
		case "MERGE_QUEUE":
			return opts, errGitHubMergeQueue
		case "REQUIRED_LINEAR_HISTORY":
			allowed["MERGE"] = false
		case "PULL_REQUEST":
			if methods := rule.Parameters.AllowedMergeMethods; methods != nil {
				for method := range allowed {
					allowed[method] = allowed[method] && slices.Contains(methods, method)
				}
			}
		}
	}
	for _, method := range []string{repo.ViewerDefaultMergeMethod, "SQUASH", "MERGE", "REBASE"} {
		if allowed[method] {
			opts.Methods = append(opts.Methods, strings.ToLower(method))
			delete(allowed, method)
		}
	}
	if len(opts.Methods) == 0 {
		return opts, errors.New("此 PR 暂无可用的合并方式，请前往 GitHub 查看分支规则")
	}
	opts.Checks = pr.StatusCheckRollup.State
	if pr.MergeStateStatus == "UNSTABLE" && (opts.Checks == "" || opts.Checks == "SUCCESS") {
		opts.Checks = "UNSTABLE"
	}
	opts.KeepBranchReason = githubKeepBranchReason(pr.HeadRefName, pr.BaseRefName, repo.DefaultBranchRef.Name, pr.IsCrossRepository)
	return opts, nil
}

// Called with the project lock, both before starting the check and immediately
// before issuing the write. Never accept a repository supplied in isolation.
func (p *ProjectStore) githubMergePull(target GitHubMergeTarget) (*githubSubscription, GitHubPullRequest, error) {
	sub := p.github[target.Path]
	var empty GitHubPullRequest
	if sub == nil || sub.Repository != target.Repository || !slices.Contains(p.Paths, target.Path) || githubRepository(target.Repository, true) != target.Repository {
		return nil, empty, errGitHubChanged
	}
	if sub.snapshot.Viewer == "" {
		return nil, empty, errGitHubLogin
	}
	if target.Viewer != sub.snapshot.Viewer {
		return nil, empty, errGitHubViewerChanged
	}
	for _, row := range sub.snapshot.Pulls {
		if row.Number == target.Number && row.Number > 0 && row.State == "open" && row.nodeID != "" &&
			row.Head == target.Head && row.HeadRepository == target.HeadRepository && row.Base == target.Base &&
			row.HeadSHA == target.HeadSHA && githubHeadSHA.MatchString(row.HeadSHA) {
			return sub, row, nil
		}
	}
	return nil, empty, errGitHubPullChanged
}

func (s *AppService) githubMergeCandidate(ctx context.Context, target GitHubMergeTarget, reserve bool) (*githubSubscription, GitHubPullRequest, error) {
	if _, remote := ctx.Value(remoteWindowKey{}).(int); remote || (s.remote != nil && s.remote.window(ctx) != "") {
		return nil, GitHubPullRequest{}, errRemoteUnsupported
	}
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	sub, pull, err := p.githubMergePull(target)
	if err != nil {
		return nil, pull, err
	}
	key := githubPullKey{strings.ToLower(target.Repository), target.Number}
	if p.githubMerging[key] {
		return nil, pull, errGitHubMerging
	}
	if reserve {
		if p.githubMerging == nil {
			p.githubMerging = map[githubPullKey]bool{}
		}
		p.githubMerging[key] = true
		p.signalGitHub()
	}
	return sub, pull, nil
}

func readGitHubMergeOptions(ctx context.Context, target GitHubMergeTarget, pull GitHubPullRequest) (GitHubMergeOptions, error) {
	var empty GitHubMergeOptions
	host, slug, _ := strings.Cut(target.Repository, "/")
	owner, name, _ := strings.Cut(slug, "/")
	if !ValidDirectory(target.Path) {
		return empty, errGitHubChanged
	}
	if host != "github.com" && !matchesGitHubRemote(githubRemotes(ctx, target.Path), target.Repository) {
		return empty, errGitHubEnterprise
	}
	data, err := runGitHub(ctx, host != "github.com", "api", "graphql", "--hostname", host, "-f", "query="+githubMergeQuery, "-f", "owner="+owner, "-f", "name="+name, "-F", "number="+strconv.Itoa(target.Number))
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return empty, errors.New("检查合并条件超时，请稍后重试")
		}
		return empty, err
	}
	var result struct {
		Errors []json.RawMessage
		Data   struct {
			Viewer     struct{ Login string }
			Repository *githubMergeRepository
		}
	}
	if json.Unmarshal(data, &result) != nil || len(result.Errors) > 0 || result.Data.Repository == nil {
		return empty, errGitHubResponse
	}
	if result.Data.Viewer.Login != target.Viewer {
		return empty, errGitHubViewerChanged
	}
	repo := result.Data.Repository
	pr := repo.PullRequest
	if !strings.EqualFold(repo.NameWithOwner, slug) || pr.Number != pull.Number || pr.ID != pull.nodeID || pr.HeadRefName != pull.Head || pr.HeadRefOid != target.HeadSHA || pr.BaseRefName != target.Base {
		return empty, errGitHubPullChanged
	}
	if pr.HeadRepository.NameWithOwner == "" || !strings.EqualFold(host+"/"+pr.HeadRepository.NameWithOwner, pull.HeadRepository) {
		return empty, errGitHubPullChanged
	}
	if !strings.EqualFold(pull.HeadRepository, target.Repository) {
		repo.PullRequest.IsCrossRepository = true
	}
	return repo.options()
}

func (s *AppService) CheckGitHubMerge(ctx context.Context, target GitHubMergeTarget) (GitHubMergeOptions, error) {
	_, pull, err := s.githubMergeCandidate(ctx, target, false)
	if err != nil {
		return GitHubMergeOptions{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	return readGitHubMergeOptions(ctx, target, pull)
}

func (s *AppService) MergeGitHubPull(ctx context.Context, target GitHubMergeTarget, method, checks string, deleteBranch bool) (GitHubMergeResult, error) {
	if method != "merge" && method != "squash" && method != "rebase" {
		return GitHubMergeResult{}, errGitHubMergeMethod
	}
	sub, pull, err := s.githubMergeCandidate(ctx, target, true)
	if err != nil {
		return GitHubMergeResult{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	p := s.Projects
	opts, err := p.submitGitHubMerge(ctx, target, sub, pull, method, checks)
	if err != nil || !deleteBranch {
		return GitHubMergeResult{}, err
	}
	if opts.KeepBranchReason != "" {
		return GitHubMergeResult{BranchWarning: opts.KeepBranchReason}, nil
	}
	return p.deleteMergedGitHubBranch(ctx, target, sub, pull), nil
}

// Publish a confirmed merge before any optional cleanup. A slow or failed
// cleanup must never make another window offer a second merge.
func (p *ProjectStore) submitGitHubMerge(ctx context.Context, target GitHubMergeTarget, sub *githubSubscription, pull GitHubPullRequest, method, checks string) (GitHubMergeOptions, error) {
	var mergedAt time.Time
	defer func() { p.finishGitHubMerge(target, pull, mergedAt) }()
	opts, err := readGitHubMergeOptions(ctx, target, pull)
	if err != nil {
		return GitHubMergeOptions{}, err
	}
	if !slices.Contains(opts.Methods, method) {
		return GitHubMergeOptions{}, errGitHubMergeMethod
	}
	if opts.Checks != checks && opts.Checks != "SUCCESS" {
		return GitHubMergeOptions{}, errors.New("CI 检查结果已变化，请重新确认后合并")
	}
	p.Mu.Lock()
	current, row, err := p.githubMergePull(target)
	p.Mu.Unlock()
	if err != nil {
		return GitHubMergeOptions{}, err
	}
	if current != sub || row.nodeID != pull.nodeID {
		return GitHubMergeOptions{}, errGitHubChanged
	}
	if ctx.Err() != nil {
		return GitHubMergeOptions{}, ctx.Err()
	}
	host, _, _ := strings.Cut(target.Repository, "/")
	data, err := runGitHub(ctx, host != "github.com", "api", "graphql", "--hostname", host, "-f", "query="+githubMergeMutation, "-f", "id="+pull.nodeID, "-f", "head="+target.HeadSHA, "-f", "method="+strings.ToUpper(method))
	if err != nil {
		if errors.Is(err, errGitHubNetwork) || errors.Is(err, errGitHubResponse) || ctx.Err() != nil {
			return GitHubMergeOptions{}, errGitHubMergeUnknown
		}
		return GitHubMergeOptions{}, err
	}
	var result struct {
		Errors []json.RawMessage
		Data   struct {
			MergePullRequest struct {
				PullRequest struct {
					ID        string
					Number    int
					Merged    bool
					UpdatedAt time.Time
				}
			}
		}
	}
	if json.Unmarshal(data, &result) != nil {
		return GitHubMergeOptions{}, errGitHubMergeUnknown
	}
	if len(result.Errors) > 0 {
		return GitHubMergeOptions{}, errGitHubMergeRejected
	}
	merged := result.Data.MergePullRequest.PullRequest
	if !merged.Merged || merged.ID != pull.nodeID || merged.Number != target.Number || merged.UpdatedAt.IsZero() {
		return GitHubMergeOptions{}, errGitHubMergeUnknown
	}
	mergedAt = merged.UpdatedAt
	return opts, nil
}

// Publish the confirmed result to every window immediately, then refresh all
// linked copies. A failed/ambiguous write is also reconciled, never retried.
func (p *ProjectStore) finishGitHubMerge(target GitHubMergeTarget, pull GitHubPullRequest, mergedAt time.Time) {
	p.Mu.Lock()
	defer p.Mu.Unlock()
	delete(p.githubMerging, githubPullKey{strings.ToLower(target.Repository), target.Number})
	for _, sub := range p.github {
		if !strings.EqualFold(sub.Repository, target.Repository) {
			continue
		}
		sub.refreshPending = sub.cancel != nil
		sub.next = time.Time{}
		if mergedAt.IsZero() {
			continue
		}
		for i := range sub.snapshot.Pulls {
			row := &sub.snapshot.Pulls[i]
			if row.nodeID != pull.nodeID || row.Number != pull.Number {
				continue
			}
			row.State, row.Requested, row.UpdatedAt = "merged", false, mergedAt.UnixMilli()
			row.Version = row.version(sub.snapshot.Viewer)
			sub.LatestUpdate = max(sub.LatestUpdate, row.UpdatedAt)
			receipt := sub.Seen[row.Number]
			receipt.Version, receipt.Unread = row.Version, false
			sub.Seen[row.Number] = receipt
			sub.dirty = true
		}
	}
	p.signalGitHub()
}
