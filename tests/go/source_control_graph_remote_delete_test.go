package backend_test

import (
	"strings"
	"testing"
	"ttjl/work/internal/backend"
)

func TestGraphRemoteDelete(t *testing.T) {
	f := newRemoteFixture(t)
	ctx := t.Context()
	head := f.run(f.root, "rev-parse", "HEAD")
	f.run(f.root, "branch", "topic/a")
	f.run(f.root, "tag", "topic/a")
	f.run(f.root, "push", "origin", "HEAD:refs/heads/topic/a", "HEAD:refs/heads/topic/b", "HEAD:refs/heads/default", "refs/tags/topic/a")
	f.run(f.origin, "symbolic-ref", "HEAD", "refs/heads/default")
	ref := func(name string) backend.GitHistoryRef {
		return backend.GitHistoryRef{ID: "refs/remotes/origin/" + name, Name: "origin/" + name, Revision: head}
	}
	preview := func(names ...string) string {
		t.Helper()
		req := backend.GitGraphAction{Action: "remote-branches-delete", Head: head, Branch: "main"}
		for _, n := range names {
			req.Branches = append(req.Branches, ref(n))
		}
		p, err := f.service.PreviewGitGraphAction(ctx, f.root, req)
		if err != nil || p.Token == "" {
			t.Fatal(err)
		}
		return p.Token
	}
	apply := func(token string) error {
		result, err := f.service.ApplyGitGraphAction(ctx, f.root, token)
		if err == nil && result.Outcome != "landed" {
			t.Fatal(result)
		}
		return err
	}
	if err := apply(preview("default")); err == nil || !strings.Contains(err.Error(), "默认分支") {
		t.Fatal(err)
	}
	token := preview("topic/a", "topic/b")
	f.commit(f.peer, "new", "peer update")
	f.run(f.peer, "push", "origin", "HEAD:refs/heads/topic/b")
	if err := apply(token); err == nil || !strings.Contains(err.Error(), "已变化") {
		t.Fatal(err)
	}
	if f.run(f.origin, "rev-parse", "refs/heads/topic/a") != head {
		t.Fatal("partial deletion")
	}
	f.run(f.peer, "push", "origin", head+":refs/heads/topic/c")
	f.run(f.root, "fetch", "origin")
	token = preview("topic/a", "topic/c")
	if err := apply(token); err != nil {
		t.Fatal(err)
	}
	if err := apply(token); err == nil {
		t.Fatal("token replay")
	}
	if f.run(f.origin, "branch", "--list", "topic/a", "topic/c") != "" || f.run(f.root, "branch", "-r", "--list", "origin/topic/a", "origin/topic/c") != "" || f.run(f.root, "rev-parse", "refs/heads/topic/a") != head || f.run(f.origin, "rev-parse", "refs/tags/topic/a") != head {
		t.Fatal("incorrect deletion")
	}
	f.run(f.root, "merge", "--ff-only", "origin/topic/b")
	head = f.run(f.root, "rev-parse", "HEAD")
	if err := apply(preview("topic/b")); err != nil || f.run(f.origin, "branch", "--list", "topic/b") != "" {
		t.Fatal(err)
	}
}

func TestGraphRemoteDeleteGuards(t *testing.T) {
	f := newRemoteFixture(t)
	ctx := t.Context()
	head := f.run(f.root, "rev-parse", "HEAD")
	f.run(f.root, "push", "origin", "HEAD:refs/heads/a", "HEAD:refs/heads/b")
	f.run(f.root, "remote", "add", "peer", f.origin)
	f.run(f.root, "fetch", "peer")
	ref := func(name string) backend.GitHistoryRef {
		return backend.GitHistoryRef{ID: "refs/remotes/" + name, Name: name, Revision: head}
	}
	preview := func(names ...string) (backend.GitGraphPreview, error) {
		req := backend.GitGraphAction{Action: "remote-branches-delete", Head: head, Branch: "main"}
		for _, name := range names {
			req.Branches = append(req.Branches, ref(name))
		}
		return f.service.PreviewGitGraphAction(ctx, f.root, req)
	}
	for _, names := range [][]string{{"origin/main"}, {"origin/a", "peer/b"}, {"origin/a", "origin/a"}, {"origin/unknown"}, {"origin/HEAD"}} {
		if _, err := preview(names...); err == nil {
			t.Fatal("accepted unsafe selection", names)
		}
	}
	plan, err := preview("origin/a")
	if err != nil {
		t.Fatal(err)
	}
	f.run(f.root, "remote", "set-url", "--push", "origin", f.peer)
	if _, err = f.service.ApplyGitGraphAction(ctx, f.root, plan.Token); err == nil {
		t.Fatal("accepted changed push URL")
	}
	if _, err = preview("origin/a"); err == nil {
		t.Fatal("accepted mismatched push URL")
	}
	f.run(f.root, "config", "--unset-all", "remote.origin.pushurl")
	f.run(f.origin, "config", "receive.advertiseAtomic", "false")
	plan, err = preview("origin/a", "origin/b")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.service.ApplyGitGraphAction(ctx, f.root, plan.Token); err == nil {
		t.Fatal("expected atomic push rejection")
	}
	for _, name := range []string{"a", "b"} {
		if f.run(f.origin, "rev-parse", "refs/heads/"+name) != head {
			t.Fatal("unexpected partial delete")
		}
	}
}

func TestGraphForceDeleteUnmergedRemote(t *testing.T) {
	f := newRemoteFixture(t)
	ctx := t.Context()
	head := f.run(f.root, "rev-parse", "HEAD")
	f.commit(f.peer, "new", "not merged")
	tip := f.run(f.peer, "rev-parse", "HEAD")
	f.run(f.peer, "push", "origin", "HEAD:refs/heads/topic/a", "HEAD:refs/heads/topic/b", "HEAD:refs/heads/private-default")
	f.run(f.root, "fetch", "origin")
	f.run(f.origin, "symbolic-ref", "HEAD", "refs/heads/private-default")
	preview := func(force bool, names ...string) (backend.GitGraphPreview, error) {
		req := backend.GitGraphAction{Action: "remote-branches-delete", Head: head, Branch: "main"}
		if force {
			req.Action = "remote-branches-force-delete"
		}
		for _, name := range names {
			req.Branches = append(req.Branches, backend.GitHistoryRef{ID: "refs/remotes/origin/" + name, Name: "origin/" + name, Revision: tip})
		}
		return f.service.PreviewGitGraphAction(ctx, f.root, req)
	}
	apply := func(names ...string) error {
		t.Helper()
		plan, err := preview(true, names...)
		if err != nil || !strings.Contains(plan.Summary, "强制删除") {
			t.Fatal(plan, err)
		}
		_, err = f.service.ApplyGitGraphAction(ctx, f.root, plan.Token)
		return err
	}
	if _, err := preview(false, "topic/a"); err == nil || !strings.Contains(err.Error(), "尚未合入") {
		t.Fatal(err)
	}
	if err := apply("private-default"); err == nil || !strings.Contains(err.Error(), "默认分支") {
		t.Fatal(err)
	}
	f.commit(f.peer, "later", "concurrent")
	f.run(f.peer, "push", "origin", "HEAD:refs/heads/topic/b")
	if err := apply("topic/a", "topic/b"); err == nil || !strings.Contains(err.Error(), "已变化") {
		t.Fatal(err)
	}
	f.run(f.root, "fetch", "origin")
	if _, err := preview(true, "topic/b"); err == nil || !strings.Contains(err.Error(), "已变化") {
		t.Fatal(err)
	}
	if err := apply("topic/a"); err != nil {
		t.Fatal(err)
	}
	tip = f.run(f.peer, "rev-parse", "HEAD")
	f.run(f.peer, "push", "origin", "HEAD:refs/heads/topic/c")
	f.run(f.root, "fetch", "origin")
	if err := apply("topic/b", "topic/c"); err != nil {
		t.Fatal(err)
	}
	if f.run(f.origin, "branch", "--list", "topic/*") != "" || f.run(f.root, "rev-parse", "HEAD") != head {
		t.Fatal("wrong deletion")
	}
}
