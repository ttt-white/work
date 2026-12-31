import version from '../../../../internal/plugins/protocol/version.json';
import { maxChunkSize } from './preview-model';

// This script runs before provider markup in a dedicated opaque-origin frame.
// No panel methods, file paths, MyGo bindings, or document save channel.
const bridge = String.raw`
((config)=>{
  'use strict';
  const {name, size, maxChunkSize, api, nonce}=config;
  for(const key of ['RTCPeerConnection','webkitRTCPeerConnection','open']) {
    try { Object.defineProperty(window,key,{value:undefined,writable:false,configurable:false}); } catch {}
  }
  window.navigation?.addEventListener('navigate',e=>{if(e.cancelable)e.preventDefault()});
  window.addEventListener('click',e=>{if(e.target?.closest?.('a[href]'))e.preventDefault()},true);
  const channel=new MessageChannel(), port=channel.port1, pending=new Map();
  let seq=0;
  port.onmessage=({data})=>{
    const task=pending.get(data.id);
    if(!task)return;
    pending.delete(data.id);
    if(data.error)task.reject(new Error(data.error));else task.resolve(data.bytes);
  };
  const preview=Object.freeze({name,size,maxChunkSize,
    read(offset,length){
      if(pending.size>=4)return Promise.reject(new Error('请等待前一批读取完成'));
      return new Promise((resolve,reject)=>{
        const id=++seq;
        pending.set(id,{resolve,reject});
        port.postMessage({kind:'read',id,offset,length});
      });
    },
    ready(){port.postMessage({kind:'ready'})},
    fail(message){port.postMessage({kind:'failed',message:String(message).slice(0,160)})},
  });
  Object.defineProperty(window,'work',{value:Object.freeze({surface:'preview',api,preview})});
  window.addEventListener('pagehide',()=>port.postMessage({kind:'failed'}),{once:true});
  parent.postMessage({nonce},'*',[channel.port2]);
})`;

export function previewHTML(html: string, name: string, size: number, nonce: string) {
  const csp =
    "default-src 'none'; connect-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; worker-src blob:; style-src 'unsafe-inline'; img-src data: blob:; media-src blob:; font-src data: blob:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  const config = JSON.stringify({ name, size, api: version, maxChunkSize, nonce }).replaceAll('<', '\\u003c');
  return (
    '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    csp +
    '"><meta name="referrer" content="no-referrer"><meta http-equiv="x-dns-prefetch-control" content="off"><script>' +
    bridge +
    '(' +
    config +
    ');</script></head>' +
    html
  );
}
