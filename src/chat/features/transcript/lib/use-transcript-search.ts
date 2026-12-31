import { useEffect,useRef,useState } from 'react';
import type { ChatMessage } from '../../../types';
import { searchRow,type SearchRequest,type SearchResult } from './transcript-search-rows';

function searchClient(receive:(counts:Uint32Array,query:string,messages:readonly ChatMessage[])=>void){
 let worker:Worker|undefined,active=true,version=0;
 let previous:readonly ChatMessage[]=[];
 let current='';
 let timeout: number | undefined;
 let waiting=false;
 let queued:readonly ChatMessage[]|undefined;
 let fallback: Promise<ReturnType<typeof import('./transcript-search-index').createSearchIndex>> | undefined;
 function answer({version:id,counts}:SearchResult){if (!active || version!==id)return;
  window.clearTimeout(timeout);
  waiting=false;
  receive(counts,current,previous);
  if(queued){const latest=queued;queued=undefined;update(latest,current);}}
 function useFallback(){
  if(!active||fallback)return;
  window.clearTimeout(timeout);
  worker?.terminate();worker=undefined;
  fallback=import('./transcript-search-index').then(m=>m.createSearchIndex(answer));
  const messages=queued??previous;queued=undefined;waiting=false;previous=[];if(messages.length)update(messages,current);
 }
 try{
  worker=new Worker(new URL('./transcript-search.worker.ts',import.meta.url),{type:'module',name:'Work find'});
  worker.onmessage=({data}:MessageEvent<SearchResult>)=>answer(data);
  worker.onmessageerror=useFallback;
  worker.onerror=event=>{event.preventDefault();useFallback();};
 }catch{useFallback();}
 function update(messages:readonly ChatMessage[],query:string){
  // Don't starve a large in-flight query during continuous streaming. A new
  // query still cancels immediately and gets the latest message snapshot.
  if(waiting && query===current){queued=messages;return;}
  queued=undefined;
  const changes:SearchRequest['changes']=[];
  for(let i=0;i<messages.length;i++)if(previous[i]!==messages[i])changes.push([i,searchRow(messages[i]!)]);
  if(!changes.length && current===query && previous.length===messages.length)return;
  current=query;previous=messages;waiting=messages.length>0;
  const request={changes,version:++version,query,length:messages.length};
  if(worker){
   window.clearTimeout(timeout);
   // Some WebViews drop the initial message if a module fails to load.
   // Rebuild the same snapshot in cooperative slices if no reply arrives.
   if(waiting)timeout=window.setTimeout(useFallback,8000);
   try{worker.postMessage(request);}catch{useFallback();}
  }
  else void fallback?.then(index=>{if(active)void index(request);});
 }
 return {update,dispose:()=>{
   active=false;
   window.clearTimeout(timeout);
   worker?.terminate();
   void fallback?.then(index=>index({version:++version,length:0,changes:[],query:''}));
 }};
}

export function useTranscriptSearch(messages:readonly ChatMessage[],query:string){
 const virtual=messages.length>64;
 const client=useRef<ReturnType<typeof searchClient>|undefined>(undefined);
 const [result,setResult]=useState<{counts:Uint32Array;query:string;messages:readonly ChatMessage[]}>();
 useEffect(()=>{
  if(!virtual)return;
  const search=searchClient((counts,query,messages)=>setResult({counts,query,messages}));
  client.current=search;
  return ()=>{search.dispose();client.current=undefined;};
 },[virtual]);
 useEffect(()=>{client.current?.update(messages,query);},[messages,query,virtual]);
 return virtual && query && result?.query===query && (result.messages===messages ||
   (result.messages.length===messages.length && messages.every((m,i)=>m.id===result.messages[i]?.id))) ? result : undefined;
}
