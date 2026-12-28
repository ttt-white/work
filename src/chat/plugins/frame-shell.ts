import PLUGIN_FRAME_DOCUMENT_SCRIPT from '../../../internal/pluginwindow/bridge/document.js.txt?raw';
import { panelAPIVersion } from './panel-host';

// Executed only in the opaque-origin iframe, before any plugin markup. Hand
// the parent a private port. The frame receives no MyGo bindings or host IDs.
const bridge = String.raw`
(function(C){
  'use strict';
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
  function post(message){port.postMessage(message)}
  function has(method){return C.methods.includes(method)||C.panelMethods.includes(method)}
  function call(method,params={},opts={}){
    if(!has(method))return Promise.reject(new Error('Unsupported method '+method));
    if(opts?.signal?.aborted||pending.size>=32)return Promise.reject(new Error('Cancelled or busy'));
    const id=++seq;
    return new Promise((ok,fail)=>{
      const stop=()=>done({error:'Cancelled'});
      const timeout=setTimeout(()=>done({error:'Host timed out'}),method==='worklog.generate'||method==='worklog.export'?300000:method==='plugin.request'?125000:30000);
      function done(reply){
        pending.delete(id);clearTimeout(timeout);opts?.signal?.removeEventListener('abort',stop);
        if(reply.error)fail(new Error(reply.error));else ok(reply.result);
      }
      pending.set(id,done);opts?.signal?.addEventListener('abort',stop,{once:true});
      try{post({kind:'req',id,method,params})}catch(e){done({error:e.message})}
    });
  }
  const work={api:Object.freeze(C.api),locale:'zh-CN',surface:C.surface,on,
    host:Object.freeze({call,has}),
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
    for(const key of appliedTokens)if(!(key in data.tokens))document.documentElement.style.removeProperty(key);
    appliedTokens=Object.keys(data.tokens);
    for(const [k,v] of Object.entries(data.tokens))document.documentElement.style.setProperty(k,v);
    void emit('theme',{colorScheme:data.colorScheme});
  }
  port.onmessage=async({data:m})=>{
    if(m.kind==='panelMethods'){
      if(JSON.stringify(C.panelMethods)!==JSON.stringify(m.methods)){
        C.panelMethods=m.methods;
        await emit('host.methodsChanged');
      }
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
  parent.postMessage({protocol:'work.plugin.1',nonce:C.nonce},'*',[channel.port2]);
})(/*__CONFIG__*/);
`;
export function frameHTML(
  html: string,
  methods: string[],
  nonce: string,
  surface: 'editor' | 'page' | 'panel',
  panelMethods: string[] = [],
) {
  const csp =
    "default-src 'none'; connect-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  const config = {
    api: surface === 'editor' ? { major: 1, minor: 0 } : panelAPIVersion,
    nonce,
    surface,
    panelMethods,
    methods: surface === 'editor' ? [...methods, 'editor.applyEdit'] : methods,
    viewStateMaxChars: 16384,
    editor: { applyEdit: 'editor.applyEdit', flush: 'editor.flush' },
  };
  const script = bridge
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
