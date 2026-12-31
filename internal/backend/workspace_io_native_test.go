//go:build roadmap_native && !plugin_native && !windows

package backend

import (
	"encoding/json"
	"net/http/cgi"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

// Use only the repository created here, including for lease pushes and deletions.
// The client sees a real smart HTTP remote, never the path to the server's data.
func TestRoadmapNativeGitRoundTrip(t *testing.T) {
	ctx := t.Context()
	for k, v := range map[string]string{"GIT_CONFIG_GLOBAL": os.DevNull, "GIT_CONFIG_NOSYSTEM": "1", "GIT_TERMINAL_PROMPT": "0", "GIT_AUTHOR_NAME": "Work fixture", "GIT_AUTHOR_EMAIL": "test@example.invalid", "GIT_COMMITTER_NAME": "Work fixture", "GIT_COMMITTER_EMAIL": "test@example.invalid", "NO_PROXY": "127.0.0.1"} {
		t.Setenv(k, v)
	}
	git := func(dir string, args ...string) string {
		t.Helper()
		out, err := Git(ctx, dir, args...)
		if err != nil {
			t.Fatal(args, err)
		}
		return out
	}
	dir := t.TempDir()
	bare := filepath.Join(dir, "demo.git")
	peer := t.TempDir()
	git(dir, "init", "--bare", "-b", "main", bare)
	git(bare, "config", "http.receivepack", "true")
	git(peer, "init", "-b", "main")
	git(peer, "remote", "add", "origin", bare)
	advance := func(name string) {
		t.Helper()
		git(peer, "commit", "--allow-empty", "-m", name)
		git(peer, "push", "origin", "main")
	}
	advance("initial")
	bin, err := exec.LookPath(gitExecutable())
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(&cgi.Handler{Path: bin, Args: []string{"http-backend"}, Dir: dir, Env: []string{"GIT_PROJECT_ROOT=" + dir, "GIT_HTTP_EXPORT_ALL=1"}})
	defer server.Close()
	w, eval := roadmapWindow(t)
	p := nativeRoadmap.Projects
	p.Mu.Lock()
	orig, paths := p.Current, p.Paths
	p.Mu.Unlock()
	t.Cleanup(func() {
		p.Mu.Lock()
		defer p.Mu.Unlock()
		p.Current, p.Paths = orig, paths
		delete(p.WindowPaths, w.ID())
		if err := p.SaveSelection(paths, orig); err != nil {
			t.Error(err)
		}
	})
	quote := func(v any) string {
		t.Helper()
		b, e := json.Marshal(v)
		if e != nil {
			t.Fatal(e)
		}
		return string(b)
	}
	request := ProjectAdmission{Kind: "clone", Parent: t.TempDir(), URL: server.URL + "/demo.git"}
	root, ok := eval("return (await call('AppService.AdmitWorkspaceProjects'," + quote(request) + ",mygo.channel())).workspace.path").(string)
	if !ok || filepath.Base(root) != "demo" || git(root, "rev-parse", "HEAD") != git(bare, "rev-parse", "main") {
		t.Fatal("clone", root)
	}
	t.Log("HTTP clone registered", filepath.Base(root))
	api := "const root=" + quote(root) + "; const api=(method,...args)=>call('AppService.'+method,root,...args);"
	fetch := func() {
		t.Helper()
		eval(api + "await api('FetchGitRefs');return true")
		if git(root, "rev-parse", "origin/main") != git(bare, "rev-parse", "main") {
			t.Fatal("stale remote tracking reference")
		}
	}
	action := func(kind string) {
		t.Helper()
		branch := git(root, "branch", "--show-current")
		index, _ := StagedMessageVersion(ctx, root)
		req := GitRemoteRequest{Kind: kind, Branch: branch, Message: "fixture", IndexVersion: index, BaseRef: "refs/remotes/origin/main"}
		if result := eval(api + "const req=" + quote(req) + ";req.version=(await api('GitRemoteStatus',req.branch)).version;const r=await api('RunGitRemote',req);return r.failure || 'ok';"); result != "ok" {
			t.Fatal(kind, result)
		}
		if kind != "rebase_base" && git(root, "rev-parse", "HEAD") != git(bare, "rev-parse", branch) {
			t.Fatal(kind, "server and checkout differ")
		}
		t.Log(kind, "verified")
	}
	advance("second")
	fetch()
	action("fast_forward")
	advance("third")
	action("pull")
	git(root, "switch", "-c", "feature")
	action("publish")
	file := filepath.Join(root, "feature.txt")
	if err = os.WriteFile(file, []byte("change"), 0600); err != nil {
		t.Fatal(err)
	}
	git(root, "add", "feature.txt")
	action("commit_push")
	git(root, "commit", "--allow-empty", "-m", "next")
	action("push")
	advance("fourth")
	fetch()
	action("rebase_base")
	if git(root, "merge-base", "HEAD", "origin/main") != git(bare, "rev-parse", "main") {
		t.Fatal("rebase did not pick up remote main")
	}
	action("force_push")
	git(root, "switch", "main")
	action("sync")
	tip := git(root, "rev-parse", "HEAD")
	req := GitGraphAction{Head: tip, Branch: "main", Action: deleteRemoteBranches}
	for _, name := range []string{"temp-a", "temp-b"} {
		git(peer, "push", "origin", "HEAD:refs/heads/"+name)
		req.Branches = append(req.Branches, GitHistoryRef{ID: "refs/remotes/origin/" + name, Name: "origin/" + name, Revision: tip})
	}
	fetch()
	if got := eval(api + "const p=await api('PreviewGitGraphAction'," + quote(req) + ");return (await api('ApplyGitGraphAction',p.token)).outcome"); got != "landed" {
		t.Fatal(got)
	}
	if git(bare, "branch", "--list", "temp-*") != "" || git(bare, "rev-parse", "main") != tip {
		t.Fatal("batch deletion changed unexpected refs")
	}
	t.Log("both temporary remote refs deleted; main preserved")
	git(root, "worktree", "add", "-b", "auxiliary", filepath.Join(dir, "linked"))
	tree, err := CanonicalPath(filepath.Join(dir, "linked"))
	if err != nil {
		t.Fatal(err)
	}
	if got := eval(api + "const board=await api('ListWorktrees');const tree=board.worktrees.find(t=>t.path===" + quote(tree) + ");await api('OpenWorktreeWindow',tree.id,'Work test checkout');return (await call('AppService.Workspace','')).path"); got != root {
		t.Fatal("changed primary workspace", got)
	}
	for _, other := range mygo.Windows() {
		p.Mu.Lock()
		path := p.WindowPaths[other.ID()]
		p.Mu.Unlock()
		if path != tree || w == other {
			continue
		}
		defer other.Destroy()
		for until := time.Now().Add(5 * time.Second); time.Now().Before(until); {
			got, e := other.Page().EvalContext(ctx, "(async()=> (await call('AppService.Workspace','')).path)()")
			if e == nil && got == tree && other.IsVisible() {
				t.Log("verified linked worktree in a second native window")
				return
			}
			time.Sleep(80 * time.Millisecond)
		}
	}
	t.Fatal("worktree window did not load its own workspace")
}

func TestRoadmapNativeTerminalSize(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	dir := t.TempDir()
	root, _ := json.Marshal(dir)
	eval := roadmapWebView(t)
	result := eval("const {id}=await call('AppService.TerminalStart',{workspacePath:" + string(root) + ",cols:80,rows:28,command:'read answer && stty size > before && read again && stty size > after'});window.pty=id;return id;")
	if id, ok := result.(string); !ok || id == "" {
		t.Fatal(result)
	}
	defer eval("await call('AppService.TerminalClose',pty);return true")
	check := func(name, want string) {
		t.Helper()
		deadline := time.Now().Add(8 * time.Second)
		for time.Now().Before(deadline) {
			data, _ := os.ReadFile(filepath.Join(dir, name))
			if len(data) > 0 {
				if strings.TrimSpace(string(data)) != want {
					t.Fatalf("%s: got %q, want %s", name, data, want)
				}
				return
			}
			time.Sleep(40 * time.Millisecond)
		}
		t.Fatal("shell did not report PTY size", name)
	}
	// Hidden panes can report zero columns. Preserve the last valid size
	// until a subsequent layout supplies a usable measurement.
	eval("await call('AppService.TerminalResize',pty,0,43);await call('AppService.TerminalWrite',pty,'first\\n');return true")
	check("before", "28 80")
	eval("await call('AppService.TerminalResize',pty,117,43);await call('AppService.TerminalWrite',pty,'ready\\n');return true")
	check("after", "43 117")
}
