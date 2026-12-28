import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppService, type GitHistoryPage, type WorkspaceCommit } from '@/mygo';
import type { FileTabState } from '@/chat/store';
import { graphPreference, resolveGraphFilter, type GraphFilter } from './git-graph';
import { graphRequest, localGraphMatch, parseGraphSearch, type SearchFields } from './git-graph-tools';
import { useSidebarPreferences } from './use-sidebar-preferences';
import { GIT_GRAPH_ROW_HEIGHT } from './use-git-graph-viewport';
import { isRemote } from './remote-window';
import { useGitRead } from './use-git-read';

type WindowPage = GitHistoryPage & {start:number};
type History = { page?: WindowPage; loading: boolean; error: string };
type Position = {top:number;selected:string;start:number};
type Viewport = Position & {filter:string;back:Position[]};
const views = new WeakMap<FileTabState,Viewport>();
const empty: History = {loading:true,error:''};
const beginning:Position={top:0,selected:'',start:0};
const maxRows=1000;
const errorText=(e:unknown)=>e instanceof Error?e.message:String(e);
export function useGitGraphHistory(tab:FileTabState, owner:string, workspaceKey:string, firstParent:boolean){
 const path=tab.projectPath;
 const [{filter},saveFilter]=useSidebarPreferences('work.git-graph.filter:'+owner,graphPreference);
 const filterKey=JSON.stringify([filter,firstParent]);
 const [memory]=useState<Viewport>(()=>views.get(tab)??{...beginning,filter:filterKey,back:[]});
 const readTop=useCallback(()=>memory.top,[memory]);
 const writeTop=useCallback((top:number)=>{memory.top=top},[memory]);
 const [state,setState]=useState<History>(empty);
 const [selected,setSelected]=useState(memory.selected);
 const [target,setTarget]=useState<{hash:string;top?:number}>();
 const active=useRef<AbortController|null>(null);
 const range=useRef<WindowPage | undefined>(undefined);
 const remember=useCallback(()=>{
   if(!memory.selected)return;
   memory.back.push({top:memory.top,selected:memory.selected,start:memory.start});
   if(memory.back.length>50)memory.back.shift();
 },[memory]);
 const choose=useCallback((hash:string,record=true)=>{
  if(record&&memory.selected!==hash)remember();
  memory.selected=hash;setSelected(hash);
 },[memory,remember]);
 const fetchPage=useCallback(async(mode:'refresh'|'more'|'previous'|'locate'='refresh',hash='',restore?:Position)=>{
   const reset=memory.filter!==filterKey;
   if(reset){range.current=undefined;Object.assign(memory,beginning,{filter:filterKey,back:[]});choose('',false)}
   const prior=range.current;
   const paging=mode==='more'||mode==='previous';
   if(paging&&(active.current||!prior||(mode==='more'?!prior.more:!prior.start)))return;
   active.current?.abort();
   const ctrl=new AbortController();active.current=ctrl;
   const {signal}=ctrl;
   setState(prev=>reset?empty:{...prev,loading:true,error:''});
   try{
     let next=filter;
     let start=0,token=mode==='refresh'?'':prior?.token??'';
     let focus=hash;
     let explicitTop=restore?.top;
     if(mode==='more'&&prior)start=prior.start+prior.items.length;
     if(mode==='previous'&&prior)start=Math.max(0,prior.start-50);
     const get=(offset:number,value:string)=>AppService.gitHistory.with({signal})(path,graphRequest(next,firstParent,value,offset));
     const locate=async(id:string,token:string)=>{
       const loc=await AppService.locateGitCommit.with({signal})(path,graphRequest(next,firstParent,token),id);
       if(signal.aborted)throw new Error('请求已取消');
       if(loc.historyChanged)throw new Error('提交快照已过期，请刷新图谱');
       return loc.offset;
     };
     if(mode==='locate'&&prior){
       if(isRemote&&!prior.graphVersion)throw new Error('远程主机版本较旧，请升级主机后跨页定位');
       const index=await locate(hash,token);
       if(index<0)throw new Error('此提交不在当前范围内，请切换到所有分支或关闭第一父提交模式');
       start=restore&&index>=restore.start&&index<restore.start+50?restore.start:Math.max(0,index-24);
       if(restore)explicitTop=Math.max(0,restore.top-(start-restore.start)*GIT_GRAPH_ROW_HEIGHT);
     }
     let page=await get(start,token);
     if(signal.aborted)return;
     if(page.historyChanged){
       page=await get(0,'');start=0;token='';
       if(signal.aborted)return;
       if(page.historyChanged)throw new Error('历史记录发生变化，请刷新图谱');
     }
     next=resolveGraphFilter(next,page);
     const same=!!prior&&!!token&&page.token===prior.token;
     let items=page.items, more=page.more;
     if(same&&mode==='more'&&prior){
       const known=new Set(prior.items.map(i=>i.hash));const fresh=items.filter(i=>!known.has(i.hash));
       items=prior.items.concat(fresh);start=prior.start;more=more&&!!fresh.length;
       if(items.length>maxRows){const drop=items.length-maxRows;start+=drop;items=items.slice(drop);memory.top=Math.max(0,memory.top-drop*GIT_GRAPH_ROW_HEIGHT)}
     }else if(same&&mode==='previous'&&prior){
       const fresh=items.slice(0,prior.start-start);
       items=fresh.concat(prior.items);more=prior.more||items.length>maxRows;items=items.slice(0,maxRows);
       memory.top+=fresh.length*GIT_GRAPH_ROW_HEIGHT;
     }else if(!same){
       focus=hash==='HEAD'?page.head:hash||memory.selected;
       if(focus&&!items.some(item=>item.hash===focus)&&page.more&&(!isRemote||page.graphVersion)){
         const index=await locate(focus,page.token);
         if(index>=0){start=Math.max(0,index-24);page=await get(start,page.token);if(signal.aborted)return;
           items=page.items;more=page.more;
         }
       }
       if(!hash&&focus&&start===memory.start)explicitTop=memory.top;
     }
     if(signal.aborted)return;
     if(page.historyChanged)throw new Error('历史记录发生变化，请刷新图谱');
     if(JSON.stringify(next)!==JSON.stringify(filter)){memory.filter=JSON.stringify([next,firstParent]);saveFilter({filter:next})}
     const updated={...page,items,more,start};
     range.current=updated;memory.start=start;
     if(!paging||!same){
       if(!items.some(item=>item.hash===focus)){focus=items[0]?.hash??'';explicitTop=0}
       memory.top=explicitTop??0;choose(focus,false);
       setTarget(explicitTop===undefined?{hash:focus}:{hash:focus,top:explicitTop});
     }
     setState({page:updated,loading:false,error:''});
   }catch(e){if(!signal.aborted)setState(prev=>({...prev,loading:false,error:errorText(e)}))}
   finally{if(active.current===ctrl)active.current=null}
 },[path,filter,filterKey,firstParent,memory,choose,saveFilter]);
 useEffect(()=>{
  views.set(tab,memory);
  void fetchPage();
  return ()=>{active.current?.abort();active.current=null};
 },[tab,fetchPage,workspaceKey,memory]);
 function reveal(hash:string,restore?:Position){
   if(!hash)return;
   const prior=range.current;
   if(!restore&&memory.selected!==hash)remember();
   if(prior?.items.some(item=>item.hash===hash)){
     if(active.current){active.current.abort();active.current=null}
     setState({page:prior,loading:false,error:''});choose(hash,false);
     setTarget(restore?{hash,top:Math.max(0,restore.top+(restore.start-prior.start)*GIT_GRAPH_ROW_HEIGHT)}:{hash});
   }else void fetchPage('locate',hash,restore);
 }
 const request=useMemo(()=>graphRequest(filter,firstParent,state.page?.token),[filter,firstParent,state.page?.token]);
 const legacy=isRemote&&!!state.page&&!state.page.graphVersion;
 function change(next:GraphFilter){if(JSON.stringify(next)!==JSON.stringify(filter))saveFilter({filter:next})}
 function back(){const last=memory.back.pop();if(last)reveal(last.selected,last)}
 return {...state,filter,change,selected,choose,reveal,target,readTop,writeTop,fetchPage,request,legacy,back,canGoBack:!!memory.back.length};
}

const noItems:WorkspaceCommit[]=[];
export function useGraphSearch(path:string,history:ReturnType<typeof useGitGraphHistory>,query:string,filters:SearchFields,offset:number){
 const {request,legacy,page}=history;
 const searching=!!query.trim()||Object.values(filters).some(Boolean);
 const fallback=legacy?page?.items:undefined;
 const load=useCallback(async(signal:AbortSignal)=>{
  await new Promise<void>((resolve,reject)=>{
    const timer=window.setTimeout(resolve,200);
    signal.addEventListener('abort',()=>{window.clearTimeout(timer);reject(signal.reason)},{once:true});
  });
  const parsed=parseGraphSearch(query,filters);
  if(fallback){
    if(parsed.path)throw new Error('远程主机版本较旧，暂不支持按路径搜索');
    const items=fallback.filter(item=>localGraphMatch(item,parsed));return {items:items.slice(offset,offset+50),total:items.length};
  }
  const result=await AppService.searchGitHistory.with({signal})(path,{...request,offset},parsed);
  if(result.historyChanged)throw new Error('历史快照已过期，请刷新图谱');
  return result;
 },[path,request,query,filters,offset,fallback]);
 const result=useGitRead(searching&&!!request.token,load,request.token);
 return {searching,loading:result.loading,error:result.error,items:result.value?.items??noItems,total:result.value?.total??0};
}
