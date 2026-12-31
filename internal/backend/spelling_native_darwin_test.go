//go:build roadmap_native && !plugin_native && darwin

package backend

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ebitengine/purego/objc"
	"github.com/egoist/mygo"
)

func TestNativeMarkdownSpelling(t *testing.T) {
	if os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires WORK_AUDIT_DIST")
	}
	file := filepath.Join(nativeRoadmap.Projects.Current, "spell.md")
	if err := os.WriteFile(file, []byte("Sample text"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Remove(file) })
	w, run := offlineWorkWindow(t, func(call mygo.CallInfo) bool {
		switch call.Method {
		case "AppService.StreamWorkspaceDirectory", "AppService.ListWorkspaceDirectory", "AppService.ReadEditorPreview", "AppService.ReadEditorDocument", "AppService.ReadRecoverySource":
			return true
		}
		return false
	})
	const editor = `const edit=()=>$('[role="textbox"][aria-label="富文本编辑器"]');`
	run(editor + `const toggle=await wait(()=>$('[data-left-view="files"]'));
 if(!$('[role="tree"][aria-label="工作区文件"]')?.getClientRects().length)toggle.click();
 (await wait(()=>$('[data-tree-file="spell.md"]'))).click();await wait(()=>edit()?.isContentEditable&&edit().spellcheck);`)
	run(editor + `const pane=edit().closest('.workbench-pane');
 if(pane.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2})))throw Error('missing pane menu');
 const menu=await wait(()=>$('[aria-label="窗格菜单"][role="menu"]'));
 if(!menu.textContent.includes('打开终端'))throw Error('missing pane commands');
 menu.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 await wait(()=>!$('[aria-label="窗格菜单"][role="menu"]'));`)
	const switchPref = `const spell=()=>$('[aria-label="Markdown 拼写检查（富文本）"]');
 (await wait(()=>$('[data-app-rail-item="account"]'))).click();
 (await wait(()=>$('[data-settings-nav="general"]'))).click();
 (await wait(()=>[...document.querySelectorAll('button,[role="button"]')].find(b=>b.textContent.includes('保存、编辑器、差异与 Markdown 选项')))).click();
 (await wait(spell)).click();
 await wait(()=>JSON.parse(localStorage.getItem('work.editor.preferences.v1')).spellcheck===enabled);
 (await wait(()=>$('[aria-label="关闭设置"]'))).click();
 await wait(()=>edit()?.isContentEditable&&edit().spellcheck===enabled&&edit().getAttribute('spellcheck')===String(enabled));`
	run(editor + "const enabled=false;" + switchPref)
	run(editor + "const enabled=true;" + switchPref)
	t.Log("Markdown settings toggled spellcheck off/on, confirmed persisted preferences and the editable DOM property")
	w.Show()
	defer w.Hide()
	run(`await wait(()=>document.hasFocus())`)
	run(editor + `const el=edit();el.focus();const range=document.createRange();range.selectNodeContents(el);window.getSelection().removeAllRanges();window.getSelection().addRange(range);
 document.execCommand('insertText',false,'This is a sentence to test English speling');
 document.execCommand('insertText',false,' in this document.');await wait(()=>el.textContent.includes('speling'));`)
	const script = `import AppKit
let checker = NSSpellChecker.shared
let tag = NSSpellChecker.uniqueSpellDocumentTag()
let sample = CommandLine.arguments.last!
let language = "en_US"
let miss = checker.checkSpelling(of: sample, startingAt: 0, language: language, wrap: false, inSpellDocumentWithTag: tag, wordCount: nil)
let alternatives = checker.guesses(forWordRange: miss, in: sample, language: language, inSpellDocumentWithTag: tag) ?? []
checker.closeSpellDocument(withTag: tag)
guard miss == NSRange(location:0, length:7), alternatives.contains("spelling") else {exit(1)}`
	got, err := w.Page().EvalContext(t.Context(), `document.querySelector('[role="textbox"][aria-label="富文本编辑器"]').textContent.split(' ')[7]`)
	if err != nil || got != "speling" {
		t.Fatal("unexpected editor content")
	}
	cmd := exec.CommandContext(t.Context(), "/usr/bin/swift", "-", got.(string))
	cmd.Stdin = strings.NewReader(script)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	t.Log("NSSpellChecker (en_US) marked the seven-character range from the editor and suggested spelling")
	result := make(chan bool, 1)
	off := w.Page().OnContextMenu(func(e *mygo.ContextMenuEvent) {
		filterWebViewMenu(e)
		found := false
		if e.Editable && !e.DefaultPrevented() {
			for _, it := range e.Menu.Items() {
				if it.ID == mygo.ContextMenuSpellingGuess && it.Label == "spelling" {
					found = true
				}
			}
		}
		e.PreventDefault()
		select {
		case result <- found:
		default:
		}
	})
	defer off()
	run(`document.addEventListener('contextmenu',e=>setTimeout(()=>{window.foundMenu=[e.target.isContentEditable,e.defaultPrevented,e.target.tagName]},10),{capture:true,once:true});`)
	raw, err := w.Page().EvalContext(t.Context(), `(()=>{const p=document.querySelector('[role="textbox"][aria-label="富文本编辑器"] p');const r=document.createRange();const at=p.textContent.indexOf('speling');r.setStart(p.firstChild,at);r.setEnd(p.firstChild,at+7);const {x,y,width,height}=r.getBoundingClientRect();return [x+width/2,y+height/2,innerHeight]})()`)
	coords, ok := raw.([]any)
	if err != nil || !ok || len(coords) != 3 {
		t.Fatal("missing coordinates", err)
	}
	window, view := objc.ID(w.NativeHandle()), objc.ID(w.Page().NativeHandle())
	mygo.RunOnMain(func() {
		type point struct{ X, Y float64 }
		at := point{coords[0].(float64), coords[1].(float64)}
		if !objc.Send[bool](view, objc.RegisterName("isFlipped")) {
			at.Y = coords[2].(float64) - at.Y
		}
		pos := objc.Send[point](view, objc.RegisterName("convertPoint:toView:"), at, objc.ID(0))
		info := objc.ID(objc.GetClass("NSProcessInfo")).Send(objc.RegisterName("processInfo"))
		n := window.Send(objc.RegisterName("windowNumber"))
		mouse := objc.RegisterName("mouseEventWithType:location:modifierFlags:timestamp:windowNumber:context:eventNumber:clickCount:pressure:")
		for _, kind := range []uintptr{3, 4} {
			now := objc.Send[float64](info, objc.RegisterName("systemUptime"))
			event := objc.ID(objc.GetClass("NSEvent")).Send(mouse, kind, pos, uintptr(0), now, n, objc.ID(0), int64(kind), int64(1), float32(1))
			window.Send(objc.RegisterName("sendEvent:"), event)
		}
	})
	select {
	case found := <-result:
		if !found {
			t.Fatal("WebKit did not suggest spelling")
		}
	case <-time.After(5 * time.Second):
		seen, _ := w.Page().EvalContext(t.Context(), "window.foundMenu")
		t.Fatal("no WebKit context menu", seen)
	}
	t.Log("WebKit provided the spelling correction via the editable context menu")
}
