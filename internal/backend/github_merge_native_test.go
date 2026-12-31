//go:build roadmap_native && !plugin_native && !windows

package backend

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

// The GitHub API is a local fixture. Only the gh mutation selected by the
// renderer may change refs, and only in this disposable bare Git repository.
func TestGitHubNativeMerge(t *testing.T)          { nativePullMerge(t, "merge", "delete") }
func TestGitHubNativeSquash(t *testing.T)         { nativePullMerge(t, "squash", "keep") }
func TestGitHubNativeRebase(t *testing.T)         { nativePullMerge(t, "rebase", "protected") }
func TestGitHubNativeCleanupFailure(t *testing.T) { nativePullMerge(t, "merge", "denied") }
func TestGitHubNativeLostReceipt(t *testing.T)    { nativePullMerge(t, "squash", "lost") }
func TestGitHubNativeStaleRefresh(t *testing.T)   { nativePullMerge(t, "merge", "stale") }
func TestGitHubNativeBranchAdvanced(t *testing.T) { nativePullMerge(t, "rebase", "advanced") }
func TestGitHubNativeMissingRule(t *testing.T)    { nativePullMerge(t, "merge", "missingRule") }

func nativePullMerge(t *testing.T, method, scenario string) {
	t.Helper()
	if os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires production renderer")
	}
	s, target, bin := mergeFixture(t)
	ctx := t.Context()
	for _, key := range []string{"GH_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_TOKEN", "GITHUB_ENTERPRISE_TOKEN"} {
		t.Setenv(key, "")
	}
	t.Setenv("GH_CONFIG_DIR", t.TempDir())
	gitBin, err := exec.LookPath(gitExecutable())
	if err != nil {
		t.Fatal(err)
	}
	git := func(dir string, args ...string) string {
		t.Helper()
		cmd := exec.CommandContext(ctx, gitBin, append([]string{"-c", "core.hooksPath=" + os.DevNull}, args...)...)
		cmd.Dir = dir
		cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "GIT_CONFIG_GLOBAL=" + os.DevNull, "GIT_CONFIG_NOSYSTEM=1", "GIT_ALLOW_PROTOCOL=file", "LANG=C"}
		output, err := cmd.Output()
		if err != nil {
			t.Fatal(args, err)
		}
		return strings.TrimSpace(string(output))
	}
	work := target.Path
	bare := filepath.Join(bin, "remote.git")
	staging := filepath.Join(bin, "merge")
	git(work, "init", "--template=", "-b", "main")
	git(work, "config", "user.name", "Test")
	git(work, "config", "user.email", "test@example.invalid")
	commit := func(name string) string {
		t.Helper()
		if err := os.WriteFile(filepath.Join(work, name), []byte(name+"\n"), 0600); err != nil {
			t.Fatal(err)
		}
		git(work, "add", name)
		git(work, "commit", "-m", name)
		return git(work, "rev-parse", "HEAD")
	}
	fork := commit("initial")
	git(work, "switch", "-c", "update/one")
	first := commit("first")
	head := commit("second")
	git(work, "switch", "main")
	base := commit("base")
	git(work, "clone", "--template=", "--local", "--bare", work, bare)
	git(bare, "worktree", "add", "--detach", staging, base)
	git(staging, "config", "user.name", "Test")
	git(staging, "config", "user.email", "test@example.invalid")
	// Keep mergeFixture's strict validation of GraphQL variables and query type.
	// Use the actual head from the local repository for all compare-and-set checks.
	withTip := func(s string) string { return strings.ReplaceAll(s, mergeTestSHA, head) }
	original := filepath.Join(bin, "gh")
	script, err := os.ReadFile(original)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(original, []byte(withTip(string(script))), 0700); err != nil {
		t.Fatal(err)
	}
	options := withTip(mergeTestOptions)
	branch := withTip(mergeTestBranch)
	var advanced string
	switch scenario {
	case "keep":
		options = strings.NewReplacer(`"requiresLinearHistory":false`, `"requiresLinearHistory":true`, `"canBeRebased":true`, `"canBeRebased":false`).Replace(options)
	case "protected":
		branch = strings.Replace(branch, `"refUpdateRule":null`, `"refUpdateRule":{"allowsDeletions":false}`, 1)
	case "missingRule":
		branch = strings.Replace(branch, `"refUpdateRule":null,`, "", 1)
	case "stale":
		branch = strings.Replace(branch, `"refUpdateRule":null`, `"refUpdateRule":{"allowsDeletions":true}`, 1)
	case "denied":
		t.Setenv("WORK_TEST_DELETION", "denied")
	case "lost":
		t.Setenv("WORK_TEST_RESULT", "invalid receipt")
	case "advanced":
		advanced = git(staging, "commit-tree", git(staging, "rev-parse", head+"^{tree}"), "-p", head, "-m", "new work")
		after := strings.Replace(branch, `"oid":"`+head+`"`, `"oid":"`+advanced+`"`, 1)
		if err := os.WriteFile(filepath.Join(bin, "advanced"), []byte(after), 0600); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("WORK_TEST_OPTIONS", options)
	t.Setenv("WORK_TEST_BRANCH", branch)
	nativeOfflineCLI(t, "gh", fmt.Sprintf(`
import os, subprocess, sys
check,git,stage,base,head,fork=%q,%q,%q,%q,%q,%q
args=sys.argv[1:]
reply=subprocess.run([check]+args,stdout=subprocess.PIPE)
if reply.returncode:sys.exit(reply.returncode)
env=dict(PATH='/usr/bin:/bin',GIT_CONFIG_GLOBAL='/dev/null',GIT_CONFIG_NOSYSTEM='1',GIT_ALLOW_PROTOCOL='file',LANG='C')
def run(*cmd):
    return subprocess.check_output([git,'-c','core.hooksPath=/dev/null',*cmd],cwd=stage,env=env).decode().strip()
if args[5].startswith('query=mutation WorkMerge('):
    assert run('rev-parse','refs/heads/update/one')==head and run('rev-parse','refs/heads/main')==base
    if args[-1]=='method=MERGE':run('merge','--no-ff','--no-edit',head)
    elif args[-1]=='method=SQUASH':
        run('merge','--squash',head)
        run('commit','-m','squashed')
    elif args[-1]=='method=REBASE':run('rebase','--onto',base,fork,head)
    else:sys.exit(2)
    run('update-ref','refs/heads/main',run('rev-parse','HEAD'),base)
elif args[5].startswith('query=mutation WorkDeleteMergedBranch('):
    assert run('rev-parse','refs/heads/main')!=base
    advanced=%q
    if advanced:
        run('update-ref','refs/heads/update/one',advanced,head)
        os.rename(os.path.join(os.path.dirname(check),'advanced'),os.path.join(os.path.dirname(check),'after'))
    run('update-ref','-d','refs/heads/update/one',head)
sys.stdout.buffer.write(reply.stdout)
`, original, gitBin, staging, base, head, fork, advanced))
	adapter := agentCommand(ctx, "gh", "").Path
	if filepath.Dir(adapter) != strings.Split(os.Getenv("PATH"), string(os.PathListSeparator))[0] || adapter == original {
		t.Fatal("local adapter missing")
	}
	inbox := withTip(mergeTestInbox)
	read := func(ctx context.Context, path, repo string) (githubPage, error) {
		if path != work || repo != target.Repository {
			return githubPage{}, fmt.Errorf("unexpected project")
		}
		data := inbox
		if main, err := Git(ctx, bare, "rev-parse", "main"); err != nil {
			return githubPage{}, err
		} else if main != base && scenario == "stale" {
			// A stale replica still serves the old PR, but another PR is new.
			other := strings.NewReplacer("PR_one", "PR_two", `"number":1`, `"number":2`, "10:00:00", "10:02:00", "Private update", "Second update").Replace(withTip(mergeTestPR))
			data = strings.Replace(inbox, `}]`, `},{`+other+`}]`, 1)
		} else if main != base {
			data = strings.NewReplacer("OPEN", "MERGED", "10:00:00", "10:01:00").Replace(data)
		}
		return decodeGitHubGraphQL([]byte(data), "github.com")
	}
	page, err := read(ctx, work, target.Repository)
	if err != nil {
		t.Fatal(err)
	}
	sub := s.Projects.github[work]
	sub.Notifications = false
	s.Projects.finishGitHub(work, sub, page, nil, time.Now())
	p := nativeRoadmap.Projects
	p.Mu.Lock()
	oldPath, oldPaths, oldGitHub, oldFile := p.Current, p.Paths, p.github, p.File
	p.Current, p.Paths, p.github, p.File = work, []string{work}, s.Projects.github, s.Projects.File
	p.Mu.Unlock()
	t.Cleanup(func() {
		p.Mu.Lock()
		defer p.Mu.Unlock()
		p.Current, p.Paths, p.github, p.File = oldPath, oldPaths, oldGitHub, oldFile
	})
	w, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool {
		switch c.Method {
		case "AppService.ListGitHubProjects", "AppService.RefreshGitHubProject", "AppService.MarkGitHubPulls":
			return true
		case "AppService.CheckGitHubMerge", "AppService.MergeGitHubPull":
			return agentCommand(ctx, "gh", "").Path == adapter && c.Args[0].(GitHubMergeTarget).Path == work
		}
		return false
	})
	t.Cleanup(p.startGitHub(w, read))
	run(`await wait(()=>$('[data-native-chat-prompt-editor]'));`)
	if err := GitHubInboxClicked.Emit(w, work); err != nil {
		t.Fatal(err)
	}

	name := map[string]string{"merge": "创建合并提交", "squash": "压缩并合并", "rebase": "变基并合并"}[method]
	helpers := fmt.Sprintf(`const name=%q,sha=%q;
 const open=async()=>{const b=await wait(()=>$('[aria-label="合并 PR #1"]:not(:disabled)'));
 b.dispatchEvent(new PointerEvent('pointerdown',{button:0,pointerType:'mouse',bubbles:true,cancelable:true}))};
 const item=label=>[...document.querySelectorAll('[role="menuitem"]')].find(e=>e.textContent.trim().startsWith(label)&&e.getBoundingClientRect().width);
 const button=text=>[...document.querySelectorAll('[role="dialog"] button:not(:disabled)')].find(e=>e.textContent.trim()===text&&e.getBoundingClientRect().width);
 const click=async text=>(await wait(()=>button(text))).click();
 const select=async()=>{await open();const choice=await wait(()=>item(name));
 if(%t&&(item('创建合并提交')||item('变基并合并')))throw Error('policy not enforced');choice.click();
 await wait(()=>button('确认合并')&&document.body.innerText.includes(name+' PR #1')&&document.body.innerText.includes('update/one → main')&&document.body.innerText.includes(sha));};
 const refresh=async()=>{await click('刷新 PR');await wait(()=>!button('取消')&&$('[aria-label="合并 PR #1"]:not(:disabled)'));};`, name, head[:12], scenario == "keep")
	if scenario == "delete" {
		t.Setenv("WORK_TEST_OPTIONS", strings.Replace(options, "WRITE", "READ", 1))
		run(helpers + `await open();await wait(()=>document.body.innerText.includes('没有此仓库的合并权限'));if(item(name))throw Error('unapproved method');(await wait(()=>item('刷新 PR'))).click();`)
		t.Setenv("WORK_TEST_OPTIONS", options)
		run(helpers + `await select();await click('取消');await wait(()=>!button('确认合并'));`)
		if strings.Contains(mergeLog(t, bin), "method=") {
			t.Fatal("write on cancel")
		}
	}
	run(helpers + `await select();`)
	if scenario == "delete" || scenario == "protected" {
		pending := strings.Replace(options, "SUCCESS", "FAILURE", 1)
		msg := "CI 检查结果已变化"
		if scenario == "protected" {
			pending = strings.Replace(options, `"canBeRebased":true`, `"canBeRebased":false`, 1)
			msg = "不支持所选合并方式"
		}
		t.Setenv("WORK_TEST_OPTIONS", pending)
		run(helpers + fmt.Sprintf(`await click('确认合并');await wait(()=>document.body.innerText.includes(%q));if(button('确认合并'))throw Error('stale submission');await refresh();`, msg))
		if git(bare, "rev-parse", "main") != base || strings.Contains(mergeLog(t, bin), "method=") {
			t.Fatal("stale approval reached write")
		}
		t.Setenv("WORK_TEST_OPTIONS", options)
		run(helpers + `await select();`)
	}
	if scenario == "keep" {
		run(`const box=await wait(()=>$('[aria-label="合并后删除远程来源分支"]'));box.click();await wait(()=>document.body.innerText.includes('GitHub 仍可能按仓库设置自动删除来源分支'));`)
	}
	run(helpers + `await click('确认合并');`)
	switch scenario {
	case "lost":
		run(helpers + `await wait(()=>document.body.innerText.includes('暂时无法确认合并结果'));if(button('确认合并'))throw Error('duplicate submit available');await click('刷新 PR');`)
	case "protected", "denied", "advanced", "missingRule":
		warning := map[string]string{
			"protected":   "分支保护规则不允许删除",
			"denied":      "无法确认远程来源分支是否已删除",
			"advanced":    "来源分支已有新提交",
			"missingRule": "无法核实远程来源分支，已跳过删除",
		}[scenario]
		if scenario == "missingRule" {
			run(helpers + `await wait(()=>button('完成')||document.body.innerText.includes('已将 PR #1 合并到 main'));`)
			if got := git(bare, "for-each-ref", "--format=%(objectname)", "refs/heads/update/one"); got != head {
				t.Fatal("deleted despite incomplete rule data", mergeLog(t, bin))
			}
		}
		run(helpers + fmt.Sprintf(`await wait(()=>document.body.innerText.includes('PR #1 已合并')&&document.body.innerText.includes(%q));if(button('确认合并'))throw Error('merge repeated');await click('完成');`, warning))
	default:
		run(fmt.Sprintf(`await wait(()=>document.body.innerText.includes('已将 PR #1 合并到 main'));if(document.body.innerText.includes('远程来源分支已删除')!==%t)throw Error('wrong cleanup result');`, scenario == "delete" || scenario == "stale"))
	}
	if scenario == "stale" {
		run(`await wait(()=>$('[aria-label="合并 PR #2"]'));if($('[aria-label="合并 PR #1"]'))throw Error('stale refresh reopened merged PR');`)
		rows := nativeRoadmap.ListGitHubProjects()[0].Pulls
		if len(rows) != 2 || rows[0].State != "merged" || rows[0].Unread || !rows[1].Unread {
			t.Fatal("wrong merge receipt or unrelated PR update", rows)
		}
	}
	run(`await wait(()=>!$('[data-github-pull="1"]')&&!$('[aria-label="合并 PR #1"]')&&!document.body.innerText.includes('正在同步'));`)
	log := mergeLog(t, bin)
	t.Log(method, scenario, log)
	if strings.Count(log, "method=") != 1 || !strings.Contains(log, "method="+strings.ToUpper(method)) || strings.Contains(log, "unexpected") {
		t.Fatal(log)
	}
	cleanup := map[string]string{
		"denied": " branch delete branch", "advanced": " branch delete branch",
		"delete": " branch delete", "stale": " branch delete",
		"protected": " branch", "missingRule": " branch",
	}
	if !strings.HasSuffix(log, "method="+strings.ToUpper(method)+cleanup[scenario]) {
		t.Fatal("wrong cleanup sequence", log)
	}
	if git(work, "rev-parse", "HEAD") != base || git(work, "rev-parse", "update/one") != head || git(work, "status", "--porcelain") != "" {
		t.Fatal("local workspace changed")
	}
	tip := git(bare, "rev-parse", "main")
	remaining := git(bare, "for-each-ref", "--format=%(objectname)", "refs/heads/update/one")
	want := head
	switch scenario {
	case "delete", "stale":
		want = ""
	case "advanced":
		want = advanced
	}
	if remaining != want {
		t.Fatal("unexpected remote source branch", remaining)
	}
	if git(bare, "ls-tree", "--name-only", tip) != "base\nfirst\ninitial\nsecond" {
		t.Fatal("lost changes")
	}
	parents := git(bare, "log", "-1", "--format=%P", tip)
	switch method {
	case "merge":
		if parents != base+" "+head {
			t.Fatal("wrong merge parents", parents)
		}
	case "squash":
		if parents != base || git(bare, "rev-list", "--count", base+"..main") != "1" {
			t.Fatal("wrong squash")
		}
	case "rebase":
		if parents == first || tip == head || git(bare, "log", "-1", "--format=%P", parents) != base || git(bare, "log", "--format=%s", base+"..main") != "second\nfirst" {
			t.Fatal("commits not replayed")
		}
	}
}
