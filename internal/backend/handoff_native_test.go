//go:build roadmap_native && !plugin_native && !windows

package backend

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

// Never enumerate the user's sessions. Both readers parse a single, private
// JSONL file. A path-valued Pi ID keeps even the chat-tab resume lookup
// independent of the user's default Pi sessions directory.
func handoffHistory(t *testing.T, dir string) (SessionRecord, SessionDetailResult) {
	t.Helper()
	file := filepath.Join(dir, "session.jsonl")
	cwd := nativeRoadmap.Projects.Current
	stamp := time.Now().UTC()
	raw := new(bytes.Buffer)
	enc := json.NewEncoder(raw)
	if err := enc.Encode(Frame{"type": "session", "version": 3, "id": file, "timestamp": stamp, "cwd": cwd}); err != nil {
		t.Fatal(err)
	}
	var parent any
	for i, text := range []string{"REQ1_7Q", "RSP1_7Q", "REQ2_7Q", "RSP2_7Q"} {
		id := fmt.Sprintf("%08x", i+1)
		msg := Frame{"role": "user", "content": text, "timestamp": stamp.UnixMilli()}
		if i%2 == 1 {
			msg = Frame{"role": "assistant", "content": []Frame{{"type": "text", "text": text}}, "api": "anthropic-messages", "provider": "anthropic", "model": "claude-sonnet-4-5", "stopReason": "stop", "usage": Frame{"input": 2, "output": 1, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 3, "cost": Frame{"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0}}, "timestamp": stamp.UnixMilli()}
		}
		if err := enc.Encode(Frame{"type": "message", "id": id, "parentId": parent, "timestamp": stamp, "message": msg}); err != nil {
			t.Fatal(err)
		}
		parent = id
	}
	if err := os.WriteFile(file, raw.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	detail, err := parseFullSessionFile(f, file, "pi")
	if err != nil {
		t.Fatal(err)
	}
	preview, ok := ParseSessionPreview(bytes.NewReader(raw.Bytes()), SessionCandidate{"pi", file, detail.UpdatedAt})
	if !ok || preview.ID != "pi:"+file || preview.ID != detail.ID || len(detail.Messages) != 4 || preview.ProjectPath != cwd {
		t.Fatal("bad history fixture")
	}
	return preview, detail
}

func waitPiRecovery(t *testing.T, w *mygo.Window, n int) {
	t.Helper()
	manager := nativeRoadmap.Terminals
	until := time.Now().Add(14 * time.Second)
	var last string
	for time.Now().Before(until) {
		var ready int
		manager.Mu.Lock()
		for _, p := range manager.Sessions {
			if p.WindowID != w.ID() || p.Agent != "pi" {
				continue
			}
			p.Mu.Lock()
			screen := string(p.ScrollbackLocked())
			p.Mu.Unlock()
			if strings.Contains(screen, "REQ1_7Q") && strings.Contains(screen, "RSP2_7Q") {
				ready++
			} else {
				last = screen
			}
		}
		manager.Mu.Unlock()
		if ready == n {
			return
		}
		time.Sleep(80 * time.Millisecond)
	}
	t.Fatalf("missing Pi transcript %d, output=%q", n, last[max(0, len(last)-1100):])
}

// The real installed Pi and DSH use only their temporary profiles. Run the
// launchers with a small allowlist, independent of inherited model secrets.
func TestNativeHandoffAndResume(t *testing.T) {
	if os.Getenv("WORK_AUDIT_DIST") == "" || os.Getenv("WORK_TEST_DSH_CLI") != "1" {
		t.Skip("requires production renderer and installed Pi and DSH")
	}
	binaries := map[string]string{}
	for _, name := range []string{"pi", "dsh", "node"} {
		path, err := exec.LookPath(name)
		if err != nil || !filepath.IsAbs(path) {
			t.Skip("requires installed " + name)
		}
		binaries[name] = path
	}
	root := t.TempDir()
	preview, detail := handoffHistory(t, root)
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer work-local-fixture" {
			t.Error("unexpected provider request")
			http.Error(w, "unexpected", 400)
			return
		}
		body, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
		for _, want := range []string{"只读历史资料", "最新状态：", "最初请求：REQ1_7Q", "> 用户：REQ2_7Q", "> 智能体：RSP2_7Q"} {
			if !bytes.Contains(body, []byte(want)) {
				t.Errorf("missing %q", want)
			}
		}
		requests.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, `data: {"id":"handoff","object":"chat.completion.chunk","model":"work-test","choices":[{"index":0,"delta":{"role":"assistant","content":"HANDOFF_RECEIVED"},"finish_reason":null}]}

data: {"id":"handoff","object":"chat.completion.chunk","model":"work-test","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":3,"total_tokens":8}}

data: [DONE]

`)
	}))
	defer server.Close()
	profile := filepath.Join(root, "dsh-profile")
	if err := os.Mkdir(profile, 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DSH_HOME", profile)
	patch := []Frame{{"insert": []Frame{{"id": "work-test-provider", "name": "@deepseek-ai/dsh-llm-pi-ai/provider", "config": Frame{
		"provider": "work-validation", "api": "openai-completions", "baseURL": server.URL + "/v1", "apiKeyEnv": "WORK_DSH_TEST_API_KEY", "defaultMaxTokens": 128, "retryPolicy": Frame{"mode": "normal", "maxRetries": 0}, "models": []Frame{{"id": "work-test", "contextWindow": 16384}},
	}}}}, {"id": "acp", "config": Frame{"provider": "work-validation", "model": "work-test"}}}
	data, err := json.Marshal(patch)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(profile, "cordis.patch.yml"), data, 0600); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"pi", "dsh"} {
		nativeOfflineCLI(t, name, fmt.Sprintf(`
import os,sys
cmd=%q
profile=%q
env=dict(PATH=%q,LANG='en_US.UTF-8',TERM='xterm-256color',PI_OFFLINE='1',PI_CODING_AGENT_DIR=profile+'/pi-profile',DSH_HOME=profile+'/dsh-profile',WORK_DSH_TEST_API_KEY='work-local-fixture')
args=sys.argv[1:]
if %q=='pi':
    assert args==['--session',profile+'/session.jsonl']
    args+=['--no-extensions','--no-skills','--no-prompt-templates','--no-context-files','--no-tools']
os.execve(cmd,[cmd]+args,env)
`, binaries[name], root, filepath.Dir(binaries["node"])+":/usr/bin:/bin", name))
	}
	nativeOfflineCLI(t, "claude", `
import os,select,signal,sys,tty
from pathlib import Path
signal.alarm(40)
assert os.isatty(0) and 'REQ1_7Q' not in ' '.join(sys.argv)
tty.setraw(0)
os.write(1,'\x1b[?2004h❯ '.encode())
buf=b''
while not buf.endswith(b'\x1b[201~'):
    buf+=os.read(0,8192)
assert buf.startswith(b'\x1b[200~')
content=buf[6:-6].decode()
for phrase in ['只读历史资料','完整会话记录：','> 用户：REQ1_7Q','> 智能体：RSP1_7Q','> 用户：REQ2_7Q','> 智能体：RSP2_7Q']:
    assert phrase in content
os.write(1,b'[Pasted text #1 +12 lines]')
assert not select.select([0],[],[],0.6)[0], 'terminal auto-submitted the draft'
Path(sys.argv[0]).with_name('received').write_text('ok')
signal.pause()
`)
	receipt := filepath.Join(filepath.Dir(agentCommand(t.Context(), "claude", "").Path), "received")
	models := []Model{
		{Agent: "pi", Label: "Offline Pi", Value: "anthropic/claude-sonnet-4-5", Default: true, Efforts: []string{}},
		{Agent: "dsh", Label: "Work Loopback", Value: "work-validation/work-test", Default: true, Efforts: []string{}},
		{Agent: "claude", Label: "Offline Claude", Value: "default", Default: true, Efforts: []string{}},
	}
	fixture := func(ctx context.Context, c mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		switch c.Method {
		case "AppService.Catalog":
			return Catalog{Models: models, Unavailable: []string{}}, nil
		case "AppService.CachedSessionHistory", "AppService.SessionHistoryDepth":
			return []SessionRecord{preview}, nil
		case "AppService.SessionDetail":
			if c.Args[0] == preview.FilePath && c.Args[1] == "pi" {
				return detail, nil
			}
			return nil, errors.New("unexpected detail")
		case "AppService.Chat":
			req := c.Args[0].(TurnRequest)
			if req.Agent != "dsh" || req.Model != models[1].Value || req.Path != preview.ProjectPath {
				return nil, errors.New("unexpected target agent")
			}
		case "AppService.ContinueInTerminal":
			req := c.Args[0].(ContinueInTerminalRequest)
			if req.Agent != "pi" || stripAgentPrefix(req.SessionID) != preview.FilePath {
				return nil, errors.New("unexpected resume")
			}
		case "AppService.TerminalStart":
			req := c.Args[0].(TerminalStartRequest)
			resume := req.Agent == "pi" && stripAgentPrefix(req.SessionID) == preview.FilePath && req.WorkspacePath == preview.ProjectPath
			draft := req.Agent == "claude" && req.Handoff != nil && (req.WorkspacePath == preview.ProjectPath || req.WorkspacePath == root)
			if req.Command != "" || !(resume || draft) {
				return nil, errors.New("unexpected terminal")
			}
		}
		return next(ctx)
	}
	w, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool {
		switch c.Method {
		case "AppService.Chat", "AppService.ContinueInTerminal", "AppService.TerminalStart", "AppService.TerminalResize", "AppService.TerminalAttach", "AppService.TerminalWrite", "AppService.TerminalClose", "AppService.ListWorkspaceDirectory", "AppService.StreamWorkspaceDirectory":
			return true
		}
		return false
	}, fixture)
	id := w.ID()
	t.Cleanup(func() { ShutdownWindowSessions(nativeRoadmap, id) })
	catalog := nativeRoadmap.Models
	catalog.mu.Lock()
	catalog.Models = models
	catalog.mu.Unlock()
	run(fmt.Sprintf(`const refuse=async (method,request,reason)=>{
 try{await mygo.call('AppService.'+method,request)}catch(e){if(String(e).includes(reason))return;throw e}
 throw Error(method+' accepted an invalid request')};
 await refuse('ContinueInTerminal',{agent:'pi',sessionId:%q,workspacePath:%q},'项目目录不可用');
 const transfer={agent:'claude',handoff:{effort:'',fast:false},model:'default',workspacePath:%q};
 await refuse('TerminalStart',transfer,'工作区已切换');
 await refuse('TerminalStart',{...transfer,workspacePath:%q,model:'missing'},'模型或推理强度已不可用');`, preview.FilePath, filepath.Join(root, "missing"), root, preview.ProjectPath))
	t.Log("missing recovery directory, stale handoff workspace and removed target model were rejected")
	run(`window.byText=(selector,name,root=document)=>[...root.querySelectorAll(selector)].find(el=>el.textContent.trim()===name&&el.getClientRects().length);
 window.menuAction=async label=>(await wait(()=>byText('[role=menuitem]',label))).click();
 window.contextMenu=el=>{const r=el.getBoundingClientRect();el.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:r.x+3,clientY:r.y+3}))};
 window.vault=()=>$('[data-vault-session^="pi:"] .orca-vault-row-hit');
 window.paneAction=async name=>{const btn=await wait(()=>$('[data-active-group] [aria-label="窗格操作"]'));
 btn.dispatchEvent(new PointerEvent('pointerdown',{button:0,pointerType:'mouse',bubbles:true,cancelable:true}));await menuAction(name)};
 window.begin=async()=>{const b=await wait(()=>byText('[data-session-handoff] button:not(:disabled)','开始会话'));b.click()};
 contextMenu(await wait(vault));await menuAction('在新终端中恢复');
 await wait(()=>$('[data-terminal-active][data-terminal-status="running"]'));`)
	waitPiRecovery(t, w, 1)
	t.Log("history context menu opened installed Pi in a real PTY and rendered both ends of the temporary transcript")
	run(`await paneAction('交接给其他智能体');
 const choose=await wait(()=>$('[data-handoff-model-trigger]'));choose.click();
 const search=await wait(()=>$('[data-agent-launch-picker] input'));
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(search,'work-validation');
 search.dispatchEvent(new Event('input',{bubbles:true}));
 (await wait(()=>[...document.querySelectorAll('[data-agent-launch-picker] [role=option]')].find(el=>el.textContent.includes('Loopback')))).click();
 search.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
 await wait(()=>!$('[data-agent-launch-picker]'));
 await begin();
 await wait(()=>document.body.innerText.includes('HANDOFF_RECEIVED'),16000);`)
	if requests.Load() != 1 {
		t.Fatal("expected one DSH handoff")
	}
	t.Log("terminal handoff arrived at the real DSH ACP process and local provider; the native chat showed its reply")
	run(`contextMenu(await wait(vault));await menuAction('在新聊天中打开历史');
 await wait(()=>$('[data-active-group] [data-native-chat-quote-source]')&&document.body.innerText.includes('RSP2_7Q'));
 const tab=await wait(()=>$('[data-tab-title="REQ1_7Q"]'));
 window.historyTab=tab;contextMenu(tab);
 (await wait(()=>$('[data-tab-action="continue-in-terminal"]'))).click();
 await wait(()=>$('[data-terminal-active][data-terminal-status="running"]'));`)
	waitPiRecovery(t, w, 2)
	t.Log("the chat tab's continue action restored the same history in a second independent Pi PTY")
	run(`historyTab.click();await wait(()=>$('[data-active-group] [data-native-chat-quote-source]'));
 await paneAction('交接给智能体');
 const ctx=await wait(()=>$('[aria-label="交接上下文"]'));ctx.click();
 (await wait(()=>byText('[role=option]','完整记录'))).click();
 (await wait(()=>$('[data-handoff-model-trigger]'))).click();
 (await wait(()=>byText('[data-agent-launch-picker] button','终端'))).click();
 await wait(()=>!$('[data-agent-launch-picker]'));await begin();
 await wait(()=>document.body.innerText.includes('已填入 Claude 草稿'),12000);`)
	for deadline := time.Now().Add(3 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		if raw, err := os.ReadFile(receipt); err == nil && string(raw) == "ok" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("missing acknowledgement for unsubmitted CLI draft")
		}
	}
	t.Log("a temporary Claude-compatible terminal received the full read-only transcript as an unsubmitted draft")
}
