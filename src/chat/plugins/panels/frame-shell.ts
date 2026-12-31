import PLUGIN_FRAME_DOCUMENT_SCRIPT from '../../../../internal/pluginwindow/bridge/document.js.txt?raw';
import hostScript from '../../../../internal/plugins/protocol/host.js?raw';
import { panelAPIVersion } from './panel-host';
import { maxPageState, type PageState } from './page-memory';

// Executed only in the opaque-origin iframe, before any plugin markup. Hand
// the parent a private port. The frame receives no MyGo bindings or host IDs.
const bridge = String.raw`
(function(C){
  'use strict';
  /*__HOST__*/
  for(const name of ['RTCPeerConnection','webkitRTCPeerConnection','open']){
    try{Object.defineProperty(window,name,{value:undefined,writable:false,configurable:false})}catch{}
  }
  window.navigation?.addEventListener('navigate',e=>{if(e.cancelable)e.preventDefault()});
  window.addEventListener('click',e=>{if(e.target?.closest?.('a[href]'))e.preventDefault()},true);
  window.addEventListener('submit',e=>e.preventDefault(),true);
  const channel=new MessageChannel(),port=channel.port1;
  const listeners=new Map(),pending=new Map(),subscriptions=new Set();
  const E={editorDocument:'editor.document',editorMerges:'editor.merges',editorSubscribed:'editor.subscribed',editorViewState:'editor.viewState'};
  let seq=0,helloSeen=false,latest=null,viewState=null;
  const waiting=[],starting=[];
  function on(name,fn){
    if(typeof fn!=='function')throw new TypeError('invalid listener');
    const rows=listeners.get(name)||new Set();rows.add(fn);listeners.set(name,rows);
    if(['workspace.changed','agent.status.changed','editor.typography.changed'].includes(name)&&!subscriptions.has(name)){
      subscriptions.add(name);
      void call('events.subscribe',{event:name}).catch(()=>subscriptions.delete(name));
    }
    return Object.freeze({dispose:()=>rows.delete(fn)});
  }
  async function emit(name,payload){await Promise.all(Array.from(listeners.get(name)||[],fn=>fn(payload)))}
  function post(message){port.postMessage({...message,context:C.nonce})}
  function has(method){return C.methods.includes(method)||C.panelMethods.includes(method)}
  // A linked model can start once during the actual submit gesture. Do not
  // carry the browser's activation window over to timers or background work.
  let submitEvent=null;
  const submit=e=>{
    if(!e.isTrusted||e.isComposing||e.repeat||(e.type==='keydown'&&e.key!=='Enter'))return;
    submitEvent=e;
    setTimeout(()=>{if(submitEvent===e)submitEvent=null},0);
  };
  window.addEventListener('click',submit,true);
  window.addEventListener('keydown',submit,true);
  function call(method,params={},opts={}){
    if(!has(method))return Promise.reject(new Error('Unsupported method '+method));
    if(opts?.signal?.aborted||pending.size>=32)return Promise.reject(new Error('Cancelled or busy'));
    if(method==='model.begin'||method==='model.pick'||method==='project.select'||method==='directory.select'||method==='directory.remove'){
      if(!submitEvent?.eventPhase)return Promise.reject(new Error('请在插件面板中主动操作'));
      submitEvent=null;
    }
    const id=++seq;
    return new Promise((ok,fail)=>{
      const cancel=error=>{
        post({kind:'cancel',id});
        done({error});
      };
      const stop=()=>cancel('Cancelled');
      const timeout=setTimeout(()=>cancel('Host timed out'),method==='model.generate'||method==='model.pick'||method==='project.select'||method==='directory.select'||method==='directory.remove'||method==='worklog.generate'||method==='worklog.export'||method==='testing.desktop.select'||method.startsWith('testing.')?300000:method==='plugin.request'?125000:30000);
      function done(reply){
        pending.delete(id);clearTimeout(timeout);opts?.signal?.removeEventListener('abort',stop);
        if(reply.error)fail(Object.assign(new Error(reply.error),{name:reply.cancelled?'AbortError':reply.error==='Host timed out'?'TimeoutError':'Error'}));else ok(reply.result);
      }
      if(method==='model.generate' && typeof opts?.onDelta==='function')done.delta=opts.onDelta;
      pending.set(id,done);opts?.signal?.addEventListener('abort',stop,{once:true});
      try{post({kind:'req',id,method,params})}catch(e){done({error:e.message})}
    });
  }
  let visible=true, savedState=C.state, changed=false, stateTimer=0, scroll=C.scroll;
  const flushState=()=>{
    if(!stateTimer)return;
    clearTimeout(stateTimer);stateTimer=0;
    // Scroll notifications must not repeatedly copy large drafts across the port.
    post({kind:'evt',event:'page.state',data:changed?savedState:undefined,scroll});
    changed=false;
  };
  const queueState=()=>{if(!stateTimer)stateTimer=setTimeout(flushState,120)};
  const pageState=C.pageMemory ? Object.freeze({
    get:()=>JSON.parse(savedState),
    set(value){
      const text=JSON.stringify(value);
      if(!text || text.length>C.maxState)throw new Error('菜单临时状态过大');
      if(text!==savedState){savedState=text;changed=true;queueState()}
    }
  }) : null;
  function restoreScroll(){
    if(!pageState || !scroll || !visible || scrollY===scroll)return;
    // An async UI can mount after the load event. Stop trying when the user
    // scrolls, the view is hidden, or the original position is reachable.
    const target=scroll;
    const restore=()=>{
      if(!visible || scroll!==target || scrollY===target)return true;
      if(document.documentElement.scrollHeight-innerHeight<target)return false;
      window.scrollTo(0,target);
      return true;
    };
    if(restore())return;
    const observer=new ResizeObserver(()=>{if(restore())stop()});
    const timer=setTimeout(stop,2000);
    function stop(){clearTimeout(timer);observer.disconnect()}
    observer.observe(document.body);
  }
  if(pageState){
    window.addEventListener('scroll',()=>{
      // Chromium can report a spurious zero when the parent hides the iframe,
      // before the visibility notification reaches this port.
      if(!visible || scroll===scrollY || (!scrollY && !document.body?.scrollHeight))return;
      scroll=scrollY;queueState();
    },{passive:true});
    if(scroll>0) window.addEventListener('load',()=>requestAnimationFrame(restoreScroll),{once:true});
  }
  const work={api:Object.freeze(C.api),locale:'zh-CN',surface:C.surface,on,
    get visible(){return visible},...(pageState?{pageState}:{}),
    host:createPluginHost(has,call,{get reviewsTestRuns(){
      return C.surface==='page'&&C.methods.includes('testing.runs.start')&&
        ['testing.trial.status','testing.desktop.select','testing.api.debug','testing.capture.start'].some(m=>C.methods.includes(m));
    }}),
    plugin:Object.freeze({
      request:async(name,input,options)=>(await call('plugin.request',{name,input},options)).output,
      on:(name,fn)=>on('post:'+name,fn),
    }),
    storage:Object.freeze({
      get:async key=>(await call('storage.get',{key})).value,
      keys:async()=>(await call('storage.keys')).keys,
      set:async(key,value)=>{await call('storage.set',{key,value})},
      delete:async key=>{await call('storage.delete',{key})},
      onDidChange:fn=>on('storage.changed',fn),
    }),
    settings:Object.freeze({
      get:async key=>{const {settings}=await call('settings.get');return key===undefined?settings:settings[key]},
      set:async(key,value)=>{await call('settings.set',{key,value})},
      onDidChange:fn=>on('settings.changed',fn),
    }),
  };
  /*__DOCUMENT__*/
  let appliedTokens=[];
  function theme(data){
    document.documentElement.classList.remove('light','dark');
    document.documentElement.classList.add(data.colorScheme);
    document.documentElement.style.colorScheme=data.colorScheme;
    if(data.material)document.documentElement.dataset.workMaterial=data.material;
    else delete document.documentElement.dataset.workMaterial;
    for(const key of appliedTokens)if(!(key in data.tokens))document.documentElement.style.removeProperty(key);
    appliedTokens=Object.keys(data.tokens);
    for(const [k,v] of Object.entries(data.tokens))document.documentElement.style.setProperty(k,v);
    void emit('theme',{colorScheme:data.colorScheme});
  }
  port.onmessage=async({data:m})=>{
    if(m.kind==='projectChanging'){
      clearTimeout(stateTimer);stateTimer=0;changed=false;
      C.methods=[];
      for(const done of Array.from(pending.values()))done({error:'工作区项目已切换'});
      await emit('work.projectChanging');
      return;
    }
    if(m.kind==='projectChanged'){
      C.nonce=m.nonce;C.methods=m.methods;savedState=m.state;scroll=0;
      for(const name of subscriptions){
        void call('events.subscribe',{event:name}).catch(()=>{});
      }
      await emit('work.projectChanged');
      return;
    }
    if(m.kind==='evt'&&m.event==='visibility.changed'){
      visible=m.payload.visible;
      if(!visible)flushState();
      else if(scroll>0)requestAnimationFrame(restoreScroll);
    }
    if(m.kind==='panelMethods'){
      if(JSON.stringify(C.panelMethods)!==JSON.stringify(m.methods)){
        C.panelMethods=m.methods;
        await emit('host.methodsChanged');
      }
      return;
    }
    if(m.kind==='delta'){
      if(typeof m.text==='string')pending.get(m.id)?.delta?.(m.text);
      return;
    }
    if(m.kind==='res')return pending.get(m.id)?.(m);
    if(m.kind==='req'){
      try{await emit(m.method,m.params);post({kind:'res',id:m.id})}
      catch(e){post({kind:'res',id:m.id,error:String(e?.message||e)})}
      return;
    }
    if(m.event==='hello'){
      theme(m.payload.theme);helloSeen=true;
      if(m.payload.doc){latest=Object.freeze(m.payload.doc);waiting.splice(0).forEach(resolve=>resolve(latest));start();await emit(E.editorDocument,latest)}
    }else if(m.event==='theme')theme(m.payload);
    else await emit(m.event,m.payload);
  };
  if(C.surface==='editor')window.addEventListener('keydown',e=>{
    if((e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey&&!e.repeat&&e.key.toLowerCase()==='s'){
      e.preventDefault();post({kind:'evt',event:'editor.save'});
    }
  },true);
  Object.defineProperty(window,'work',{value:Object.freeze(work),writable:false,configurable:false});
  window.addEventListener('pagehide',()=>post({kind:'evt',event:'page.closed'}),{once:true});
  parent.postMessage({protocol:C.api.protocol,nonce:C.nonce},'*',[channel.port2]);
})(/*__CONFIG__*/);
`;
export function frameHTML(
  html: string,
  methods: string[],
  nonce: string,
  surface: 'editor' | 'page' | 'panel',
  panelMethods: string[] = [],
  state?: PageState,
) {
  const csp =
    "default-src 'none'; connect-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  const config = {
    api: panelAPIVersion,
    nonce,
    surface,
    panelMethods,
    methods: surface === 'editor' ? [...methods, 'editor.applyEdit'] : methods,
    pageMemory: !!state,
    state: state?.getSerialized() ?? 'null',
    scroll: state?.getScroll() ?? 0,
    maxState: maxPageState,
    viewStateMaxChars: 16384,
    editor: { applyEdit: 'editor.applyEdit', flush: 'editor.flush' },
  };
  const script = bridge
    .replace('/*__HOST__*/', () => hostScript.replace(/^export /, ''))
    .replace('/*__DOCUMENT__*/', () => PLUGIN_FRAME_DOCUMENT_SCRIPT)
    .replace('/*__CONFIG__*/', () => JSON.stringify(config).replaceAll('<', '\\u003c'));
  return (
    '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    csp +
    '"><meta name="referrer" content="no-referrer"><meta http-equiv="x-dns-prefetch-control" content="off"><script>' +
    script +
    '</script></head>' +
    html
  );
}
