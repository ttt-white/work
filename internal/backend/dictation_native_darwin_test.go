//go:build darwin && !ios && roadmap_native && !plugin_native

package backend

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

// A known transcript replaces only microphone startup. The renderer still
// consumes real per-window event queues and closes them through native IPC.
type nativeTranscript struct {
	id     string
	state  *DictationSessionState
	closed atomic.Int32
}

func (d *nativeTranscript) emit(kind, text string) {
	EnqueueDictationEvent(nativeRoadmap, d.id, d.state, DictationEvent{Kind: kind, Text: text})
}
func (d *nativeTranscript) Close() error  { d.closed.Add(1); return nil }
func (d *nativeTranscript) Finish() error { d.emit("final", "next"); d.emit("stopped", ""); return nil }

func TestDictationNativeDraft(t *testing.T) {
	if os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires production renderer")
	}
	var supported []string
	for _, lang := range []string{"en-US", "zh-CN", "zh-TW", "zh-HK", "en-GB", "ja-JP", "ko-KR", "fr-FR", "de-DE", "es-ES"} {
		if nativeRoadmap.DictationCapability(lang).Supported {
			supported = append(supported, lang)
		}
	}
	if nativeRoadmap.DictationCapability("invalid_!!!").Supported {
		t.Fatal("invalid language enabled")
	}
	if len(supported) == 0 {
		t.Skip("no on-device language available")
	}
	t.Logf("macOS on-device capabilities: %v; no capture requested", supported)
	language := supported[0]
	var attempts atomic.Int32
	sessions := make(chan *nativeTranscript, 8)
	fixture := func(ctx context.Context, c mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		if c.Method != "AppService.StartDictation" {
			return next(ctx)
		}
		if c.Args[0] != language {
			return nil, fmt.Errorf("unexpected selected language %v", c.Args[0])
		}
		if attempts.Add(1) == 1 {
			return nil, errors.New("permission_denied")
		}
		capture := &nativeTranscript{id: rand.Text()}
		capture.state = &DictationSessionState{WindowID: workspaceWindowID(ctx), Session: capture, Events: make(chan DictationEvent, 8)}
		s := nativeRoadmap
		s.DictationMu.Lock()
		if len(s.DictationSessions) > 0 {
			s.DictationMu.Unlock()
			return nil, errors.New("already_active")
		}
		s.DictationSessions = map[string]*DictationSessionState{capture.id: capture.state}
		s.armDictationIdleTimeout(capture.id, capture.state)
		s.DictationMu.Unlock()
		capture.emit("ready", "")
		sessions <- capture
		return capture.id, nil
	}
	// Never permit StartDictation on the native microphone; only the scoped
	// middleware above may supply this window with a session ID.
	w, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool {
		switch c.Method {
		case "AppService.DictationCapability", "AppService.NextDictationEvent", "AppService.CancelDictation", "AppService.FinishDictation":
			return true
		}
		return false
	}, fixture)
	t.Cleanup(func() { CancelWindowDictation(nativeRoadmap, w.ID()) })
	run(`window.voiceSettings=async()=>{
 (await wait(()=>$('[data-app-rail-item=account]'))).click();
 (await wait(()=>$('[data-settings-nav=chat-voice]'))).click();
 await wait(()=>$('[aria-label="听写"]'));};
 window.mode=label=>[...document.querySelectorAll('[aria-label="听写模式"] button')].find(el=>el.innerText.trim()===label);
 window.done=()=>$('[aria-label="关闭设置"]').click();
 window.voicePrefs=()=>JSON.parse(localStorage.getItem('work-shell-preferences')).voice;
 window.mic=()=>$('[data-dictation-button]:not(:disabled)');
 window.pill=()=>$('[data-dictation-pill]');
 window.editor=()=>$('[data-native-chat-prompt-editor]');
 await wait(editor);if(mic())throw Error('microphone enabled by default');await voiceSettings();
 $('[aria-label="听写"]').click();mode('切换').click();
 const lang=` + fmt.Sprintf("%q", language) + `;
 const label=new Intl.DisplayNames(['zh-CN'],{type:'language'}).of(lang);
 $('[aria-label="听写语言"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
 const option=await wait(()=>[...document.querySelectorAll('[role=option]')].find(el=>el.title===label));
 option.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
 await wait(()=>voicePrefs()?.enabled&&voicePrefs().language===lang&&voicePrefs().mode==='toggle');done();
 await wait(mic);editor().focus();document.execCommand('insertText',false,'draft');mic().click();
 await wait(()=>document.body.innerText.includes('听写需要麦克风和语音识别权限')&&!pill());
 if(editor().innerText.trim()!=='draft')throw Error('denial lost draft');
 mic().click();await wait(()=>pill()?.innerText.includes('正在聆听'));`)
	getSession := func() *nativeTranscript {
		t.Helper()
		select {
		case session := <-sessions:
			return session
		case <-time.After(time.Second):
			t.Fatal("missing session")
			return nil
		}
	}
	closed := func(session *nativeTranscript) {
		t.Helper()
		for end := time.Now().Add(2 * time.Second); session.closed.Load() == 0 && time.Now().Before(end); {
			time.Sleep(10 * time.Millisecond)
		}
		if session.closed.Load() != 1 {
			t.Fatalf("closed %d times", session.closed.Load())
		}
	}
	first := getSession()
	first.emit("partial", "preview only")
	run(`await wait(()=>pill()?.innerText.includes('preview only'));
 if(editor().innerText.trim()!=='draft')throw Error('premature draft change');
 $('[aria-label="取消听写"]').click();await wait(()=>!pill());`)
	closed(first)
	first.emit("final", "stale")
	run(`await voiceSettings();mode('按住').click();await wait(()=>voicePrefs().mode==='hold');done();
 await wait(()=>mic()?.ariaLabel==='按住听写');
 window.pointer=down=>mic().dispatchEvent(new PointerEvent(down?'pointerdown':'pointerup',{pointerId:2,isPrimary:true,pointerType:'mouse',button:0,buttons:down?1:0,bubbles:true,cancelable:true}));
 pointer(true);await wait(()=>pill()?.innerText.includes('正在聆听'));pointer(false);
 await wait(()=>!pill()&&editor().innerText.trim()==='draft next');`)
	closed(getSession())
	t.Log("selected locale reached start; simulated denial, retry, live partial, cancel, stale callback rejection and press-to-talk completion preserved original draft")
	run(`await voiceSettings();mode('自动').click();await wait(()=>voicePrefs().mode==='auto');done();
 await wait(()=>mic()?.ariaLabel==='开始听写');
 window.shortcut=type=>editor().dispatchEvent(new KeyboardEvent(type,{key:'e',code:'KeyE',metaKey:true,bubbles:true,cancelable:true}));
 shortcut('keydown');await wait(()=>pill()?.innerText.includes('正在聆听'));
 window.dispatchEvent(new Event('blur'));
 await wait(()=>!pill()&&editor().innerText.trim()==='draft next next',2000);`)
	closed(getSession())
	run(`shortcut('keydown');shortcut('keyup');await wait(()=>pill()?.innerText.includes('正在聆听'));
 window.dispatchEvent(new Event('blur'));
 if(!pill())throw Error('an actual tap must keep listening');
 editor().dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
 await wait(()=>!pill()&&editor().innerText.trim()==='draft next next');`)
	closed(getSession())
	t.Log("an interrupted keyboard hold stopped on blur; an explicit tap stayed active until Escape")
	run(`window.modifier=(type,key,code,init)=>editor().dispatchEvent(new KeyboardEvent(type,{key,code,bubbles:true,cancelable:true,...init}));
 window.tapShift=()=>{
   modifier('keydown','Shift','ShiftLeft',{metaKey:true,shiftKey:true});
   modifier('keyup','Shift','ShiftLeft',{metaKey:true});
 };
 shortcut('keydown');tapShift();await wait(()=>pill()?.innerText.includes('正在聆听'));
 window.dispatchEvent(new Event('blur'));
 await wait(()=>!pill()&&editor().innerText.trim()==='draft next next next',2000);`)
	closed(getSession())
	run(`await voiceSettings();mode('按住').click();await wait(()=>voicePrefs().mode==='hold');done();
 await wait(()=>mic()?.ariaLabel==='按住听写');
 shortcut('keydown');await wait(()=>pill()?.innerText.includes('正在聆听'));tapShift();`)
	held := getSession()
	held.emit("partial", "still listening")
	run(`await wait(()=>pill()?.innerText.includes('still listening'));
 modifier('keyup','Meta','MetaLeft',{});
 await wait(()=>!pill()&&editor().innerText.trim()==='draft next next next next',2000);`)
	closed(held)
	t.Log("unrelated Shift release neither converted auto hold to a tap nor stopped push-to-talk; releasing Command finished once")
	// Moving focus to the editor on Space must not turn the same held key
	// into typed spaces. A release of a different pointer is unrelated.
	run(`window.keySpace=(target,type,repeat=false)=>target.dispatchEvent(new KeyboardEvent(type,{key:' ',code:'Space',repeat,bubbles:true,cancelable:true}));
 mic().focus();keySpace(mic(),'keydown');await wait(()=>pill()?.innerText.includes('正在聆听'));
 if(!editor().contains(document.activeElement))throw Error('editor did not receive focus');
 if(keySpace(editor(),'keydown',true))throw Error('held Space reached the editor');
 pointer(false);`)
	space := getSession()
	space.emit("partial", "space held")
	run(`await wait(()=>!pill()||pill()?.innerText.includes('space held'));
 if(!pill())throw Error('unrelated pointer release stopped keyboard hold');
 keySpace(editor(),'keyup');await wait(()=>!pill()&&editor().innerText.trim()==='draft next next next next next');
 pointer(true);await wait(()=>pill()?.innerText.includes('正在聆听'));
 mic().dispatchEvent(new PointerEvent('pointercancel',{pointerId:3,pointerType:'touch',bubbles:true}));`)
	speaking := getSession()
	speaking.emit("partial", "primary held")
	run(`await wait(()=>!pill()||pill()?.innerText.includes('primary held'));
 if(!pill())throw Error('other pointer canceled active hold');
 document.body.dispatchEvent(new PointerEvent('pointerup',{pointerId:2,isPrimary:true,pointerType:'mouse',button:0,bubbles:true}));
 await wait(()=>!pill()&&editor().innerText.trim()==='draft next next next next next next',2000);`)
	closed(space)
	closed(speaking)
	t.Log("holding Space did not type into the editor; only the initiating pointer stopped its run even when released outside the button")
}
