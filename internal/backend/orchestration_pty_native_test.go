//go:build roadmap_native && !plugin_native

package backend

import (
	"crypto/rand"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/egoist/mygo"
)

// Keep the real terminal, xterm parser, IPC, scheduler and UI. Replace the
// provider with a local interactive subprocess that never calls a model.
func nativeOfflineCLI(t *testing.T, name, program string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("requires a POSIX PTY")
	}
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("requires python3")
	}
	dir := t.TempDir()
	binary := filepath.Join(dir, name)
	if err = os.WriteFile(binary, []byte("#!"+python+" -I\n"+program), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	if cmd := agentCommand(t.Context(), name, ""); cmd.Path != binary {
		t.Fatal("offline CLI not selected")
	}
}

func TestOrchestrationNativeInteractivePTY(t *testing.T) {
	if os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires WORK_AUDIT_DIST")
	}
	nativeOfflineCLI(t, "claude", `
import json, os, re, signal, sys, tty
assert os.isatty(0) and os.isatty(1)
assert '--permission-mode' in sys.argv and 'default' in sys.argv
tty.setraw(0)
signal.alarm(45)
def screen(body):
    os.write(1, ('\x1b[?2004h\x1b[2J\x1b[H'+body).encode())
def prompt():
    buf=b''
    while not buf.endswith(b'\x1b[201~'):
        buf+=os.read(0,8192)
    assert buf.startswith(b'\x1b[200~')
    screen('❯\u00a0[Pasted text #1 +8 lines]')
    assert os.read(0,1)==b'\r'
    return buf[6:-6].decode()
def menu(label,expect):
    screen('Allow once?\r\n❯ '+label+'\r\nEnter to confirm')
    assert b''.join(os.read(0,1) for _ in expect)==expect
screen('❯\u00a0')
assert 'probe-interactive' in prompt()
menu('choice-one', b'\x1b[B')
menu('choice-two', b'\x1b[A')
menu('confirm-one', b'\r')
screen('Turn complete\r\n❯\u00a0')
mail=prompt()
assert mail.count('interrupt-first')==1 and mail.count('queued-second')==1
assert mail.index('interrupt-first') < mail.index('queued-second')
task, dispatch = re.search(r'(task_[a-zA-Z0-9]+) (dispatch_[a-zA-Z0-9]+)',mail).groups()
report=dict(orchestration='worker_done',taskId=task,dispatchId=dispatch,outcome='succeeded',body='two-requests-received')
screen(json.dumps(report)+'\r\n❯\u00a0')
signal.pause()
`)
	o := &nativeRoadmap.orchestration
	o.mu.Lock()
	previous := o.notify
	o.notify = func() { _ = OrchestrationChanged.Broadcast(true) }
	o.mu.Unlock()
	t.Cleanup(func() { o.mu.Lock(); o.notify = previous; o.mu.Unlock() })
	firstFrame := make(chan string, 1)
	_, run := offlineWorkWindow(t, func(call mygo.CallInfo) bool {
		switch call.Method {
		case "AppService.SendOrchestrationKey":
			select {
			case firstFrame <- call.Args[1].(string):
			default:
			}
			return true
		case "AppService.StartOrchestration", "AppService.ReadOrchestrationSetup", "AppService.ReadOrchestration", "AppService.ListOrchestrations", "AppService.OrchestrationUpdates", "AppService.SendOrchestrationMessage",
			"AppService.ClaimAutomationTerminal", "AppService.WatchAutomationTerminal", "AppService.AdvanceAutomationTerminal", "AppService.WriteAutomationTerminal", "AppService.ObserveOrchestrationTerminal":
			return true
		}
		return false
	})
	requestID := rand.Text()
	t.Cleanup(func() {
		o.mu.Lock()
		var id string
		for _, r := range o.runs {
			if r.Config.RequestID == requestID {
				id = r.ID
				break
			}
		}
		o.mu.Unlock()
		if id == "" {
			return
		}
		if t.Failed() {
			_ = nativeRoadmap.CancelOrchestration(id, "")
		}
		if r, err := nativeRoadmap.ReadOrchestration(id); err == nil && r.Workers[0].CompletedAt != 0 && r.Workers[0].ClosedAt == 0 {
			if err := nativeRoadmap.SetWorkerDisposition(id, r.Workers[0].ID, "close"); err != nil {
				t.Error(err)
			}
		}
	})
	run(`await wait(()=>$('[data-orchestration-trigger]'));
 const {path}=await mygo.call('AppService.Workspace','');
 const r=await mygo.call('AppService.StartOrchestration',{requestId:'` + requestID + `',goal:'probe-interactive',mode:'handoff',projectPath:path,workspacePath:path,tasks:[{agent:'claude',model:'default',surface:'terminal',prompt:'probe-interactive',nativeApproval:true}]});
 window.testRun=r.id;
 $('[data-orchestration-trigger]').click();
 (await wait(()=>$('[data-orchestration-row="'+r.id+'"]'))).click();
 await wait(()=>$('[data-worker-terminal-prompt] pre')?.textContent.includes('choice-one'),12000);
 const summary=[...document.querySelectorAll('[data-worker-run] summary')].find(s=>s.textContent.trim()==='追加指令');
 summary.click();const box=summary.closest('details');const area=box.querySelector('textarea');
 const send=async(text,action)=>{
 Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(area,text);
 area.dispatchEvent(new Event('input',{bubbles:true}));
 (await wait(()=>[...box.querySelectorAll('button:not(:disabled)')].find(b=>b.textContent.trim()===action))).click();
 await wait(()=>area.value==='');
 };
 await send('interrupt-first','尝试中断并发送');await send('queued-second','排队发送');
 const pending=await mygo.call('AppService.ReadOrchestration',testRun);
 const w=pending.workers[0]; window.testDispatch=w.dispatchId;
 if(w.status!=='interacting'||!['interrupt-first','queued-second'].every(body=>pending.messages.some(m=>m.body===body&&!m.readAt&&m.to==='dispatch:'+w.dispatchId)))throw Error('mail did not stay queued');
 $('[aria-label="终端向下选择"]').click();
 await wait(()=>$('[data-worker-terminal-prompt] pre')?.textContent.includes('choice-two'));`)
	old, _ := json.Marshal(<-firstFrame)
	run(`try{await mygo.call('AppService.SendOrchestrationKey',testDispatch,` + string(old) + `,'Enter');throw Error('accepted old frame')}catch(e){if(!String(e).includes('画面已变化'))throw e}
 $('[aria-label="终端向上选择"]').click();
 await wait(()=>$('[data-worker-terminal-prompt] pre')?.textContent.includes('confirm-one'));
 [...document.querySelectorAll('[data-worker-terminal-prompt] button')].find(b=>b.textContent.trim()==='Enter').click();
 await wait(()=> $('[data-worker-run]')?.innerText.includes('two-requests-received'),14000);
 const r=await mygo.call('AppService.ReadOrchestration',testRun);const w=r.workers[0];
 if(w.status!=='completed'||w.output!=='two-requests-received'||!['interrupt-first','queued-second'].every(body=>r.messages.some(m=>m.body===body&&m.readAt)))throw Error('missing result or mail receipts');`)
}
