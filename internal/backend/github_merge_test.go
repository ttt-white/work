package backend

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

const mergeTestSHA = "ac76ef00ac76ef00ac76ef00ac76ef00ac76ef00"
const mergeTestPR = `"id":"PR_one","number":1,"title":"Private update","state":"OPEN","updatedAt":"2026-12-27T10:00:00Z","headRepository":{"nameWithOwner":"Team/App"},"isCrossRepository":false,"headRefName":"update/one","headRefOid":"` + mergeTestSHA + `","baseRefName":"main","reviewDecision":"APPROVED","statusCheckRollup":{"state":"SUCCESS"}`
const mergeTestOptions = `{"data":{"viewer":{"login":"me"},"repository":{
 "nameWithOwner":"Team/App","defaultBranchRef":{"name":"main"},"viewerPermission":"WRITE","viewerDefaultMergeMethod":"REBASE",
 "mergeCommitAllowed":true,"rebaseMergeAllowed":true,"squashMergeAllowed":true,
 "pullRequest":{` + mergeTestPR + `,"isDraft":false,"mergeable":"MERGEABLE","mergeStateStatus":"CLEAN","canBeRebased":true,"isMergeQueueEnabled":false,
 "baseRef":{"refUpdateRule":{"requiresLinearHistory":false},"rules":{"pageInfo":{"hasNextPage":false},"nodes":[]}}
 }}}}`
const mergeTestResponse = `{"data":{"mergePullRequest":{"pullRequest":{"id":"PR_one","number":1,"merged":true,"updatedAt":"2026-12-27T10:01:00Z"}}}}`
const mergeTestInbox = `{"data":{"viewer":{"login":"me"},"repository":{"pullRequests":{"nodes":[{` + mergeTestPR + `}]}}}}`
const mergeTestRef = `{"name":"update/one","prefix":"refs/heads/","target":{"oid":"` + mergeTestSHA + `"},"refUpdateRule":null,"associatedPullRequests":{"totalCount":0}}`
const mergeTestBranch = `{"data":{"viewer":{"login":"me"},"node":{
 "id":"PR_one","number":1,"merged":true,"isCrossRepository":false,"viewerCanDeleteHeadRef":true,
 "headRefName":"update/one","headRefOid":"` + mergeTestSHA + `","baseRefName":"main","headRepository":{"id":"R_app"},
 "repository":{"id":"R_app","nameWithOwner":"Team/App","defaultBranchRef":{"name":"main"},
 "dependents":{"totalCount":0},"ref":` + mergeTestRef + `}
}}}`
const mergeTestDeletion = `{"data":{"updateRefs":{"clientMutationId":"work-merged-branch"}}}`

func mergeFixture(t *testing.T) (*AppService, GitHubMergeTarget, string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("POSIX test launcher")
	}
	s, path := githubFixture(t)
	target := GitHubMergeTarget{Path: path, Repository: "github.com/team/app", Number: 1, Viewer: "me", Head: "update/one", HeadRepository: "github.com/Team/App", HeadSHA: mergeTestSHA, Base: "main"}
	if err := s.SetGitHubProject(t.Context(), path, "", target.Repository, true); err != nil {
		t.Fatal(err)
	}
	page, err := decodeGitHubGraphQL([]byte(mergeTestInbox), "github.com")
	if err != nil {
		t.Fatal(err)
	}
	s.Projects.finishGitHub(path, s.Projects.github[path], page, nil, time.Now())
	bin := t.TempDir()
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("WORK_TEST_MERGE_DIR", bin)
	t.Setenv("WORK_TEST_OPTIONS", mergeTestOptions)
	t.Setenv("WORK_TEST_RESULT", mergeTestResponse)
	t.Setenv("WORK_TEST_HOST", "github.com")
	t.Setenv("WORK_TEST_FAILURE", "")
	t.Setenv("WORK_TEST_BRANCH", mergeTestBranch)
	t.Setenv("WORK_TEST_DELETION", mergeTestDeletion)
	// Reject any request outside the selected PR, branch, repository and tip.
	if err := os.WriteFile(filepath.Join(bin, "gh"), []byte(`#!/bin/sh
set -eu
[ "$1 $2 $3 $4" = "api graphql --hostname $WORK_TEST_HOST" ] && [ "$GH_PROMPT_DISABLED" = 1 ] && [ "$#" = 12 ] || exit 2
shift 4
case "$2" in
 "query=query WorkMergeOptions("*)
  [ "$4" = owner=team ] && [ "$6" = name=app ] && [ "$7" = -F ] && [ "$8" = number=1 ] || exit 2
  echo read >> "$WORK_TEST_MERGE_DIR/log"
  while [ -f "$WORK_TEST_MERGE_DIR/pause" ]; do sleep 0.02; done
  printf '%s' "$WORK_TEST_OPTIONS" ;;
 "query=mutation WorkMerge("*)
  case "$2" in *'pullRequestId: $id, expectedHeadOid: $head, mergeMethod: $method'*) ;; *) exit 2;; esac
  [ "$4" = id=PR_one ] && [ "$6" = head=`+mergeTestSHA+` ] || exit 2
  echo "$8" >> "$WORK_TEST_MERGE_DIR/log"
  if [ -n "$WORK_TEST_FAILURE" ]; then echo "$WORK_TEST_FAILURE private diagnostic" >&2; exit 1; fi
  printf '%s' "$WORK_TEST_RESULT" ;;
 "query=query WorkMergedBranch("*)
  [ "$4" = id=PR_one ] && [ "$6" = ref=refs/heads/update/one ] && [ "$8" = branch=update/one ] || exit 2
  echo branch >> "$WORK_TEST_MERGE_DIR/log"
  while [ -f "$WORK_TEST_MERGE_DIR/pause-branch" ]; do sleep 0.02; done
  if [ -f "$WORK_TEST_MERGE_DIR/after" ]; then cat "$WORK_TEST_MERGE_DIR/after"; exit 0; fi
  printf '%s' "$WORK_TEST_BRANCH" ;;
 "query=mutation WorkDeleteMergedBranch("*)
  echo delete >> "$WORK_TEST_MERGE_DIR/log"
  case "$2" in *'name: $ref, beforeOid: $head, afterOid: "0000000000000000000000000000000000000000"'*) ;; *) exit 2;; esac
  case "$2" in *'force:'*) exit 2;; esac
  [ "$4" = repo=R_app ] && [ "$6" = ref=refs/heads/update/one ] && [ "$8" = head=`+mergeTestSHA+` ] || exit 2
  if [ "$WORK_TEST_DELETION" = denied ]; then echo "HTTP 403 private diagnostic" >&2; exit 1; fi
  if [ -f "$WORK_TEST_MERGE_DIR/race" ]; then mv "$WORK_TEST_MERGE_DIR/race" "$WORK_TEST_MERGE_DIR/after"; exit 1; fi
  printf '%s' "$WORK_TEST_DELETION" ;;
 *) echo unexpected >> "$WORK_TEST_MERGE_DIR/log"; exit 2 ;;
esac
`), 0700); err != nil {
		t.Fatal(err)
	}
	return s, target, bin
}

func mergeLog(t *testing.T, dir string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dir, "log"))
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return strings.Join(strings.Fields(string(b)), " ")
}

func TestGitHubMergeMethods(t *testing.T) {
	for _, method := range []string{"merge", "squash", "rebase"} {
		t.Run(method, func(t *testing.T) {
			s, target, dir := mergeFixture(t)
			ctx := t.Context()
			p := s.Projects
			opts, err := s.CheckGitHubMerge(ctx, target)
			if err != nil || !slices.Equal(opts.Methods, []string{"rebase", "squash", "merge"}) || opts.Checks != "SUCCESS" || opts.KeepBranchReason != "" || mergeLog(t, dir) != "read" {
				t.Fatal(opts, err)
			}
			sub := p.github[target.Path]
			old, err := decodeGitHubGraphQL([]byte(mergeTestInbox), "github.com")
			if err != nil {
				t.Fatal(err)
			}
			sub.cancel = func() {}
			if result, err := s.MergeGitHubPull(ctx, target, method, opts.Checks, true); err != nil || !result.BranchDeleted || result.BranchWarning != "" {
				t.Fatal(result, err)
			}
			if n := p.finishGitHub(target.Path, sub, old, nil, time.Now()); n != 0 {
				t.Fatal("stale update", n)
			}
			row := s.ListGitHubProjects()[0]
			if !row.Syncing || row.Pulls[0].State != "merged" || row.Pulls[0].Merging || row.Pulls[0].Unread || !strings.Contains(row.Pulls[0].Version, "/merged/") {
				t.Fatal(row)
			}
			if _, err := s.MergeGitHubPull(ctx, target, method, opts.Checks, true); !errors.Is(err, errGitHubPullChanged) {
				t.Fatal("merged twice", err)
			}
			if log := mergeLog(t, dir); log != "read read method="+strings.ToUpper(method)+" branch delete" {
				t.Fatal(log)
			}
			updated := strings.NewReplacer("OPEN", "MERGED", "10:00:00", "10:01:00").Replace(mergeTestInbox)
			page, err := decodeGitHubGraphQL([]byte(updated), "github.com")
			if err != nil {
				t.Fatal(err)
			}
			if n := p.finishGitHub(target.Path, sub, page, nil, time.Now()); n != 0 || s.ListGitHubProjects()[0].Pulls[0].Unread {
				t.Fatal("self-notification", n)
			}
			data, err := os.ReadFile(p.File)
			if err != nil || strings.Contains(string(data), mergeTestSHA) || strings.Contains(string(data), "PR_one") || !strings.Contains(string(data), "/merged/") {
				t.Fatal("receipt", err)
			}
		})
	}
}

func TestGitHubMergeStaleInbox(t *testing.T) {
	s, target, dir := mergeFixture(t)
	if _, err := s.MergeGitHubPull(t.Context(), target, "merge", "SUCCESS", false); err != nil {
		t.Fatal(err)
	}
	p := s.Projects
	sub := p.github[target.Path]
	confirmed := s.ListGitHubProjects()[0].Pulls[0]
	read := func(data string, want int) GitHubProject {
		t.Helper()
		page, err := decodeGitHubGraphQL([]byte(data), "github.com")
		if err != nil {
			t.Fatal(err)
		}
		if n := p.finishGitHub(target.Path, sub, page, nil, time.Now()); n != want {
			t.Fatalf("got %d updates, want %d", n, want)
		}
		return s.ListGitHubProjects()[0]
	}
	other := strings.NewReplacer("PR_one", "PR_two", `"number":1`, `"number":2`, "10:00:00", "10:02:00").Replace(mergeTestPR)
	stale := strings.Replace(mergeTestInbox, mergeTestPR, mergeTestPR+`},{`+other, 1)
	want := 1 // Only the second PR is new.
	for _, data := range []string{stale, strings.Replace(stale, `"OPEN"`, `"OPEN","isDraft":true`, 1), strings.Replace(stale, "OPEN", "CLOSED", 1)} {
		project := read(data, want)
		want = 0
		row := project.Pulls[0]
		if row.State != "merged" || row.Requested || row.Version != confirmed.Version || row.Unread || !project.Pulls[1].Unread {
			t.Fatal(project)
		}
	}
	if _, err := s.MergeGitHubPull(t.Context(), target, "merge", "SUCCESS", false); !errors.Is(err, errGitHubPullChanged) || mergeLog(t, dir) != "read method=MERGE" {
		t.Fatal("stale refresh permitted a second merge", err, mergeLog(t, dir))
	}
	// The terminal state can carry across an account switch for the same
	// global ID, but no content from the earlier login should cross over.
	changed := strings.NewReplacer(`"me"`, `"other"`, "Private update", "New title", "update/one", "different", "APPROVED", "", "SUCCESS", "PENDING").Replace(mergeTestInbox)
	if row := read(changed, 0).Pulls[0]; row.State != "merged" || row.Title != "New title" || row.Head != "different" || row.Review != "" || row.Checks != "PENDING" || row.Version != row.version("other") {
		t.Fatal("carried stale PR fields into another login", row)
	}
	if row := read(strings.Replace(changed, "PR_one", "PR_replacement", 1), 1).Pulls[0]; row.State != "open" {
		t.Fatal("suppressed an unrelated PR", row)
	}
}

func TestGitHubMergeKeepsIneligibleBranches(t *testing.T) {
	for _, tc := range []struct{ name, from, to, reason string }{
		{"default", `"defaultBranchRef":{"name":"main"}`, `"defaultBranchRef":{"name":"update/one"}`, "默认分支"},
		{"unknown default", `"defaultBranchRef":{"name":"main"}`, `"defaultBranchRef":null`, "核实"},
		{"fork", `"headRepository":{"nameWithOwner":"Team/App"}`, `"headRepository":{"nameWithOwner":"fork/app"}`, "其他仓库"},
		{"cross repository", `"isCrossRepository":false`, `"isCrossRepository":true`, "其他仓库"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, target, dir := mergeFixture(t)
			t.Setenv("WORK_TEST_OPTIONS", strings.Replace(mergeTestOptions, tc.from, tc.to, 1))
			if tc.name == "fork" {
				target.HeadRepository = "github.com/fork/app"
				s.Projects.github[target.Path].snapshot.Pulls[0].HeadRepository = target.HeadRepository
			}
			opts, err := s.CheckGitHubMerge(t.Context(), target)
			if err != nil || !strings.Contains(opts.KeepBranchReason, tc.reason) {
				t.Fatal(opts, err)
			}
			// The host enforces this even if a client still requests deletion.
			result, err := s.MergeGitHubPull(t.Context(), target, "rebase", opts.Checks, true)
			if err != nil || result.BranchDeleted || result.BranchWarning != opts.KeepBranchReason || mergeLog(t, dir) != "read read method=REBASE" {
				t.Fatal(result, err, mergeLog(t, dir))
			}
		})
	}
	for _, head := range []string{"", "HEAD", "main", "release", "../other", "bad//branch", "branch.lock"} {
		if githubKeepBranchReason(head, "release", "main", false) == "" {
			t.Error("unsafe branch", head)
		}
	}
}

func TestGitHubMergeRechecksBranchAfterSuccess(t *testing.T) {
	for _, tc := range []struct{ name, from, to, want string }{
		{"already deleted", mergeTestRef, "null", ""},
		{"missing ref", `"ref":`, `"missing":`, "核实"},
		{"new commit", `"oid":"` + mergeTestSHA + `"`, `"oid":"` + strings.Repeat("7", 40) + `"`, "新提交"},
		{"viewer changed", `"login":"me"`, `"login":"other"`, "核实"},
		{"other PR", "PR_one", "PR_other", "核实"},
		{"not merged", `"merged":true`, `"merged":false`, "核实"},
		{"other repository", `"headRepository":{"id":"R_app"}`, `"headRepository":{"id":"R_other"}`, "核实"},
		{"ref changed", `"name":"update/one"`, `"name":"main"`, "核实"},
		{"tag", "refs/heads/", "refs/tags/", "核实"},
		{"renamed", `"headRefName":"update/one"`, `"headRefName":"renamed"`, "核实"},
		{"default changed", `"name":"main"`, `"name":"update/one"`, "默认分支"},
		{"permission denied", `"viewerCanDeleteHeadRef":true`, `"viewerCanDeleteHeadRef":false`, "权限"},
		{"protected", `"refUpdateRule":null`, `"refUpdateRule":{"allowsDeletions":false}`, "保护"},
		{"open base", `"dependents":{"totalCount":0}`, `"dependents":{"totalCount":1}`, "进行中的 PR"},
		{"open head", `"associatedPullRequests":{"totalCount":0}`, `"associatedPullRequests":{"totalCount":1}`, "进行中的 PR"},
		{"missing checks", `"dependents":{"totalCount":0}`, `"dependents":null`, "核实"},
		{"missing rule", `"refUpdateRule":null,`, "", "核实"},
		{"missing cross repository", `"isCrossRepository":false,`, "", "核实"},
		{"missing permission", `"viewerCanDeleteHeadRef":true,`, "", "核实"},
		{"partial response", `{"data":`, `{"errors":[{"message":"private diagnostic"}],"data":`, "核实"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, target, dir := mergeFixture(t)
			t.Setenv("WORK_TEST_BRANCH", strings.Replace(mergeTestBranch, tc.from, tc.to, 1))
			result, err := s.MergeGitHubPull(t.Context(), target, "squash", "SUCCESS", true)
			if err != nil || result.BranchDeleted != (tc.want == "") || !strings.Contains(result.BranchWarning, tc.want) || strings.Contains(result.BranchWarning, "private") {
				t.Fatal(result, err)
			}
			if log := mergeLog(t, dir); log != "read method=SQUASH branch" {
				t.Fatal(log)
			}
			if row := s.ListGitHubProjects()[0].Pulls[0]; row.State != "merged" || row.Merging || row.Unread {
				t.Fatal(row)
			}
		})
	}
}

func TestGitHubMergeCleanupFailureDoesNotRetry(t *testing.T) {
	for _, response := range []string{"denied", "bad response", `{"data":{"updateRefs":null}}`, `{"errors":[{"message":"private diagnostic"}]}`} {
		s, target, dir := mergeFixture(t)
		t.Setenv("WORK_TEST_DELETION", response)
		outcome, err := s.MergeGitHubPull(t.Context(), target, "merge", "SUCCESS", true)
		if err != nil || outcome.BranchDeleted || outcome.BranchWarning == "" || strings.Contains(outcome.BranchWarning, "private") {
			t.Fatal(response, outcome, err)
		}
		if _, err = s.MergeGitHubPull(t.Context(), target, "merge", "SUCCESS", true); !errors.Is(err, errGitHubPullChanged) {
			t.Fatal(err)
		}
		if log := mergeLog(t, dir); log != "read method=MERGE branch delete branch" {
			t.Fatal(log)
		}
		if row := s.ListGitHubProjects()[0].Pulls[0]; row.State != "merged" || row.Merging || row.Unread {
			t.Fatal(row)
		}
	}
}

func TestGitHubMergeBranchAutoDeletedDuringCleanup(t *testing.T) {
	s, target, dir := mergeFixture(t)
	gone := strings.Replace(mergeTestBranch, mergeTestRef, "null", 1)
	if err := os.WriteFile(filepath.Join(dir, "race"), []byte(gone), 0600); err != nil {
		t.Fatal(err)
	}
	outcome, err := s.MergeGitHubPull(t.Context(), target, "merge", "SUCCESS", true)
	if err != nil || !outcome.BranchDeleted || outcome.BranchWarning != "" {
		t.Fatal(outcome, err)
	}
	if log := mergeLog(t, dir); log != "read method=MERGE branch delete branch" {
		t.Fatal(log)
	}
}

func TestGitHubMergeCleanupRechecksRetention(t *testing.T) {
	for _, tc := range []struct{ name, from, to, reason string }{
		{"new tip", `"oid":"` + mergeTestSHA + `"`, `"oid":"` + strings.Repeat("7", 40) + `"`, "新提交"},
		{"new PR", `"dependents":{"totalCount":0}`, `"dependents":{"totalCount":1}`, "进行中的 PR"},
		{"new rule", `"refUpdateRule":null`, `"refUpdateRule":{"allowsDeletions":false}`, "保护规则"},
		{"viewer changed", `"login":"me"`, `"login":"other"`, "无法确认"},
		{"missing ref", `"ref":`, `"omitted":`, "无法确认"},
		{"invalid oid", `"oid":"` + mergeTestSHA + `"`, `"oid":"bad"`, "无法确认"},
		{"missing default", `"defaultBranchRef":{"name":"main"}`, `"defaultBranchRef":null`, "无法确认"},
		{"incomplete rule", `"refUpdateRule":null`, `"refUpdateRule":{}`, "无法确认"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, target, dir := mergeFixture(t)
			after := strings.Replace(mergeTestBranch, tc.from, tc.to, 1)
			if err := os.WriteFile(filepath.Join(dir, "race"), []byte(after), 0600); err != nil {
				t.Fatal(err)
			}
			result, err := s.MergeGitHubPull(t.Context(), target, "squash", "SUCCESS", true)
			if err != nil || result.BranchDeleted || !strings.Contains(result.BranchWarning, tc.reason) || mergeLog(t, dir) != "read method=SQUASH branch delete branch" {
				t.Fatal(result, err, mergeLog(t, dir))
			}
		})
	}
}

func TestGitHubMergeDisconnectDuringCleanup(t *testing.T) {
	s, target, dir := mergeFixture(t)
	pause := filepath.Join(dir, "pause-branch")
	if err := os.WriteFile(pause, nil, 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	type response struct {
		result GitHubMergeResult
		err    error
	}
	done := make(chan response, 1)
	go func() {
		result, err := s.MergeGitHubPull(ctx, target, "squash", "SUCCESS", true)
		done <- response{result, err}
	}()
	for !strings.HasSuffix(mergeLog(t, dir), "branch") && ctx.Err() == nil {
		time.Sleep(10 * time.Millisecond)
	}
	if row := s.ListGitHubProjects()[0].Pulls[0]; row.State != "merged" || row.Merging || row.Unread {
		t.Fatal("merge not published before cleanup", row)
	}
	if err := s.SetGitHubProject(ctx, target.Path, target.Repository, "", false); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(pause); err != nil {
		t.Fatal(err)
	}
	out := <-done
	if out.err != nil || out.result.BranchDeleted || out.result.BranchWarning == "" || mergeLog(t, dir) != "read method=SQUASH branch" {
		t.Fatal(out, mergeLog(t, dir))
	}
}

func TestGitHubMergePolicy(t *testing.T) {
	s, target, dir := mergeFixture(t)
	for _, tc := range []struct{ before, after, want string }{
		{"WRITE", "READ", "合并权限"}, {"WRITE", "TRIAGE", "合并权限"}, {"WRITE", "UNKNOWN", "合并权限"},
		{"OPEN", "MERGED", "已变化"}, {"OPEN", "CLOSED", "已变化"}, {`"isDraft":false`, `"isDraft":true`, "已变化"},
		{"Team/App", "other/app", "已变化"}, {"PR_one", "PR_two", "已变化"}, {"update/one", "update/two", "已变化"},
		{`"me"`, `"other"`, "账号已变化"}, {`"baseRefName":"main"`, `"baseRefName":"dev"`, "已变化"}, {mergeTestSHA, strings.Repeat("a", 40), "已变化"},
		{"MERGEABLE", "CONFLICTING", "冲突"}, {"CLEAN", "DIRTY", "冲突"}, {"CLEAN", "BEHIND", "落后"}, {"CLEAN", "BLOCKED", "合并要求"},
		{"CLEAN", "UNKNOWN", "尚未确定"}, {"MERGEABLE", "UNKNOWN", "尚未确定"}, {"APPROVED", "REVIEW_REQUIRED", "审查批准"}, {"APPROVED", "CHANGES_REQUESTED", "要求修改"},
		{`"isMergeQueueEnabled":false`, `"isMergeQueueEnabled":true`, "合并队列"}, {`"nodes":[]`, `"nodes":[{"type":"MERGE_QUEUE"}]`, "合并队列"},
		{`"hasNextPage":false`, `"hasNextPage":true`, "分支规则"}, {`"requiresLinearHistory":false`, `"requiresLinearHistory":true`, "合并方式"},
		{`"mergeCommitAllowed":true`, `"mergeCommitAllowed":false`, "合并方式"}, {"SUCCESS", "FAILURE", "CI 检查结果已变化"},
	} {
		t.Setenv("WORK_TEST_OPTIONS", strings.Replace(mergeTestOptions, tc.before, tc.after, 1))
		if _, err := s.MergeGitHubPull(t.Context(), target, "merge", "SUCCESS", true); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: wanted %q, got %v", tc.after, tc.want, err)
		}
	}
	rules := `"nodes":[{"type":"PULL_REQUEST","parameters":{"allowedMergeMethods":["MERGE","SQUASH"]}},{"type":"PULL_REQUEST","parameters":{"allowedMergeMethods":["REBASE","SQUASH"]}}]`
	t.Setenv("WORK_TEST_OPTIONS", strings.NewReplacer(`"nodes":[]`, rules, "CLEAN", "UNSTABLE", "SUCCESS", "PENDING").Replace(mergeTestOptions))
	opts, err := s.CheckGitHubMerge(t.Context(), target)
	if err != nil || opts.Checks != "PENDING" || !slices.Equal(opts.Methods, []string{"squash"}) {
		t.Fatal(opts, err)
	}
	if strings.Contains(mergeLog(t, dir), "method=") {
		t.Fatal("executed a blocked mutation")
	}
}

func TestGitHubMergeBoundaries(t *testing.T) {
	s, target, dir := mergeFixture(t)
	ctx := t.Context()
	for _, mutate := range []func(*GitHubMergeTarget){
		func(v *GitHubMergeTarget) { v.Repository = "github.com/other/app" }, func(v *GitHubMergeTarget) { v.Path = t.TempDir() },
		func(v *GitHubMergeTarget) { v.Head = "main" }, func(v *GitHubMergeTarget) { v.HeadRepository = "github.com/other/app" },
		func(v *GitHubMergeTarget) { v.Number = 2 }, func(v *GitHubMergeTarget) { v.Base = "other" }, func(v *GitHubMergeTarget) { v.HeadSHA = "" },
		func(v *GitHubMergeTarget) { v.HeadSHA = strings.Repeat("a", 40) }, func(v *GitHubMergeTarget) { v.Viewer = "other" },
	} {
		bad := target
		mutate(&bad)
		if _, err := s.MergeGitHubPull(ctx, bad, "merge", "SUCCESS", true); err == nil {
			t.Error("unexpected merge", bad)
		}
	}
	if _, err := s.MergeGitHubPull(ctx, target, "--admin", "SUCCESS", true); !errors.Is(err, errGitHubMergeMethod) {
		t.Fatal(err)
	}
	if _, err := s.MergeGitHubPull(context.WithValue(ctx, remoteWindowKey{}, -2), target, "merge", "SUCCESS", true); !errors.Is(err, errRemoteUnsupported) {
		t.Fatal(err)
	}
	if _, ok := newRemoteRouter(s).methods["mergeGitHubPull"]; ok {
		t.Fatal("exposed a merge to the remote router")
	}
	s.Projects.github[target.Path].snapshot.Viewer = ""
	if _, err := s.MergeGitHubPull(ctx, target, "merge", "SUCCESS", true); !errors.Is(err, errGitHubLogin) {
		t.Fatal(err)
	}
	if mergeLog(t, dir) != "" {
		t.Fatal("invalid target reached the CLI")
	}
}

func TestGitHubMergeConcurrentWindows(t *testing.T) {
	for _, disconnect := range []bool{false, true} {
		s, target, dir := mergeFixture(t)
		p := s.Projects
		second := target
		second.Path = t.TempDir()
		second.Repository = "github.com/Team/App"
		p.Paths = append(p.Paths, second.Path)
		if err := s.SetGitHubProject(t.Context(), second.Path, "", second.Repository, false); err != nil {
			t.Fatal(err)
		}
		page, err := decodeGitHubGraphQL([]byte(mergeTestInbox), "github.com")
		if err != nil {
			t.Fatal(err)
		}
		p.finishGitHub(second.Path, p.github[second.Path], page, nil, time.Now())
		pause := filepath.Join(dir, "pause")
		if err := os.WriteFile(pause, nil, 0600); err != nil {
			t.Fatal(err)
		}
		ctx, stop := context.WithTimeout(t.Context(), 6*time.Second)
		defer stop()
		done := make(chan error, 1)
		go func() { _, err := s.MergeGitHubPull(ctx, target, "squash", "SUCCESS", false); done <- err }()
		for mergeLog(t, dir) == "" && ctx.Err() == nil {
			time.Sleep(10 * time.Millisecond)
		}
		for _, project := range s.ListGitHubProjects() {
			if !project.Pulls[0].Merging {
				t.Fatal("missing busy state")
			}
		}
		if _, err := s.MergeGitHubPull(ctx, second, "rebase", "SUCCESS", true); !errors.Is(err, errGitHubMerging) {
			t.Fatal("second merge was not blocked", err)
		}
		if disconnect {
			if err := s.SetGitHubProject(ctx, target.Path, target.Repository, "", false); err != nil {
				t.Fatal(err)
			}
		}
		if err := os.Remove(pause); err != nil {
			t.Fatal(err)
		}
		err = <-done
		stop()
		if disconnect {
			if !errors.Is(err, errGitHubChanged) || mergeLog(t, dir) != "read" {
				t.Fatal("merged after disconnect", err)
			}
		} else if err != nil || mergeLog(t, dir) != "read method=SQUASH" {
			t.Fatal(err, mergeLog(t, dir))
		}
		for _, project := range s.ListGitHubProjects() {
			pull := project.Pulls[0]
			if pull.Merging || (pull.State == "merged") == disconnect || !project.Syncing {
				t.Fatal(project)
			}
		}
	}
}

func TestGitHubMergeFailedWrites(t *testing.T) {
	for _, tc := range []struct {
		failure, result string
		want            error
	}{
		{"HTTP 403", "", errGitHubAccess}, {"HTTP 401", "", errGitHubLogin}, {"head SHA does not match", "", errGitHubPullChanged},
		{"not mergeable", "", errGitHubMergeRejected}, {"timeout", "", errGitHubMergeUnknown},
		{"", `{"errors":[{"message":"private diagnostic"}]}`, errGitHubMergeRejected},
		{"", strings.Replace(mergeTestResponse, "PR_one", "PR_other", 1), errGitHubMergeUnknown},
		{"", strings.Replace(mergeTestResponse, "true", "false", 1), errGitHubMergeUnknown},
		{"", "bad response", errGitHubMergeUnknown},
	} {
		s, target, dir := mergeFixture(t)
		t.Setenv("WORK_TEST_FAILURE", tc.failure)
		t.Setenv("WORK_TEST_RESULT", tc.result)
		_, err := s.MergeGitHubPull(t.Context(), target, "merge", "SUCCESS", true)
		if !errors.Is(err, tc.want) || strings.Contains(err.Error(), "private diagnostic") {
			t.Fatal(tc, err)
		}
		project := s.ListGitHubProjects()[0]
		if !project.Syncing || project.Pulls[0].Merging || project.Pulls[0].State != "open" || mergeLog(t, dir) != "read method=MERGE" {
			t.Fatal("failed mutation was retried or published", project, mergeLog(t, dir))
		}
	}
}
