//go:build roadmap_native && !plugin_native

package backend

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

// Only the host reply is lost: the worker still runs and the host retains
// the turn. No fake frontend bridge or network outside the TLS fixture.
type interruptedReplyHost struct {
	*remoteRouter
	lost     atomic.Bool
	refused  atomic.Bool
	merged   atomic.Bool
	accepted atomic.Int32
	stale    atomic.Int32
}

func (f *interruptedReplyHost) Handle(ctx context.Context, peer, method string, body json.RawMessage) (any, error) {
	switch method {
	case "catalog":
		return Catalog{Models: f.app.Models.Models, Unavailable: []string{}}, nil
	case "checkAgentCLIs":
		return []AgentCLI{}, nil
	case "sessionHistoryDepth", "sessionHistory":
		return []SessionRecord{}, nil
	case "slashCommands":
		return SlashCatalog{Agent: "claude", Skills: []SlashSkillItem{}, Commands: []SlashCommandItem{}}, nil
	case "tasks":
		if f.stale.Load() > 0 && f.stale.Add(-1) == 0 {
			owner := f.owner(ctx, peer)
			owner.mu.Lock()
			delete(owner.turns, "obsolete-remote-task")
			owner.mu.Unlock()
		}
	case "selectWorkspace", "workspace", "workspaceDetails", "listWorkspaceDirectory", "workspaceColumns", "listExplorerFiles", "workspaceChangeStats", "startTurn", "readTurn", "stopTurn", "directoryChanges", "listAutomations":
	default:
		return nil, errRemoteUnsupported
	}
	if method == "startTurn" {
		var args []json.RawMessage
		var req TurnRequest
		if json.Unmarshal(body, &args) != nil || len(args) != 2 || json.Unmarshal(args[1], &req) != nil {
			return nil, errors.New("invalid request")
		}
		if req.DisplayPrompt == "refuse-first" && !f.refused.Swap(true) {
			return nil, errors.New("not yet accepted")
		}
		result, err := f.remoteRouter.Handle(ctx, peer, method, body)
		if err != nil {
			return nil, err
		}
		if req.DisplayPrompt == "native-queued" {
			f.accepted.Add(1)
			if !f.lost.Swap(true) {
				return nil, errors.New("host response unavailable")
			}
		}
		if strings.Contains(req.DisplayPrompt, "part-one") && !f.merged.Swap(true) {
			return nil, errors.New("batch response unavailable")
		}
		return result, nil
	}
	return f.remoteRouter.Handle(ctx, peer, method, body)
}

func TestRemoteNativeRecovery(t *testing.T) {
	dist := os.Getenv("WORK_AUDIT_DIST")
	if dist == "" {
		t.Skip("requires built production renderer")
	}
	ctx, stop := context.WithTimeout(t.Context(), 70*time.Second)
	defer stop()
	project, err := CanonicalPath(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	nativeOfflineCLI(t, "claude", `
import json,sys,time
from pathlib import Path
request=sys.stdin.readline()
if 'inbox-error' in request:
    print(json.dumps(dict(type='result',subtype='error_during_execution',is_error=True,result='REMOTE_TASK_FAILED')))
    sys.exit(1)
if 'part-two' in request:
    assert 'part-one' in request
    text='MERGED_SENT'
elif 'block-merge' in request:
    time.sleep(12)
    text='NOT_CANCELLED'
elif 'refuse-first' in request:
    text='SUCCESS_AFTER_REFUSAL'
elif 'native-queued' in request:
    with Path('receipts').open('a') as receipt:
        print('accepted',file=receipt)
    text='QUEUE_DELIVERED'
else:
    assert 'native-first' in request
    for _ in range(500):
        if Path('ready').exists(): break
        time.sleep(0.025)
    text='FIRST_DELIVERED'
print(json.dumps(dict(type='result',subtype='success',result=text)))
`)
	app := &AppService{Projects: &ProjectStore{Current: project, Paths: []string{project}, File: filepath.Join(t.TempDir(), "projects.json")}, Models: &ModelCatalog{Models: []Model{{Agent: "claude", Value: "default", Label: "Test Claude", Default: true, Efforts: []string{}}}}, Commands: NewCommandCatalog(), Terminals: NewTerminalManager()}
	t.Cleanup(func() { StopAutomations(app) })
	probe := &interruptedReplyHost{remoteRouter: newRemoteRouter(app)}
	id := navigationHostRouter(t, ctx, probe)
	mygo.SetFrontend(os.DirFS(dist))
	t.Cleanup(func() { mygo.SetFrontend(roadmapFrontend) })
	w := mygo.NewWindow(mygo.WindowOptions{Width: 1280, Height: 820, Hidden: true, Title: "Offline recovery", Page: mygo.PageOptions{Session: mygo.NewEphemeralSession(), BackgroundThrottling: mygo.ThrottlingOff}})
	r := nativeRoadmap.remote
	wid := w.ID()
	r.mu.Lock()
	r.windows[wid] = id
	client := r.node
	r.mu.Unlock()
	t.Cleanup(func() { w.Destroy(); r.mu.Lock(); delete(r.windows, wid); r.mu.Unlock() })
	ready := make(chan struct{}, 1)
	w.Page().OnDidFinishLoad(func() {
		select {
		case ready <- struct{}{}:
		default:
		}
	})
	query := url.Values{"remote": {id}, "hostName": {"Office"}, "hostOS": {runtime.GOOS}}
	if err = w.Page().LoadURL(BuildWindowURL(query.Encode())); err != nil {
		t.Fatal(err)
	}
	select {
	case <-ready:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	run := func(js string) {
		t.Helper()
		got, err := w.Page().EvalContext(ctx, `(async()=>{
 const $=s=>document.querySelector(s);
 const wait=async(predicate)=>{const end=performance.now()+8000;
 do{const result=await predicate();if(result)return result;await new Promise(r=>setTimeout(r,50))}while(performance.now()<end);
 throw Error('missing '+predicate+' / '+document.body.innerText.slice(-740))};
 try{`+js+`;return true}catch(error){return String(error)}})()`)
		if err != nil || got != true {
			t.Fatalf("native recovery: %v %v", got, err)
		}
	}
	run(`window.sendText=async text=>{
 const edit=await wait(()=>[...document.querySelectorAll('[data-native-chat-prompt-editor]')].find(e=>e.isContentEditable&&e.getClientRects().length));
 edit.focus();document.execCommand('insertText',false,text);(await wait(()=>$('[aria-label="发送"]:not(:disabled)'))).click()};
 await sendText('native-first');await wait(()=>$('[aria-label="停止生成"]'));await sendText('native-queued');
 await wait(()=>$('[data-queued-message-state="waiting"]'));`)
	if err = os.WriteFile(filepath.Join(project, "ready"), []byte("ready"), 0600); err != nil {
		t.Fatal(err)
	}
	run(`const held=await wait(()=>$('[data-queued-message-state="failed"]'));
 if(!held.innerText.includes('无法确认消息是否送达')||!held.innerText.includes('native-queued'))throw Error(held.innerText);
 const tasks=await mygo.call('RemoteService.Tasks');
 if(tasks.filter(t=>t.prompt==='native-queued').length!==1)throw Error('host did not retain the turn');
 held.querySelector('[data-queued-message-send]').click();
 await wait(()=>document.body.innerText.includes('QUEUE_DELIVERED')&&!$('[data-queued-message-id]'));`)
	if b, e := os.ReadFile(filepath.Join(project, "receipts")); e != nil || strings.TrimSpace(string(b)) != "accepted" || probe.accepted.Load() != 1 {
		t.Errorf("unknown delivery submitted %d times; receipts=%q err=%v", probe.accepted.Load(), b, e)
	} else {
		t.Log("host accepted the queued turn once; manual retry recovered the retained reply")
	}
	run(`await sendText('refuse-first');
 const held=await wait(()=>$('[data-queued-message-state="failed"]'));
 if((await mygo.call('RemoteService.Tasks')).some(t=>t.prompt==='refuse-first'))throw Error('rejected task started');
 held.querySelector('[data-queued-message-send]').click();
 await wait(()=>document.body.innerText.includes('SUCCESS_AFTER_REFUSAL')&&!$('[data-queued-message-id]'));`)
	t.Log("a request which had not reached the executor could be submitted on explicit retry")
	run(`await sendText('block-merge');await wait(()=>$('[aria-label="停止生成"]'));
 await sendText('part-one');await sendText('part-two');
 await wait(()=>document.querySelectorAll('[data-queued-message-id]').length===2);
 $('[aria-label="停止生成"]').click();
 (await wait(()=>[...document.querySelectorAll('button:not(:disabled)')].find(b=>b.textContent.trim()==='合并发送'))).click();
 const failed=await wait(()=>$('[data-queued-message-state="failed"]'));
 if(document.querySelectorAll('[data-queued-message-id]').length!==1||!failed.textContent.includes('part-two'))throw Error('batch split');
 failed.querySelector('[data-queued-message-send]').click();
 await wait(()=>document.body.innerText.includes('MERGED_SENT')&&!$('[data-queued-message-id]'));
 const tasks=await mygo.call('RemoteService.Tasks');
 if(tasks.filter(t=>t.prompt.includes('part-one')||t.prompt.includes('part-two')).length!==1)throw Error('duplicate batch');`)
	t.Log("one merged retry recovered both queued drafts from the same host execution")
	for _, key := range []string{"obsolete-remote-task", "visible-remote-task"} {
		req := TurnRequest{Agent: "claude", Model: "default", Prompt: "inbox-error-" + key, Path: project, PermissionMode: permissionAsk}
		mustRemote[any](t, ctx, client, id, "startTurn", key, req)
		if _, err := followTask(ctx, client, id, key, func(TurnUpdate) error { return nil }, nil); err != nil {
			t.Fatal(err)
		}
	}
	run(`window.row=key=>[...document.querySelectorAll('[data-activity-inbox-key^="remote:"]')].find(el=>el.innerText.includes(key));
 (await wait(()=>$('[data-app-rail-item="activity"]'))).click();
 window.dispatchEvent(new Event('focus'));await wait(()=>row('obsolete-remote-task')&&row('visible-remote-task'));`)
	probe.stale.Store(2)
	run(`row('obsolete-remote-task').click();
 await wait(()=>!row('obsolete-remote-task')&&document.body.innerText.includes('事项已变化'));
 row('visible-remote-task').click();
 await wait(()=>$('[data-active-group]')?.innerText.includes('inbox-error-visible-remote-task'));
 await wait(()=>!row('visible-remote-task')?.parentElement.querySelector('[aria-label="未读"]'));`)
	t.Log("expired activity was refreshed and the retained remote failure opened in its workspace")
}
