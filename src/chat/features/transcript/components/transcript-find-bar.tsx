import { useFoldedMatches } from './transcript-find-folded';
import { useTranscriptSearch } from '@/chat/features/transcript/lib/use-transcript-search';
import type { ChatMessage } from '@/chat/types';
import type { TranscriptNavigation } from './transcript-window';
import { Input } from '@/chat/ui/input';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { paintTranscriptFind, transcriptFindRanges } from '@/chat/features/transcript/lib/transcript-find';
import { Button } from '@/chat/ui/button';

type DivRef = RefObject<HTMLDivElement | null>;
type Props = {
  messages:readonly ChatMessage[];
  navigation:RefObject<TranscriptNavigation|null>;
  query: string;
  setQuery: (query: string) => void;
  close: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
  barRef: DivRef;
  transcriptRef: DivRef;
  scrollRef: DivRef;
  detach: () => void;
};

function topInView(match: DOMRect, viewport: DOMRect, bar: DOMRect | undefined) {
  return bar && match.left < bar.right && match.right > bar.left ? Math.max(viewport.top, bar.bottom) : viewport.top;
}

function inView(match: DOMRect, viewport: DOMRect, bar: DOMRect | undefined) {
  return (
    match.top >= viewport.top &&
    match.bottom <= viewport.bottom &&
    (!bar || match.left >= bar.right || match.right <= bar.left || match.top >= bar.bottom || match.bottom <= bar.top)
  );
}

function clipsFor(scroller: HTMLElement) {
  const cache = new Map<Element, { element: Element; scrollable: boolean }[]>();
  const collect = (element: Element | null): { element: Element; scrollable: boolean }[] => {
    if (!element || element === scroller) return [];
    const cached = cache.get(element);
    if (cached) return cached;
    const outer = collect(element.parentElement);
    const style = getComputedStyle(element);
    const overflow = `${style.overflowX} ${style.overflowY}`;
    const scrollable = /auto|scroll/.test(overflow);
    const clips =
      scrollable ||
      (/hidden|clip/.test(overflow) &&
        (element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth));
    const list = clips ? [{ element, scrollable }, ...outer] : outer;
    cache.set(element, list);
    return list;
  };
  return (range: Range) => collect(range.startContainer.parentElement);
}

function outside(rect: DOMRect, box: DOMRect) {
  return rect.bottom < box.top || rect.top > box.bottom || rect.right < box.left || rect.left > box.right;
}

function inside(rect: DOMRect, box: DOMRect) {
  return rect.top >= box.top && rect.bottom <= box.bottom && rect.left >= box.left && rect.right <= box.right;
}

type Group = {id:string;start:number;count:number;ranges: Range[]};
const leading=':before',trailing=':after';
type Cursor={id:string;offset:number;reveal:boolean};

export function TranscriptFindBar({ messages,navigation,query,setQuery,close,inputRef,barRef,transcriptRef,scrollRef,detach }: Props) {
 const [key]=useState(()=>Symbol('chat-find'));
 const [result,setResult]=useState({index:-1,count:0});
 const groups=useRef<Group[]>([]);
 const selected=useRef<Cursor|null>(null);
 const searchQuery=query.trim()?query:'';
 const lastQuery=useRef('');
 const {indexed,probes}=useFoldedMatches(useTranscriptSearch(messages,searchQuery),transcriptRef);
 const pending=!!searchQuery && messages.length>64 && !indexed;
 const active=useRef(-1);
 const activate=useCallback((index:number,reveal:boolean)=>{
  const list=groups.current;
  const group=list.find(item=>index>=item.start&&index<item.start+item.count);
  const offset=group?index-group.start:0;
  const range=group?.ranges[offset];
  const count=list.length?list.at(-1)!.start+list.at(-1)!.count:0;
  active.current=index;
  selected.current=group?{id:group.id,offset,reveal:reveal&&!range}:null;
  paintTranscriptFind(key,list.flatMap(item=>item.ranges),range);
  setResult(prev=>prev.index===index&&prev.count===count?prev:{index,count});
  const scroll=scrollRef.current;
  if(!reveal||!scroll||!group)return;
  if(!range){
   detach();navigation.current?.reveal(group.id,'center');return;
  }
  for(const {element,scrollable} of clipsFor(scroll)(range)){
   if(!scrollable)continue;
   const box=element.getBoundingClientRect();const rect=range.getBoundingClientRect();
   if(rect.left<box.left||rect.right>box.right)element.scrollLeft+=(rect.left+rect.right-box.left-box.right)/2;
   if(rect.top<box.top||rect.bottom>box.bottom)element.scrollTop+=(rect.top+rect.bottom-box.top-box.bottom)/2;
  }
  const viewport=scroll.getBoundingClientRect();const bar=barRef.current?.getBoundingClientRect();
  const rect=range.getBoundingClientRect();if(inView(rect,viewport,bar))return;
  detach();scroll.scrollTop+=(rect.top+rect.bottom-topInView(rect,viewport,bar)-viewport.bottom)/2;
 },[barRef,detach,key,navigation,scrollRef]);

 useEffect(()=>{
  const root=transcriptRef.current;if(!root)return;
  if(!searchQuery || pending){
   lastQuery.current='';groups.current=[];activate(-1,false);return;
  }
  function search(){
   const column=root?.querySelector<HTMLElement>('[data-native-chat-transcript-column]');
   const scroll=scrollRef.current;
   if(!column || !scroll)return;
   const newQuery=lastQuery.current!==searchQuery;lastQuery.current=searchQuery;
   const cursor=newQuery?null:selected.current;
   const clips=clipsFor(scroll);
   const viewport=scroll.getBoundingClientRect(),bar=barRef.current?.getBoundingClientRect();
   const windowEl=column.querySelector('[data-native-chat-window]');
   const mounted=new Map<string,Range[]>([[leading,[]],[trailing,[]]]);
   const rows=column.querySelectorAll<HTMLElement>('[data-native-chat-row-key]');
   for(const row of rows)mounted.set(row.dataset['nativeChatRowKey']!,[]);
   for(const range of transcriptFindRanges(column,searchQuery)){
    const fixed=clips(range).filter(c=>!c.scrollable);
    if(fixed.length){
     const rect=range.getBoundingClientRect();
     if(fixed.some(({element})=>outside(rect,element.getBoundingClientRect())))continue;
    }
    const row=range.startContainer.parentElement?.closest<HTMLElement>('[data-native-chat-row-key]');
    const id=row?.dataset['nativeChatRowKey']??(windowEl && windowEl.compareDocumentPosition(range.startContainer)&Node.DOCUMENT_POSITION_FOLLOWING?trailing:leading);
    mounted.get(id)?.push(range);
   }
   // Mounted rows are authoritative for clipped text, live output and local
   // disclosure state. Never allocate one Range per offscreen occurrence.
   const list:Group[]=[];let count=0,visible=-1,upcoming=-1;
   const first=Number(rows[0]?.dataset['index']??0);
   function add(id:string,estimate:number,position:number){
    const ranges=mounted.get(id);
    const n=ranges?.length??estimate;
    if(!n)return;
    list.push({id,start:count,count:n,ranges:ranges??[]});
    if(visible<0 && ranges){
     for(const [i,range] of ranges.entries()){
      const rect=range.getBoundingClientRect();
      if(upcoming<0&&rect.bottom>=viewport.top)upcoming=count+i;
      if(inView(rect,viewport,bar)&&clips(range).every(({element,scrollable})=>!scrollable||inside(rect,element.getBoundingClientRect()))){visible=count+i;break;}
     }
    }else if(!ranges&&position>=first&&upcoming<0)upcoming=count;
    count+=n;
   }
   add(leading,0,-1);
   if(indexed)messages.forEach((message,i)=>add(message.id,indexed.counts[i]??0,i));
   add(trailing,0,messages.length);
   groups.current=list;
   if(!count){activate(-1,false);return;}
   const retained=cursor&&list.find(item=>item.id===cursor.id);
   if(retained&&cursor&&cursor.offset<retained.count){
    activate(retained.start+cursor.offset,cursor.reveal);return;
   }
   const next=visible>=0?visible:upcoming>=0?upcoming:count-1;
   activate(next,newQuery&&visible<0);
  }
  search();
  let frame=0;
  const observer=new MutationObserver(records=>{
   if(frame||!records.some(({target,addedNodes,removedNodes})=>{
    const selector='[data-native-chat-transcript-column]';
    const element=target instanceof Element?target:target.parentElement;
    if(element?.closest(selector))return true;
    return [...addedNodes,...removedNodes].some(node=>node instanceof Element&&(node.matches(selector)||node.querySelector(selector)));
   }))return;
   frame=requestAnimationFrame(()=>{frame=0;search();});
  });
  observer.observe(root,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['hidden','open','data-open']});
  return ()=>{cancelAnimationFrame(frame);observer.disconnect();};
 },[activate,barRef,indexed,messages,pending,scrollRef,searchQuery,transcriptRef]);
 useEffect(()=>()=>paintTranscriptFind(key),[key]);
 const step=(direction:-1|1)=>{
  const count=result.count;if(count)activate((active.current+direction+count)%count,true);
 };
 const status=pending?'查找中…':searchQuery&&!result.count?'无结果':(result.index+1)+'/'+result.count;
  return (
    <div
      ref={barRef}
      role="search"
      data-native-chat-typing-redirect-ignore="true"
      data-native-chat-find-bar="true"
      className="border-border bg-popover/95 text-popover-foreground shadow-floating absolute top-2 right-4 z-20 flex w-85 max-w-[calc(100%-2rem)] items-center gap-1 rounded-lg border px-2 py-1 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.button !== 0 || !(event.target instanceof Element) || event.target.closest('input')) return;
        // WebKit drops focus to the document on button presses. Keep Escape
        // scoped to this chat and preserve Enter on keyboard-focused buttons.
        event.preventDefault();
        (event.target.closest('button') ?? inputRef.current)?.focus({ preventScroll: true });
      }}
      onKeyDown={(event) => {
        if (event.target !== inputRef.current || event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229)
          return;
        event.preventDefault();
        step(event.shiftKey ? -1 : 1);
      }}
    >
      {probes}
      <Input surface="plain"
        ref={inputRef}
        type="text"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        spellCheck={false}
        placeholder="在聊天中查找"
        aria-label="在聊天中查找"
        className="text-popover-foreground placeholder:text-muted-foreground min-w-0 flex-1 border-none bg-transparent text-sm outline-none"
      />
      <span aria-live="polite" aria-busy={pending} className="text-muted-foreground max-w-[55%] shrink-0 px-1 text-xs tabular-nums">
        {status}
      </span>
      <div className="bg-border mx-0.5 h-4 w-px" />
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        disabled={!result.count}
        className="shrink-0"
        tooltip="上一个匹配 (Shift+Enter)"
        aria-label="上一个匹配"
        onClick={() => step(-1)}
      >
        <ChevronUp size={14} />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        disabled={!result.count}
        className="shrink-0"
        tooltip="下一个匹配 (Enter)"
        aria-label="下一个匹配"
        onClick={() => step(1)}
      >
        <ChevronDown size={14} />
      </Button>
      <div className="bg-border mx-0.5 h-4 w-px" />
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="shrink-0"
        tooltip="关闭查找 (Esc)"
        aria-label="关闭查找"
        onClick={close}
      >
        <X size={14} />
      </Button>
    </div>
  );
}
