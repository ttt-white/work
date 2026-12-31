import {useCallback,useEffect,useEffectEvent,useRef,useState,type DragEvent,type RefObject} from 'react';
import { isMyGo } from 'mygo-runtime';
import { events, type WorkspaceDrop, type WorkspaceFileAction } from '@/mygo';
import { beginFileDrag,edgeScroll,endFileDrag,hasFileDrag,moveTargets,readFileDrag } from '../../workspace/lib/workspace-drag';
import {fileParent,inFolder,type ExplorerRow} from './workspace-files';

type Options={
  scope:string; project:string;root:string; list:RefObject<HTMLDivElement|null>;
  byPath:ReadonlyMap<string,ExplorerRow>;
  disabled:boolean;
  expand:(path:string)=>void;
  selected:(row:ExplorerRow)=>ExplorerRow[];
  execute:(batch:WorkspaceFileAction[])=>Promise<boolean>;
  importDrop:(dir:string,token:string)=>void;
  error:(message:string)=>void;
};

export function useExplorerDrag({scope,project,root,list,disabled,byPath,expand,selected,execute,importDrop,error}:Options){
  const [highlight,setHighlight]=useState<string|null>(null);
  const [dragging,setDragging]=useState(false);
  const [rootOver,setRootOver]=useState(false);
  const frame=useRef<number|undefined>(undefined);
  const expandTimer=useRef<number|undefined>(undefined);
  const hover=useRef<string|null>(null);
  const location=useRef<{x:number;y:number;native:boolean}|null>(null);
  const source=useRef<ExplorerRow|null>(null);
  const leave=useCallback(()=>{
    if(frame.current!==undefined)cancelAnimationFrame(frame.current);
    frame.current=undefined;
    window.clearTimeout(expandTimer.current);
    hover.current=null;
    location.current=null;
    setHighlight(null);setRootOver(false);
  },[]);
  const end=useCallback(()=>{
    leave();endFileDrag();source.current=null;setDragging(false);
  },[leave]);
  const resolve=(target:EventTarget|null)=>{
    const node=list.current;
    if(!node||node.closest('[inert]')||!node.contains(target instanceof Node?target:null)||disabled)return null;
    const button=target instanceof Element?target.closest<HTMLElement>('[data-row-path]'):null;
    if(button?.hasAttribute('data-linked'))return null;
    const dir=button?.dataset['fileExplorerDropDir']??root;
    if(!inFolder(dir,root))return null;
    return {dir,folder:!!button?.hasAttribute('data-tree-dir')};
  };
  const update=(target:EventTarget|null,native:boolean)=>{
    const dest=resolve(target);
    const dir=dest?.dir??null;
    const parent=source.current?fileParent(source.current.path):null;
    const show=dir!==null&&(native||parent!==dir)&&(!native||dest?.folder);
    setHighlight(show?dir:null);
    setRootOver(dir!==null&&(native?!dest?.folder:dir===root && dir!==parent));
    const next=dest?.folder && dir && !byPath.get(dir)?.open ? dir : null;
    if(hover.current!==next){
      window.clearTimeout(expandTimer.current);
      hover.current=next;
      if(next)expandTimer.current=window.setTimeout(()=>{
        if(hover.current===next && !list.current?.closest('[inert]'))expand(next);
      },500);
    }
    return !!dest;
  };
  const scroll=()=>{
    frame.current=undefined;
    const node=list.current,position=location.current;
    if(!node||!position)return;
    const y=position.y-node.getBoundingClientRect().top;
    const top=edgeScroll(node.scrollTop,node.scrollHeight,node.clientHeight,y);
    if(top===node.scrollTop)return;
    node.scrollTo({ top, behavior: 'instant' });
    update(document.elementFromPoint(position.x,position.y),position.native);
    frame.current=requestAnimationFrame(scroll);
  };
  const over=(event:DragEvent)=>{
    const internal=hasFileDrag(event.dataTransfer);
    if(!internal&&!event.dataTransfer.types.includes('Files'))return;
    event.preventDefault();event.stopPropagation();
    const allowed=update(event.target,!internal);
    event.dataTransfer.dropEffect=allowed?internal?'move':'copy':'none';
    location.current={x:event.clientX,y:event.clientY,native:!internal};
    if(frame.current===undefined)frame.current=requestAnimationFrame(scroll);
  };
  const start=(event:DragEvent<HTMLElement>,row:ExplorerRow,fromSearch=false)=>{
    const rows=fromSearch?[row]:selected(row);
    const length=new TextEncoder().encode(JSON.stringify(rows.map(r=>project+'/'+r.path))).length;
    if(rows.length>256||length>256*1024 || rows.some(row=>row.symlink||row.linked)){
      event.preventDefault();error('无法拖动这些项目，请减少所选数量或移除链接');return;
    }
    source.current=row;
    beginFileDrag(event.dataTransfer,scope,project,rows,event.currentTarget.getBoundingClientRect().width);
    setDragging(true);
  };
  const dropped=(event:DragEvent)=>{
    const drag=readFileDrag(event.dataTransfer,scope);
    if(drag||event.dataTransfer.types.includes('Files')){event.preventDefault();event.stopPropagation()}
    const dest=resolve(event.target);
    end();
    if(!drag||!dest)return;
    const batch=moveTargets(drag.rows,dest.dir);
    if(batch.length)void execute(batch);
  };
  const native=useEffectEvent(({x,y,token}:WorkspaceDrop)=>{
    const dest=resolve(document.elementFromPoint(x,y));
    leave();
    if(dest)importDrop(dest.dir,token);
  });
  useEffect(()=>{
    const off=isMyGo()?events.workspaceFilesDropped.on(event=>native(event)):undefined;
    const finish=()=>{window.setTimeout(end,0)};
    window.addEventListener('dragend',end,true);
    window.addEventListener('drop',finish,true);
    window.addEventListener('blur',end);
    return ()=>{
      off?.();window.removeEventListener('dragend',end,true);window.removeEventListener('drop',finish,true);window.removeEventListener('blur',end);
      endFileDrag();window.clearTimeout(expandTimer.current);
      if(frame.current!==undefined)cancelAnimationFrame(frame.current);
    };
  },[end]);
  return {highlight,rootOver,dragging:dragging||rootOver||highlight!==null,start,end,treeHandlers:{
    onDragOver:over,onDragEnter:over,onDrop:dropped,onDragLeave:(e:DragEvent)=>{
      if(!(e.relatedTarget instanceof Node)||!list.current?.contains(e.relatedTarget))leave();
    },
  }};
}
