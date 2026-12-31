import type { JSONContent } from '@tiptap/core';
import type { List, Nodes } from 'mdast';

export function isList(node: JSONContent | undefined) {
  return node?.type === 'bulletList' || node?.type === 'orderedList' || node?.type === 'taskList';
}

// Reserve unchanged positions before matching moves. An edited paragraph or
// list item may now be identical to an unedited neighbour with different syntax.
export function originalPositions(before: string[], after: string[]) {
  const result = new Array<number | undefined>(after.length);
  if (before.length === after.length) {
    for (let i = 0; i < after.length; i++) result[i] = i;
    return result;
  }
  let start = 0, oldEnd = before.length, end = after.length;
  while (start < oldEnd && start < end && before[start] === after[start]) {
    result[start] = start;
    start++;
  }
  while (oldEnd > start && end > start && before[oldEnd-1] === after[end-1]) result[--end] = --oldEnd;
  if (start === oldEnd || start === end) return result;
  const positions = new Map<string, number[]>();
  for (let i=oldEnd-1; i>=start; i--) {
    const key = before[i]!;
    let rows=positions.get(key);
    if (!rows) positions.set(key, rows=[]);
    rows.push(i);
  }
  const used = new Set<number>();
  for(let i=start; i<end; i++) {
    const at=positions.get(after[i]!)?.pop();
    if (at!==undefined) { result[i]=at; used.add(at); }
  }
  // Pair edits that did not match exactly, without taking a surviving item's source.
  let candidate=start;
  for (let i=start; i<end; i++) {
    if (result[i]!==undefined) continue;
    while (candidate<oldEnd && used.has(candidate)) candidate++;
    if (candidate<oldEnd) result[i]=candidate++;
  }
  return result;
}

const marker = /^(\d{1,9})?([*+.)-])([ \t]*)/;
const indentLines = (text: string, indent:number) => text.replace(/\n(?=.)/g, '\n'+' '.repeat(indent));
const key = (node:JSONContent) => JSON.stringify(node);

// Offsets in mdast include the original indentation and all nested markers.
// Replace changed children only, keeping untouched item text and separators.
export function printList(text:string, list:List, original:JSONContent, current:JSONContent, print:(node:JSONContent)=>string) {
  const base=list.position!.start.offset!;
  const start = (node:Nodes) => node.position!.start.offset!-base;
  const end = (node:Nodes) => node.position!.end.offset!-base;
  function render(source:List, before:JSONContent, next:JSONContent):string {
    const old=before.content??[], items=next.content??[];
    if (source.children.length!==old.length || before.type!==next.type) return print(next);
    const origins=originalPositions(old.map(key), items.map(key));
    const indent=source.position!.start.column-1;
    const first=Number(next.attrs?.['start']??1);
    return items.map((item,index)=>{
      const originalIndex=origins[index];
      const prior=originalIndex===undefined ? undefined : old[originalIndex];
      const at=originalIndex??Math.max(0, Math.min(index-1,old.length-1));
      const sample=source.children[at]!;
      const raw=text.slice(start(sample),end(sample));
      const match=marker.exec(raw);
      if (!match) throw new MarkdownListError();
      const [,digits,delimiter,padding]=match;
      const previous=source.children[at-1];
      const gap=!index?'':previous ? text.slice(end(previous),start(sample)) : (source.spread?'\n\n':'\n')+' '.repeat(indent);
      const number=digits && (index===0 || !prior) ? String(first+index).padStart(digits.length,'0') : digits??'';
      const prefix=number + delimiter + (padding||' ');
      if (!prior || prior.content?.length!==item.content?.length || sample.children.length!==item.content?.length) {
        const single=print({...next, content:[item]});
        const rest=single.replace(marker,'');
        return gap + prefix + indentLines(rest,indent + prefix.length - (single.length-rest.length));
      }
      let body=raw;
      if (key(prior)!==key(item)) {
        let pos=start(sample);
        body='';
        for (const [i,child] of sample.children.entries()) {
          const oldChild=prior.content![i]!, nextChild=item.content![i]!;
          body+=text.slice(pos,start(child));
          if (key(oldChild)===key(nextChild)) body+=text.slice(start(child),end(child));
          else if (child.type==='list' && isList(nextChild)) body+=render(child,oldChild,nextChild);
          else body+=indentLines(print(nextChild),child.position!.start.column-1);
          pos=end(child);
        }
        body+=text.slice(pos,end(sample));
        if (item.type==='taskItem' && prior.attrs?.['checked']!==item.attrs?.['checked']) {
          body=body.replace(/\[[ xX]\]/,item.attrs?.['checked']?'[x]':'[ ]');
        }
      }
      if (digits && number!==digits) body=number+body.slice(digits.length);
      return gap + body;
    }).join('');
  }
  return render(list,original,current);
}

export class MarkdownListError extends Error {
  constructor() {
    super('这次编辑会改变 Markdown 列表结构，已保留上一次内容。请切换到源码模式修改。');
  }
}

export function listDelimiter(text:string) {
  return marker.exec(text)?.[2];
}

// Two lists with the same delimiter merge even across a blank line. When a
// separating block was removed, change only the outer list markers.
export function separateList(text:string, list:List, previous:string) {
  const next=previous==='.'?')':previous===')'?'.':previous==='-'?'*':'-';
  const base=list.position!.start.offset!;
  let result='', cursor=0;
  for (const item of list.children) {
    const offset=item.position!.start.offset!-base;
    const at=offset+(marker.exec(text.slice(offset))?.[1]?.length??0);
    result+=text.slice(cursor,at)+next;
    cursor=at+1;
  }
  return result+text.slice(cursor);
}
