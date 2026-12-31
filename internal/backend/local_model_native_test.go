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

	"github.com/egoist/mygo"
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
env=dict(PATH=%q,LANG='en_US.UTF-8',PI_OFFLINE='1',PI_CODING_AGENT_DIR=%q,HOME=%q)
os.execve(cmd,[cmd]+args,env)
`, pi, filepath.Dir(node)+":/usr/bin:/bin", dir, dir))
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
 edit.focus();document.execCommand('insertText',false,'计算 13 + 24 的和，然后用中文简要说明计算步骤，答案使用阿拉伯数字。');
 const send=await wait(()=>$('button[aria-label="发送"]:not(:disabled)'));send.click();
 const value=()=>document.querySelector('main')?.innerText||document.body.innerText;
 let samples=new Set(); const observer=new MutationObserver(()=>{if(value().includes('37'))samples.add(value())});
 observer.observe(document.body,{subtree:true,childList:true,characterData:true});
 await wait(()=>!!$('button[aria-label="回溯到此处"]')&&value().includes('37')&&samples.size>1,30000);observer.disconnect();`)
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
	t.Log(result)
}
