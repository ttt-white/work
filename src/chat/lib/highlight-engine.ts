import hljs from 'highlight.js/lib/core';
import { aliases, loaders, nested } from 'virtual:work-highlight-languages';

const loaded = new Map<string,Promise<void>>();
function resolve(name: string){
  if (Object.hasOwn(loaders,name)) return name;
  return Object.hasOwn(aliases,name) ? aliases[name] : undefined;
}
export async function highlight(code: string, language:string) {
  const name = resolve(language.toLowerCase());
  if(!name) return null;
  const needed = new Set<string>();
  function collect(id:string){
    if (needed.has(id)) return;
    needed.add(id);
    for(const dep of nested[id] ?? []) {
      const child = resolve(dep);
      if(child) collect(child);
    }
  }
  collect(name);
  await Promise.all([...needed].map(id=>{
    if(!loaded.has(id)) loaded.set(id,loaders[id]!().then(({default:grammar})=>hljs.registerLanguage(id,grammar), error=>{loaded.delete(id);throw error;}));
    return loaded.get(id);
  }));
  return hljs.highlight(code,{language:name,ignoreIllegals:true}).value;
}

