//go:build plugin_native

package backend

import (
	"encoding/json"
	"testing"
)

// The bundled SDK panel is sandboxed. Use the WebView's test preload in the
// child document to exercise the original controls without changing the SDK
// bytes, frame permissions or bridge implementation.
const sdkFramePreload = `
 if (self !== top) {
   addEventListener('message', event => {
     if (event.source !== parent || event.data?.type !== 'work-test-sdk' || !event.ports[0]) return;
     const root = document.documentElement, area = document.querySelector('textarea');
     const save = document.querySelector('button#save');
     if (event.data.action === 'edit' && area && !area.disabled) {
       Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(area,event.data.value);
       area.dispatchEvent(new Event('input',{bubbles:true}));
     }
     if (event.data.action === 'save') save?.click();
     event.ports[0].postMessage({
       scheme:root.style.colorScheme, material:root.dataset.workMaterial,
       background:getComputedStyle(root).getPropertyValue('--work-background').trim(),
       value:area?.value, ready:!!area && !area.disabled, status:document.querySelector('[role="status"]')?.textContent,
       textarea:area?.dataset.slot, button:save?.dataset.slot, canSave:!!save&&!save.disabled,
     });
   });
 }`

const sdkPalette = `
 const root = document.documentElement;
 const hostColor = () => getComputedStyle(root).getPropertyValue('--background').trim();
 const material = () => root.hasAttribute('data-work-opaque') || root.dataset.workTransparency==='reduced' ? undefined : root.dataset.workMaterial;
 if (root.dataset.workMaterial!=='liquid') throw Error('Expected the default liquid theme');
 const changeTheme = async scheme => {
   const button = () => $(scheme === 'dark' ? '[aria-label="切换到深色主题"]' : '[aria-label="切换到浅色主题"]');
   await until(button);
   const old = hostColor();
   button().click();
   await until(() => root.classList.contains('dark') === (scheme === 'dark') && hostColor() && hostColor() !== old);
 };
`

const sdkReactTheme = sdkPalette + `
 const host = initial.getRootNode().host;
 const view = initial.closest('[data-work-react-root]');
 await until(()=> host.scrollHeight > host.clientHeight + 40);
 let scrolled=false;
 host.addEventListener('scroll',()=>{scrolled=true},{once:true});
 host.scrollTop = 40;
 await until(()=>scrolled);
 const scroll = host.scrollTop;
 if (scroll < 1) throw Error('React menu was not scrollable');
 for (const scheme of ['dark','light']) {
   await changeTheme(scheme);
   await until(()=>view.classList.contains(scheme) && host.style.colorScheme===scheme &&
     view.dataset.workMaterial===material() && getComputedStyle(note()).getPropertyValue('--work-background').trim()===hostColor());
   if(note()!==initial || initial.value!=='保留 React 草稿' || host.scrollTop!==scroll) throw Error('lost React draft or scroll');
 }
`

// Use the output directory of a standalone, unpacked SDK build.
func verifySDKPanel(t *testing.T, run func(string) any, path string) {
	t.Helper()
	folder, _ := json.Marshal(path)
	t.Log(run(sdkPalette + `
 const stage = await mygo.call('PluginService.Inspect',{kind:'folder',path:` + string(folder) + `},'','');
 const {key,hash} = stage.release.manifest;
 if (key!=='local.quick-note') throw Error('Expected SDK quick-note');
 await mygo.call('PluginService.Install',stage.id,true);
 $('[data-plugin-details] button[aria-label="返回插件"]')?.click();
 const row = () => $('[data-plugin-key="local.quick-note"] [data-plugin-row-name]');
 await until(row);
 row().click();
 const open = () => [...document.querySelectorAll('[data-plugin-details] button')].find(b=>b.textContent==='打开面板'&&!b.disabled);
 await until(open);
 open().click();
 const iframe = () => $('[data-plugin-surface="panels"] iframe');
 await until(iframe);
 const frame = iframe();
 const probe = (node,action,value) => new Promise(resolve => {
   const channel = new MessageChannel();
   const finish = data => {channel.port1.close(); resolve(data)};
   const timer = setTimeout(()=>finish({}),200);
   channel.port1.onmessage = e => {clearTimeout(timer);finish(e.data)};
   node.contentWindow.postMessage({type:'work-test-sdk',action,value},'*',[channel.port2]);
 });
 const check = async (node, test) => {
   let got;
   for(let i=0;i<45;i++){
     got=await probe(node,'read');
     if(test(got))return got;
     await new Promise(resolve=>setTimeout(resolve,40));
   }
   throw Error('SDK '+test+': '+JSON.stringify(got)+' host='+hostColor()+' '+JSON.stringify(issues));
 };
 const draft='离线面板\n切换主题仍保留';
 const match = (s,scheme) => s.ready && s.scheme===scheme && s.material===material() && s.background===hostColor();
 const before=await check(frame,s=>match(s,'light'));
 if(before.textarea!=='textarea'||before.button!=='button'||before.canSave)throw Error('unexpected SDK controls '+JSON.stringify(before));
 await probe(frame,'edit',draft);
 await check(frame,s=>s.canSave && s.value===draft);
 const palettes = [];
 for(const scheme of ['dark','light']){
   await changeTheme(scheme);
   const state = await check(frame,s=>match(s,scheme));
   if(iframe()!==frame||state.value!==draft||!state.canSave)throw Error('SDK remounted or lost edits');
   palettes.push([state.scheme,state.material,state.background]);
 }
 await probe(frame,'save');
 await check(frame,s=>s.status==='已保存到本机'&&!s.canSave);
 const menu = () => $('[data-app-rail-item="panel:local.quick-note/notes"]');
 await until(menu);
 menu().click();
 const page = () => $('#plugin-page iframe');
 await until(page);
 await check(page(),s=>s.ready && s.value===draft);
 await mygo.call('PluginService.Manage',key,hash,'uninstall');
 await until(()=>!frame.isConnected && !page() && !menu());
 if(issues.length) throw Error(JSON.stringify(issues));
 return 'verified offline SDK components, live theme, draft, save, independent page restore and removal: '+JSON.stringify(palettes);
 `))
}
