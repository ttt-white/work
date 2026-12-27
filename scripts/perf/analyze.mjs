import { build } from 'vite';
import { gzipSync } from 'node:zlib';
import { relative } from 'node:path';
import { initialFiles,mib,report } from './report.mjs';

const result=await build({logLevel:'error',build:{manifest:true,write:false,reportCompressedSize:false}});
const outputs=(Array.isArray(result)?result:[result]).flatMap(item=>item.output);
const manifest=JSON.parse(outputs.find(item=>item.fileName==='.vite/manifest.json').source);
const initial=initialFiles(manifest);
const modules=[],files=[],packages=new Map();
// Module weights are Rolldown's pre-minification lengths. Only the generated
// chunk bytes and network report are used as budgets.
for(const item of outputs){
 if(item.fileName.startsWith('.vite/'))continue;
 const code=item.type==='chunk'?item.code:item.source;
 const startup=initial.includes(item.fileName);
 files.push({path:item.fileName,startup,bytes:Buffer.byteLength(code),gzip:gzipSync(code).length});
 if(item.type!=='chunk')continue;
 for(const [id,m] of Object.entries(item.modules)){
  const path=relative(process.cwd(),id).replaceAll('\\','/');
  const parts=path.split('node_modules/');const name=parts.at(-1);
  const pkg=parts.length===1?'app/'+(name.split('/').slice(0,3).join('/')):name.split('/').slice(0,name.startsWith('@')?2:1).join('/');
  const row=packages.get(pkg)??{name:pkg,rendered:0,startup:0,versions:new Set()};
  const version=path.split('.pnpm/')[1]?.split('/')[0];if(version)row.versions.add(version);
  row.rendered+=m.renderedLength;if(startup)row.startup+=m.renderedLength;packages.set(pkg,row);
  modules.push({path:name,chunk:item.fileName,rendered:m.renderedLength,startup});
 }
}
const ranked=[...packages.values()].map(item=>({...item,versions:[...item.versions]})).sort((a,b)=>b.startup-a.startup||b.rendered-a.rendered);
const startupBytes=files.filter(item=>item.startup).reduce((sum,item)=>sum+item.bytes,0);
console.log('Static JS',mib(startupBytes),'MiB');console.table(ranked.slice(0,20).map(({name,rendered,startup})=>({name,rendered,startup})));
report('analyze','Vite production, rendered module weights before minification',{startupBytes,files:files.sort((a,b)=>b.bytes-a.bytes),duplicatePackages:ranked.filter(x=>x.versions.length>1),packages:ranked,modules});
