//go:build roadmap_native && !plugin_native && !windows

package backend

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/egoist/mygo"
)

// The local model has no tools. Supply only the fixed read-only Git output
// for the scope being tested. Never interpret user or model text as a command.
func TestGitHistoryNativeAnalysis(t *testing.T) {
	models := localInference(t)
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
	const file = "units.py"
	commit := func(subject, body string) string {
		if err := os.WriteFile(filepath.Join(dir, file), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		git("add", file)
		git("commit", "-m", subject)
		return git("rev-parse", "HEAD")
	}
	const first = "def to_seconds(minutes):\n    return minutes * 60\n"
	base := commit("根据分钟计算秒数", first)
	end := commit("加入反向转换", first+"\n# 秒数转换为分钟\ndef to_minutes(seconds):\n    return seconds / 60\n")
	pi := agentCommand(t.Context(), "pi", "").Path
	for _, tc := range []struct{ name, action, marker string }{
		{"explain", "解释更改", "解释提交"}, {"review", "审阅提交", "审阅这次提交"},
		{"summary", "总结两个版本", "总结两个版本"}, {"release", "生成发布说明", "起草发布说明"},
		{"branch", "分析分支差异", "分析分支间"}, {"file", "分析文件历史", "分析指定路径"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var facts, action string
			switch tc.name {
			case "explain", "review":
				facts = git("show", "--unified=0", "--no-ext-diff", "--no-textconv", end, "--")
				action = `(await wait(()=>row(head))).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:360,clientY:140}));await choose(label);`
			case "file":
				facts = git("log", "--no-ext-diff", "--no-textconv", "--follow", "-p", end, "--", file)
				action = `await click('文件操作 units.py');await choose('查看文件历史');
      await wait(()=>$('[data-git-view="file-history"]')?.innerText.includes('根据分钟计算秒数'));await click(label);`
			default:
				facts = git("diff", "--unified=0", "--no-ext-diff", "--no-textconv", base, end, "--") + "\n" + git("log", "--oneline", base+".."+end, "--")
				action = `(await wait(()=>row(base))).click();await wait(()=>row(base).getAttribute('aria-selected')==='true');
      await click('比较版本');await wait(()=>$('[data-graph-comparison]')?.innerText.includes('实际起点'));await click('分析版本');await choose(label);`
			}
			if !strings.Contains(facts, "to_minutes") {
				t.Fatal("no diff")
			}
			nativeOfflineCLI(t, "pi", fmt.Sprintf(`
import os,sys
cmd=%q
args=sys.argv[1:]
assert set(args[args.index('--tools')+1].split(','))=={'read','grep','find','ls'}
i=args.index('--append-system-prompt')+1
args[i]+='\n当前任务所需 Git 数据已由只读工具读取。直接依据如下数据分析，无需执行命令：\n'+%q
os.execv(cmd,[cmd]+args)
`, pi, facts))
			var sent atomic.Int32
			fixture := func(ctx context.Context, c mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
				if c.Method == "AppService.Catalog" {
					return Catalog{Models: models, Unavailable: []string{}}, nil
				}
				if c.Method == "AppService.Chat" {
					r := c.Args[0].(TurnRequest)
					if !r.Plan || r.PermissionMode != "" || r.AllowEdits {
						t.Errorf("graph analysis inherited editing permissions: plan=%t mode=%s", r.Plan, r.PermissionMode)
						return nil, fmt.Errorf("only read-only analysis is permitted")
					}
					if r.Agent != "pi" || r.Path != dir || r.Model != models[0].Value || !strings.Contains(r.Prompt, "仅进行只读分析") || !strings.Contains(r.Prompt, tc.marker) || !strings.Contains(r.Prompt, end) {
						return nil, fmt.Errorf("unexpected graph request %s %s", r.Agent, r.Prompt)
					}
					if tc.name == "file" && !strings.Contains(r.Prompt, file) || (tc.name == "summary" || tc.name == "branch" || tc.name == "release") && !strings.Contains(r.Prompt, base+" → "+end) {
						return nil, fmt.Errorf("wrong graph scope")
					}
					sent.Add(1)
				}
				return next(ctx)
			}
			_, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool {
				switch c.Method {
				case "AppService.SourceControlComparison", "AppService.GitHistory", "AppService.GitHistoryRefs", "AppService.GitGraphSync", "AppService.CommitFiles", "AppService.ReadCommitFileDiff", "AppService.CompareGitCommits", "AppService.ReadComparedFileDiff", "AppService.GitFileHistory", "AppService.GitCommitReferences", "AppService.Chat", "AppService.StreamWorkspaceDirectory", "AppService.ListWorkspaceDirectory":
					return true
				}
				return false
			}, fixture)
			setLocalCatalog(t, models)
			const init = `const head=%q,base=%q,label=%q;
   const row=id=>$('[data-graph-hash="'+id+'"]');
   const click=async name=>{const b=await wait(()=>$('[aria-label="'+name+'"]:not(:disabled)'));if(b.getAttribute('aria-haspopup')==='menu')b.dispatchEvent(new PointerEvent('pointerdown',{button:0,pointerType:'mouse',bubbles:true,cancelable:true}));else b.click()};
   const choose=async name=>(await wait(()=>[...document.querySelectorAll('button,[role="menuitem"]')].find(b=>b.textContent.trim()===name&&b.getBoundingClientRect().width))).click();
   const preview=async()=>{%s
     await wait(()=>$('[role="dialog"] pre')?.textContent.includes(head));
   };`
			helpers := fmt.Sprintf(init, end, base, tc.action, action)
			run(helpers + `(await wait(()=>$('[data-activity-item-id="changes"]'))).click();await click('更多源代码管理操作');await choose('图谱');
   await wait(()=>row(head)&&row(base));await preview();`)
			if tc.name == "explain" {
				run(helpers + `await choose('取消');await wait(()=>!$('[role="dialog"]'));`)
				if sent.Load() != 0 {
					t.Fatal("cancel submitted request")
				}
				run(helpers + `await preview();`)
			}
			run(helpers + `await choose('确认发送');
   const answer=()=>$('[data-native-chat-message-author="agent"][data-native-chat-message-id]')?.innerText??'';
   await wait(()=>$('[data-turn-notice="failure"]')||!$('[data-native-chat-turn-status="active"]')&&/to_minutes|分钟/.test(answer()),30000);
   if($('[data-turn-notice="failure"]'))throw Error($('[data-turn-notice="failure"]').innerText);`)
			if sent.Load() != 1 || git("rev-parse", "HEAD") != end || git("status", "--porcelain") != "" {
				t.Fatal("request count or repository changed", sent.Load())
			}
		})
	}
}
