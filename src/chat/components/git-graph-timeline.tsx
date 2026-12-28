import {useCallback,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState,type MouseEvent} from 'react';
import { ArrowDownToLine,ArrowUpFromLine,GitPullRequest,CheckCircle2,XCircle,Clock3 } from 'lucide-react';
import { AppService,type GitHistoryRef,type WorkspaceCommit } from '@/mygo';
import { useShell } from '@/chat/store';
import { cn } from '@/lib/class-names';
import {commitTime,graphLanes,type GraphRow} from '@/chat/lib/git-graph';
import {shortDate,graphColumns,graphPulls} from '@/chat/lib/git-graph-tools';
import {useGitGraphViewport,GIT_GRAPH_HEADER_HEIGHT} from '@/chat/lib/use-git-graph-viewport';
import type { useGitGraphHistory } from '@/chat/lib/use-git-graph-history';
import {useGitRead} from '@/chat/lib/use-git-read';
import { GitHubContext } from '@/chat/lib/use-github';
import {pullStatus} from '@/chat/lib/github-pulls';
import type {BoardCard} from '@/chat/lib/workspace-board';
import {Tooltip,TooltipTrigger,TooltipContent} from '@/chat/ui/tooltip';
import {Button} from '@/chat/ui/button';
import {GraphLines} from './git-graph-lines';
import {GraphRefs} from './git-graph-refs';
import type {ContextMenuState} from './context-menu';
import {GraphSplitter,useGraphSize,type GraphLayout} from './git-graph-tools';

type Props={
 root:string;repository:string;history:ReturnType<typeof useGitGraphHistory>;layout:GraphLayout;resize:(next:Partial<GraphLayout>)=>void;
 items:WorkspaceCommit[];selected:string;searching:boolean;searchIndex:number;searchLoading:boolean;disabled:boolean;
 workspaces:Map<string,BoardCard>;menu:(menu:ContextMenuState)=>void;context:(e:MouseEvent,item:WorkspaceCommit)=>void;
 checkout:(item:WorkspaceCommit,ref:GitHistoryRef)=>void;select:(item:WorkspaceCommit,e:MouseEvent)=>void;view:(item:WorkspaceCommit)=>void;
};
type LaneCache={items:WorkspaceCommit[];rows:GraphRow[];colorIndex:number;scope:string};
function useLanes(items:WorkspaceCommit[],current:string,upstream:string,firstParent:boolean){
 const [cached,setCached]=useState<LaneCache>();
 const scope=JSON.stringify([current,upstream,firstParent]);
 if(cached?.items===items&&cached.scope===scope)return cached.rows;
 const extending=cached?.scope===scope&&cached.items.length<items.length&&cached.items.every((item,index)=>item===items[index]);
 const previous=extending?{rows:cached.rows,colorIndex:cached.colorIndex}:{rows:[],colorIndex:0};
 const rows=graphLanes(items,current,upstream,previous,firstParent);
 setCached({items,scope,rows,colorIndex:previous.colorIndex});
 return rows;
}
const noItems:WorkspaceCommit[]=[];
const zero=()=>0;
const ignore=()=>{};
export function GraphTimeline({root,repository,history,layout,resize,items,selected,searching,searchIndex,searchLoading,disabled,workspaces,menu,context,checkout,select,view}:Props){
 const {shell,actions}=useShell();
 const {page,fetchPage,target,readTop,writeTop,legacy,request}=history;
 const {container,width}=useGraphSize();
 const github=useContext(GitHubContext);
 const project=github?.enabled?github.projects.get(repository):undefined;
 const pulls=useMemo(()=>graphPulls(project,repository),[project,repository]);
 const sync=useGitRead(!!page?.upstream&&!legacy,useCallback((signal:AbortSignal)=>AppService.gitGraphSync.with({signal})(root,request),[root,request]),request.token);
 const outgoing=useMemo(()=>new Set(sync.value?.outgoing),[sync.value]);
 const incoming=useMemo(()=>new Set(sync.value?.incoming),[sync.value]);
 const [hover,highlight]=useState('');
 const path=useMemo(()=>{
   if(!hover)return;
   const related=new Set([hover]);
   for(let index=items.length-1;index>=0;index--){const item=items[index]!;if(item.parents.some((p,i)=>(!layout.firstParent||!i)&&related.has(p)))related.add(item.hash)}
   const ancestors=new Set([hover]);
   for(const item of items)if(ancestors.has(item.hash))for(const parent of layout.firstParent?item.parents.slice(0,1):item.parents){related.add(parent);ancestors.add(parent)}
   return related;
 },[hover,items,layout.firstParent]);
 const lanes=useLanes(searching?noItems:items,page?.currentRef??'',page?.upstream??'',layout.firstParent);
 const maxGraph=useMemo(()=>lanes.reduce((max,row)=>Math.max(max,(row.columns+1)*11),132),[lanes]);
 const {scroll,items:visible,height,onScroll,lastVisible,reveal}=useGitGraphViewport(items.length,searching?zero:readTop,searching?ignore:writeTop,searching?0:page?.start);
 const columns=graphColumns(width,searching?{...layout,graphWidth:0}:layout,maxGraph);
 const lastTarget=useRef<typeof target>(undefined);
 useLayoutEffect(()=>{
  if(searching){if(items.length)reveal(searchIndex);return}
  if(!target||lastTarget.current===target||!items.length)return;
  lastTarget.current=target;
  const i=items.findIndex(item=>item.hash===target.hash);
  if(target.top!==undefined&&scroll.current){scroll.current.scrollTop=target.top;writeTop(scroll.current.scrollTop)}else if(i>=0)reveal(i);
 },[items,reveal,scroll,searchIndex,searching,target,writeTop]);
 useEffect(()=>{
  if(!searching&&!history.loading&&!history.error&&page?.more&&lastVisible>=0&&lastVisible>=items.length-9)void fetchPage('more');
 },[fetchPage,history.loading,history.error,page,lastVisible,items.length,searching]);
 function col(label:string,key:'graphWidth'|'authorWidth'|'hashWidth'|'dateWidth',value:number,min:number,max:number,initial:number){
  return <div className="relative flex h-full min-w-0 items-center truncate">{label}<GraphSplitter column vertical label={'调整'+(key==='graphWidth'?'图形':label)+'列宽'} value={value} min={min} max={max} initial={initial} resize={size=>resize({[key]:size})}/></div>;
 }
 const staged=shell.workspace.changes.filter(change=>change.staged).length;
 const working=shell.workspace.changes.length-staged;
 const changes=!!(staged||working)&&(!page?.head||items.some(row=>row.hash===page.head));
 return <div className="flex min-h-0 min-w-0 flex-1 flex-col" ref={container}>
  {!searching&&(changes||!!outgoing.size||!!incoming.size||!!page?.start)&&<div className="text-muted-foreground flex min-h-6 shrink-0 flex-wrap items-center gap-1 border-b px-2 text-[11px]" data-graph-sync="">
   {!!page?.start&&<Button size="xs" variant="ghost-muted" disabled={history.loading} onClick={()=>void fetchPage('previous')}>较新提交 ↑</Button>}
   {changes&&<><span className="border-muted-foreground ml-1 size-2 rounded-full border border-dashed"/>{!!working&&<Button size="xs" variant="ghost-muted" onClick={()=>actions.openGitView({kind:'changes',staged:false})}>工作区 {working}</Button>}{!!staged&&<Button size="xs" variant="ghost-muted" onClick={()=>actions.openGitView({kind:'changes',staged:true})}>暂存区 {staged}</Button>}</>}
   {!!outgoing.size&&<span className="ml-auto">↑ 待推送 {outgoing.size}</span>}{!!incoming.size&&<span>↓ 待拉取 {incoming.size}</span>}
  </div>}
  <div ref={scroll} onScroll={onScroll} className="scrollbar-sleek min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain [overflow-anchor:none]" style={{scrollPaddingTop:GIT_GRAPH_HEADER_HEIGHT}}>
   <div className="bg-background text-muted-foreground sticky top-0 z-10 grid items-center border-b px-2 text-[11px]" style={{height:GIT_GRAPH_HEADER_HEIGHT,gridTemplateColumns:columns.template}}>
    <span className="truncate">分支 / 标签</span>{searching?<span/>:col('图','graphWidth',columns.graph,Math.min(44,columns.graph),maxGraph,88)}<span className="truncate">{searching?'匹配的提交':'提交信息'}</span>
    {columns.author&&col('作者','authorWidth',layout.authorWidth,60,220,100)}{columns.hash&&col('哈希','hashWidth',layout.hashWidth,68,180,78)}{columns.date&&col('日期','dateWidth',layout.dateWidth,80,180,86)}
   </div>
   <div role="listbox" aria-label={searching?'搜索结果':'提交历史'} aria-busy={searching?searchLoading:history.loading} tabIndex={0} className="relative focus:outline-none" style={{height}}>
   {visible.map(({index,start})=>{
    const item=items[index]!;const active=item.hash===selected;
    const pull=pulls.get(item.hash)?.[0];
    return <div key={item.hash} role="option" aria-selected={active} data-current={active} data-graph-hash={item.hash}
    className={cn('hover:bg-accent/60 absolute top-0 left-0 grid h-6 w-full items-center px-2 text-xs',active&&'bg-accent hover:bg-accent')}
    style={{transform:'translateY('+start+'px)',gridTemplateColumns:columns.template}} onClick={e=>select(item,e)} onContextMenu={e=>context(e,item)}>
      <GraphRefs refs={item.refs} current={page?.currentRef??''} workspaces={workspaces} openTree={tree=>void actions.openWorktree(tree.repository.path,tree.id,tree.branch)} disabled={disabled} checkout={ref=>checkout(item,ref)} showMenu={menu}/>
      {searching?<span/>:<Tooltip><TooltipTrigger asChild><div className="min-w-0 cursor-pointer overflow-hidden" onMouseEnter={()=>highlight(item.hash)} onMouseLeave={()=>highlight('')}>
       <GraphLines item={item} lane={lanes[index]!} head={item.hash===page?.head} visibleWidth={columns.graph} highlight={path} firstParent={layout.firstParent}/>
      </div></TooltipTrigger><TooltipContent><strong>{item.subject}</strong><div>{item.hash.slice(0,8)} · {item.author}</div><div>{commitTime(item)}</div>{item.refs.map(ref=>ref.name).join(' · ')}</TooltipContent></Tooltip>}
      <div className="flex min-w-0 items-center gap-1 overflow-hidden pr-2">
       {outgoing.has(item.hash)&&<span title="待推送"><ArrowUpFromLine className="size-3 text-(--git-graph-ref)"/></span>}
       {incoming.has(item.hash)&&<span title="待拉取"><ArrowDownToLine className="size-3 text-(--git-graph-remote-ref)"/></span>}
       <Button variant="plain" className="min-w-0 flex-1 truncate text-left" title={item.message||item.subject} onDoubleClick={()=>view(item)}>{item.subject}</Button>
       {project&&pull&&<Button size="xs" variant="ghost-muted" className="px-1" title={pull.title+' · '+pullStatus(pull)} aria-label={'查看 PR #'+pull.number+' '+pullStatus(pull)} onClick={e=>{e.stopPropagation();github?.openPull(project.path,pull.number)}}><GitPullRequest/>#{pull.number}{pull.checks==='SUCCESS'?<CheckCircle2 className="text-(--git-decoration-added)"/>:pull.checks==='FAILURE'||pull.checks==='ERROR'?<XCircle className="text-destructive"/>:pull.checks?<Clock3/>:null}</Button>}
      </div>
      {columns.author&&<span className="text-muted-foreground truncate pr-2" title={item.author+' <'+item.authorEmail+'>'}>{item.author}</span>}
      {columns.hash&&<code className="text-muted-foreground text-[11px] whitespace-nowrap" title={item.hash}>{item.hash.slice(0,8)}</code>}
      {columns.date&&<time className="text-muted-foreground text-[11px] whitespace-nowrap tabular-nums" title={commitTime(item)}>{shortDate(item.time)}</time>}
    </div>;
   })}</div>
   {!searching&&page?.more&&<Button variant="ghost-muted" size="xs" className="m-1" disabled={history.loading} onClick={()=>void fetchPage('more')}>加载更多</Button>}
   {!items.length&&<div role="status" className="text-muted-foreground p-4 text-center text-xs">{searching?searchLoading?'正在搜索…':'没有匹配的提交':history.loading?'正在加载提交…':'暂无提交'}</div>}
  </div>
 </div>;
}
