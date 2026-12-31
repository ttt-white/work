import type { ChatMessage, ToolRun } from '../../../types.ts';
import { firstRealCommandLine,formatTime,formatToolRunSummary,formatUserMessageForDisplay,shouldFoldUserMessage,turnStatus } from './transcript-display.ts';

// Send only rendered text to the worker. In particular never clone attachment
// data URLs, command output, tool arguments or collapsed thought histories.
export type SearchRow = { markdown: string[]; labels: string[] };
export type SearchRequest = {version:number;query:string;length:number;changes:[number,SearchRow][]};
export type SearchResult = {version:number; counts:Uint32Array};

function toolSummary(run:ToolRun,live:boolean){
 const only=run.lines.length===1 && !live ? run.lines[0] : undefined;
 const command=only?.kind==='run'?firstRealCommandLine(only.command || only.detail || ''):'';
 const labels=[command || formatToolRunSummary(run,live)];
 const failures=run.lines.filter(line=>line.isError).length;
 const stopped=run.lines.filter(line=>line.lifecycle==='interrupted').length;
 if(failures)labels.push(String(failures),' 个失败');
 if(stopped)labels.push(String(stopped),' 个中断');
 if(live){const last=[...run.lines].reverse().find(line=>line.detail?.trim());if(last?.detail)labels.push(last.detail.trim());}
 if(run.diffs?.length){
  labels.push(String(run.diffs.length),' 个文件');
  for(const key of ['added','removed'] as const){const count=run.diffs.reduce((sum,d)=>sum+d[key],0);if(count)labels.push(String(count));}
 }
 return labels;
}

export function searchRow(message:ChatMessage):SearchRow{
 const labels:string[]=[],markdown:string[]=[];
 if(message.kind==='harness-switch' && message.harnessSwitch){
  labels.push(message.harnessSwitch.fromModelLabel,message.harnessSwitch.toModelLabel,formatTime(message.timestamp));
 }else if(message.role==='user'){
  for(const image of message.images??[])if(image.kind==='file'||!image.dataUrl)labels.push(image.name);
  const quote=message.replyQuote;
  if(quote)labels.push(quote.author==='agent'?'回复了 '+(quote.label??'智能体'):'回复了你的消息','·',quote.excerpt.split(/\r?\n/).find(line=>line.trim())??'');
  const {display,skillName}=formatUserMessageForDisplay(message.markdown);
  if(skillName)labels.push('/skill:',skillName);
  markdown.push(display);
  if(shouldFoldUserMessage(display))labels.push('显示完整消息');
 }else{
  const status=message.streaming?null:turnStatus(message);
  if(status)labels.push(status);
  if(!message.streaming && message.blocks?.some(block=>block.kind!=='text')){
   const answer=message.blocks.reduce((last,block,i)=>block.kind==='text'?i:last,-1);
   message.blocks.forEach((block,i)=>{
    if(status && i!==answer)return;
    if(block.kind==='tool-run')labels.push(...toolSummary(block.run,false));
    else markdown.push(block.text);
   });
  }else{
   if(!status){
    if(message.reasoning?.trim())labels.push('推理');
    if(message.toolRun)labels.push(...toolSummary(message.toolRun,!!message.streaming));
   }
   markdown.push(message.markdown);
  }
 }
 return {markdown,labels};
}
