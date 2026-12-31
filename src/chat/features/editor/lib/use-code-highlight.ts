import { useEffect, useState } from 'react';

const budget = 2 * 1024 * 1024;
const cache = new Map<string,string>();
let bytes = 0;
function remember(key:string,html:string){
  const cost=2*(key.length+html.length);
  if (cost>budget || cache.has(key)) return;
  while (bytes+cost>budget || cache.size>=128){
    const oldest=cache.keys().next().value!;
    bytes-=2*(oldest.length+cache.get(oldest)!.length);
    cache.delete(oldest);
  }
  cache.set(key,html);bytes+=cost;
}
export function useCodeHighlight(code:string,language?:string){
  const key = language && code ? language+'\0'+code : '';
  const [result,setResult]=useState<{key:string;html:string}>();
  useEffect(()=>{
    if(!language||!key||cache.has(key))return;
    let active=true;
    const run=()=>void import('./highlight-async').then(async({highlightAsync})=>{
      if(!active)return;
      const html=await highlightAsync(code,language);
      if(active && html!==null){remember(key,html);setResult({key,html});}
    }).catch(()=>{/* Keep the original plain text if a grammar fails. */});
    const timer = code.length>=16384 ? setTimeout(run,80) : undefined;
    if(timer===undefined)run();
    return ()=>{active=false;clearTimeout(timer);};
  },[key,code,language]);
  return result?.key===key ? result.html : cache.get(key) ?? null;
}
