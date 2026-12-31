//go:build roadmap_native && !plugin_native

package backend

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo"
	"ttjl/work/internal/plugins"
)

// Exercise actual Node workers in the native test profile. The worker call
// and renderer-to-PTY transfer are production code; only the model is local.
func TestPluginNativeOfflineAgent(t *testing.T) {
	if os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires WORK_AUDIT_DIST")
	}
	if _, err := pluginNode(t.Context()); err != nil {
		t.Skip(err)
	}
	nativeOfflineCLI(t, "claude", `
import json, os, signal, sys, tty
from pathlib import Path
signal.alarm(30)
if os.isatty(0):
    tty.setraw(0)
    assert 'launch-native' not in ' '.join(sys.argv)
    os.write(1, '\x1b[?2004h❯\u00a0'.encode())
    buf=b''
    while not buf.endswith(b'\x1b[201~'):
        buf+=os.read(0,4096)
    assert buf==b'\x1b[200~launch-native\nline  two\x1b[201~'
    os.write(1,b'[Pasted text #1 +2 lines]')
    Path('launch-received').write_text('ok')
    signal.pause()
else:
    assert Path.cwd().name.startswith('work-plugin-model-')
    assert sys.argv[sys.argv.index('--tools')+1]=='Read,Grep,Glob'
    assert sys.argv[sys.argv.index('--permission-mode')+1]=='dontAsk'
    request=sys.stdin.readline()
    assert 'generate-native' in request
    text='X'*270000 if 'generate-native-long' in request else 'generated'
    with Path(sys.argv[0]).with_name('cwd').open('a') as report:
        print(os.getcwd(),file=report)
    print(json.dumps(dict(type='result',subtype='success',result=text)))
`)
	receipt := filepath.Join(filepath.Dir(agentCommand(t.Context(), "claude", "").Path), "cwd")
	launch := filepath.Join(nativeRoadmap.Projects.Current, "launch-received")
	t.Cleanup(func() { os.Remove(launch) })
	s := nativeRoadmap.plugins
	s.mu.Lock()
	err := s.openLocked()
	oldCheck, oldSignal := s.db.AutoCheck, s.changed
	s.db.AutoCheck = false
	s.changed = func() { _ = PluginsChanged.Broadcast(true) }
	s.mu.Unlock()
	t.Cleanup(func() { s.mu.Lock(); s.db.AutoCheck = oldCheck; s.changed = oldSignal; s.mu.Unlock() })
	if err != nil {
		t.Fatal(err)
	}
	install := func(manifest, source string) {
		t.Helper()
		dir := t.TempDir()
		for name, body := range map[string]string{"work-plugin.json": manifest, "worker.mjs": source, "panel.html": "<p>Offline</p>"} {
			if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
				t.Fatal(err)
			}
		}
		m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir}).Manifest
		t.Cleanup(func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			s.stopLocked(m.Key)
			if err := s.manageLocked(m.Key, m.Hash, "uninstall"); err != nil {
				t.Error(err)
			}
		})
	}
	install(`{"manifestVersion":0,"pluginApi":0,"id":"probe-agent","name":"Probe Agent","version":"1.0.0","engines":{"work":">=0.1.0"},"execution":"trusted-worker","main":"worker.mjs","capabilities":["agent:launch"],"contributes":{"commands":[{"id":"invalid","title":"Invalid"},{"id":"launch","title":"Launch"}]}}`, `
 export function activate(work){
 const start=prompt=>work.host.call('agent.launch',{agent:'claude',prompt});
 work.commands.register('invalid',()=>start('bad\x01control'));
 work.commands.register('launch',async()=>{
 const result=await start(' launch-native\r\nline\ttwo ');
 if(!result.terminalId?.startsWith('pty-'))throw Error('no new PTY');
 });
 }`)
	install(`{"manifestVersion":0,"pluginApi":0,"id":"probe-generate","name":"Probe Generate","version":"1.0.0","engines":{"work":">=0.1.0"},"execution":"trusted-worker","main":"worker.mjs","service":{"scope":"application","protocol":0},"capabilities":["storage:own","agent:launch"],"contributes":{"panels":[{"id":"probe","title":"Probe","entry":"panel.html"}]}}`, `
 export function activate(work){
 work.service.status(()=>({active:0}));
 work.panels.handle('generate',async prompt=>{
 const {output,truncated}=await work.host.call('execution.generate',{task:{agent:'claude',allowEdits:true},prompt});
 return {length:output.length,head:output.slice(0,9),truncated};
 });
 }`)
	w, run := offlineWorkWindow(t, func(info mygo.CallInfo) bool {
		switch info.Method {
		case "PluginService.List", "PluginService.Review", "PluginService.StartWorker", "PluginService.Command", "PluginService.RunTerminal", "PluginService.Cancel", "PluginService.Methods", "PluginService.FrameCall",
			"AppService.TerminalResize", "AppService.TerminalAttach", "AppService.TerminalWrite", "AppService.TerminalClose":
			return true
		}
		return false
	})
	id := w.ID()
	t.Cleanup(func() { s.closeWindow(id); ShutdownWindowSessions(nativeRoadmap, id) })
	run(`await wait(()=>$('[data-native-chat-prompt-editor]'));
 window.plugin=(op,...args)=>mygo.call('PluginService.'+op,...args);
 const start=async key=>{
 const {installed,project,identity,epoch}=await plugin('List');
 const item=installed.find(i=>i.current.manifest.key===key);
 const ref={key,hash:item.current.manifest.hash,project,identity,epoch};
 const review=await plugin('Review',ref,{kind:'worker'});
 await plugin('StartWorker',ref,review.id);
 return ref};
 window.agentRef=await start('local.probe-agent');
 window.genRef=await start('local.probe-generate');
 const instance='native-application-panel';
 await plugin('Methods',genRef,'panels','probe',instance);
 window.generate=async input=>JSON.parse(await plugin('FrameCall',genRef,'panels',instance,'plugin.request',JSON.stringify({name:'generate',input}))).output;
 try{await generate('    ');throw Error('accepted empty prompt')}catch(e){if(!String(e).includes('模型输入无效'))throw e}
 const normal=await generate('generate-native');
 if(normal.head!=='generated'||normal.length!==9||normal.truncated!==false)throw Error(JSON.stringify(normal));
 const long=await generate('generate-native-long');
 if(long.head!=='XXXXXXXXX'||long.length!==262144||long.truncated!==true)throw Error(JSON.stringify(long));`)
	data, err := os.ReadFile(receipt)
	if err != nil {
		t.Fatal(err)
	}
	dirs := strings.Split(strings.TrimSpace(string(data)), "\n")
	if len(dirs) != 2 || dirs[0] == dirs[1] {
		t.Fatalf("expected two distinct temporary directories, got %q", dirs)
	}
	for _, dir := range dirs {
		if _, err := os.Stat(dir); !os.IsNotExist(err) {
			t.Fatalf("generated directory was not removed: %q: %v", dir, err)
		}
	}
	t.Log("execution.generate: invalid input refused; read-only provider received two separate, cleaned temporary directories; short and truncated results verified")
	run(`const invoke=async command=>plugin('Command',(await plugin('Review',agentRef,{kind:'command',command})).id);
 try{await invoke('invalid');throw Error('invalid prompt accepted')}catch(e){if(!String(e).includes('控制符'))throw e}
 await invoke('launch');
 await wait(()=>document.body.innerText.includes('已填入 Claude 草稿'),10000);`)
	if data, err := os.ReadFile(launch); err != nil || string(data) != "ok" {
		t.Fatalf("missing launch receipt: %q %v", data, err)
	}
	t.Log("agent.launch: rejected a control character, resolved default model, returned a PTY ID and delivered a normalized, unsent draft")
}
