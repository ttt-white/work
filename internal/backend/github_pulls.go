package backend

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Only a bounded summary crosses the bridge. Build links from the validated
// repository and PR number, never a URL supplied by the API or Git config.
type GitHubPullRequest struct {
	nodeID         string
	Number         int      `json:"number"`
	Title          string   `json:"title"`
	Author         string   `json:"author"`
	State          string   `json:"state"`
	UpdatedAt      int64    `json:"updatedAt"`
	ActivityAt     int64    `json:"activityAt"`
	Head           string   `json:"head"`
	HeadSHA        string   `json:"headSha"`
	Merging        bool     `json:"merging"`
	HeadRepository string   `json:"headRepository"`
	Base           string   `json:"base"`
	LocalBranches  []string `json:"localBranches"`
	Review         string   `json:"review"`
	Checks         string   `json:"checks"`
	Requested      bool     `json:"requested"`
	Unread         bool     `json:"unread"`
	Version        string   `json:"version"`
}

type githubPage struct {
	viewer string
	rows   []GitHubPullRequest
	more   bool
	retry  time.Time
}

const githubPageSize = 50
const githubLimit = 2 * githubPageSize
const githubResponseLimit = 12 << 20

var (
	errGitHubResponse   = errors.New("GitHub 返回了无法识别的 PR 数据，请稍后重试")
	errGitHubAccess     = errors.New("找不到仓库或没有访问权限，请核对仓库名称和 gh 登录账号")
	errGitHubLogin      = errors.New("请先在终端登录 GitHub CLI，然后刷新")
	errGitHubEnterprise = errors.New("请检查企业版远端和 GitHub CLI 登录状态")
	errGitHubRate       = errors.New("GitHub 请求次数已达上限，稍后将自动重试")
	errGitHubNetwork    = errors.New("暂时无法连接 GitHub，请检查网络后重试")
)

// Use gh's own active account. Do not read, persist, or forward credentials,
// process output or diagnostic headers to a renderer.
func runGitHub(ctx context.Context, enterprise bool, args ...string) ([]byte, error) {
	cmd := agentCommand(ctx, "gh", "", args...)
	if cmd.Path == "" {
		return nil, errGitHubLogin
	}
	cmd.Env = slices.DeleteFunc(cmd.Env, func(pair string) bool {
		key, _, _ := strings.Cut(pair, "=")
		switch strings.ToUpper(key) {
		case "GH_REPO", "GH_HOST", "GH_DEBUG", "DEBUG", "GH_FORCE_TTY", "GH_PAGER":
			return true
		case "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GH_TOKEN", "GITHUB_TOKEN":
			return enterprise
		}
		return false
	})
	cmd.Env = append(cmd.Env, "GH_PROMPT_DISABLED=1", "GH_NO_UPDATE_NOTIFIER=1", "GH_TELEMETRY=0", "GH_PAGER=cat", "NO_COLOR=1")
	output, diagnostic := &cappedWriter{limit: githubResponseLimit}, &cappedWriter{limit: 8192}
	cmd.Stdout, cmd.Stderr = output, diagnostic
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		var exit *exec.ExitError
		if errors.Is(err, exec.ErrNotFound) || errors.Is(err, os.ErrNotExist) || errors.As(err, &exit) && exit.ExitCode() == 4 {
			return nil, errGitHubLogin
		}
		message := strings.ToLower(diagnostic.buffer.String())
		switch {
		case strings.Contains(message, "rate limit"), strings.Contains(message, "http 429"):
			return nil, errGitHubRate
		case strings.Contains(message, "http 401"), strings.Contains(message, "bad credentials"), strings.Contains(message, "gh auth login"):
			return nil, errGitHubLogin
		case strings.Contains(message, "could not resolve to a repository"), strings.Contains(message, "http 404"), strings.Contains(message, "http 403"), strings.Contains(message, "not accessible"):
			return nil, errGitHubAccess
		case strings.Contains(message, "head sha"), strings.Contains(message, "head oid"), strings.Contains(message, "head branch was modified"):
			return nil, errGitHubPullChanged
		case strings.Contains(message, "mergepullrequest"), strings.Contains(message, "not mergeable"), strings.Contains(message, "protected branch"):
			return nil, errGitHubMergeRejected
		}
		return nil, errGitHubNetwork
	}
	if output.exceeded {
		return nil, errGitHubResponse
	}
	return output.buffer.Bytes(), nil
}

func githubEnterpriseHosts(ctx context.Context) []string {
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	data, err := runGitHub(ctx, true, "auth", "status", "--active", "--json", "hosts", "--jq", `.hosts[][] | select(.active and .state == "success") | .host`)
	if err != nil {
		return []string{}
	}
	return strings.Fields(strings.ToLower(string(data)))
}

// The two connections overlap. Keep recent activity as well as older open branches.
const githubPullQuery = `query WorkPulls($owner: String!, $name: String!) {
 viewer { login }
 repository(owner: $owner, name: $name) {
  pullRequests(first: 50, orderBy: {field: UPDATED_AT, direction: DESC}) {
   pageInfo { hasNextPage }
   nodes { ...WorkPull }
  }
  open: pullRequests(first: 50, states: [OPEN], orderBy: {field: UPDATED_AT, direction: DESC}) {
   nodes { ...WorkPull }
  }
 }
}
fragment WorkPull on PullRequest {
 id number title state isDraft updatedAt author { login } headRefOid
 headRefName headRepository { nameWithOwner } baseRefName reviewDecision
 reviewRequests(first: 100) { nodes { requestedReviewer { ... on User { login } } } }
 statusCheckRollup { state }
}`

func fetchGitHubPulls(ctx context.Context, repository string) (githubPage, error) {
	host, slug, _ := strings.Cut(repository, "/")
	owner, name, _ := strings.Cut(slug, "/")
	data, err := runGitHub(ctx, host != "github.com", "api", "graphql", "--hostname", host, "-f", "query="+githubPullQuery, "-f", "owner="+owner, "-f", "name="+name)
	if errors.Is(err, errGitHubLogin) && host == "github.com" {
		return publicGitHubPulls(ctx, slug, http.DefaultClient)
	}
	if err != nil {
		return githubPage{}, err
	}
	return decodeGitHubGraphQL(data, host)
}

func decodeGitHubGraphQL(data []byte, host string) (githubPage, error) {
	type connection struct {
		PageInfo struct{ HasNextPage bool }
		Nodes    []struct {
			ID, HeadRefOid                                         string
			Number                                                 int
			Title, State, HeadRefName, BaseRefName, ReviewDecision string
			Author                                                 struct{ Login string }
			HeadRepository                                         struct{ NameWithOwner string }
			IsDraft                                                bool
			UpdatedAt                                              time.Time
			ReviewRequests                                         struct {
				Nodes []struct{ RequestedReviewer struct{ Login string } }
			}
			StatusCheckRollup struct{ State string }
		}
	}
	var result struct {
		Errors []json.RawMessage
		Data   struct {
			Viewer     struct{ Login string }
			Repository *struct{ PullRequests, Open connection }
		}
	}
	if json.Unmarshal(data, &result) != nil || len(result.Errors) > 0 || result.Data.Repository == nil || result.Data.Repository.PullRequests.Nodes == nil || result.Data.Viewer.Login == "" {
		return githubPage{}, errGitHubResponse
	}
	pulls := result.Data.Repository.PullRequests
	page := githubPage{viewer: result.Data.Viewer.Login, more: pulls.PageInfo.HasNextPage}
	for _, list := range []connection{pulls, result.Data.Repository.Open} {
		rows := make([]GitHubPullRequest, 0, len(list.Nodes))
		for _, item := range list.Nodes {
			row := GitHubPullRequest{Number: item.Number, Title: item.Title, State: strings.ToLower(item.State), Author: item.Author.Login, Head: item.HeadRefName, Base: item.BaseRefName, Review: item.ReviewDecision, UpdatedAt: item.UpdatedAt.UnixMilli()}
			row.nodeID, row.HeadSHA = item.ID, item.HeadRefOid
			if item.HeadRepository.NameWithOwner != "" {
				row.HeadRepository = host + "/" + item.HeadRepository.NameWithOwner
			}
			if item.IsDraft && row.State == "open" {
				row.State = "draft"
			}
			for _, req := range item.ReviewRequests.Nodes {
				if strings.EqualFold(req.RequestedReviewer.Login, page.viewer) {
					row.Requested = true
				}
			}
			row.Checks = item.StatusCheckRollup.State
			rows = append(rows, row)
		}
		if err := page.appendPulls(rows); err != nil {
			return githubPage{}, err
		}
	}
	return page, nil
}

func publicGitHubPulls(ctx context.Context, slug string, client *http.Client) (githubPage, error) {
	page, err := publicGitHubPage(ctx, slug, "all", client)
	if err != nil || !page.more {
		return page, err
	}
	// Only pay for a second REST read when the first page can hide open PRs.
	if !slices.ContainsFunc(page.rows, func(p GitHubPullRequest) bool { return p.State == "closed" || p.State == "merged" }) {
		return page, nil
	}
	older, err := publicGitHubPage(ctx, slug, "open", client)
	if err != nil {
		return older, err
	}
	err = page.appendPulls(older.rows)
	return page, err
}

func publicGitHubPage(ctx context.Context, slug, state string, client *http.Client) (githubPage, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.github.com/repos/"+slug+"/pulls?state="+state+"&sort=updated&direction=desc&per_page="+strconv.Itoa(githubPageSize), nil)
	if err != nil {
		return githubPage{}, errGitHubResponse
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "Work-GitHub-PR")
	resp, err := client.Do(req)
	if err != nil {
		return githubPage{}, errGitHubNetwork
	}
	defer resp.Body.Close()
	var page githubPage
	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusForbidden && resp.Header.Get("X-RateLimit-Remaining") == "0" {
		if reset, err := strconv.ParseInt(resp.Header.Get("X-RateLimit-Reset"), 10, 64); err == nil {
			page.retry = time.Unix(reset, 0)
		}
		return page, errGitHubRate
	}
	switch resp.StatusCode {
	case http.StatusNotFound, http.StatusForbidden, http.StatusUnauthorized:
		return page, errGitHubAccess
	case http.StatusOK:
	default:
		return page, errGitHubNetwork
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, githubResponseLimit+1))
	if err != nil || len(data) > githubResponseLimit {
		return page, errGitHubResponse
	}
	page.more = strings.Contains(resp.Header.Get("Link"), `rel="next"`)
	var items []struct {
		Number       int
		Title, State string
		Draft        bool
		User         struct{ Login string }
		Head         struct {
			Ref, SHA string
			Repo     struct {
				FullName string `json:"full_name"`
			}
		}
		Base      struct{ Ref string }
		UpdatedAt time.Time  `json:"updated_at"`
		MergedAt  *time.Time `json:"merged_at"`
	}
	if json.Unmarshal(data, &items) != nil || items == nil {
		return page, errGitHubResponse
	}
	rows := make([]GitHubPullRequest, 0, len(items))
	for _, item := range items {
		row := GitHubPullRequest{Number: item.Number, Title: item.Title, Author: item.User.Login, State: item.State, Head: item.Head.Ref, Base: item.Base.Ref, UpdatedAt: item.UpdatedAt.UnixMilli()}
		row.HeadSHA = item.Head.SHA
		if item.Head.Repo.FullName != "" {
			row.HeadRepository = "github.com/" + item.Head.Repo.FullName
		}
		if item.MergedAt != nil {
			row.State = "merged"
		} else if item.Draft && row.State == "open" {
			row.State = "draft"
		}
		rows = append(rows, row)
	}
	err = page.appendPulls(rows)
	return page, err
}

func (page *githubPage) appendPulls(rows []GitHubPullRequest) error {
	if len(rows) > githubPageSize {
		return errGitHubResponse
	}
	existing := make(map[int]bool, len(page.rows))
	for _, item := range page.rows {
		existing[item.Number] = true
	}
	seen := make(map[int]bool, len(rows))
	for _, row := range rows {
		switch row.State {
		case "open", "closed", "draft", "merged":
		default:
			return errGitHubResponse
		}
		if row.Number < 1 || seen[row.Number] || row.UpdatedAt <= 0 || row.Title == "" || len(row.Title) > 4096 || row.Head == "" || row.Base == "" {
			return errGitHubResponse
		}
		seen[row.Number] = true
		if existing[row.Number] {
			continue
		}
		row.Version = row.version(page.viewer)
		page.rows = append(page.rows, row)
	}
	return nil
}

// Checks can finish without advancing updatedAt. Keep the timestamp and
// state prefix identical for authenticated and anonymous responses.
func (row GitHubPullRequest) version(viewer string) string {
	v := strconv.FormatInt(row.UpdatedAt, 10) + "/" + row.State
	if viewer == "" {
		return v
	}
	return strings.Join([]string{v, row.Review, row.Checks, strconv.FormatBool(row.Requested)}, "/")
}
