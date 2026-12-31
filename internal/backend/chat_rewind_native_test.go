//go:build roadmap_native && !plugin_native

package backend

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/egoist/mygo"
)

// Exercise the production editor, real desktop Chat stream and native RPC
// caller. Isolate unrelated services and substitute an offline CLI and model.
func TestChatRewindNative(t *testing.T) {
	if runtime.GOOS == "windows" || os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires WORK_AUDIT_DIST and a POSIX fixture")
	}
	project := nativeRoadmap.Projects.Current
	file := filepath.Join(project, "rewind-native.txt")
	write := func(content string) {
		t.Helper()
		if err := os.WriteFile(file, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	check := func(want string) {
		t.Helper()
		if data, err := os.ReadFile(file); err != nil || string(data) != want {
			t.Fatalf("file %q, want %q, err=%v", data, want, err)
		}
	}
	write("unsaved-on-disk")
	t.Cleanup(func() { os.Remove(file) })
	bin := t.TempDir()
	const provider = `#!/bin/sh
set -eu
IFS= read -r request
case "$request" in *rewind-native-edit*) ;; *) exit 1;; esac
[ -f rewind-native.txt ] || exit 1
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"edit","name":"Edit","input":{"file_path":"rewind-native.txt"}}]}}'
printf 'from-agent' > rewind-native.txt
echo '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"edit","content":"ok"}]}}'
echo '{"type":"result","subtype":"success","result":"rewind-native-complete"}'
`
	if err := os.WriteFile(filepath.Join(bin, "claude"), []byte(provider), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	_, eval := offlineWorkWindow(t, func(call mygo.CallInfo) bool {
		switch call.Method {
		case "AppService.Chat", "AppService.PreviewChatRewind", "AppService.RestoreChatFiles":
			return true
		}
		return false
	})
	run := func(js string) {
		t.Helper()
		eval(`const editor=()=>$('[data-native-chat-prompt-editor]'), send=()=>$('button[aria-label="发送"]'), rewind=()=>$('button[aria-label="回溯到此处"]'), files=()=>$('[aria-label="同时回溯工作区文件"]'), confirm=()=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='回溯对话和文件');
` + js)
	}
	run(`await wait(()=>editor()?.isContentEditable && send());editor().focus();document.execCommand('insertText',false,'rewind-native-edit');
 await wait(()=>send()&&!send().disabled);send().click();
 await wait(()=>rewind()?.getAttribute('aria-disabled')==='false' && document.body.innerText.includes('rewind-native-complete'));
 rewind().click();await wait(()=>files() && document.body.innerText.includes('还原内容') && document.body.innerText.includes('rewind-native.txt'));files().click();await wait(()=>confirm());`)
	check("from-agent")
	write("external-edit")
	run(`confirm().click();await wait(()=>document.body.innerText.includes('在对话之外发生了变化') && !!rewind());`)
	check("external-edit")
	write("from-agent")
	run(`confirm().click();await wait(()=>!rewind() && !files() && editor()?.textContent==='rewind-native-edit');`)
	check("unsaved-on-disk")
	// A conflict already present at preview time must leave text-only rewind usable.
	run(`await wait(()=>send()&&!send().disabled);send().click();
 await wait(()=>rewind()?.getAttribute('aria-disabled')==='false' && document.body.innerText.includes('rewind-native-complete'));`)
	check("from-agent")
	write("keep-manual-edit")
	run(`rewind().click();await wait(()=>files() && document.body.innerText.includes('在对话之外发生了变化'));
 if(!files().disabled && files().getAttribute('aria-disabled')!=='true' && !files().hasAttribute('data-disabled'))throw Error('conflicted rewind enabled');
 [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='回溯').click();
 await wait(()=>!rewind() && !files() && editor()?.textContent==='rewind-native-edit');`)
	check("keep-manual-edit")
}
