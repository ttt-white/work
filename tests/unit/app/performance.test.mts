import assert from 'node:assert/strict';
import test from 'node:test';
import { createDraftBuffer } from '../../../src/chat/features/chat/lib/draft-buffer.ts';
import { applyStreamPatch, createStreamBuffer } from '../../../src/chat/features/chat/lib/stream-buffer.ts';
import { countSegments, createSearchIndex, rowSegments } from '../../../src/chat/features/transcript/lib/transcript-search-index.ts';
import { searchRow } from '../../../src/chat/features/transcript/lib/transcript-search-rows.ts';
import { foldedQuery } from '../../../src/chat/features/transcript/lib/transcript-fold.ts';
import { replayTerminal } from '../../../src/chat/mobile/terminal/terminal-replay.ts';

function timers(t) {
  t.mock.timers.enable({apis:['setTimeout']});
  globalThis.window = {setTimeout,clearTimeout,requestAnimationFrame:fn=>setTimeout(fn,16),cancelAnimationFrame:clearTimeout};
  t.after(()=>{delete globalThis.window});
  return (ms:number)=>t.mock.timers.tick(ms);
}

test('drafts debounce, respect the deadline and never resurrect a sent draft',t=>{
  const tick=timers(t);
  const writes=[];
  const buffer=createDraftBuffer((path,text)=>writes.push([path,text]));
  for(let i=1;i<=14;i++){buffer.schedule('a','x'.repeat(i));tick(10);}
  assert.equal(writes.length,0);tick(300);assert.deepEqual(writes,[['a','x'.repeat(14)]]);
  for(let i=0;i<10;i++){buffer.schedule('a',String(i));tick(200);}
  assert.deepEqual(writes[1],['a','9']);
  buffer.schedule('a','unsent');buffer.schedule('b','pending');buffer.write('b','');tick(2500);
  assert.deepEqual(writes.slice(2),[['a','unsent'],['b','']]);
  buffer.schedule('c','hidden');buffer.flush();buffer.flush();assert.deepEqual(writes.slice(4),[['c','hidden']]);
});

test('stream coalesces text, thoughts and calls and drains exactly once before an approval or stop', t=>{
  const tick=timers(t);
  const published=[];
  const initial={id:'a',timestamp:0,role:'assistant',markdown:'before',streaming:true};
  let message=initial;
  const buffer=createStreamBuffer(patch=>{published.push(patch);message=applyStreamPatch(message,patch)});
  buffer.text('A');buffer.reasoning('x');buffer.tool({line:{kind:'run',callId:'1',label:'started'}});
  buffer.text('B');buffer.reasoning('y');buffer.tool({line:{kind:'run',callId:'1',label:'ok'},diff:{path:'a'}});
  assert.equal(published.length,0);tick(16);assert.equal(published.length,1);
  assert.equal(message.markdown,'beforeAB');assert.equal(message.reasoning,'xy');assert.equal(initial.markdown,'before');
  assert.deepEqual(message.toolRun.lines.map(item=>item.label),['ok']);assert.equal(message.toolRun.diffs.length,1);
  buffer.text('C');buffer.flush();buffer.flush();tick(150);assert.equal(published.length,2);
  window.requestAnimationFrame=()=>0;
  buffer.text('D');tick(99);assert.equal(message.markdown,'beforeABC');tick(1);assert.equal(message.markdown,'beforeABCD');
});

test('transcript index follows GFM, hides collapsed reasoning and searches Unicode quotes and code',()=>{
  const parts=rowSegments({labels:[],markdown:['# 示例','- 计划','1. 步骤','---','[read](hidden)','```ts\nconst answer = “σς”;\n```','Straße İSTANBUL','**YES**','&amp;']});
  for(const term of ['# 示例','- 计划','1. 步骤','---','hidden','```','**','&amp;'])assert.equal(countSegments(parts,foldedQuery(term)),0,term);
  for(const term of ['示例','计划','步骤','read','const answer = "ΣΣ"','straße','İstanbul','yes','&'])assert.equal(countSegments(parts,foldedQuery(term)),1,term);
  const row=searchRow({id:'1',role:'assistant',markdown:'answer',reasoning:'hidden',workedSeconds:2,timestamp:0,blocks:[{kind:'reasoning',text:'hidden'},{kind:'text',text:'answer'}]});
  assert.equal(countSegments(rowSegments(row),'hidden'),0);assert.equal(countSegments(rowSegments(row),'answer'),1);
  assert.equal(foldedQuery('x'.repeat(2049)),'');
});

test('only the newest query publishes and a patch preserves all other messages',async()=>{
  const replies=[];const index=createSearchIndex(result=>replies.push(result));
  const changes=Array.from({length:500},(_,i)=>[i,{labels:[],markdown:['**value** '+i]}]);
  const first=index({length:500,query:'obsolete',changes,version:1});
  await index({length:500,query:'value',changes:[[23,{labels:['replacement'],markdown:[]}]],version:2});await first;
  assert.equal(replies.at(-1).version,2);const counts=replies.at(-1).counts;
  assert.equal(counts[23],0);assert.equal(counts.reduce((a,b)=>a+b,0),499);
  await index({length:40,query:'replacement',changes:[],version:3});assert.equal(replies.at(-1).counts[23],1);
});

test('incremental terminal replay preserves UTF-8, control sequences and byte offsets',()=>{
  const bytes=Buffer.from(('中😀\x1b[32m支持\r\n').repeat(12001));const result=[];
  replayTerminal(bytes.toString('base64'),chunk=>result.push(chunk));assert.ok(result.length>1);
  assert.equal(Buffer.concat(result).compare(bytes),0);
});
test('chat preview patches preserve counts, the first prompt and the last four messages',async()=>{
 const {chatSummary,updateStreamSummary,reuseMap,sameFields}=await import('../../../src/chat/features/chat/lib/chat-summary.ts');
 const before=Array.from({length:1000},(_,i)=>({role:i%2?'assistant':'user',markdown:String(i),timestamp:i,id:String(i)}));
 before.push({id:'last',role:'assistant',markdown:'',streaming:true});
 const previous=chatSummary(before);
 const one=before.slice();one[1000]={...one[1000],markdown:'one'};updateStreamSummary(before,one,1000);
 const two=one.slice();two[1000]={...two[1000],markdown:'one two'};updateStreamSummary(one,two,1000);
 const result=chatSummary(two);
 assert.equal(previous.count,1000);assert.equal(result.count,1001);assert.equal(result.firstUser,before[0]);
 assert.deepEqual(result.last,two.slice(-4));assert.deepEqual(result,chatSummary(two.slice()));
 assert.equal(previous.last.at(-1),before[999]);assert.equal(chatSummary(one).last.at(-1),one[1000]);
 const empty=new Map([['A',{x:1}],['B',{y:2}]]);
 assert.equal(reuseMap(empty,new Map([['A',{x:1}],['B',{y:2}]]),sameFields),empty);
 assert.notEqual(reuseMap(empty,new Map([...empty].reverse()),sameFields),empty);
});
