import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { formatUserMessageForDisplay, shouldFoldUserMessage } from '@/chat/features/transcript/lib/transcript-display';
import { transcriptFindRanges } from '@/chat/features/transcript/lib/transcript-find';
import { fold, foldedQuery } from '@/chat/features/transcript/lib/transcript-fold';
import { searchRow } from '@/chat/features/transcript/lib/transcript-search-rows';
import type { useTranscriptSearch } from '@/chat/features/transcript/lib/use-transcript-search';
import { ChatMarkdown } from '../../markdown/components/markdown';

type Index = NonNullable<ReturnType<typeof useTranscriptSearch>>;

// A folded prompt is clipped by CSS, not by a character count. Only measure
// candidates found by the worker. Use the same Markdown and width as the real
// bubble, in small inert batches which don't fetch media or start highlights.
function candidates(index: Index) {
 const rows: { position: number; display: string; labels: number }[] = [];
 const key = foldedQuery(index.query);
 if (!key) return rows;
 for (let i=0;i<index.messages.length;i++) {
   const message=index.messages[i]!;
   if(!index.counts[i] || message.role!=='user')continue;
   const {display}=formatUserMessageForDisplay(message.markdown);
   if(!shouldFoldUserMessage(display)) continue;
   let labels=0;
   for(const label of searchRow(message).labels) {
     const text=fold(label);
     for(let at=text.indexOf(key);at!==-1;at=text.indexOf(key,at+key.length))labels++;
   }
   rows.push({position:i,display,labels});
 }
 return rows;
}

export function useFoldedMatches(index: Index|undefined, transcript:RefObject<HTMLDivElement|null>) {
 const rows=useMemo(()=>index?candidates(index):[],[index]);
 const working = useRef<Uint32Array | undefined>(undefined);
 const [width,setWidth]=useState(0);
 useLayoutEffect(()=>{
   const node=transcript.current?.querySelector<HTMLElement>('[data-native-chat-transcript-column]');
   if (!rows.length || !node) return;
   const observe=()=>setWidth(node.clientWidth);
   observe();
   const observer=new ResizeObserver(observe);observer.observe(node);
   return ()=>observer.disconnect();
 },[rows,transcript]);
 const [cursor,setCursor]=useState<{source:Index;width:number;at:number;result?:Index}>();
 const root=useRef<HTMLDivElement>(null);
 const page=cursor && cursor.source===index && cursor.width===width?cursor:undefined;
 const start=page?.at??0;
 const batch=useMemo(()=>rows.slice(start,start+4),[rows,start]);
 const ready=!rows.length || !!page?.result;
 useLayoutEffect(()=>{
   const parent=root.current;
   if(!index||ready||!width||!parent){working.current=undefined;return;}
   if(!start || !working.current)working.current=index.counts.slice();
   const counts=working.current;
   for(const [i,box] of Array.from(parent.children).entries()){
     const row=batch[i]!;
     const text=box.firstElementChild as HTMLElement;
     const clip=text.getBoundingClientRect();
     const ranges=transcriptFindRanges(text,index.query);
     counts[row.position]=row.labels+ranges.filter(range=>{
       const rect=range.getBoundingClientRect();
       return rect.top<=clip.bottom && rect.bottom>=clip.top && rect.left<=clip.right && rect.right>=clip.left;
     }).length;
   }
   const next=start+batch.length;
   const frame=requestAnimationFrame(()=>{
    if(next>=rows.length){
      working.current=undefined;
      setCursor({source:index,width,at:next,result:{...index,counts}});
    }else setCursor({source:index,width,at:next});
   });
   return ()=>cancelAnimationFrame(frame);
 },[index,ready,width,start,batch,rows.length]);
 const probes=ready || !width ? null : (
  <div aria-hidden inert ref={root} className="pointer-events-none fixed top-0 -left-[200vw] opacity-0" style={{width}}>
   {batch.map(row=><div key={row.position} className="w-[80%] min-w-0 border px-3.5 py-2.5 text-sm">
    <div className="native-chat-user-fold" data-open="false">
     <div className="min-h-0 overflow-hidden"><ChatMarkdown measuring content={row.display} className="text-sm" /></div>
    </div>
   </div>)}
  </div>
 );
 return {probes,indexed:!rows.length?index:page?.result};
}
