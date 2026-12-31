//go:build roadmap_native && !plugin_native && darwin

package backend

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

// Only report a match for the disposable fixture. Never return other Finder
// paths or close windows that existed before the test (including reused tabs).
func nativeFinderProbe(t *testing.T, file string, action string, existing string) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	const script = `on run args
 set mode to item 1 of args
 set expectedFolder to POSIX file (item 2 of args) as alias
 set expectedItem to POSIX file (item 3 of args) as alias
 set originalIDs to item 4 of args
 tell application "Finder"
  if mode is "initial" then
   set oldIDs to ","
   repeat with winID in (get id of every Finder window)
    set oldIDs to oldIDs & (winID as text) & ","
   end repeat
   return oldIDs
  end if
  set state to "no matching folder"
  repeat 60 times
   try
    set win to front Finder window
    if (POSIX path of (target of win as alias)) is (POSIX path of expectedFolder) then
     set state to "folder matched"
     set selectionNow to selection as alias list
     if (count of selectionNow) is 1 and (POSIX path of (item 1 of selectionNow)) is (POSIX path of expectedItem) then
      set state to "selection matched"
      set matchedID to (id of win as text)
      if originalIDs does not contain ("," & matchedID & ",") then
       if (POSIX path of (target of Finder window id (matchedID as integer) as alias)) is (POSIX path of expectedFolder) then close Finder window id (matchedID as integer)
      end if
      return "matched"
     end if
    end if
   on error number errorCode
    set state to "Finder error " & (errorCode as text)
   end try
   delay 0.1
  end repeat
  return state
 end tell
end run`
	cmd := exec.CommandContext(ctx, "/usr/bin/osascript", "-", action, filepath.Dir(file), file, existing)
	cmd.Stdin = strings.NewReader(script)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("Finder check: %v %.220s", err, out)
	}
	return strings.TrimSpace(string(out))
}

func TestNativeFinderReveal(t *testing.T) {
	if os.Getenv("WORK_TEST_FINDER") != "1" || os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires WORK_TEST_FINDER=1, existing Finder automation permission and WORK_AUDIT_DIST")
	}
	project := nativeRoadmap.Projects.Current
	const name = "定位 project.txt"
	file := filepath.Join(project, name)
	if err := os.WriteFile(file, []byte("project"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Remove(file) })
	link := filepath.Join(project, "alias.txt")
	if err := os.Symlink(name, link); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Remove(link) })
	bin := t.TempDir()
	const cli = `#!/bin/sh
set -eu
IFS= read -r request
case "$request" in *finder-check*) ;; *) exit 1 ;; esac
case "$ORCA_CHAT_SCRATCH_DIR" in */work-roadmap-*/chat-scratch/*) ;; *) exit 1 ;; esac
echo "conversation" > "$ORCA_CHAT_SCRATCH_DIR/result.txt"
printf '{"type":"result","subtype":"success","result":"[临时产物](%s/result.txt)"}\n' "$ORCA_CHAT_SCRATCH_DIR"
`
	if err := os.WriteFile(filepath.Join(bin, "claude"), []byte(cli), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+":/usr/bin:/bin")
	if agentCommand(t.Context(), "claude", project).Path != filepath.Join(bin, "claude") {
		t.Fatal("unexpected chat executable")
	}
	existing := nativeFinderProbe(t, file, "initial", "")
	if !strings.HasPrefix(existing, ",") {
		t.Fatal("could not capture existing window IDs")
	}
	_, run := offlineWorkWindow(t, func(call mygo.CallInfo) bool {
		switch call.Method {
		case "AppService.ListWorkspaceDirectory", "AppService.StreamWorkspaceDirectory", "AppService.Chat", "AppService.ResolveConversationItem", "AppService.ReadConversationFile":
			return true
		case "AppService.RevealWorkspaceItem":
			return normalizedLinkPath(call.Args[0].(string)) == normalizedLinkPath(project) && call.Args[1] == name
		case "AppService.OpenConversationItem":
			return call.Args[1] == "result.txt" && call.Args[2] == true
		}
		return false
	})
	run(`const toggle=await wait(()=>$('[data-left-view="files"]'));
 if(!$('[role="tree"][aria-label="工作区文件"]')?.getClientRects().length)toggle.click();
 const reveal=()=>[...document.querySelectorAll('[role="menuitem"]')].find(i=>i.textContent.includes('在 Finder 中显示'));
 const alias=await wait(()=>$('[data-tree-file="alias.txt"]'));
 alias.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}));
 if(!(await wait(reveal)).disabled)throw Error('alias reveal enabled');
 reveal().dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'Escape'}));
 await wait(()=>!reveal());
 const item=await wait(()=>$('[data-tree-file="定位 project.txt"]'));
 item.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}));
 (await wait(reveal)).click();`)
	if got := nativeFinderProbe(t, file, "verify", existing); got != "matched" {
		t.Fatal("project file", got)
	}
	t.Log("Explorer disabled reveal for a symlink and Finder selected exactly the regular file in its temporary project")
	run(`const editor=await wait(()=>$('[data-native-chat-prompt-editor]'));
 editor.focus();document.execCommand('insertText',false,'finder-check');
 (await wait(()=>$('button[aria-label="发送"]:not(:disabled)'))).click();
 const link=await wait(()=>[...document.querySelectorAll('[data-file-action-link]')].find(el=>el.textContent.includes('临时产物')));
 link.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,metaKey:true}));
 await wait(()=>$('[data-conversation-preview="result.txt"]'));`)
	matches, err := filepath.Glob(filepath.Join(filepath.Dir(nativeRoadmap.Projects.File), "chat-scratch", "*", "result.txt"))
	if err != nil || len(matches) != 1 {
		t.Fatal("expected one scratch file")
	}
	chat := matches[0]
	const revealChat = `(await wait(()=>$('[data-conversation-preview="result.txt"] button[aria-label="在文件管理器中显示"]'))).click();`
	if err = os.Remove(chat); err != nil {
		t.Fatal(err)
	}
	run(revealChat + `await wait(()=>document.body.textContent.includes('无法显示此文件'));`)
	if err = os.WriteFile(chat, []byte("conversation"), 0600); err != nil {
		t.Fatal(err)
	}
	run(revealChat)
	if got := nativeFinderProbe(t, chat, "verify", existing); got != "matched" {
		t.Fatal("chat file", got)
	}
	t.Log("Read-only chat preview reported missing item, then Finder selected the restored file in this conversation's scratch directory")
}
