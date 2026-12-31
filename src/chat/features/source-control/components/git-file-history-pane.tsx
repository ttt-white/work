import { useCallback,useState } from 'react';
import { ArrowLeft,ArrowRight,History,Sparkles } from 'lucide-react';
import { AppService } from '@/mygo';
import { useShell,type FileTabState } from '@/chat/store';
import { commitView,type FileHistoryView } from '@/chat/features/source-control/lib/git-review';
import { commitTime } from '@/chat/features/git-graph/lib/git-graph';
import { shortDate,graphRequest } from '@/chat/features/git-graph/lib/git-graph-tools';
import { isRemote } from '@/chat/shared/lib/remote-window';
import { useGitRead } from '@/chat/features/source-control/lib/use-git-read';
import { Button } from '@/chat/ui/button';
import { GraphAnalysisPreview } from '../../git-graph/components/git-graph-analysis';

export function GitFileHistoryPane({tab,groupId,view}:{tab:FileTabState;groupId:string;view:FileHistoryView}){
 const {actions}=useShell();const root=tab.projectPath;
 const [offset,setOffset]=useState(0);const [preview,show]=useState(false);
 const resolve=useCallback(async(signal:AbortSignal)=>{
  if(view.hash!=='HEAD')return view.hash;
  const page=await AppService.gitHistory.with({signal})(root,graphRequest('head',false));
  if(isRemote&&!page.graphVersion)throw new Error('请升级远程主机后查看文件历史');
  if(!page.head)throw new Error('当前分支暂无提交');
  return page.head;
 },[root,view.hash]);
 const pinned=useGitRead(true,resolve,view);
 const hash=pinned.value??'';
 const load=useCallback((signal:AbortSignal)=>AppService.gitFileHistory.with({signal})(root,hash,view.path,view.directory,offset),[root,hash,view,offset]);
 const read=useGitRead(!!hash,load,offset);
 const problem=pinned.error||read.error;
 return <div data-git-view="file-history" className="work-panel h-full text-xs">
   <div className="work-pane-tools h-10 gap-1 border-b"><History className="size-4 shrink-0"/><span className="mr-auto truncate" title={view.path}>{view.path} · {hash.slice(0,8)}</span>
   <Button size="icon-xs" variant="ghost-muted" tooltip aria-label="分析文件历史" disabled={!hash} onClick={()=>show(true)}><Sparkles/></Button>
   <Button size="icon-xs" variant="ghost-muted" tooltip aria-label="上一页" disabled={!offset||read.loading} onClick={()=>setOffset(offset-50)}><ArrowLeft/></Button>
   <span>{offset/50+1}</span><Button size="icon-xs" variant="ghost-muted" tooltip aria-label="下一页" disabled={!read.value?.more} onClick={()=>setOffset(offset+50)}><ArrowRight/></Button></div>
   <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto" key={offset}>
    {problem?<p role="alert" className="text-destructive p-3">{problem}</p>:!read.value?.items.length?<p role="status" className="text-muted-foreground p-3">{read.loading||pinned.loading?'正在追溯历史…':'没有匹配的提交'}</p>:read.value.items.map(row=><div className="hover:bg-accent flex min-w-0 items-center gap-2 border-b px-3 py-2" key={row.commit.hash}>
      <Button variant="plain" className="flex min-w-0 flex-1 flex-col items-start gap-1 text-left text-xs" onClick={()=>actions.openGitView(view.directory?commitView(row.commit):{...commitView(row.commit),path:row.path,...(row.oldPath?{oldPath:row.oldPath}:{})},'permanent',groupId)}>
       <span className="max-w-full truncate font-medium">{row.commit.subject}</span><span className="text-muted-foreground max-w-full truncate" title={commitTime(row.commit)}>{row.commit.hash.slice(0,8)} · {row.commit.author} · {shortDate(row.commit.time)} · {row.oldPath&&row.oldPath+' → '}{row.path}</span>
      </Button>
      {!view.directory&&<Button variant="ghost-muted" size="xs" onClick={()=>actions.openGitView(commitView(row.commit),'permanent',groupId)}>整个提交</Button>}
    </div>)}
   </div>
   {preview&&<GraphAnalysisPreview root={root} groupId={groupId} analysis={{kind:'file',hash,path:view.path,directory:view.directory}} close={()=>show(false)}/>}
 </div>;
}
