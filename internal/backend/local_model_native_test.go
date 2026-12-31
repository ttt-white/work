//go:build roadmap_native && !plugin_native && !windows

package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"ttjl/work/internal/plugins"
)

// Opt in with an OpenAI-compatible model named qwen on a local loopback
// port. Use only the generated workspace and a private, tool-free Pi profile.
func localInference(t *testing.T) []Model {
	t.Helper()
	raw := os.Getenv("WORK_TEST_PI_MODEL_PORT")
	if raw == "" {
		t.Skip("set WORK_TEST_PI_MODEL_PORT to an isolated local inference server")
	}
	port, err := strconv.ParseUint(raw, 10, 16)
	if err != nil || port == 0 {
		t.Fatal("invalid local port")
	}
	pi, err := exec.LookPath("pi")
	if err != nil {
		t.Fatal(err)
	}
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	cfg := Frame{"providers": Frame{"worktest": Frame{"baseUrl": fmt.Sprintf("http://127.0.0.1:%d/v1", port), "api": "openai-completions", "apiKey": "loopback", "models": []Frame{{"id": "qwen", "name": "Qwen local", "input": []string{"text"}, "contextWindow": 8192, "maxTokens": 650}}}}}
	for f, x := range map[string]any{"models.json": cfg, "settings.json": Frame{"defaultProvider": "worktest", "defaultModel": "qwen", "defaultThinkingLevel": "off"}} {
		b, err := json.Marshal(x)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(dir, f), b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	nativeOfflineCLI(t, "pi", fmt.Sprintf(`
import os,sys
cmd=%q
args=sys.argv[1:]
for flag in ['--no-tools','--no-extensions','--no-skills','--no-prompt-templates','--no-context-files']:
    if flag not in args:args.append(flag)
env=dict(PATH=%q,LANG='en_US.UTF-8',PI_OFFLINE='1',PI_CODING_AGENT_DIR=%q)
os.execve(cmd,[cmd]+args,env)
`, pi, filepath.Dir(node)+":/usr/bin:/bin", dir))
	models := []Model{{Agent: "pi", Value: "worktest/qwen", Label: "Qwen local", Default: true, Efforts: []string{}}}
	setLocalCatalog(t, models)
	return models
}

func setLocalCatalog(t *testing.T, models []Model) {
	c := nativeRoadmap.Models
	c.mu.Lock()
	old := c.Models
	c.Models = models
	c.mu.Unlock()
	t.Cleanup(func() { c.mu.Lock(); c.Models = old; c.mu.Unlock() })
}

func TestInferenceNativeChat(t *testing.T) {
	models := localInference(t)
	fixture := func(ctx context.Context, c mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		if c.Method == "AppService.Catalog" {
			return Catalog{Models: models, Unavailable: []string{}}, nil
		}
		if c.Method == "AppService.Chat" {
			r := c.Args[0].(TurnRequest)
			if r.Agent != "pi" || r.Model != models[0].Value {
				return nil, fmt.Errorf("unexpected model %s", r.Agent)
			}
		}
		return next(ctx)
	}
	_, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool { return c.Method == "AppService.Chat" }, fixture)
	setLocalCatalog(t, models)
	run(`const edit=await wait(()=>$('[data-native-chat-prompt-editor]'));
 edit.focus();document.execCommand('insertText',false,'写出 Python 表达式 "spring".upper() 的执行结果，然后用中文说明这个方法的用途，举一个例子。');
 const send=await wait(()=>$('button[aria-label="发送"]:not(:disabled)'));send.click();
 const value=()=>$('[data-native-chat-message-author="agent"]')?.innerText||'';
 const samples=new Set(); const observer=new MutationObserver(()=>{if(value().trim())samples.add(value())});
 observer.observe(document.body,{subtree:true,childList:true,characterData:true});
 await wait(()=>!!$('button[aria-label="回溯到此处"]')&&!$('[data-native-chat-turn-status="active"]')&&value().includes('SPRING')&&samples.size>1,15000);observer.disconnect();`)
}

func TestInferenceNativePlan(t *testing.T) {
	localInference(t)
	eval := roadmapWebView(t)
	result := eval(`const w=await call('AppService.Workspace','');
 const request={projectPath:w.path,workspacePath:w.path,coordinator:{agent:'pi',model:'worktest/qwen'},goal:'只安排两项任务，先编写温度转换函数，再验证摄氏度转换。用 graph，第二项依赖第一项。不要指定助手。'};
 try{await call('AppService.PlanOrchestration',{...request,goal:''});return 'empty goal accepted'}catch{}
 const p=await call('AppService.PlanOrchestration',request);
 return JSON.stringify(p)`)
	var p OrchestrationPlan
	if json.Unmarshal([]byte(fmt.Sprint(result)), &p) != nil || len(p.Prompts) != 2 || len(p.Dependencies) != 2 || len(p.Dependencies[1]) != 1 || p.Dependencies[1][0] != 0 || !strings.Contains(strings.Join(p.Prompts, ""), "转换") {
		t.Fatal(result)
	}
	for _, a := range p.Assignments {
		if a.Agent != "" && a.Agent != "pi" {
			t.Fatalf("unrequested provider %q", a.Agent)
		}
	}
	t.Log(result)
}

func TestInferenceNativeDiscussion(t *testing.T) {
	localInference(t)
	eval := roadmapWebView(t)
	result := eval(`const w=await call('AppService.Workspace','');
 const message='为温度转换工具编排具体方案。先写摄氏度转华氏度函数，再编写测试。目标已明确，直接生成两项任务的依赖图。';
 const config={sourceTab:'native-discussion',projectPath:w.path,workspacePath:w.path,coordinator:{agent:'pi',model:'worktest/qwen'}};
 const output=mygo.channel();const result=await call('AppService.DiscussOrchestration',{branch:w.branch,config,message},output);
 const p=result.proposal;
 if(!p?.previewId||p.projectPath!==w.path||!p.plan?.prompts?.length)throw Error('missing proposal '+JSON.stringify(p));
 const stale={...config,previewId:p.previewId+'-expired'};
 try{await call('AppService.DiscussOrchestration',{config:stale,branch:w.branch,message},mygo.channel());return false}catch{}
 return JSON.stringify(p.plan)`)
	if !strings.Contains(fmt.Sprint(result), "温度") && !strings.Contains(fmt.Sprint(result), "摄氏") {
		t.Fatal(result)
	}
	t.Log(result)
}

func TestInferenceNativeSummary(t *testing.T) {
	localInference(t)
	eval := roadmapWebView(t)
	result := eval(`const w=await call('AppService.Workspace',''), agent={agent:'pi',model:'worktest/qwen'};
 const req={requestId:crypto.randomUUID(),projectPath:w.path,workspacePath:w.path,goal:'总结温度单位名称。',mode:'graph',coordinator:agent,summarize:true,tasks:[{...agent,prompt:'列举常用的温度单位名称：摄氏度和华氏度。只输出两种名称。',surface:'chat',dependsOn:[]}]};
 const {id}=await call('AppService.StartOrchestration',req);
 for(let i=0;i<240;i++){
   const run=await call('AppService.ReadOrchestration',id);
   if(run.completedAt) return run.status==='completed'&&run.summary?run.summary:JSON.stringify([run.status,run.warning,run.error]);
   await new Promise(r=>setTimeout(r,120));
 }
 return 'no summary'`)
	if !strings.Contains(fmt.Sprint(result), "摄氏") || !strings.Contains(fmt.Sprint(result), "华氏") {
		t.Fatal(result)
	}
	t.Log(result)
}

func inferenceRepo(t *testing.T, w *mygo.Window) string {
	t.Helper()
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	dir := t.TempDir()
	for _, args := range [][]string{{"init", "-b", "main"}, {"config", "user.name", "Test"}, {"config", "user.email", "work@example.invalid"}, {"commit", "--allow-empty", "-m", "initial"}} {
		if _, err := Git(t.Context(), dir, args...); err != nil {
			t.Fatal(err)
		}
	}
	p := nativeRoadmap.Projects
	p.Mu.Lock()
	previous := p.Paths
	if p.WindowPaths == nil {
		p.WindowPaths = map[int]string{}
	}
	p.WindowPaths[w.ID()] = dir
	p.Paths = append([]string{dir}, p.Paths...)
	p.Mu.Unlock()
	t.Cleanup(func() { p.Mu.Lock(); defer p.Mu.Unlock(); p.Paths = previous; delete(p.WindowPaths, w.ID()) })
	return dir
}

func TestInferenceNativeCommit(t *testing.T) {
	localInference(t)
	w, eval := roadmapWindow(t)
	dir := inferenceRepo(t, w)
	const setup = `const w=await call('AppService.Workspace','');
 const generate=()=>call('AppService.GenerateCommitMessage',w.path,w.branch,{agent:'pi',prompt:'根据暂存的改动生成简短中文提交信息，只输出一行。\n{stagedPatch}'});`
	if eval(setup+`try{await generate();return false}catch{return true}`) != true {
		t.Fatal("empty index accepted")
	}
	if err := os.WriteFile(filepath.Join(dir, "temperature.py"), []byte("# 摄氏度转换为华氏度\ndef celsius_to_fahrenheit(celsius):\n    return celsius * 9 / 5 + 32\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := Git(t.Context(), dir, "add", "temperature.py"); err != nil {
		t.Fatal(err)
	}
	head, err := StagedMessageVersion(t.Context(), dir)
	if err != nil {
		t.Fatal(err)
	}
	result := fmt.Sprint(eval(setup + `return await generate()`))
	if !strings.Contains(result, "温度") && !strings.Contains(result, "摄氏") && !strings.Contains(result, "华氏") {
		t.Fatal(result)
	}
	if current, err := StagedMessageVersion(t.Context(), dir); err != nil || current != head {
		t.Fatal("generation changed the repository")
	}
	t.Log(result)
}

func TestInferenceNativeJournal(t *testing.T) {
	localInference(t)
	s := nativeRoadmap.plugins
	s.mu.Lock()
	err := s.openLocked()
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	const manifest = `{"manifestVersion":0,"pluginApi":0,"id":"native-worklog","name":"工作记录测试","version":"1.0.0","engines":{"work":">=0.1.0"},"execution":"sandboxed-ui","capabilities":["worklog:manage","storage:own"],"contributes":{"panels":[{"id":"calendar","title":"工作日历","entry":"panel.html","frame":"iframe","icon":"calendar"}]},"leftSidebar":[{"panel":"calendar","title":"工作日历"}]}`
	for name, body := range map[string]string{"work-plugin.json": manifest, "panel.html": "<main>calendar</main>"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir}).Manifest
	t.Cleanup(func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if err := s.manageLocked(m.Key, m.Hash, "uninstall"); err != nil {
			t.Error(err)
		}
	})
	now := time.Now().UnixMilli()
	date := workDate(now)
	s.journal.record(now, workEntry{ID: "journal-probe", At: now, Kind: "workbench", Title: "导出报表", Status: "completed", Result: "为库存报表新增 CSV 导出按钮，已通过导出验证。"}, workRoute{})
	w, eval := roadmapWindow(t)
	ref, err := json.Marshal(pluginTestRef(s, w.ID(), m.Key))
	if err != nil {
		t.Fatal(err)
	}
	result := eval(`const ref=` + string(ref) + `,instance='native-journal-probe';
 const api=(method,...args)=>call('PluginService.'+method,...args);
 await api('Methods',ref,'panels','calendar',instance);
 const params={date:'` + date + `',agent:'pi',model:'worktest/qwen'};
 const req=JSON.parse(await api('FrameCall',ref,'panels',instance,'worklog.generate',JSON.stringify(params)));
 if(req.operation.worklog.count!==1)throw Error('wrong worklog facts');
 const day=JSON.parse(await api('GenerateWorklog',req.id));
 try{await api('GenerateWorklog',req.id);return 'replay accepted'}catch{}
 return day.summary`)
	day, err := s.journal.day(m.Key, m.Hash, date)
	if err != nil || day.Summary != result || !strings.Contains(day.Summary, "导出") || !strings.Contains(day.Summary, "CSV") {
		t.Fatal(result, err)
	}
	t.Log(result)
}
