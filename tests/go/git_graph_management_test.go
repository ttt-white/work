package backend_test

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"ttjl/work/internal/backend"
)

type graphRepo struct {
	t     *testing.T
	s     *backend.AppService
	root  string
	git   func(...string) string
	write func(string, string)
}

func graphFixture(t *testing.T) *graphRepo {
	t.Helper()
	s, root, git, write := testGitWorkspace(t)
	return &graphRepo{t, s, root, git, write}
}
func (r *graphRepo) preview(req backend.GitGraphAction) backend.GitGraphPreview {
	r.t.Helper()
	req.Head = r.git("rev-parse", "HEAD")
	req.Branch, req.Detached = backend.CurrentBranch(r.t.Context(), r.root)
	p, err := r.s.PreviewGitGraphAction(r.t.Context(), r.root, req)
	if err != nil || p.Token == "" {
		r.t.Fatal(req, err)
	}
	return p
}
func (r *graphRepo) apply(req backend.GitGraphAction) backend.GitActionResult {
	r.t.Helper()
	p := r.preview(req)
	ctx := r.t.Context()
	result, err := r.s.ApplyGitGraphAction(ctx, r.root, p.Token)
	if err != nil || result.Outcome != "landed" {
		r.t.Fatalf("%s: %s, %s, %v", req.Action, result.Outcome, result.Message, err)
	}
	if _, err := r.s.ApplyGitGraphAction(ctx, r.root, p.Token); err == nil {
		r.t.Fatal("replayed a completed action")
	}
	return result
}
func (r *graphRepo) commit(path, content string) string {
	r.t.Helper()
	r.write(path, content)
	r.git("add", ".")
	r.git("commit", "-m", content)
	return r.git("rev-parse", "HEAD")
}

func TestGraphManagementConfirmationAndRecovery(t *testing.T) {
	r := graphFixture(t)
	ctx := t.Context()
	base := r.git("rev-parse", "HEAD")
	req := backend.GitGraphAction{Action: "tag", Hash: base, Name: "v0.2.0"}
	stale := r.preview(req)
	if r.git("tag", "-l") != "" {
		t.Fatal("preview wrote tag")
	}
	r.git("switch", "dev")
	if _, err := r.s.ApplyGitGraphAction(ctx, r.root, stale.Token); err == nil {
		t.Fatal("stale branch")
	}
	r.git("switch", "main")
	stale = r.preview(req)
	r.commit("tracked", "two")
	if _, err := r.s.ApplyGitGraphAction(ctx, r.root, stale.Token); err == nil {
		t.Fatal("stale HEAD")
	}
	r.apply(req)
	light, err := r.s.GitTagDetails(ctx, r.root, "refs/tags/v0.2.0")
	if err != nil || light.Annotated || light.Hash != base {
		t.Fatal(light, err)
	}
	req.Name = "v0.3.0"
	req.Message = "发布测试"
	r.apply(req)
	tag, err := r.s.GitTagDetails(ctx, r.root, "refs/tags/v0.3.0")
	if err != nil || !tag.Annotated || tag.Message != "发布测试" {
		t.Fatal(tag, err)
	}
	log, err := r.s.GitReflog(ctx, r.root, "HEAD", 0)
	if err != nil || len(log.Items) < 2 || log.Items[0].Time == 0 {
		t.Fatal(log, err)
	}
	r.apply(backend.GitGraphAction{Action: "recover-branch", Hash: log.Items[1].Hash, Name: "recovered"})
	r.apply(backend.GitGraphAction{Action: "branch-rename", Ref: "refs/heads/recovered", Hash: base, Name: "renamed"})
	r.apply(backend.GitGraphAction{Action: "branch-delete", Ref: "refs/heads/renamed", Hash: base})
	if r.git("branch", "--list", "renamed") != "" || r.git("branch", "--list", "work-recovery/*") == "" {
		t.Fatal("missing backup")
	}
	req = backend.GitGraphAction{Action: "branch-delete", Ref: "refs/heads/dev", Hash: base}
	stale = r.preview(req)
	r.git("branch", "-f", "dev", "HEAD")
	if _, err := r.s.ApplyGitGraphAction(ctx, r.root, stale.Token); err == nil {
		t.Fatal("deleted changed branch")
	}
}
func TestGraphManagementWorktree(t *testing.T) {
	r := graphFixture(t)
	r.s.Projects.File = filepath.Join(t.TempDir(), "projects.json")
	base := r.git("rev-parse", "HEAD")
	r.commit("one", "newer")
	r.apply(backend.GitGraphAction{Action: "worktree", Hash: base, Repository: r.root, Name: "from-commit"})
	if r.git("rev-parse", "from-commit") != base || !strings.Contains(r.git("worktree", "list", "--porcelain"), "branch refs/heads/from-commit") {
		t.Fatal("wrong worktree base")
	}
}
func TestGraphManagementStash(t *testing.T) {
	r := graphFixture(t)
	ctx := t.Context()
	r.commit("a", "base")
	r.write("a", "change")
	r.write("untracked", "keep")
	req := backend.GitGraphAction{Action: "stash-push", Message: "临时更改"}
	stale := r.preview(req)
	r.write("a", "new change")
	if _, err := r.s.ApplyGitGraphAction(ctx, r.root, stale.Token); err == nil {
		t.Fatal("stored a changed file")
	}
	r.apply(req)
	stashes, err := r.s.GitStashes(ctx, r.root, 0)
	if err != nil || len(stashes.Items) != 1 || !strings.Contains(stashes.Items[0].Message, "临时更改") {
		t.Fatal(stashes, err)
	}
	if r.git("status", "--porcelain") != "?? untracked" {
		t.Fatal("untracked file not preserved")
	}
	if err := os.Remove(filepath.Join(r.root, "untracked")); err != nil {
		t.Fatal(err)
	}
	first := stashes.Items[0]
	req = backend.GitGraphAction{Action: "stash-apply", Hash: first.Hash, Ref: first.Selector}
	r.apply(req)
	if r.git("diff", "--name-only") != "a" {
		t.Fatal("not applied")
	}
	req.Action = "stash-drop"
	stale = r.preview(req)
	r.write("a", "unrelated")
	r.git("stash", "push", "-m", "next")
	if _, err := r.s.ApplyGitGraphAction(ctx, r.root, stale.Token); err == nil {
		t.Fatal("dropped moved stash")
	}
	req.Ref = "stash@{1}"
	r.apply(req)
	if r.git("stash", "list", "--format=%H") == first.Hash {
		t.Fatal("wrong stash")
	}
}
func TestGraphManagementReorderSquashReword(t *testing.T) {
	r := graphFixture(t)
	ctx := t.Context()
	base := r.git("rev-parse", "HEAD")
	r.commit("a", "one")
	r.commit("b", "two")
	old := r.commit("c", "three")
	rows, err := r.s.GitRebaseRange(ctx, r.root, old, base)
	if err != nil || len(rows) != 3 {
		t.Fatal(rows, err)
	}
	req := backend.GitGraphAction{Action: "rebase-edit", Hash: base, Steps: rows[:2], Head: old, Branch: "main"}
	if _, err := r.s.PreviewGitGraphAction(ctx, r.root, req); err == nil {
		t.Fatal("accepted omitted step")
	}
	rows[0], rows[1] = rows[1], rows[0]
	rows[0].Action = "reword"
	rows[0].Message = "新信息 $(not-a-command)"
	rows[2].Action = "squash"
	req.Steps = rows
	r.apply(req)
	if r.git("rev-parse", "HEAD^{tree}") != r.git("rev-parse", old+"^{tree}") || r.git("rev-list", "--count", base+"..HEAD") != "2" || r.git("log", "-1", "--format=%s", "HEAD^") != rows[0].Message || !strings.Contains(r.git("for-each-ref", "--format=%(objectname)", "refs/heads/work-recovery/"), old) {
		t.Fatal(r.git("log", "--oneline"))
	}
}
func TestGraphManagementPickMergeRebase(t *testing.T) {
	r := graphFixture(t)
	r.git("switch", "dev")
	one := r.commit("a", "one")
	two := r.commit("b", "two")
	r.git("switch", "main")
	r.commit("c", "main")
	r.apply(backend.GitGraphAction{Action: "pick-many", Steps: []backend.GitGraphStep{{Hash: two, Action: "pick"}, {Hash: one, Action: "pick"}}})
	if got := r.git("log", "-2", "--format=%s"); got != "one\ntwo" {
		t.Fatal(got)
	}
	r.apply(backend.GitGraphAction{Action: "merge", Hash: two, Ref: "refs/heads/dev"})
	r.git("switch", "dev")
	r.commit("d", "d")
	r.git("switch", "main")
	r.commit("e", "e")
	dev := r.git("rev-parse", "dev")
	r.apply(backend.GitGraphAction{Action: "rebase", Hash: dev, Ref: "refs/heads/dev"})
	r.git("merge-base", "--is-ancestor", dev, "main")
}
func TestGraphManagementConflictAbort(t *testing.T) {
	r := graphFixture(t)
	r.git("switch", "dev")
	dev := r.commit("a", "dev")
	r.git("switch", "main")
	original := r.commit("a", "main")
	ctx := t.Context()
	for _, action := range []string{"merge", "rebase", "pick-many"} {
		p := r.preview(backend.GitGraphAction{Action: action, Hash: dev, Ref: "refs/heads/dev", Steps: []backend.GitGraphStep{{Hash: dev, Action: "pick"}}})
		result, err := r.s.ApplyGitGraphAction(ctx, r.root, p.Token)
		op := result.Workspace.Operation
		if err != nil || op == nil || result.Outcome != "conflicted" {
			t.Fatal(result.Message, err)
		}
		if _, err = r.s.RecoverGitOperation(ctx, r.root, op.Kind, op.Identity, "abort"); err != nil || r.git("rev-parse", "HEAD") != original || r.git("status", "--porcelain") != "" {
			t.Fatal(action, err)
		}
	}
}
func TestGraphManagementBisect(t *testing.T) {
	r := graphFixture(t)
	ctx := t.Context()
	commits := []string{r.git("rev-parse", "HEAD")}
	for i := 1; i < 7; i++ {
		commits = append(commits, r.commit("counter", fmt.Sprint(i)))
	}
	r.apply(backend.GitGraphAction{Action: "bisect-start", Hash: commits[0]})
	done := false
	for range 6 {
		state, err := r.s.GitBisectStatus(ctx, r.root)
		if err != nil || !state.Active || state.Current == "" || r.git("rev-parse", "HEAD") != commits[6] {
			t.Fatal(state, err)
		}
		if state.FirstBad != "" {
			if state.FirstBad != commits[4] {
				t.Fatal(state)
			}
			r.apply(backend.GitGraphAction{Action: "bisect-reset", Hash: state.Current})
			done = true
			break
		}
		action := "bisect-good"
		if slices.Index(commits, state.Current) >= 4 {
			action = "bisect-bad"
		}
		r.apply(backend.GitGraphAction{Action: action, Hash: state.Current})
	}
	if !done || r.git("rev-parse", "HEAD") != commits[6] || r.git("status", "--porcelain") != "" {
		t.Fatal("bisect changed checkout or failed to finish")
	}
}

func TestGraphManagementBisectLogFormats(t *testing.T) {
	r := graphFixture(t)
	base := r.git("rev-parse", "HEAD")
	id := r.commit("counter", "one")
	r.commit("counter", "two")
	r.git("bisect", "start", "--no-checkout", "HEAD", base)
	log := filepath.Join(r.git("rev-parse", "--absolute-git-dir"), "BISECT_LOG")
	for _, tc := range []struct{ line, want string }{
		{"# first bad commit: [" + id + "] one", id},
		{"# first 'bad' commit: [" + id + "] one", id},
		{"# possible first 'bad' commit: [" + id + "] one", ""},
		{"# first 'bad' commit: [" + id, ""},
		{"# first bad commit: [deadbeef] one", ""},
	} {
		if err := os.WriteFile(log, []byte(tc.line+"\n"), 0600); err != nil {
			t.Fatal(err)
		}
		state, err := r.s.GitBisectStatus(t.Context(), r.root)
		if err != nil || !state.Active || state.FirstBad != tc.want {
			t.Errorf("%q: first bad = %q, want %q, error = %v", tc.line, state.FirstBad, tc.want, err)
		}
	}
}

func TestGraphManagementBatchDelete(t *testing.T) {
	r := graphFixture(t)
	ctx := t.Context()
	base := r.git("rev-parse", "HEAD")
	tip := r.commit("tracked", "updated")
	r.git("branch", "topic/测试")
	r.git("tag", "dev")
	r.git("update-ref", "refs/remotes/origin/dev", base)
	dev := backend.GitHistoryRef{ID: "refs/heads/dev", Revision: base, Name: "dev"}
	topic := backend.GitHistoryRef{ID: "refs/heads/topic/测试", Revision: tip, Name: "topic/测试"}
	req := backend.GitGraphAction{Head: tip, Branch: "main", Action: "branches-delete", Branches: []backend.GitHistoryRef{dev, topic}}
	for _, bad := range [][]backend.GitHistoryRef{nil, {dev, dev}, {dev, {ID: "refs/heads/main", Revision: tip}}, {dev, {ID: "refs/tags/dev", Revision: base}}, {dev, {ID: "refs/remotes/origin/dev", Revision: base}}, {dev, {ID: "refs/heads/topic/测试", Revision: base}}, {dev, {ID: "refs/heads/unknown", Revision: base}}, {dev, {ID: "refs/heads/topic/测试", Name: "other", Revision: tip}}} {
		invalid := req
		invalid.Branches = bad
		if _, err := r.s.PreviewGitGraphAction(ctx, r.root, invalid); err == nil {
			t.Fatal("accepted invalid batch", bad)
		}
	}
	p := r.preview(req)
	if len(p.Details) != 2 || !strings.Contains(p.Details[1], "topic/测试") || r.git("branch", "--list", "work-recovery/*") != "" {
		t.Fatal(p)
	}
	r.git("branch", "-f", "topic/测试", base)
	if _, err := r.s.ApplyGitGraphAction(ctx, r.root, p.Token); err == nil {
		t.Fatal("accepted changed branch")
	}
	r.git("branch", "-f", "topic/测试", tip)
	p = r.preview(req)
	other := filepath.Join(t.TempDir(), "linked")
	r.git("worktree", "add", other, "topic/测试")
	if _, err := r.s.ApplyGitGraphAction(ctx, r.root, p.Token); err == nil {
		t.Fatal("accepted busy branch")
	}
	if _, err := r.s.PreviewGitGraphAction(ctx, r.root, req); err == nil {
		t.Fatal("previewed busy branch")
	}
	r.git("worktree", "remove", other)
	if r.git("rev-parse", "refs/heads/dev") != base || r.git("branch", "--list", "work-recovery/*") != "" {
		t.Fatal("stale preview changed refs")
	}
	r.apply(req)
	if r.git("branch", "--list", "dev", "topic/测试") != "" || r.git("rev-parse", "HEAD") != tip || r.git("rev-parse", "refs/tags/dev") != tip || r.git("rev-parse", "refs/remotes/origin/dev") != base {
		t.Fatal("wrong branches removed")
	}
	if r.git("branch", "--list", "work-recovery/*") == "" {
		t.Fatal("no recovery branch")
	}
}
func TestGraphManagementRejectUnmergedBatch(t *testing.T) {
	r := graphFixture(t)
	ctx := t.Context()
	head := r.git("rev-parse", "HEAD")
	r.git("switch", "-c", "feature")
	tip := r.commit("new", "feature")
	r.git("switch", "main")
	req := backend.GitGraphAction{Action: "branches-delete", Head: head, Branch: "main", Branches: []backend.GitHistoryRef{{ID: "refs/heads/dev", Revision: head}, {ID: "refs/heads/feature", Revision: tip}}}
	if _, err := r.s.PreviewGitGraphAction(ctx, r.root, req); err == nil || !strings.Contains(err.Error(), "feature") {
		t.Fatal("unmerged branch", err)
	}
	r.git("merge", "--ff-only", "feature")
	req.Head = tip
	r.git("branch", "--set-upstream-to=dev", "feature")
	if _, err := r.s.PreviewGitGraphAction(ctx, r.root, req); err == nil || !strings.Contains(err.Error(), "上游") {
		t.Fatal("upstream protection", err)
	}
	if r.git("rev-parse", "refs/heads/dev") != head || r.git("rev-parse", "refs/heads/feature") != tip {
		t.Fatal("changed a branch")
	}
}
