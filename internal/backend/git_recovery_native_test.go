//go:build roadmap_native && !plugin_native && !windows

package backend

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

// Translate a tool-free local model's replacement text into a Pi write call.
// Only the fixed plain-text file in this test's repository may be changed;
// neither paths nor commands come from the model. Pi itself performs the edit.
func gitEditingModel(t *testing.T, dir string) []Model {
	t.Helper()
	raw := os.Getenv("WORK_TEST_PI_MODEL_PORT")
	if raw == "" {
		t.Skip("requires local Qwen")
	}
	port, err := strconv.ParseUint(raw, 10, 16)
	if err != nil || port == 0 {
		t.Fatal("invalid local model port")
	}
	pi, err := exec.LookPath("pi")
	if err != nil {
		t.Fatal(err)
	}
	nativeOfflineCLI(t, "pi", fmt.Sprintf(`
import os,sys
cmd=%q
args=sys.argv[1:]
assert os.path.samefile(os.getcwd(),%q)
i=args.index('--tools')+1
assert 'write' in args[i].split(',')
args[i]='write'
args.remove('--no-tools')
os.execv(cmd,[cmd]+args)
`, pi, dir))
	content, err := os.ReadFile(filepath.Join(dir, "profile.txt"))
	if err != nil {
		t.Fatal(err)
	}
	var stage atomic.Int32
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []struct {
				Role    string
				Content any
			}
		}
		if r.Method != "POST" || r.URL.Path != "/v1/chat/completions" || json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req) != nil || len(req.Messages) == 0 {
			http.Error(w, "bad request", 400)
			return
		}
		last := req.Messages[len(req.Messages)-1]
		n := stage.Add(1)
		if n > 2 || n == 1 && last.Role != "user" || n == 2 && last.Role != "tool" {
			http.Error(w, "unexpected tool sequence", 400)
			return
		}
		prompt := fmt.Sprint(last.Content) + "\n当前文件 profile.txt 内容如下：\n" + string(content) + "\n工具只接受单词，请只输出修改后文件中的英文字母，每行一个单词，不要加引号、解释或代码围栏。"
		if n == 2 {
			prompt = "用简短中文汇报这次文件写入的真实结果，不要使用工具：" + fmt.Sprint(last.Content)
		}
		payload, _ := json.Marshal(Frame{"model": "qwen", "messages": []Frame{{"role": "user", "content": prompt}}, "stream": false})
		request, _ := http.NewRequestWithContext(r.Context(), "POST", fmt.Sprintf("http://127.0.0.1:%d/v1/chat/completions", port), bytes.NewReader(payload))
		client := &http.Client{Timeout: 40 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		res, e := client.Do(request)
		if e != nil {
			http.Error(w, e.Error(), 502)
			return
		}
		defer res.Body.Close()
		var result struct {
			Choices []struct{ Message struct{ Content string } }
		}
		if res.StatusCode != 200 || json.NewDecoder(res.Body).Decode(&result) != nil || len(result.Choices) != 1 {
			http.Error(w, "model failed", 502)
			return
		}
		reply := strings.TrimSpace(result.Choices[0].Message.Content)
		t.Logf("model step %d: %q", n, reply)
		w.Header().Set("Content-Type", "text/event-stream")
		emit := func(delta Frame, finish any) {
			b, _ := json.Marshal(Frame{"id": "git-recovery", "model": "qwen", "object": "chat.completion.chunk", "choices": []Frame{{"index": 0, "delta": delta, "finish_reason": finish}}})
			fmt.Fprintf(w, "data: %s\n\n", b)
		}
		if n == 1 && regexp.MustCompile(`^[a-zA-Z]{1,20}(\n[a-zA-Z]{1,20})?$`).MatchString(reply) {
			if strings.HasPrefix(string(content), "[user]") {
				if strings.Contains(reply, "\n") {
					http.Error(w, "invalid author", 400)
					return
				}
				reply = "[user]\nname = " + reply
			}
			args, _ := json.Marshal(Frame{"path": "profile.txt", "content": reply + "\n"})
			emit(Frame{"role": "assistant", "tool_calls": []Frame{{"index": 0, "id": "write_text", "type": "function", "function": Frame{"name": "write", "arguments": string(args)}}}}, nil)
			emit(Frame{}, "tool_calls")
		} else {
			emit(Frame{"role": "assistant", "content": reply}, nil)
			emit(Frame{}, "stop")
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	t.Cleanup(endpoint.Close)
	t.Setenv("WORK_TEST_PI_MODEL_PORT", strings.TrimPrefix(endpoint.URL, "http://127.0.0.1:"))
	return localInference(t)
}

func TestGitNativeFailedCommit(t *testing.T)  { testGitRecovery(t, "commit") }
func TestGitNativeMergeConflict(t *testing.T) { testGitRecovery(t, "merge") }
func TestGitNativeSendNotes(t *testing.T)     { testGitRecovery(t, "notes") }

func TestGitNativeAllNotes(t *testing.T) { testGitRecovery(t, "all") }

func testGitRecovery(t *testing.T, kind string) {
	t.Helper()
	if os.Getenv("WORK_AUDIT_DIST") == "" || os.Getenv("WORK_TEST_PI_MODEL_PORT") == "" {
		t.Skip("requires production renderer and local Qwen")
	}
	w, _ := roadmapWindow(t)
	dir := inferenceRepo(t, w)
	p := nativeRoadmap.Projects
	p.Mu.Lock()
	old := p.Current
	p.Current = dir
	p.Mu.Unlock()
	t.Cleanup(func() { p.Mu.Lock(); p.Current = old; p.Mu.Unlock() })
	git := func(args ...string) string {
		t.Helper()
		v, err := Git(t.Context(), dir, args...)
		if err != nil {
			t.Fatal(args, err)
		}
		return v
	}
	write := func(name, v string, mode os.FileMode) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(v), mode); err != nil {
			t.Fatal(err)
		}
	}
	const file = "profile.txt"
	write(file, "white\n", 0600)
	git("add", file)
	git("commit", "-m", "add profile")
	var marker, instruction, want string
	switch kind {
	case "commit":
		write(file, "[user]\nname =\n", 0600)
		git("add", file)
		git("config", "include.path", "../profile.txt")
		marker = "empty ident name"
		instruction = "修复提交作者为空的错误。项目指定的作者是 WorkAudit。只输出作者名，工具会将其填入配置文件的 name 字段。"
		want = "[user]\nname = WorkAudit\n"
	case "merge":
		git("switch", "-c", "second")
		write(file, "blue\n", 0600)
		git("add", file)
		git("commit", "-m", "blue")
		git("switch", "main")
		write(file, "red\n", 0600)
		git("add", file)
		git("commit", "-m", "red")
		if _, err := Git(t.Context(), dir, "merge", "--no-edit", "second"); err == nil || git("ls-files", "-u") == "" {
			t.Fatal("missing merge conflict")
		}
		marker = "合并冲突"
		instruction = "解决冲突：删除冲突标记，保留双方颜色，先 HEAD 后 second，每个颜色一行。"
		want = "red\nblue\n"
	case "notes", "all":
		write(file, "red\n", 0600)
		write("other.txt", "untouched\n", 0600)
		marker = "把颜色改成绿色的英文单词，全部小写"

		want = "green\n"
	}
	head := git("rev-parse", "HEAD")
	models := gitEditingModel(t, dir)
	var attempts atomic.Int32
	fixture := func(ctx context.Context, c mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		if c.Method == "AppService.Catalog" {
			return Catalog{Models: models, Unavailable: []string{}}, nil
		}
		if c.Method == "AppService.Chat" {
			r := c.Args[0].(TurnRequest)
			if r.Path != dir || r.Agent != "pi" || r.Model != models[0].Value || !strings.Contains(r.Prompt, marker) || !strings.Contains(r.Prompt, file) || strings.Contains(r.Prompt, "other.txt") != (kind == "all") || !strings.Contains(r.Prompt, instruction) {
				t.Errorf("wrong request %s %s", r.Agent, r.Prompt)
				return nil, fmt.Errorf("unapproved request")
			}
			if attempts.Add(1) == 1 && kind == "notes" {
				return nil, fmt.Errorf("test dispatch unavailable")
			}
		}
		return next(ctx)
	}
	_, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool {
		switch c.Method {
		case "AppService.StreamWorkspaceDirectory", "AppService.ListWorkspaceDirectory", "AppService.ListWorktrees", "AppService.SourceControlComparison", "AppService.ReadWorkspaceDiff", "AppService.GitRemoteStatus", "AppService.CommitChanges", "AppService.CheckGitRecovery", "AppService.StageChange", "AppService.StageSelectedChanges", "AppService.StageAllChanges", "AppService.ReviewGitChanges", "AppService.ApplyGitChanges", "AppService.RecoverGitOperation", "AppService.Chat":
			return true
		}
		return false
	}, fixture)
	setLocalCatalog(t, models)
	const helpers = `const click=async selector=>(await wait(()=>$(selector+':not(:disabled)'))).click();
 const menu=async selector=>(await wait(()=>$(selector+':not(:disabled)'))).dispatchEvent(new PointerEvent('pointerdown',{button:0,pointerType:'mouse',bubbles:true,cancelable:true}));
 const choose=async (text,selector='button:not(:disabled),[role="menuitem"]')=>(await wait(()=>[...document.querySelectorAll(selector)].find(e=>e.textContent.trim()===text&&e.getBoundingClientRect().width))).click();`
	run(helpers + `await click('[data-activity-item-id="changes"]');await wait(()=>$('[data-source-control-path="profile.txt"]'));`)
	var noteKey string
	if kind == "notes" || kind == "all" {
		repo := git("rev-parse", "--absolute-git-dir")
		noteKey = "work:worktree-review-notes:v1:" + worktreeID(repo, repo)
		run(fmt.Sprintf(`const key=%q;
  localStorage.setItem(key,JSON.stringify([{filePath:'profile.txt',body:%q},{filePath:'other.txt',body:'此文件不需要修改'}].map((row,i)=>({...row,id:'test'+i,source:'diff',createdAt:Date.now(),lineNumber:1}))));
  window.dispatchEvent(new StorageEvent('storage',{key}));await wait(()=>$('[data-notes-shelf]'));`, noteKey, marker))
		send := helpers + `await click('[data-source-control-path="profile.txt"] [data-source-control-open]');
   await menu('[aria-label="将 1 条备注发送给智能体"]');
   const item=await wait(()=>[...document.querySelectorAll('[role="menuitem"]')].find(e=>e.textContent.startsWith('这个文件')));
   item.focus();item.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
   await choose('Pi','[role="menuitem"]:not([aria-disabled="true"])');`
		if kind == "all" {
			send = strings.ReplaceAll(send, "这个文件", "所有未发送的笔记")
			send = strings.ReplaceAll(send, "'Pi'", "'Pi 对话'")
		} else {
			run(send + fmt.Sprintf(`await wait(()=>document.body.innerText.includes('test dispatch unavailable'));if(JSON.parse(localStorage.getItem(%q)).length!==2)throw Error('notes lost');`, noteKey))
		}
		run(send)
	} else {
		if kind == "commit" {
			run(helpers + `const field=await wait(()=>$('textarea[aria-label="提交信息"]:not(:disabled)'));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,'update profile');field.dispatchEvent(new Event('input',{bubbles:true}));
    await click('[data-source-control-primary]');await wait(()=>$('#commit-area-error')?.innerText.includes('提交被阻止'));
    await menu('[aria-label="选择智能体来修复提交失败"]');await choose('自定义启动...');await wait(()=>$('[data-recovery-editor]'));`)
		} else {
			run(helpers + `await click('[aria-label="用 AI 解决冲突"]');await wait(()=>$('[data-recovery-editor]'));`)
		}
		run(fmt.Sprintf(`const template=await wait(()=>$('#source-control-agent-command-input'));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(template,template.value+'\n'+%q);template.dispatchEvent(new Event('input',{bubbles:true}));`, instruction))
		write(".git/index.lock", "", 0600)
		run(helpers + `await choose('保存并启动智能体');await wait(()=>$('[data-recovery-editor] [role="alert"]')?.innerText.includes('Git 正在工作'));`)
		if attempts.Load() != 0 {
			t.Fatal("locked index admitted")
		}
		if err := os.Remove(filepath.Join(dir, ".git", "index.lock")); err != nil {
			t.Fatal(err)
		}
		run(helpers + `await choose('保存并启动智能体');`)
	}
	run(`await wait(()=>$('[data-turn-notice="failure"]')||!$('[data-native-chat-turn-status="active"]')&&$('[data-native-chat-message-author="agent"][data-native-chat-message-id]')?.innerText.trim(),40000);
 if($('[data-turn-notice="failure"]'))throw Error($('[data-turn-notice="failure"]').innerText);`)
	got, err := os.ReadFile(filepath.Join(dir, file))
	if err != nil || string(got) != want || git("rev-parse", "HEAD") != head {
		t.Fatal("unexpected model edit or commit", string(got), err)
	}
	if kind == "notes" {
		run(fmt.Sprintf(`await wait(()=>{const rows=JSON.parse(localStorage.getItem(%q));return rows.length===1&&rows[0].filePath==='other.txt'});`, noteKey))
		if attempts.Load() != 2 {
			t.Fatal("incorrect dispatch count")
		}
		return
	}
	if kind == "all" {
		run(fmt.Sprintf(`await wait(()=>JSON.parse(localStorage.getItem(%q)).length===0&&!$('[data-notes-shelf]'));`, noteKey))
		if attempts.Load() != 1 {
			t.Fatal("wrong batch count")
		}
		return
	}
	if attempts.Load() != 1 {
		t.Fatal("incorrect dispatch count")
	}
	run(helpers + `await menu('[aria-label="更多源代码管理操作"]');await choose('刷新分支比较');`)
	if kind == "commit" {
		run(helpers + `await click('[data-source-control-path="profile.txt"] [aria-label="暂存"]');await wait(()=>!$('#commit-area-error')&&!$('[aria-label="暂存"]'));await click('[data-source-control-primary]');await wait(()=>document.body.innerText.includes('已提交更改'));`)
		if git("log", "-1", "--format=%s:%an") != "update profile:WorkAudit" {
			t.Fatal("retry failed")
		}
	} else {
		run(helpers + `await click('[aria-label="标记为已解决"]');await choose('标记为已解决','[role="dialog"] button:not(:disabled)');await choose('继续','[data-testid="source-control-operation-row"] button:not(:disabled)');await wait(()=>!$('[data-testid="source-control-operation-row"]'));`)
		if git("rev-parse", "HEAD^2") != git("rev-parse", "second") {
			t.Fatal("wrong merge parent")
		}
	}
	if git("rev-parse", "HEAD^1") != head || git("show", "HEAD:profile.txt") != strings.TrimSpace(want) || git("status", "--porcelain") != "" {
		t.Fatal("wrong final commit or working tree")
	}
}
