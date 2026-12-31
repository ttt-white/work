import type { ChatMessage } from '../../../types.ts';

// A new messages array represents a structural edit. Stream patches only
// replace its tail. Keep just enough history for the four-line preview.
type Summary = {
  count: number;
  first?: ChatMessage;
  firstUser?: ChatMessage;
  last: ChatMessage[];
  hasTurn: boolean;
};
const snapshots = new WeakMap<readonly ChatMessage[], Summary>();
function add(summary: Summary, message: ChatMessage) {
  if (message.role==='assistant' && !message.streaming && !message.stopped) summary.hasTurn=true;
  if(message.kind==='harness-switch' || !message.markdown.trim()) return;
  summary.first ??= message;
  if(message.role==='user')summary.firstUser ??=message;
  summary.count++;
  summary.last.push(message);
  if(summary.last.length>4)summary.last.shift();
}
export function chatSummary(messages:readonly ChatMessage[]) {
  const cached=snapshots.get(messages);
  if(cached)return cached;
  const summary:Summary={count:0,last:[],hasTurn:false};
  for(const message of messages)add(summary,message);
  snapshots.set(messages,summary);
  return summary;
}
export function updateStreamSummary(previous:readonly ChatMessage[],messages:readonly ChatMessage[],index:number){
  const cached=snapshots.get(previous);
  if(!cached || index!==previous.length-1 || previous.length!==messages.length)return;
  const old=previous[index]!,next=messages[index]!;
  if(old.role!=='assistant'||!old.streaming||!next.streaming||next.id!==old.id)return;
  const summary={...cached,last:cached.last.slice()};
  if(summary.last.at(-1)===old){
    summary.last[summary.last.length-1]=next;
    if(summary.first===old)summary.first=next;
  }else add(summary,next);
  snapshots.set(messages,summary);
}

export function sameFields<T extends object>(a:T,b:T){
  if(a===b)return true;
  const keys=Object.keys(a) as (keyof T)[];
  return keys.length===Object.keys(b).length && keys.every(key=>Object.hasOwn(b,key) && Object.is(a[key],b[key]));
}
export function sameItems<T>(a:readonly T[],b:readonly T[],same:(a:T,b:T)=>boolean=Object.is){
  return a===b || a.length===b.length && a.every((item,i)=>same(item,b[i]!));
}
export function reuseMap<T>(before:ReadonlyMap<string,T>|undefined,after:Map<string,T>,same:(a:T,b:T)=>boolean){
  if(!before)return after;
  let unchanged=before.size===after.size;
  const order=before.keys();
  for(const [key,item] of after){
    if(unchanged && order.next().value!==key)unchanged=false;
    const old=before.get(key);
    if(old!==undefined && same(old,item))after.set(key,old);
    else unchanged=false;
  }
  return unchanged?before:after;
}
