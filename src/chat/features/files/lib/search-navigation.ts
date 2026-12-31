import { visibleRowIndexes } from '../../../shared/lib/visible-rows.ts';
import type { SessionRecord, SessionSearchMatch, WorkspaceSearchMatch } from '@/mygo';

export type SearchRow =
  | { kind: 'name'; path: string }
  | { kind: 'more'; total: number }
  | { kind: 'scan' }
  | { kind: 'file'; path: string; count: number; collapsed: boolean }
  | { kind: 'line'; match: WorkspaceSearchMatch; digits: number }
  | { kind: 'session'; match: SessionSearchMatch };

export const firstContent = 'first-content';
export const namePreviewLimit = 5;
export const nameRowHeight = 24;
const nameCollator = new Intl.Collator(undefined, { numeric: true });

export function virtualSearchNameIndexes(count: number, top: number, height: number, active: number, overscan = 12) {
  return visibleRowIndexes(count, nameRowHeight, top, height, active, overscan);
}

export function searchResultKey(row: SearchRow): string {
  switch (row.kind) {
    case 'name':
    case 'file':
      return `${row.kind}:${row.path}`;
    case 'line':
      return `line:${row.match.path}:${row.match.line}:${row.match.column}`;
    case 'session':
      return `session:${row.match.id}:${row.match.messageId || row.match.message}`;
    default:
      return row.kind;
  }
}

export function nextSearchResultIndex(current: number, delta: -1 | 1, count: number): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return delta > 0 ? 0 : count - 1;
  return Math.max(0, Math.min(count - 1, current + delta));
}

export function preserveSearchResultKey<T>(rows: T[], keyOf: (row: T) => string, activeKey: string | null): string | null {
  return activeKey !== null && rows.some((row) => keyOf(row) === activeKey) ? activeKey : null;
}

export function activeSearchIndex(rows: SearchRow[], key: string | null, namesPending: boolean) {
  if (key === firstContent) {
    const index = rows.findIndex((row) => row.kind === 'file');
    if (index >= 0) return index;
  } else if (key !== null) {
    const index = rows.findIndex((row) => searchResultKey(row) === key);
    if (index >= 0) return index;
  }
  return rows.findIndex((row) => !namesPending || row.kind !== 'scan');
}

type RankedName = {path:string;basename:boolean};
const compareRank=(a:RankedName,b:RankedName)=>Number(b.basename)-Number(a.basename)||a.path.length-b.path.length||nameCollator.compare(a.path,b.path)||a.path.localeCompare(b.path);

/** Normalize paths once per listing. While showing a preview we only need
 * the best rows and the first hidden row to focus when the user expands. */
export function prepareNameResults(files:readonly string[]) {
  const paths=Array.from(new Set(files),path=>{
    const lower=path.toLowerCase();return {path,lower,composed:lower.normalize()};
  });
  return (query:string,limit=Infinity)=>{
    const tokens=query.trim().toLowerCase().split(/\s+/).map(raw=>({raw,composed:raw.normalize()}));
    const matches=(lower:string,composed:string)=>tokens.every(t=>lower.includes(t.raw)||composed.includes(t.composed));
    const hits:RankedName[]=[];
    let total=0;
    if(tokens[0]?.raw)for(const {path,lower,composed} of paths){
      if(!matches(lower,composed))continue;
      total++;
      const last=hits[hits.length-1];
      if(hits.length===limit&&last?.basename&&path.length>last.path.length)continue;
      const candidate={path,basename:matches(lower.slice(lower.lastIndexOf('/')+1),composed.slice(composed.lastIndexOf('/')+1))};
      if(limit===Infinity){hits.push(candidate);continue}
      if(hits.length===limit&&last&&compareRank(candidate,last)>=0)continue;
      let index=hits.length;
      while(index&&compareRank(candidate,hits[index-1]!)<0)index--;
      hits.splice(index,0,candidate);
      if(hits.length>limit)hits.pop();
    }
    if(limit===Infinity)hits.sort(compareRank);
    return {total,paths:hits.map(hit=>hit.path)};
  };
}

export function prepareSearchNames(files:readonly string[]) {
 const search=prepareNameResults(files);
 return (query:string)=>search(query).paths;
}
export function searchNames(files: string[], query: string) {
 return prepareSearchNames(files)(query);
}

const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

// A decomposed accent can shrink while İ expands in the same filename. The
// final string lengths may still agree even though earlier offsets shifted.
export function searchNameRanges(value:string,query:string) {
  const lower = value.toLowerCase();
  const normalized=lower.normalize();
  const ranges:{start:number;end:number}[]=[];
  const raw:number[]=[],composed:number[]=[];
  if(lower.length !== value.length || normalized !== lower){
    if (graphemes) {
      for(const {index,segment} of graphemes.segment(value)){
        const folded=segment.toLowerCase();
        for(let i=0;i<folded.length;i++)raw.push(index);
        for(let i=0;i<folded.normalize().length;i++)composed.push(index);
      }
    } else {
      let index = 0;
      for (const char of value) {
        const prefix=value.slice(0, index + char.length).toLowerCase();
        while (raw.length < prefix.length) raw.push(index);
        while (composed.length < prefix.normalize().length) composed.push(index);
        index += char.length;
      }
    }
    raw.push(value.length);composed.push(value.length);
  }
  for(const token of query.trim().toLowerCase().split(/\s+/)){
    if(!token)continue;
    const direct=lower.indexOf(token);
    const needle=direct>=0?token:token.normalize();
    const offset=direct>=0?direct:normalized.indexOf(needle);
    if(offset<0)continue;
    const mapping=direct>=0?raw:composed;
    const start=mapping[offset]??offset;
    let end=offset+needle.length;
    if(mapping.length)while(end<mapping.length-1 && mapping[end]===mapping[end-1])end++;
    ranges.push({start,end:mapping[end]??end});
  }
  return ranges.sort((a,b)=>a.start-b.start||b.end-a.end);
}

// File headings include a four-pixel gap, line matches do not. The final
// sentinel is the list height and allows offscreen nodes to be positioned.
export function textRowOffsets(rows:readonly SearchRow[]) {
  const offsets=[0];
  for(const row of rows)offsets.push(offsets[offsets.length-1]!+(row.kind==='file'?28:20));
  return offsets;
}
export function virtualTextIndexes(offsets:readonly number[],top:number,height:number,active:number,overscan=12){
 const count=Math.max(0,offsets.length-1);
 const find=(position:number)=>{
   let lo=0,hi=count;
   while(lo<hi){const mid=(lo+hi)>>>1;if(offsets[mid+1]!<=position)lo=mid+1;else hi=mid}
   return lo;
 };
 const start=Math.max(0,find(top)-overscan),end=Math.min(count,find(top+height)+1+overscan);
 const indexes=Array.from({length:Math.max(0,end-start)},(_,i)=>i+start);
 if(active>=0&&active<count){if(active<start)indexes.unshift(active);else if(active>=end)indexes.push(active)}
 return indexes;
}

export function textSearchRows(matches: WorkspaceSearchMatch[], collapsed: ReadonlySet<string>): SearchRow[] {
  const groups = new Map<string, WorkspaceSearchMatch[]>();
  for (const match of matches) {
    if (match.kind !== 'content') continue;
    const group = groups.get(match.path) ?? [];
    group.push(match);
    groups.set(match.path, group);
  }
  const rows: SearchRow[] = [];
  for (const [path, group] of groups) {
    rows.push({ kind: 'file', path, count: group.length, collapsed: collapsed.has(path) });
    if (collapsed.has(path)) continue;
    const digits = String(Math.max(...group.map((match) => match.line))).length;
    for (const match of group) rows.push({ kind: 'line', match, digits });
  }
  return rows;
}

export function sessionPreviews(records: SessionRecord[], term: string): SessionSearchMatch[] {
  if (!term) return [];
  const lower = term.toLowerCase();
  return records
    .filter((record) => `${record.title} ${record.preview} ${record.model}`.toLowerCase().includes(lower))
    .map(({ id, agent, title, preview, previewRole, updatedAt }) => ({
      id,
      agent,
      title,
      messageId: '',
      message: 0,
      role: previewRole,
      preview,
      updatedAt,
    }));
}

export function searchMessageId(match: SessionSearchMatch) {
  if (!match.messageId && match.message < 1) return null;
  return `${match.id}:${match.messageId || match.message - 1}`;
}
