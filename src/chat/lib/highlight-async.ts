import workerURL from './highlight.worker?worker&url';

// The editor and transcript can request the same snippet at the same time.
// Keep one parse until it completes, and release the worker when idle.
const jobs = new Map<string,Promise<string|null>>();
let worker: Worker | undefined;
let next = 0;
let unsupported = false;
let idle: ReturnType<typeof setTimeout> | undefined;
const requests = new Map<number,(value:string|null|undefined)=>void>();
function stop(){worker?.terminate();worker=undefined;clearTimeout(idle);}
function interrupt(compatibility:boolean){
  unsupported ||= compatibility;
  stop();
  for (const done of requests.values()) done(compatibility?undefined:null);
  requests.clear();
}
async function render(code:string,language:string){
  if(code.length>=16*1024 && !unsupported && typeof Worker==='function'){
    try{
      if(!worker){
        const current=new Worker(workerURL,{type:'module',name:'Work code'});
        worker=current;
        current.onerror=e=>{e.preventDefault();if(current===worker)interrupt(true);};
        current.onmessageerror=()=>{if(current===worker)interrupt(true);};
        current.onmessage=({data}:{data:{id:number;html:string|null}})=>{
          if(current!==worker)return;
          requests.get(data.id)?.(data.html);
          requests.delete(data.id);
          if(!requests.size)idle=setTimeout(stop,30000);
        };
      }
      clearTimeout(idle);
      const id=++next;
      const pending=new Promise<string|null|undefined>(done=>{
        // Do not repeat a timed-out regular expression on the UI thread.
        const timer=setTimeout(()=>interrupt(false),10000);
        requests.set(id,html=>{clearTimeout(timer);done(html);});
      });
      worker.postMessage({id,code,language});
      const html=await pending;
      if(html!==undefined)return html;
    }catch{interrupt(true);}
  }
  // The local module and all its language chunks are shared by both paths.
  const engine: typeof import('./highlight-engine')=await import(/* @vite-ignore */ workerURL);
  return engine.highlight(code,language);
}
export function highlightAsync(code:string,language:string){
  const key=language+'\0'+code;
  const existing=jobs.get(key);
  if(existing)return existing;
  const task=render(code,language).finally(()=>jobs.delete(key));
  jobs.set(key,task);
  return task;
}
