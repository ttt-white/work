//go:build roadmap_native && !plugin_native && !windows

package backend

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

const reviewTestCommand = "python3 -I -B verify_add.py"

// Create delivery history before opening the production acceptance panel.
// Only this temporary project is available in the native process.
func localReviewDelivery(t *testing.T) {
	t.Helper()
	s := nativeRoadmap
	ctx := t.Context()
	dir := s.Projects.Current
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	if _, err := Git(ctx, dir, "init", "--template=", "-b", "main"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ListOrchestrations(); err != nil {
		t.Fatal(err)
	}
	task := WorkerTask{Agent: "pi", Model: "worktest/qwen", Surface: "chat", Prompt: "实现两数相加"}
	config := OrchestrationRequest{RequestID: "audit-review", Mode: "handoff", Goal: task.Prompt, ProjectPath: dir, WorkspacePath: dir, Tasks: []WorkerTask{task}}
	target, err := s.orchestrationTarget(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	const id, dispatch = "run_add_review", "dispatch_add"
	const verify = `import ast, pathlib
tree=ast.parse(pathlib.Path("sum.py").read_text())
line=tree.body[0].body[-1]
print("test_add observed:",ast.unparse(line))
if ast.unparse(line)!="return a + b":
    print("test_add: FAIL expected return a + b")
    exit(1)
print("test_add: PASS")
`
	if err = os.WriteFile(filepath.Join(dir, "verify_add.py"), []byte(verify), 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, "sum.py"), []byte("def add(a, b): # 计算两个数相加的结果\n    return a + b\n"), 0600); err != nil {
		t.Fatal(err)
	}
	s.captureAcceptance(ctx, id, dispatch, workerEnvironment{target, "main"})
	if err = os.WriteFile(filepath.Join(dir, "sum.py"), []byte("def add(a, b): # 计算两个数相加的结果\n    return a - b  # FIXME: add(2, 3) 预期 5，实际 -1\n\nassert add(2, 3) == 5\n"), 0600); err != nil {
		t.Fatal(err)
	}
	s.finishAcceptance(id, dispatch)
	now := time.Now().UnixMilli()
	r := &OrchestrationRun{ID: id, CreatedAt: now - 200, Depth: 1, CompletedAt: now, Status: "completed", Config: config, Tasks: []OrchestrationTask{{ID: "t"}}, Workers: []OrchestrationWorker{{ID: "w", TaskID: "t", Status: "completed", DispatchID: dispatch, Branch: "main", Identity: target.identity, WorkspacePath: dir, StartedAt: now - 150, CompletedAt: now}}}
	o := &s.orchestration
	o.mu.Lock()
	o.runs[id] = r
	err = o.save(r)
	o.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
}

func TestInferenceNativeCrossReview(t *testing.T) {
	models := localInference(t)
	pi, err := exec.LookPath("pi")
	if err != nil {
		t.Fatal(err)
	}
	localReviewDelivery(t)
	log := filepath.Join(t.TempDir(), "model.log")
	// The local model has no tools. Constrain its edit to one arithmetic
	// statement in this fixture. Only the AST inspector runs, never sum.py.
	nativeOfflineCLI(t, "pi", fmt.Sprintf(`
import os,sys,json,subprocess,pathlib,re
args=sys.argv[1:]
edit='--tools' in args
if edit:
    assert set(args[args.index('--tools')+1].split(',')) == {'read','grep','find','ls','edit','write'}
    assert os.path.samefile(os.getcwd(),%q)
    path=pathlib.Path('sum.py')
    assert not path.is_symlink()
    src=path.read_text().splitlines(keepends=True)
    i=args.index('--append-system-prompt')+1
    args[i]+='\n你通过单行编辑器修改 sum.py 的第 2 行。以下是当前文件内容：\n'+''.join(src)+'\n仅输出替换后的整行 return 语句，不要解释，不要代码围栏。'
else:
    assert '--no-tools' in args
p=subprocess.Popen([%q]+args,stdout=subprocess.PIPE)
for line in p.stdout:
    row=json.loads(line)
    if row.get('type')=='message_end' and row['message']['role']=='assistant':
        answer=''.join(x['text'] for x in row['message']['content'] if x['type']=='text').strip()
        with open(%q,'a') as f:print(answer,file=f)
        if edit:
            rows=answer.splitlines()
            fence=chr(96)*3
            if len(rows)==3 and rows[0] in (fence,fence+'python') and rows[2]==fence:
                answer=rows[1].strip()
            if not re.fullmatch(r'return [ab] [+*/-] [ab]',answer):
                raise ValueError('expected one arithmetic return statement')
            src[1]='    '+answer+'\n'
            path.write_text(''.join(src))
    sys.stdout.buffer.write(line);sys.stdout.buffer.flush()
sys.exit(p.wait())
`, nativeRoadmap.Projects.Current, pi, log))
	t.Cleanup(func() {
		if t.Failed() {
			data, _ := os.ReadFile(log)
			t.Log(string(data))
		}
	})
	var allowRepair atomic.Bool
	fixture := func(ctx context.Context, c mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		if c.Method == "AppService.Catalog" {
			return Catalog{Models: models, Unavailable: []string{}}, nil
		}
		if c.Method == "AcceptanceService.CrossReview" {
			cmd := c.Args[1].([]string)
			p := c.Args[2].(ReviewPlan)
			if len(cmd) != 1 || cmd[0] != reviewTestCommand || p.Edit != allowRepair.Load() || (!p.Edit && p.Repairs != 0) || (p.Edit && p.Repairs != 2) {
				return nil, fmt.Errorf("unexpected authorization")
			}
			for _, r := range []ReviewRole{p.Reviewer, p.Tester, p.Coordinator, p.Implementer} {
				if r.Agent != "pi" || r.Model != models[0].Value {
					return nil, fmt.Errorf("unexpected model")
				}
			}
		}
		return next(ctx)
	}
	_, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool {
		switch c.Method {
		case "AppService.ListOrchestrations", "AppService.OrchestrationUpdates", "AppService.ReadOrchestration", "AppService.ReadOrchestrationSetup", "AcceptanceService.Read", "AcceptanceService.Delivery", "AcceptanceService.CrossReview":
			return true
		}
		return false
	}, fixture)
	setLocalCatalog(t, models)
	run(`(await wait(()=>$('[data-orchestration-trigger]'))).click();
    (await wait(()=>$('[data-orchestration-row="run_add_review"]'))).click();
    const tab=await wait(()=>[...document.querySelectorAll('[role="tab"]')].find(el=>el.innerText.trim()==='验收'));
    tab.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));
    const field=await wait(()=>$('#acceptance-commands'));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,` + fmt.Sprintf("%q", reviewTestCommand) + `);
    field.dispatchEvent(new Event('input',{bubbles:true}));
    [...document.querySelectorAll('[data-acceptance] summary')].find(el=>el.innerText.trim()==='交叉审查').click();
    const button=label=>[...document.querySelectorAll('button:not(:disabled)')].find(el=>el.innerText.trim()===label);
    (await wait(()=>button('确认审查计划'))).click();
    await wait(()=>$('[role="alertdialog"]')?.innerText.includes('仅审查，不授权自动修复'));
    (await wait(()=>button('确认执行'))).click();
    await wait(()=>document.body.innerText.includes('停止验证')||document.body.innerText.includes('第 1 轮'));`)
	a := NewAcceptanceService(nativeRoadmap)
	read := func(n int) AcceptanceRecord {
		t.Helper()
		deadline := time.Now().Add(65 * time.Second)
		for {
			record, err := a.Read(t.Context(), "run_add_review", "dispatch_add")
			if err != nil {
				t.Fatal(err)
			}
			if len(record.Attempts) == n && record.Status != "running" {
				return record
			}
			if time.Now().After(deadline) {
				t.Fatal(record.Status, record.Warning)
			}
			time.Sleep(500 * time.Millisecond)
		}
	}
	record := read(1)
	attempt := record.Attempts[0]
	report := attempt.Review
	if report == nil || len(report.Rounds) != 1 || report.Used <= 0 {
		t.Fatal(record.Status, report)
	}
	r := report.Rounds[0]
	t.Logf("used=%d problem=%s findings=%+v tests=%s summary=%s", report.Used, report.Problem, r.Findings, r.Tests, r.Summary)
	if len(r.Findings) != 1 || r.Findings[0].File != "sum.py" || r.Findings[0].Line != 2 || r.Findings[0].Detail == "" {
		t.Fatal("incorrect file/line")
	}
	if record.Status != "failed" || !strings.Contains(report.Problem, "转人工") || len(attempt.Checks) != 1 || attempt.Checks[0].ExitCode != 1 || !strings.Contains(attempt.Checks[0].Stdout, "test_add: FAIL") || !strings.Contains(r.Tests, "test_add") || !strings.Contains(r.Summary, "+") {
		t.Fatal("failure or suggested correction missing", attempt.Checks)
	}
	run(`await wait(()=>{const t=$('[data-acceptance]')?.innerText||'';return ['sum.py L2','test_add: FAIL','退出码 1','转人工'].every(token=>t.includes(token))},12000)`)
	allowRepair.Store(true)
	run(`const button=label=>[...document.querySelectorAll('button:not(:disabled)')].find(el=>el.innerText.trim()===label);
    (await wait(()=>$('[data-acceptance] details [role="checkbox"]'))).click();
    (await wait(()=>button('确认审查计划'))).click();
    await wait(()=>$('[role="alertdialog"]')?.innerText.includes('允许修改文件并重复执行上述命令，最多修复 2 轮'));
    (await wait(()=>button('确认执行'))).click();
    await wait(()=>button('停止验证'));`)
	fixed := read(2)
	next := fixed.Attempts[1]
	if fixed.Status != "passed" || next.Review == nil || len(next.Review.Rounds) != 2 || next.Review.Problem != "" || next.Review.Used <= 0 {
		t.Fatalf("repair status %s: %+v", fixed.Status, next.Review)
	}
	before, after := next.Review.Rounds[0], next.Review.Rounds[1]
	if before.Version != record.Version || after.Version == before.Version || after.Version != fixed.Version || next.Version != after.Version || len(before.Findings) != 1 || before.Findings[0].Line != 2 || len(after.Findings) != 0 || !strings.Contains(before.Repair, "a + b") || len(next.Checks) != 2 || next.Checks[0].ExitCode != 1 || next.Checks[1].ExitCode != 0 || next.Checks[1].Command != reviewTestCommand || !strings.Contains(next.Checks[1].Stdout, "test_add: PASS") {
		t.Fatalf("repair or recheck evidence missing: %+v %+v", next.Review, next.Checks)
	}
	t.Logf("repair %s -> %s, checks 1 -> 0; %s", before.Version, after.Version, after.Tests)
	run(`await wait(()=>{const t=$('[data-acceptance]')?.innerText||'';return ['已通过检查，待人工验收','第 2 轮','test_add: PASS','退出码 0'].every(token=>t.includes(token))},12000)`)
}
