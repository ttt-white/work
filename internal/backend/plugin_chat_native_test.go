//go:build roadmap_native && !plugin_native

package backend

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo"
	"ttjl/work/internal/plugins"
)

var clickNativeDraftPage func(*testing.T, *mygo.Window)

// A trusted knowledge provider and a sandboxed testing page have distinct
// permissions. Neither fixture has access to any installed user plugin.
func TestDeclarativeNativeChat(t *testing.T) {
	if os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires WORK_AUDIT_DIST")
	}
	if _, err := pluginNode(t.Context()); err != nil {
		t.Skip(err)
	}
	nativeOfflineCLI(t, "claude", `
import json,sys
from pathlib import Path
request=sys.stdin.readline()
if 'native-knowledge-query' in request:
    assert Path.cwd().name.startswith('work-plugin-model-')
    assert sys.argv[sys.argv.index('--tools')+1]==''
    text='knowledge-response'
else:
    assert 'native-selection-query' in request
    text='unselected-before choose-this-action unselected-after'
print(json.dumps(dict(type='result',subtype='success',result=text)))
`)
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
	install := func(files map[string]string) {
		t.Helper()
		dir := t.TempDir()
		for name, body := range files {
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
	install(map[string]string{
		"work-plugin.json": `{"manifestVersion":0,"pluginApi":0,"id":"probe-knowledge","name":"核验知识库","version":"1.0.0","execution":"trusted-worker","main":"worker.mjs","engines":{"work":">=0.1.0"},"capabilities":["storage:own","agent:launch","settings:own"],"settings":[{"key":"note","title":"核验资料原文","type":"string","default":"初始资料"}],"contributes":{"panels":[{"id":"chat","title":"知识库","entry":"chat.json","frame":"declarative"}]},"leftSidebar":[{"panel":"chat","title":"核验知识库"}]}`,
		"chat.json":        `{"view":"chat","extends":"work.workspace.chat@0","provider":"knowledge","title":"核验知识库"}`,
		"worker.mjs": `export function activate(work){
 let first=true,model,query,request;
 work.panels.handle('work.chat.knowledge',async input=>{
 switch(input.op){
 case 'configure':
 if(input.model?.agent!=='claude'||input.model?.model!=='default')throw Error('wrong model');
 model={...input.model,key:'choice'};
 await work.storage.set('choice',{...model,source:'work'});
 return {state:{revision:'2',model,modelLabel:'已选择离线模型'}};
 case 'state':
 if(first){first=false;return {}}
 return {state:{revision:'1',modelLabel:'请选择离线模型'}};
 case 'submit':
 if(!model)throw Error('missing model');
 query=input.query;request=input.requestId;return {generation:{prompt:'native-knowledge-query '+query}};
 case 'complete':
 if(!query||request!==input.requestId||input.text!=='knowledge-response')throw Error('wrong generation');
 return {result:{markdown:'Worker 已答复：'+query+' · '+input.text,citations:[{id:'one',title:'查看已恢复的资料',input:'read-source'}]}};
 case 'document':
 if(input.input!=='read-source')throw Error('wrong reference');
 const {settings}=await work.host.call('settings.get',{});
 return {preview:{title:'资料核验',content:'资料内容：'+settings.note}};
 default:return {};
 }
 });
 }`,
	})
	install(map[string]string{
		"work-plugin.json": `{"manifestVersion":0,"pluginApi":0,"id":"probe-drafts","name":"选区接收测试","version":"1.0.0","execution":"sandboxed-ui","engines":{"work":">=0.1.0"},"capabilities":["testing:desktop","chat:read"],"contributes":{"panels":[{"id":"desktop","title":"侧栏","entry":"panel.html","frame":"iframe"}]},"leftSidebar":[{"panel":"desktop","title":"选区接收测试","entry":"page.html"}]}`,
		"panel.html":       "<main>test</main>",
		"page.html": `<button style="position:fixed;inset:0">领取选区草稿</button><script>(async()=>{
 const take=()=>work.host.call('testing.drafts.importSelection',{kind:'desktop'});
 const auto=await take().then(()=>true,e=>String(e));
 document.querySelector('button').onclick=async event=>{
 try{const {text}=await take();const replay=await take().then(()=>true,e=>String(e));
 parent.postMessage({probeDraft:{text,replay,trusted:event.isTrusted}},'*')}
 catch(e){parent.postMessage({probeDraft:{error:String(e)}},'*')}};
 parent.postMessage({probeReady:auto},'*');
 })()</script>`,
	})
	w, run := offlineWorkWindow(t, func(info mygo.CallInfo) bool {
		switch info.Method {
		case "PluginService.List", "PluginService.Review", "PluginService.StartWorker", "PluginService.Cancel", "PluginService.Methods", "PluginService.FrameCall", "PluginService.Asset", "PluginService.DetachFrame", "PluginService.GenerateModel", "PluginService.SetSetting",
			"AppService.Chat", "AppService.StreamWorkspaceDirectory", "AppService.ListWorkspaceDirectory":
			return true
		}
		return false
	})
	id := w.ID()
	t.Cleanup(func() { s.closeWindow(id); ShutdownWindowSessions(nativeRoadmap, id) })
	// The provider intentionally suspends when its document is hidden. Let
	// WebKit deliver its real visibility events without activating the app.
	if hidden, err := w.Page().EvalContext(t.Context(), "document.hidden"); err != nil {
		t.Fatal(err)
	} else if hidden == true {
		w.SetOpacity(0.01)
		w.ShowInactive()
	}
	run(`await wait(()=>!document.hidden && $('[data-native-chat-prompt-editor]'));
 window.button=(name,root=document)=>[...root.querySelectorAll('button:not(:disabled)')].find(b=>b.textContent.trim()===name||b.getAttribute('aria-label')===name);
 window.clickRail=async name=>(await wait(()=>$('[data-app-rail-item="'+name+'"]'))).click();
 window.chat=()=>$('[data-plugin-renderer="declarative-chat"]');
 window.ask=async (root,text)=>{const editor=await wait(()=>[...root.querySelectorAll('[data-native-chat-prompt-editor]')].find(e=>e.isContentEditable&&e.getClientRects().length));
 editor.focus();document.execCommand('insertText',false,text);(await wait(()=>button('发送',root))).click()};
 window.list=()=>mygo.call('PluginService.List');
 const {installed,project,identity,epoch}=await list();
 const {key,hash}=installed.find(i=>i.current.manifest.key==='local.probe-knowledge').current.manifest;
 const ref={key,hash,project,identity,epoch};
 const approval=await mygo.call('PluginService.Review',ref,{kind:'worker'});
 await mygo.call('PluginService.StartWorker',ref,approval.id);`)
	run(`await clickRail('plugins');
 (await wait(()=>$('[data-plugin-key="local.probe-knowledge"] [data-plugin-row-name]'))).click();
 window.note=()=>$('[data-plugin-details="local.probe-knowledge"] [aria-label="核验资料原文"]');
 const field=await wait(note);
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'从草稿恢复的资料');
 field.dispatchEvent(new Event('input',{bubbles:true}));
 await wait(()=>button('保存',$('[data-plugin-details="local.probe-knowledge"]')));
 await clickRail('workspaces');await wait(()=>!note());
 await clickRail('activity');(await wait(()=>button('草稿与恢复'))).click();
 (await wait(()=>[...document.querySelectorAll('[role="dialog"] button')].find(b=>b.textContent.includes('插件设置')&&b.textContent.includes('从草稿恢复的资料')))).click();
 (await wait(()=>button('恢复草稿'))).click();
 await wait(()=>note()?.value==='从草稿恢复的资料');
 (await wait(()=>button('保存',$('[data-plugin-details="local.probe-knowledge"]')))).click();
 await wait(()=>button('重置 核验资料原文'));
 if((await list()).installed.find(i=>i.current.manifest.key==='local.probe-knowledge').settings.note!==JSON.stringify('从草稿恢复的资料'))throw Error('wrong host setting');
 (await wait(()=>button('关闭设置'))).click();`)
	t.Log("restored the plugin setting from the recovery center, saved it in the real host and read it back")
	run(`await clickRail('panel:local.probe-knowledge/chat');
 await wait(()=>chat()?.textContent.includes('聊天 provider 未返回配置'));
 button('重试',chat()).click();
 (await wait(()=>button('请选择离线模型',chat()))).click();
 (await wait(()=>$('[data-agent-launch-picker] [role="option"]'))).click();
 $('[data-agent-launch-picker] input')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
 await wait(()=>button('已选择离线模型',chat()));
 await ask(chat(),'查找草稿证据');
 await wait(()=>chat().innerText.includes('Worker 已答复：查找草稿证据 · knowledge-response'));
 (await wait(()=>button('查看已恢复的资料',chat()))).click();
 await wait(()=>$('[role="dialog"] pre')?.innerText==='资料内容：从草稿恢复的资料');
 (await wait(()=>button('关闭',$('[role="dialog"]')))).click();
 await wait(()=>!$('[role="dialog"]'));
 button('清空对话',chat()).click();await wait(()=>!chat().innerText.includes('查找草稿证据'));
 await clickRail('workspaces');`)
	t.Log("declarative chat: retried missing configuration, selected model, saw Worker-verified response and recovered source, cleared transcript")
	if clickNativeDraftPage == nil {
		t.Log("selection handoff requires a native click driver")
		return
	}
	run(`await wait(()=>!chat()?.getClientRects().length);
 await ask(await wait(()=>$('[data-active-group]')),'native-selection-query');
 const root=await wait(()=>[...document.querySelectorAll('[data-native-chat-quote-source]')].find(el=>el.innerText.includes('choose-this-action')));
 const tree=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);let node;
 while(node=tree.nextNode()){if(node.nodeValue.includes('choose-this-action'))break}
 const range=document.createRange();const start=node.nodeValue.indexOf('choose-this-action');
 range.setStart(node,start);range.setEnd(node,start+'choose-this-action'.length);
 const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
 const rect=range.getBoundingClientRect();
 node.parentElement.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:rect.x+3,clientY:rect.y+3}));
 const item=await wait(()=>[...document.querySelectorAll('[role="menuitem"],button')].find(b=>b.textContent.includes('作为测试草稿')));
 addEventListener('message',e=>{if(e.source!==$('#plugin-page iframe')?.contentWindow)return;
 if(e.data?.probeDraft)window.receipt=e.data.probeDraft;if(e.data?.probeReady)window.autoload=e.data.probeReady});
 item.click();await wait(()=>window.autoload);
 if(!String(autoload).includes('请在可见的本机测试整页中点击操作'))throw Error(String(autoload));`)
	clickNativeDraftPage(t, w)
	run(`await wait(()=>window.receipt);
 if(!receipt.trusted||receipt.text!=='choose-this-action'||!String(receipt.replay).includes('请在回复中选中文字'))throw Error(JSON.stringify(receipt));`)
	t.Log("the isolated testing iframe received only the selected reply fragment; a repeated import was rejected")
}
