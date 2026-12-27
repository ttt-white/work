package backend_test

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"ttjl/work/internal/backend"
)

type remoteFixture struct {
	service            *backend.AppService
	t                  *testing.T
	root, origin, peer string
}

func newRemoteFixture(t *testing.T) *remoteFixture {
	t.Helper()
	// Never contact a service: two working copies of a temporary bare repository.
	t.Setenv("HOME", t.TempDir())
	s, root := repository(t)
	fixture := &remoteFixture{service: s, t: t, root: root, origin: filepath.Join(t.TempDir(), "bare"), peer: filepath.Join(t.TempDir(), "peer")}
	fixture.run(root, "init", "--bare", "-b", "main", fixture.origin)
	fixture.run(root, "remote", "add", "origin", fixture.origin)
	fixture.run(root, "push", "-u", "origin", "main")
	fixture.run(root, "clone", fixture.origin, fixture.peer)
	for _, dir := range []string{root, fixture.peer} {
		fixture.run(dir, "config", "user.name", "Fixture")
		fixture.run(dir, "config", "user.email", "fixture@example.invalid")
		fixture.run(dir, "config", "commit.gpgSign", "false")
	}
	return fixture
}
func (f *remoteFixture) run(dir string, args ...string) string {
	f.t.Helper()
	text, err := backend.Git(f.t.Context(), dir, args...)
	if err != nil {
		f.t.Fatal(args, err)
	}
	return text
}
func (f *remoteFixture) commit(dir, name, body string) {
	f.t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
		f.t.Fatal(err)
	}
	f.run(dir, "add", "--", name)
	f.run(dir, "commit", "-m", "add "+name)
}
func (f *remoteFixture) status() backend.GitRemoteStatus {
	f.t.Helper()
	s, err := f.service.GitRemoteStatus(f.t.Context(), f.root, f.run(f.root, "branch", "--show-current"))
	if s.Version == "" || err != nil {
		f.t.Fatal(s, err)
	}
	return s
}
func (f *remoteFixture) req(kind string) backend.GitRemoteRequest {
	f.t.Helper()
	s := f.status()
	v, _ := backend.StagedMessageVersion(f.t.Context(), f.root)
	return backend.GitRemoteRequest{Branch: s.Branch, Kind: kind, Version: s.Version, BaseRef: "refs/remotes/origin/main", Message: "from fixture", IndexVersion: v}
}
func (f *remoteFixture) action(req backend.GitRemoteRequest) backend.GitRemoteResult {
	f.t.Helper()
	result, err := f.service.RunGitRemote(f.t.Context(), f.root, req)
	if err != nil || result.Failure != "" {
		f.t.Fatalf("%s: %v / %s", req.Kind, err, result.Failure)
	}
	return result
}
func (f *remoteFixture) expectFailure(req backend.GitRemoteRequest) backend.GitRemoteResult {
	f.t.Helper()
	result, err := f.service.RunGitRemote(f.t.Context(), f.root, req)
	if err == nil && result.Failure == "" {
		f.t.Fatal("allowed", req)
	}
	return result
}
func TestGitRemotePublishPushAndTracking(t *testing.T) {
	f := newRemoteFixture(t)
	if s := f.status(); s.Upstream != "origin/main" || s.Ahead != 0 || s.Behind != 0 {
		t.Fatal(s)
	}
	f.run(f.root, "switch", "-c", "feature/a")
	if s := f.status(); s.Upstream != "" {
		t.Fatal(s)
	}
	f.action(f.req("publish"))
	if s := f.status(); s.Upstream != "origin/feature/a" {
		t.Fatal(s)
	}
	f.commit(f.root, "one", "1")
	if s := f.status(); s.Ahead != 1 || s.Behind != 0 {
		t.Fatal(s)
	}
	f.action(f.req("push"))
	if f.run(f.root, "rev-parse", "HEAD") != f.run(f.origin, "rev-parse", "refs/heads/feature/a") {
		t.Fatal("missed push")
	}
	f.run(f.root, "branch", "--unset-upstream")
	if s := f.status(); s.Upstream != "origin/feature/a" {
		t.Fatal(s)
	}
	f.run(f.root, "branch", "--set-upstream-to=origin/main")
	if s := f.status(); s.Upstream != "origin/feature/a" {
		t.Fatal(s)
	}
	f.run(f.root, "switch", "main")
	f.run(f.root, "branch", "-d", "dev")
	tree, err := f.service.CreateWorkspaceWorktree(t.Context(), f.root, backend.WorktreeCreation{BaseRef: "refs/remotes/origin/feature/a", ReuseBranch: true, Name: "feature/a", BranchNameOverride: "feature/a"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(filepath.Dir(tree.Path)) })
	if f.run(tree.Path, "rev-parse", "HEAD") != f.run(f.origin, "rev-parse", "feature/a") {
		t.Fatal("reused wrong checkout")
	}
}
func TestGitRemoteStaleStatusAndLease(t *testing.T) {
	f := newRemoteFixture(t)
	ctx := t.Context()
	s := f.service
	original := f.req("force_push")
	f.commit(f.root, "one", "1")
	f.expectFailure(original)
	stale := f.req("push")
	f.run(f.root, "config", "remote.pushDefault", "missing")
	f.expectFailure(stale)
	f.run(f.root, "config", "--unset", "remote.pushDefault")
	lease := f.req("force_push")
	f.commit(f.peer, "two", "2")
	f.run(f.peer, "push")
	tip := f.run(f.origin, "rev-parse", "main")
	rejected := f.expectFailure(lease)
	if rejected.Stage != "push" || rejected.Failure == "" || f.run(f.origin, "rev-parse", "main") != tip {
		t.Fatal(rejected)
	}
	if _, err := s.FetchGitRefs(ctx, f.root); err != nil {
		t.Fatal(err)
	}
	f.expectFailure(lease)
	if status := f.status(); status.Ahead != 1 || status.Behind != 1 || status.Equivalent {
		t.Fatal(status)
	}
	f.expectFailure(f.req("fast_forward"))
	f.action(f.req("sync"))
	if f.run(f.root, "rev-parse", "HEAD") != f.run(f.origin, "rev-parse", "main") {
		t.Fatal("sync push missing")
	}
	if err := s.Projects.StartRemote(ctx, f.root); err != nil {
		t.Fatal(err)
	}
	if _, err := s.StageAllChanges(ctx, f.root, true, nil); !errors.Is(err, backend.ErrRemoteBusy) {
		t.Fatal("stage allowed", err)
	}
	if _, err := s.FetchGitRefs(ctx, f.root); !errors.Is(err, backend.ErrRemoteBusy) {
		t.Fatal("second write allowed", err)
	}
	s.Projects.FinishRemote()
}
func TestGitRemoteCompoundAndPartialSuccess(t *testing.T) {
	f := newRemoteFixture(t)
	f.commit(f.peer, "two", "2")
	f.run(f.peer, "push")
	f.run(f.root, "fetch")
	if s := f.status(); s.Behind != 1 || s.Ahead != 0 {
		t.Fatal(s)
	}
	f.action(f.req("fast_forward"))
	if s := f.status(); s.Behind != 0 {
		t.Fatal(s)
	}
	f.commit(f.peer, "three", "3")
	f.run(f.peer, "push")
	f.run(f.root, "fetch")
	f.action(f.req("pull"))
	stage := func(body string) {
		if err := os.WriteFile(filepath.Join(f.root, "task"), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		f.run(f.root, "add", "task")
	}
	stage("old")
	req := f.req("commit_push")
	stage("latest")
	f.expectFailure(req)
	if f.run(f.root, "diff", "--cached", "--name-only") != "task" {
		t.Fatal("changed index")
	}
	result := f.action(f.req("commit_push"))
	if !result.Committed || f.status().Ahead != 0 {
		t.Fatal(result)
	}
	f.run(f.peer, "pull", "--ff-only")
	f.commit(f.peer, "extra", "extra")
	f.run(f.peer, "push")
	stage("again")
	partial := f.expectFailure(f.req("commit_push"))
	if !partial.Committed || partial.Stage != "push" || f.run(f.root, "status", "--porcelain") != "" {
		t.Fatalf("lost partial commit: %+v", partial)
	}
	stage("sync")
	result = f.action(f.req("commit_sync"))
	if !result.Committed || f.status().Ahead != 0 || f.status().Behind != 0 {
		t.Fatal(result)
	}
}
func TestGitRemoteRebaseAndDivergence(t *testing.T) {
	f := newRemoteFixture(t)
	f.run(f.root, "switch", "-c", "topic")
	f.commit(f.root, "topic", "add task\n")
	f.action(f.req("publish"))
	f.commit(f.peer, "other", "unrelated")
	f.run(f.peer, "push")
	f.run(f.root, "fetch")
	if err := os.WriteFile(filepath.Join(f.root, "local"), []byte("local"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.root, "topic"), []byte("edit"), 0600); err != nil {
		t.Fatal(err)
	}
	f.expectFailure(f.req("rebase_base"))
	f.run(f.root, "restore", "--", "topic")
	r := f.action(f.req("rebase_base"))
	if data, err := os.ReadFile(filepath.Join(f.root, "local")); err != nil || string(data) != "local" {
		t.Fatal("lost untracked file", err)
	}
	if r.RebasedUpstream == "" || f.run(f.root, "for-each-ref", "refs/work/rebase/") != "" {
		t.Fatal(r)
	}
	state := f.status()
	if !state.Equivalent || state.Behind != 1 || state.Ahead != 2 {
		t.Fatal(state)
	}
	f.expectFailure(f.req("sync"))
	f.action(f.req("force_push"))
	if f.status().Ahead != 0 {
		t.Fatal("not updated")
	}
	if err := os.WriteFile(filepath.Join(f.root, "topic"), []byte("add  task\n"), 0600); err != nil {
		t.Fatal(err)
	}
	f.run(f.root, "commit", "-am", "adjust spaces", "--amend")
	state = f.status()
	if state.Equivalent || !state.PullFirst {
		t.Fatal(state)
	}
}
func TestGitRemoteFailureSanitized(t *testing.T) {
	msg := backend.RemoteFailure("fatal: failed https://name:secret@example.invalid/repo\nAuthorization: Basic secret\nerror: failed to push some refs to 'git@example.invalid:repo'").Error()
	if strings.Contains(msg, "secret") || strings.Contains(msg, "example.invalid") {
		t.Fatal(msg)
	}
}
