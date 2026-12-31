package backend

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"time"
)

func githubKeepBranchReason(head, base, defaultBranch string, crossRepository bool) string {
	switch {
	case crossRepository:
		return "来源分支位于其他仓库，Work 会保留该分支。"
	case defaultBranch == "" || head == "HEAD" || !validHistoryRef("refs/heads/"+head):
		return "无法核实远程来源分支，Work 会保留该分支。"
	case head == defaultBranch || head == base:
		return "来源分支是仓库的默认分支或目标分支，Work 会保留该分支。"
	}
	return ""
}

// Read the ref again after the merge. GitHub may already have removed it, or
// the branch may now be the base or head of another open pull request.
const githubMergedBranchQuery = `query WorkMergedBranch($id: ID!, $ref: String!, $branch: String!) {
 viewer { login }
 node(id: $id) {
  ... on PullRequest {
   id number merged headRefName headRefOid baseRefName isCrossRepository viewerCanDeleteHeadRef
   headRepository { id }
   repository {
    id nameWithOwner defaultBranchRef { name }
    dependents: pullRequests(first: 1, states: [OPEN], baseRefName: $branch) { totalCount }
    ref(qualifiedName: $ref) {
     name prefix target { oid } refUpdateRule { allowsDeletions }
     associatedPullRequests(first: 1, states: [OPEN]) { totalCount }
    }
   }
  }
 }
}`

// A plain deleteRef cannot require an expected tip. updateRefs rejects this
// deletion atomically if a push lands after the read, even on squash/rebase.
const githubDeleteMergedBranchMutation = `mutation WorkDeleteMergedBranch($repo: ID!, $ref: GitRefname!, $head: GitObjectID!) {
 updateRefs(input: {repositoryId: $repo, clientMutationId: "work-merged-branch", refUpdates: [{
  name: $ref, beforeOid: $head, afterOid: "0000000000000000000000000000000000000000"
 }]}) { clientMutationId }
}`

type githubMergedBranch struct {
	ID, HeadRefName, HeadRefOid, BaseRefName  string
	Number                                    int
	Merged                                    bool
	IsCrossRepository, ViewerCanDeleteHeadRef *bool
	HeadRepository                            struct{ ID string }
	Repository                                struct {
		ID, NameWithOwner string
		DefaultBranchRef  struct{ Name string }
		Dependents        struct{ TotalCount *int }
		Ref               json.RawMessage
	}
}

type githubBranchRef struct {
	Name, Prefix           string
	Target                 struct{ Oid string }
	RefUpdateRule          json.RawMessage
	AssociatedPullRequests struct{ TotalCount *int }
}

// A nonempty repository ID authorizes the exact ref update below. A missing
// ref is success only for an explicit null in an otherwise complete reply.
// Empty ID and empty result mean the read could not establish the outcome.
func inspectMergedGitHubBranch(ctx context.Context, target GitHubMergeTarget, pull GitHubPullRequest) (string, GitHubMergeResult) {
	host, slug, _ := strings.Cut(target.Repository, "/")
	ref := "refs/heads/" + pull.Head
	var unverified GitHubMergeResult
	data, err := runGitHub(ctx, host != "github.com", "api", "graphql", "--hostname", host, "-f", "query="+githubMergedBranchQuery, "-f", "id="+pull.nodeID, "-f", "ref="+ref, "-f", "branch="+pull.Head)
	var result struct {
		Errors []json.RawMessage
		Data   struct {
			Viewer struct{ Login string }
			Node   githubMergedBranch
		}
	}
	if err != nil || json.Unmarshal(data, &result) != nil || len(result.Errors) > 0 {
		return "", unverified
	}
	pr := result.Data.Node
	repo := pr.Repository
	if result.Data.Viewer.Login != target.Viewer || !pr.Merged || pr.ID != pull.nodeID || pr.Number != pull.Number ||
		pr.HeadRefName != pull.Head || pr.BaseRefName != pull.Base || pr.HeadRefOid != pull.HeadSHA ||
		repo.ID == "" || pr.HeadRepository.ID != repo.ID || !strings.EqualFold(repo.NameWithOwner, slug) || !strings.EqualFold(pull.HeadRepository, target.Repository) {
		return "", unverified
	}
	var branch *githubBranchRef
	if json.Unmarshal(repo.Ref, &branch) != nil || repo.Dependents.TotalCount == nil || *repo.Dependents.TotalCount < 0 ||
		pr.IsCrossRepository == nil || pr.ViewerCanDeleteHeadRef == nil || repo.DefaultBranchRef.Name == "" {
		return "", unverified
	}
	reason := githubKeepBranchReason(pr.HeadRefName, pr.BaseRefName, repo.DefaultBranchRef.Name, *pr.IsCrossRepository)
	if branch == nil {
		if reason != "" {
			return "", unverified
		}
		return "", GitHubMergeResult{BranchDeleted: true}
	}
	// Only an explicit null means the ref has no rule. An omitted field or a
	// partially decoded rule does not give us permission to delete the ref.
	var rule *struct{ AllowsDeletions *bool }
	if branch.Prefix != "refs/heads/" || branch.Name != pull.Head || !githubHeadSHA.MatchString(branch.Target.Oid) ||
		branch.AssociatedPullRequests.TotalCount == nil || *branch.AssociatedPullRequests.TotalCount < 0 ||
		json.Unmarshal(branch.RefUpdateRule, &rule) != nil || (rule != nil && rule.AllowsDeletions == nil) {
		return "", unverified
	}
	if reason != "" {
		return "", GitHubMergeResult{BranchWarning: reason}
	}
	if branch.Target.Oid != pull.HeadSHA {
		return "", GitHubMergeResult{BranchWarning: "远程来源分支已有新提交，已保留该分支。"}
	}
	if *repo.Dependents.TotalCount != 0 || *branch.AssociatedPullRequests.TotalCount != 0 {
		return "", GitHubMergeResult{BranchWarning: "其他进行中的 PR 仍在使用此分支，已保留该分支。"}
	}
	if !*pr.ViewerCanDeleteHeadRef || (rule != nil && !*rule.AllowsDeletions) {
		return "", GitHubMergeResult{BranchWarning: "当前权限或分支保护规则不允许删除远程来源分支。"}
	}
	return repo.ID, GitHubMergeResult{}
}

// Cleanup runs only after a confirmed merge. It never changes the merge
// outcome or reads a local checkout to decide which branch to delete.
func (p *ProjectStore) deleteMergedGitHubBranch(ctx context.Context, target GitHubMergeTarget, sub *githubSubscription, pull GitHubPullRequest) GitHubMergeResult {
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	repoID, status := inspectMergedGitHubBranch(ctx, target, pull)
	if repoID == "" {
		if !status.BranchDeleted && status.BranchWarning == "" {
			status.BranchWarning = "无法核实远程来源分支，已跳过删除。请在 GitHub 查看。"
		}
		return status
	}
	p.Mu.Lock()
	current := p.github[target.Path] == sub && sub.Repository == target.Repository && sub.snapshot.Viewer == target.Viewer && slices.Contains(p.Paths, target.Path)
	p.Mu.Unlock()
	if !current || ctx.Err() != nil {
		return GitHubMergeResult{BranchWarning: "无法核实项目关联或登录状态，已跳过删除。"}
	}
	host, _, _ := strings.Cut(target.Repository, "/")
	ref := "refs/heads/" + pull.Head
	data, err := runGitHub(ctx, host != "github.com", "api", "graphql", "--hostname", host, "-f", "query="+githubDeleteMergedBranchMutation, "-f", "repo="+repoID, "-f", "ref="+ref, "-f", "head="+pull.HeadSHA)
	var deleted struct {
		Errors []json.RawMessage
		Data   struct {
			UpdateRefs struct{ ClientMutationID string }
		}
	}
	if err != nil || json.Unmarshal(data, &deleted) != nil || len(deleted.Errors) > 0 || deleted.Data.UpdateRefs.ClientMutationID != "work-merged-branch" {
		// Auto-deletion may have won the race, or a successful write may
		// have lost its response. Reconcile once without retrying the write.
		if ctx.Err() == nil && err != errGitHubRate && err != errGitHubLogin {
			if _, after := inspectMergedGitHubBranch(ctx, target, pull); after.BranchDeleted || after.BranchWarning != "" {
				return after
			}
		}
		return GitHubMergeResult{BranchWarning: "无法确认远程来源分支是否已删除，请在 GitHub 查看。"}
	}
	return GitHubMergeResult{BranchDeleted: true}
}
