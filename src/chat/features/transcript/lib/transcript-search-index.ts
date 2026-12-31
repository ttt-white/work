import type { Nodes } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { fold, foldedQuery } from './transcript-fold.ts';
import type { SearchRequest, SearchResult, SearchRow } from './transcript-search-rows.ts';

const parser=unified().use(remarkParse).use(remarkGfm);
function segments(source:string,output:string[]){
 // A single ordinary paragraph needs no GFM tokenization.
 if(!/[\n\r\\!\x60*_[\]#~|<>&]/.test(source) && !/^(?: {4}|\t|\s*(?:[-+]|\d{1,9}[.)])(?:\s|$)|\s*-(?:\s*-){2,}\s*$)/.test(source) && !/(?:https?:\/\/|www\.|@)/i.test(source)){
  output.push(fold(source.trim()));return;
 }
 function collect(node:Nodes){
  switch(node.type){
   case 'text':case 'code':case 'inlineCode':case 'html':
    if(node.value.trim())output.push(fold(node.value));return;
   case 'definition':case 'image':case 'imageReference':return;
  }
  if('children' in node)for(const child of node.children)collect(child);
 }
 collect(parser.parse(source));
}
export function rowSegments(row:SearchRow){
 const output=row.labels.map(fold);
 for(const source of row.markdown)if(source)segments(source,output);
 return output;
}
export function countSegments(text:string[],query:string){
 if(!query)return 0;
 let n=0;
 for(const part of text){
  for(let at=part.indexOf(query);at!==-1;at=part.indexOf(query,at+query.length))n++;
 }
 return n;
}

// Index each message once. Apply patches before yielding, even if the query is
// superseded. The same cooperative implementation is the no-worker fallback.
export function createSearchIndex(send:(result:SearchResult)=>void){
 const rows:{source?:SearchRow;parts?:string[]}[]=[];
 let latest=0;
 return async({version,length,changes,query}:SearchRequest)=>{
  latest=version;
  rows.length=length;
  for(const [i,source] of changes)rows[i]={source};
  if(!length)return;
  const key=foldedQuery(query);
  const counts=new Uint32Array(length);
  let start=performance.now();
  for(let i=0;i<length;i++){
   const item=rows[i]!;
   if(item.source){item.parts=rowSegments(item.source);delete item.source;}
   if(key)counts[i]=countSegments(item.parts!,key);
   if((i&15)===15&&performance.now()-start>=8){
    await new Promise<void>(r=>setTimeout(r,0));if(version!==latest)return;
    start=performance.now();
   }
  }
  if(version===latest)send({version,counts});
 };
}
