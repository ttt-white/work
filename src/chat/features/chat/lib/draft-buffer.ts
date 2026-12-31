// Read storage at flush time so drafts for other workspaces and windows survive.
export function createDraftBuffer<T = string>(save:(target:T,value:string)=>void){
 let pending:{target:T;value:string}|undefined;
 let wait:number|undefined,deadline:number|undefined;
 function clear(){window.clearTimeout(wait);window.clearTimeout(deadline);wait=deadline=undefined;pending=undefined;}
 function flush(){const item=pending;clear();if(item)save(item.target,item.value);}
 function schedule(target:T,value:string){
  if(!target)return;
  if(pending && pending.target!==target)flush();
  pending={target,value};
  window.clearTimeout(wait);wait=window.setTimeout(flush,300);
  deadline??=window.setTimeout(flush,2000);
 }
 function write(target:T,value:string){
  if(!target)return;
  if(pending?.target===target)clear();
  save(target,value);
 }
 return {schedule,write,flush,hasPending:()=>!!pending};
}
