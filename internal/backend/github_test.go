package backend

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func TestGitHubRepositoryIdentity(t *testing.T) {
	for raw, want := range map[string]string{
		"https://user:example@GitHub.com/Team/project.git":    "github.com/Team/project",
		"git@github.com:team/my.app.git":                      "github.com/team/my.app",
		"ssh://git@ssh.github.com:443/team/my.app.git":        "github.com/team/my.app",
		"git+ssh://git@code.company.example:2222/org/project": "code.company.example/org/project",
		"git://github.com/org/project/":                       "github.com/org/project",
		"github.com:team/repo":                                "github.com/team/repo",
		"team/repo":                                           "",
		"https://github.com/org/repo/pulls":                   "",
		"https://github.com/team/..":                          "",
		"https://github.com/org/x?key=private":                "",
		"/local/project":                                      "",
		"https://github.com/a/b%2fc":                          "",
		"file://server/foo/repo":                              "",
		"https://github.com/-bad/repo":                        "",
		"https://github.com/a/b\nhello":                       "",
	} {
		if got := githubRepository(raw, false); got != want {
			t.Errorf("remote %q: got %q, want %q", raw, got, want)
		}
	}
	for _, value := range []string{"Org/repo", " github.com/Org/repo ", "https://github.com/Org/repo.git", "git@github.com:Org/repo", "ssh://git@github.com/Org/repo.git"} {
		if got := githubRepository(value, true); got != "github.com/Org/repo" {
			t.Errorf("%q became %q", value, got)
		}
	}
	if githubRepository("https://user:example@github.com/Org/repo", true) != "" {
		t.Fatal("accepted user info in manual URL")
	}
}

func githubFixture(t *testing.T) (*AppService, string) {
	t.Helper()
	path := t.TempDir()
	s := &AppService{Projects: &ProjectStore{Paths: []string{path}, Current: path, File: filepath.Join(t.TempDir(), "projects.json")}}
	return s, path
}

func TestGitHubRemotesAndForkBranches(t *testing.T) {
	ctx := t.Context()
	s, path := githubFixture(t)
	for _, args := range [][]string{
		{"init", "-b", "main"},
		{"-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "initial"},
		{"remote", "add", "upstream", "git@github.com:team/app.git"},
		{"remote", "add", "origin", "https://user:example@github.com/me/app.git"},
		{"remote", "add", "local", t.TempDir()},
		{"branch", "feature"},
		{"branch", "renamed"},
		{"config", "branch.renamed.remote", "upstream"},
		{"config", "branch.renamed.merge", "refs/heads/server"},
	} {
		if _, err := Git(ctx, path, args...); err != nil {
			t.Fatal(args, err)
		}
	}
	if _, err := s.GitHubRemotes(ctx, t.TempDir()); err == nil {
		t.Fatal("read an unregistered path")
	}
	subdir := filepath.Join(path, "nested")
	if err := os.Mkdir(subdir, 0700); err != nil {
		t.Fatal(err)
	}
	if remotes := githubRemotes(ctx, subdir); len(remotes) > 0 {
		t.Fatal("inherited parent repository", remotes)
	}
	remotes, err := s.GitHubRemotes(ctx, path)
	if err != nil || !slices.Equal(remotes, []GitHubRemote{{"origin", "github.com/me/app"}, {"upstream", "github.com/team/app"}}) {
		t.Fatal(remotes, err)
	}
	rows := []GitHubPullRequest{
		{Head: "feature", HeadRepository: "github.com/ME/app"},
		{Head: "feature", HeadRepository: "github.com/another/app"},
		{Head: "server", HeadRepository: "github.com/team/app"},
		{Head: "renamed", HeadRepository: "github.com/me/app"},
		{Head: "main"},
	}
	githubMatchBranches(ctx, path, remotes[1].Repository, remotes, rows)
	if !slices.Equal(rows[0].LocalBranches, []string{"feature"}) || len(rows[1].LocalBranches) > 0 || !slices.Equal(rows[2].LocalBranches, []string{"renamed"}) || len(rows[3].LocalBranches) > 0 || len(rows[4].LocalBranches) > 0 {
		t.Fatalf("wrong branch association: %+v", rows)
	}
}

const githubSample = `{"data":{"viewer":{"login":"me"},"repository":{"pullRequests":{"pageInfo":{"hasNextPage":true},"nodes":[
 {"number":5,"title":"Private title","author":{"login":"author"},"state":"OPEN","isDraft":true,"headRepository":{"nameWithOwner":"me/app"},"headRefName":"feature","baseRefName":"main","updatedAt":"2026-12-27T09:00:00Z","reviewDecision":"REVIEW_REQUIRED","reviewRequests":{"nodes":[{"requestedReviewer":{"login":"Me"}}]},"statusCheckRollup":{"state":"PENDING"}},
 {"number":2,"title":"Merged","state":"MERGED","isDraft":true,"author":null,"headRepository":null,"headRefName":"gone","baseRefName":"dev","updatedAt":"2026-12-25T13:00:00Z"}
]}}}}`

func TestGitHubAuthenticatedRead(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX test launcher")
	}
	ctx := t.Context()
	s, path := githubFixture(t)
	bin := t.TempDir()
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("GH_HOST", "other.invalid")
	t.Setenv("GH_REPO", "other/other")
	t.Setenv("GH_DEBUG", "api")
	t.Setenv("GH_FIXTURE", githubSample)
	if err := os.WriteFile(filepath.Join(bin, "gh"), []byte(`#!/bin/sh
[ -z "$GH_HOST$GH_REPO$GH_DEBUG" ] && [ "$GH_PROMPT_DISABLED" = 1 ] || exit 2
if [ "$1" = auth ]; then
  [ "$3" = --active ] && [ "$7" = '.hosts[][] | select(.active and .state == "success") | .host' ] || exit 2
  echo code.company.example
  exit
fi
[ "$1 $2 $3" = "api graphql --hostname" ] || exit 2
[ "$4" = github.com ] || [ "$4" = code.company.example ] || exit 2
[ "$8" = owner=team ] && [ "${10}" = name=app ] || exit 2
if [ "$TEST_DENY" = 1 ]; then echo 'HTTP 404 private data' >&2; exit 1; fi
printf '%s' "$GH_FIXTURE"
`), 0700); err != nil {
		t.Fatal(err)
	}
	page, err := s.readGitHubProject(ctx, path, "github.com/team/app")
	if err != nil || page.viewer != "me" || len(page.rows) != 2 || !page.more {
		t.Fatal(err, page)
	}
	row := page.rows[0]
	if row.State != "draft" || row.Author != "author" || !row.Requested || row.Review != "REVIEW_REQUIRED" || row.Checks != "PENDING" || row.HeadRepository != "github.com/me/app" || row.Version == "" || page.rows[1].State != "merged" || page.rows[1].HeadRepository != "" {
		t.Fatal(page)
	}
	if _, err := s.readGitHubProject(ctx, path, "code.company.example/team/app"); err == nil {
		t.Fatal("accepted enterprise login without a project remote")
	}
	if _, err := Git(ctx, path, "init"); err != nil {
		t.Fatal(err)
	}
	for _, remote := range [][]string{{"origin", "git@code.company.example:team/app"}, {"other", "https://not-github.example/team/app"}} {
		if _, err := Git(ctx, path, "remote", "add", remote[0], remote[1]); err != nil {
			t.Fatal(err)
		}
	}
	if remotes, err := s.GitHubRemotes(ctx, path); err != nil || len(remotes) != 1 || remotes[0].Repository != "code.company.example/team/app" {
		t.Fatal(remotes, err)
	}
	page, err = s.readGitHubProject(ctx, path, "code.company.example/team/app")
	if err != nil || page.rows[0].HeadRepository != "code.company.example/me/app" {
		t.Fatal(page, err)
	}
	t.Setenv("TEST_DENY", "1")
	if _, err := fetchGitHubPulls(ctx, "github.com/team/app"); !errors.Is(err, errGitHubAccess) {
		t.Fatal("raw CLI diagnostic or wrong error", err)
	}
	for _, input := range []string{`{}`, `{"data":{"repository":null}}`, strings.Replace(githubSample, `"number":5`, `"number":2`, 1), strings.Replace(githubSample, `"data"`, `"errors":[{}],"data"`, 1)} {
		if _, err := decodeGitHubGraphQL([]byte(input), "github.com"); !errors.Is(err, errGitHubResponse) {
			t.Fatal(input, err)
		}
	}
}

func TestGitHubPublicPullsAndRateLimit(t *testing.T) {
	code := 200
	body := `[{"number":54,"title":"done","updated_at":"2026-12-27T10:00:00Z","merged_at":"2026-12-27T10:00:00Z","user":{"login":"me"},"head":{"ref":"test","repo":{"full_name":"fork/app"}},"base":{"ref":"main"},"state":"closed"}]`
	client := &http.Client{Transport: cliFeed(func(r *http.Request) (*http.Response, error) {
		if r.Method != "GET" || r.URL.Host != "api.github.com" || r.URL.Path != "/repos/team/app/pulls" || r.URL.Query().Get("sort") != "updated" || (r.URL.Query().Get("state") != "all" && r.URL.Query().Get("state") != "open") || r.Header.Get("Authorization") != "" {
			t.Fatal(r.URL, r.Method)
		}
		header := http.Header{}
		header.Set("X-RateLimit-Remaining", "0")
		header.Set("X-RateLimit-Reset", "1893456000")
		header.Set("Link", `<https://api.github.com/repos/team/app/pulls?page=2>; rel="next"`)
		return &http.Response{StatusCode: code, Header: header, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	page, err := publicGitHubPulls(t.Context(), "team/app", client)
	if err != nil || !page.more || len(page.rows) != 1 || page.viewer != "" || page.rows[0].State != "merged" || page.rows[0].HeadRepository != "github.com/fork/app" {
		t.Fatal(page, err)
	}
	code = 403
	if result, err := publicGitHubPulls(t.Context(), "team/app", client); !errors.Is(err, errGitHubRate) || result.retry.Unix() != 1893456000 {
		t.Fatal(result, err)
	}
	code = 404
	if _, err := publicGitHubPulls(t.Context(), "team/app", client); !errors.Is(err, errGitHubAccess) {
		t.Fatal(err)
	}
	code = 200
	body = "null"
	if _, err := publicGitHubPulls(t.Context(), "team/app", client); !errors.Is(err, errGitHubResponse) {
		t.Fatal(err)
	}
}

func TestGitHubInboxLifecycle(t *testing.T) {
	ctx := t.Context()
	s, path := githubFixture(t)
	p := s.Projects
	const repo = "github.com/team/app"
	if err := s.SetGitHubProject(ctx, t.TempDir(), "", "team/app", false); err == nil {
		t.Fatal("linked an unregistered project")
	}
	if err := s.SetGitHubProject(ctx, path, "", "team/app", true); err != nil {
		t.Fatal(err)
	}
	if err := s.SetGitHubProject(ctx, path, "", "new/repo", false); !errors.Is(err, errGitHubChanged) {
		t.Fatal(err)
	}
	page, err := decodeGitHubGraphQL([]byte(githubSample), "github.com")
	if err != nil {
		t.Fatal(err)
	}
	first := p.github[path]
	now := time.Now()
	finish := func(page githubPage, err error) int { return p.finishGitHub(path, first, page, err, now) }
	if updates := finish(page, nil); updates != 0 || s.ListGitHubProjects()[0].Pulls[0].Unread {
		t.Fatal("initial sync generated alerts")
	}
	target := GitHubReadTarget{path, repo, 5, page.rows[0].Version}
	changed, err := decodeGitHubGraphQL([]byte(strings.Replace(githubSample, "PENDING", "FAILURE", 1)), "github.com")
	if err != nil {
		t.Fatal(err)
	}
	if updates := finish(changed, nil); updates != 1 || !s.ListGitHubProjects()[0].Pulls[0].Unread {
		t.Fatal(updates)
	}
	if updates := finish(changed, nil); updates != 0 {
		t.Fatal("duplicate notifications")
	}
	if err := s.MarkGitHubPulls([]GitHubReadTarget{target}, true); err != nil || !s.ListGitHubProjects()[0].Pulls[0].Unread {
		t.Fatal("stale read", err)
	}
	target.Version = changed.rows[0].Version
	for _, read := range []bool{true, false} {
		if err := s.MarkGitHubPulls([]GitHubReadTarget{target}, read); err != nil || s.ListGitHubProjects()[0].Pulls[0].Unread == read {
			t.Fatal(err)
		}
	}
	raw, err := os.ReadFile(p.File)
	if err != nil {
		t.Fatal(err)
	}
	var saved SavedProjects
	if strings.Contains(string(raw), "Private title") || strings.Contains(string(raw), "feature") || json.Unmarshal(raw, &saved) != nil || !saved.GitHub[path].Seen[5].Unread {
		t.Fatalf("unexpected persistent state %s", raw)
	}
	if updates := finish(githubPage{retry: now.Add(time.Hour)}, errGitHubRate); updates != 0 || len(s.ListGitHubProjects()[0].Pulls) != 2 || first.next.Before(now.Add(time.Hour)) {
		t.Fatal("lost last good snapshot")
	}
	finish(githubPage{}, errGitHubAccess)
	if len(s.ListGitHubProjects()[0].Pulls) != 0 {
		t.Fatal("showing inaccessible private rows")
	}
	task, cancel := context.WithCancel(ctx)
	defer cancel()
	first.cancel = cancel
	if err := s.SetGitHubProject(ctx, path, repo, "new/app", false); err != nil || task.Err() == nil {
		t.Fatal("did not cancel old sync", err)
	}
	if finish(page, nil) != 0 || len(s.ListGitHubProjects()[0].Pulls) != 0 {
		t.Fatal("stale response crossed projects")
	}
	if err := s.SetGitHubProject(ctx, path, "github.com/new/app", "", false); err != nil || len(s.ListGitHubProjects()) != 0 {
		t.Fatal(err)
	}
	if err := s.SetGitHubProject(ctx, path, "", repo, true); err != nil {
		t.Fatal(err)
	}
	first = p.github[path]
	finish(githubPage{}, nil)
	if finish(page, nil) != 2 {
		t.Fatal("empty first snapshot was not a baseline")
	}
	if err := p.SaveSelection(nil, ""); err != nil {
		t.Fatal(err)
	}
	raw, _ = os.ReadFile(p.File)
	if strings.Contains(string(raw), repo) {
		t.Fatal("removed project still connected on disk")
	}
	p.forgetProject(path)
	if len(s.ListGitHubProjects()) != 0 {
		t.Fatal("removed project still connected in memory")
	}
}

func TestGitHubPublicAPIIntegration(t *testing.T) {
	if os.Getenv("WORK_TEST_GITHUB_PUBLIC") != "1" {
		t.Skip("set WORK_TEST_GITHUB_PUBLIC=1 to read the public cli/cli repository")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	page, err := publicGitHubPulls(ctx, "cli/cli", http.DefaultClient)
	if err != nil {
		t.Fatalf("%s, reset %v", err, page.retry)
	}
	if len(page.rows) == 0 || page.rows[0].Number <= 0 || page.rows[0].Head == "" {
		t.Fatal("missing public PRs")
	}
	t.Logf("read %d public PRs, has more: %v", len(page.rows), page.more)
}

func TestGitHubReceiptScopeAndRestart(t *testing.T) {
	now := time.Now()
	page, err := decodeGitHubGraphQL([]byte(githubSample), "github.com")
	if err != nil {
		t.Fatal(err)
	}
	public := githubPage{}
	if err := public.appendPulls(page.rows); err != nil {
		t.Fatal(err)
	}
	sub := &githubSubscription{Repository: "github.com/team/app"}
	sub.apply(public, now)
	if _, n := sub.apply(page, now); n != 0 {
		t.Fatal("signing in generated updates", n)
	}
	if _, n := sub.apply(public, now); n != 0 {
		t.Fatal("signing out generated updates", n)
	}
	older := public.rows[1]
	older.Number = 1
	if err := public.appendPulls([]GitHubPullRequest{public.rows[0], older}); err != nil || len(public.rows) != 3 {
		t.Fatal("open list overlap or backfill", public, err)
	}
	if _, n := sub.apply(public, now); n != 0 {
		t.Fatal("older open item was counted as new", n)
	}
	sub.apply(page, now)
	changed, err := decodeGitHubGraphQL([]byte(strings.Replace(githubSample, "PENDING", "SUCCESS", 1)), "github.com")
	if err != nil {
		t.Fatal(err)
	}
	if _, n := sub.apply(changed, now); n != 1 || sub.Seen[5].ActivityAt != now.UnixMilli() {
		t.Fatal("missing CI update", n)
	}
	data, err := json.Marshal(sub)
	if err != nil {
		t.Fatal(err)
	}
	var reloaded githubSubscription
	if err := json.Unmarshal(data, &reloaded); err != nil {
		t.Fatal(err)
	}
	if dirty, n := reloaded.apply(changed, now.Add(time.Minute)); dirty || n != 0 || !reloaded.Seen[5].Unread {
		t.Fatal("restart lost read state", dirty, n)
	}
	if _, n := reloaded.apply(public, now); n != 0 || !reloaded.Seen[5].Unread {
		t.Fatal("lost existing unread item on sign out", n)
	}
}

func TestGitHubWriteFailuresAndRecovery(t *testing.T) {
	s, path := githubFixture(t)
	p := s.Projects
	file := p.File
	p.File = path // replacing a directory cannot succeed
	if err := s.SetGitHubProject(t.Context(), path, "", "team/app", false); !errors.Is(err, errGitHubSave) || len(s.ListGitHubProjects()) != 0 {
		t.Fatal("failed save registered a subscription", err)
	}
	p.File = file
	if err := s.SetGitHubProject(t.Context(), path, "", "team/app", false); err != nil {
		t.Fatal(err)
	}
	sub := p.github[path]
	p.File = path
	page, err := decodeGitHubGraphQL([]byte(githubSample), "github.com")
	if err != nil {
		t.Fatal(err)
	}
	p.finishGitHub(path, sub, page, nil, time.Now())
	if !sub.dirty || sub.snapshot.Problem == "" {
		t.Fatal("missing persistence warning")
	}
	for _, repo := range []string{sub.Repository, "new/repo", ""} {
		if err := s.SetGitHubProject(t.Context(), path, sub.Repository, repo, true); !errors.Is(err, errGitHubSave) || p.github[path] != sub || sub.Notifications {
			t.Fatal("failed settings change was applied", repo, err)
		}
	}
	target := GitHubReadTarget{path, sub.Repository, 5, page.rows[0].Version}
	if err := s.MarkGitHubPulls([]GitHubReadTarget{target}, false); !errors.Is(err, errGitHubSave) || sub.Seen[5].Unread {
		t.Fatal("failed read was applied", err)
	}
	p.File = file
	p.finishGitHub(path, sub, page, nil, time.Now())
	if sub.dirty || sub.snapshot.Problem != "" {
		t.Fatal("save failure never recovered")
	}
	raw, err := os.ReadFile(p.File)
	if err != nil || !strings.Contains(string(raw), target.Version) {
		t.Fatal("unchanged page was not saved after recovery", err)
	}
}

func TestGitHubScheduler(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx := t.Context()
		p := &ProjectStore{Paths: []string{"/a", "/b", "/c", "/d"}}
		s := &AppService{Projects: p}
		type job struct {
			path   string
			ctx    context.Context
			finish chan githubPage
		}
		calls := make(chan job, 10)
		stop := p.startGitHub(nil, func(ctx context.Context, path, repo string) (githubPage, error) {
			j := job{path, ctx, make(chan githubPage, 1)}
			calls <- j
			select {
			case <-ctx.Done():
				return githubPage{}, ctx.Err()
			case result := <-j.finish:
				return result, nil
			}
		})
		t.Cleanup(stop)
		synctest.Wait()
		if len(calls) != 0 {
			t.Fatal("ran before any projects connected")
		}
		for _, path := range p.Paths {
			if err := s.SetGitHubProject(ctx, path, "", "team"+path, false); err != nil {
				t.Fatal(err)
			}
		}
		synctest.Wait()
		if len(calls) != 3 {
			t.Fatal("expected three reads in flight", len(calls))
		}
		jobs := map[string]job{}
		for range 3 {
			j := <-calls
			jobs[j.path] = j
		}
		if err := s.RefreshGitHubProject("/a"); err != nil {
			t.Fatal(err)
		}
		if err := s.SetGitHubProject(ctx, "/b", "github.com/team/b", "", false); err != nil {
			t.Fatal(err)
		}
		synctest.Wait()
		if len(calls) != 1 || jobs["/b"].ctx.Err() == nil {
			t.Fatal("disconnect did not release a worker")
		}
		d := <-calls
		if d.path != "/d" {
			t.Fatal("duplicate or out of order work", d.path)
		}
		jobs["/a"].finish <- githubPage{viewer: "me"}
		jobs["/c"].finish <- githubPage{viewer: "me"}
		d.finish <- githubPage{}
		synctest.Wait()
		time.Sleep(2*time.Minute - time.Second)
		synctest.Wait()
		if len(calls) != 0 {
			t.Fatal("polled before due")
		}
		time.Sleep(time.Second)
		synctest.Wait()
		if len(calls) != 2 {
			t.Fatal("authenticated interval missed", len(calls))
		}
		first, second := <-calls, <-calls
		if first.path == "/d" || second.path == "/d" {
			t.Fatal("anonymous project polled too early")
		}
		if err := s.RefreshGitHubProject("/d"); err != nil {
			t.Fatal(err)
		}
		synctest.Wait()
		if len(calls) != 1 {
			t.Fatal("manual refresh did not start")
		}
		manual := <-calls
		stop()
		for _, j := range []job{first, second, manual} {
			if j.ctx.Err() == nil {
				t.Fatal("work still running after shutdown", j.path)
			}
		}
	})
}
