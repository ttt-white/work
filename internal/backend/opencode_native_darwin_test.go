//go:build roadmap_native && !plugin_native && darwin

package backend

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

// The real OpenCode process gets only a disposable XDG profile, the temporary
// workspace and a loopback inference port. No login, external providers or tools.
func TestOpenCodeNativeResume(t *testing.T) {
	exe := os.Getenv("WORK_TEST_OPENCODE_BIN")
	port := os.Getenv("WORK_TEST_PI_MODEL_PORT")
	if exe == "" || port == "" || os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires OpenCode binary, local model and desktop renderer")
	}
	if n, err := strconv.ParseUint(port, 10, 16); err != nil || n == 0 || !filepath.IsAbs(exe) {
		t.Fatal("unexpected fixture configuration")
	}
	root, err := CanonicalPath(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dir, err := CanonicalPath(nativeRoadmap.Projects.Current)
	if err != nil {
		t.Fatal(err)
	}
	userDir, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(userDir) || userDir == "/" || strings.HasPrefix(root, userDir+"/") || strings.HasPrefix(dir, userDir+"/") {
		t.Fatal("requires separate private directories")
	}
	cfg := Frame{"model": "worktest/qwen", "small_model": "worktest/qwen", "share": "disabled", "autoupdate": false, "enabled_providers": []string{"worktest"}, "permission": "deny", "provider": Frame{"worktest": Frame{"npm": "@ai-sdk/openai-compatible", "name": "Work", "options": Frame{"baseURL": "http://127.0.0.1:" + port + "/v1", "apiKey": "loopback"}, "models": Frame{"qwen": Frame{"name": "Qwen local", "limit": Frame{"context": 8192, "output": 650}}}}}}
	config, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	folder := filepath.Join(root, "cfg", "opencode")
	if err = os.MkdirAll(folder, 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(folder, "opencode.json"), config, 0600); err != nil {
		t.Fatal(err)
	}
	profile := fmt.Sprintf(`(version 1)(allow default)(deny network*)(allow network-bind network-inbound (local ip "localhost:*"))(allow network-outbound (remote ip "localhost:*"))(deny file-read-data (subpath %q))(allow file-read* (literal %q))(deny file-write*)(allow file-write* (subpath %q)(subpath %q)(literal "/dev/null")(subpath "/dev/fd"))`, userDir, exe, root, dir)
	nativeOfflineCLI(t, "opencode", fmt.Sprintf(`
import os,sys
root=%q
args=sys.argv[1:]
assert args==['acp'] or (len(args)==2 and args[0]=='--session' and args[1].startswith('ses_'))
env=dict(PATH='/usr/bin:/bin:/usr/sbin',TMPDIR=root,LANG='en_US.UTF-8',TERM='xterm-256color',XDG_DATA_HOME=root+'/data',XDG_CONFIG_HOME=root+'/cfg',XDG_STATE_HOME=root+'/state',XDG_CACHE_HOME=root+'/cache')
for option in ['AUTOUPDATE','MODELS_FETCH','DEFAULT_PLUGINS','CLAUDE_CODE','PROJECT_CONFIG','AUTO_SHARE','LSP_DOWNLOAD','EXTERNAL_PLUGINS']:
    env['OPENCODE_DISABLE_'+option]='true'
if args==['acp']:env.update(OPENCODE_CLIENT='acp',OPENCODE_ENABLE_QUESTION_TOOL='false')
os.execve('/usr/bin/sandbox-exec',['sandbox-exec','-p',%q,%q]+args,env)
`, root, profile, exe))
	models := []Model{{Agent: "opencode", Value: "worktest/qwen", Label: "Local Qwen", Default: true, Efforts: []string{}}}
	launched := make(chan AgentSessionRef, 2)
	fixture := func(ctx context.Context, c mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		switch c.Method {
		case "AppService.Catalog":
			return Catalog{Models: models, Unavailable: []string{}}, nil
		case "AppService.Chat":
			req := c.Args[0].(TurnRequest)
			if req.Agent != "opencode" || req.Model != "worktest/qwen" || req.Path != nativeRoadmap.Projects.Current {
				return nil, errors.New("unexpected provider")
			}
		case "AppService.TerminalStart":
			req := c.Args[0].(TerminalStartRequest)

			if req.Agent != "opencode" || req.Command != "" || req.AgentSession == nil || !strings.HasPrefix(req.AgentSession.ID, "ses_") {
				return nil, errors.New("missing real ACP session")
			}
			v, e := next(ctx)

			if e == nil {
				launched <- *req.AgentSession
			}
			return v, e
		}
		return next(ctx)
	}
	w, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool {
		switch c.Method {
		case "AppService.Chat", "AppService.ContinueInTerminal", "AppService.TerminalStart", "AppService.TerminalResize", "AppService.TerminalAttach", "AppService.TerminalWrite", "AppService.TerminalClose":
			return true
		}
		return false
	}, fixture)
	id := w.ID()
	t.Cleanup(func() { ShutdownWindowSessions(nativeRoadmap, id) })
	setLocalCatalog(t, models)
	run(`const edit=await wait(()=>$('[data-native-chat-prompt-editor]'));edit.focus();document.execCommand('insertText',false,'WORKQ7731 请将英文单词 spring 转换为大写，只输出结果，不使用工具。');
 (await wait(()=>$('[aria-label="发送"]:not(:disabled)'))).click();
 await wait(()=>!!$('[aria-label="回溯到此处"]')&&!$('[data-native-chat-turn-status="active"]')&&$('[data-native-chat-message-author="agent"]')?.innerText.includes('SPRING'),23000);
 const tab=await wait(()=>[...document.querySelectorAll('[data-tab-title]')].find(e=>e.getAttribute('data-tab-title').includes('WORKQ7731')));
 const r=tab.getBoundingClientRect();tab.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:r.x+3,clientY:r.y+3}));
 (await wait(()=>$('[data-tab-action="continue-in-terminal"]'))).click();
 await wait(()=>$('[data-terminal-status="running"]'));`)
	var ref AgentSessionRef
	select {
	case ref = <-launched:
	case <-time.After(time.Second):
		t.Fatal("no native session launch")
	}
	t.Log("reopened the just-created OpenCode session from the chat tab using its ACP reference")
	var last string
	for end := time.Now().Add(14 * time.Second); ; time.Sleep(80 * time.Millisecond) {
		manager := nativeRoadmap.Terminals
		manager.Mu.Lock()
		for _, p := range manager.Sessions {
			if p.WindowID == w.ID() && p.Agent == "opencode" {
				p.Mu.Lock()
				last = string(p.ScrollbackLocked())
				p.Mu.Unlock()
			}
		}
		manager.Mu.Unlock()
		if strings.Contains(last, "WORKQ7731") && strings.Contains(last, "SPRING") {
			break
		}
		if time.Now().After(end) {
			t.Fatalf("missing transcript: %q", last[max(0, len(last)-1700):])
		}
	}
	t.Log("real OpenCode TUI rendered the original prompt and the model answer in Work's native PTY")
	b, _ := json.Marshal(ref)
	run(`const ref=` + string(b) + `,base={workspacePath:ref.workspace,agent:'opencode',sessionId:'',model:'worktest/qwen',agentSession:ref};
 const cmd=await mygo.call('AppService.ContinueInTerminal',base);
 if(!cmd.command.includes('--session')||!cmd.command.includes(ref.id))throw Error('preview lost session');
 for(const wrong of [{workspace:ref.workspace+'/other'},{agent:'hermes'},{profile:ref.profile+'/other'}]){
 for(const method of ['ContinueInTerminal','TerminalStart']){
 try{await mygo.call('AppService.'+method,{...base,agentSession:{...ref,...wrong}})}catch(e){if(String(e).includes('工作区或配置已变化'))continue;throw e}
 throw Error('accepted stale reference')
 }}`)
	t.Log("the native preview and PTY both reject mismatched agent, workspace and profile")
	run(`(await wait(()=>$('[data-tab-title^="WORKQ7731"]'))).click();
 const menu=await wait(()=>$('[data-active-group] [aria-label="窗格操作"]'));
 menu.dispatchEvent(new PointerEvent('pointerdown',{button:0,pointerType:'mouse',bubbles:true,cancelable:true}));
 (await wait(()=>$('[data-chat-header-action="continue-in-terminal"]'))).click();
 await wait(()=>document.querySelectorAll('[data-terminal-status="running"]').length===2);`)
	select {
	case second := <-launched:
		if second != ref {
			t.Fatal("chat menu reopened a different session")
		}
	case <-time.After(time.Second):
		t.Fatal("chat menu did not resume")
	}
	t.Log("the chat pane menu reused the same ACP session as the tab menu")
}
