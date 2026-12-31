import {fileName, fileParent, inFolder, joinFile, topLevelEntries, type ExplorerRow} from '../../files/lib/workspace-files.ts';

const workspaceType='application/x-work-workspace-files';
type FileDrag={token:string;scope:string;root:string;rows:ExplorerRow[]};
let active:FileDrag|undefined;

export function absoluteFilePath(project:string,path:string){
  const windows=/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(project);
  const absolute=path ? project.replace(/[\\/]+$/,'')+'/'+path : project;
  return windows?absolute.replaceAll('/','\\'):absolute;
}

export function workspaceFileUri(path:string){
  const absolute=path.replaceAll('\\','/').replace(/^\/\/\?\/UNC\//i, '//').replace(/^\/\/\?\/(?=[a-z]:\/)/i, '');
  const parts=absolute.split('/').map((part,i)=>!i&&/^[a-z]:$/i.test(part)?part:encodeURIComponent(part));
  return (absolute.startsWith('//')?'file:':absolute.startsWith('/')?'file://':'file:///')+parts.join('/');
}

export function terminalDropText(paths: readonly string[], windows=false, command='') {
  if (!paths.length || paths.some(path=>!path || /[\p{Cc}\u2028\u2029]/u.test(path))) return '';
  const cmd = windows && /(?:^|[\\/])cmd(?:\.exe)?$/i.test(command);
  if (windows && paths.some(path => /["“”‘’]/.test(path))) return '';
  // cmd expands %variables% even inside quotes, potentially spanning two paths.
  if (cmd && /%.*%|!/.test(paths.join(' '))) return '';
  return paths.map(path=>{
    if (windows) {
      if (/^[a-zA-Z0-9_./@:\\-]+$/.test(path)) return path;
      // PowerShell expands dollar expressions and backticks inside double quotes.
      if (!cmd && /[$`]/.test(path)) return "'" + path.replaceAll("'", "''") + "'";
      return '"' + path + '"';
    }
    return /^[a-zA-Z0-9_./@:-]+$/.test(path)?path:"'"+path.replaceAll("'","'\\''")+"'";
  }).join(' ');
}

export function edgeScroll(top:number,height:number,viewport:number,y:number) {
  const beyond=y<48?y-48:y>viewport-48?y-viewport+48:0;
  return Math.max(0,Math.min(height-viewport,top+(beyond?Math.sign(beyond)*1.25+9*beyond/48:0)));
}

export function moveTargets(rows:readonly ExplorerRow[],dir:string){
  return topLevelEntries(rows).filter(row=>!row.linked&&!row.symlink&&row.version&&fileParent(row.path)!==dir&&!inFolder(dir,row.path))
    .map(row=>({kind:'move',path:row.path,target:joinFile(dir,fileName(row.path)),version:row.version}));
}

export function beginFileDrag(transfer:DataTransfer,scope:string,root:string,rows:ExplorerRow[],width:number){
  const token=crypto.randomUUID();
  active={token,scope,root,rows};
  const paths=rows.map(row=>absoluteFilePath(root,row.path));
  transfer.effectAllowed='copyMove';
  transfer.setData(workspaceType,token);
  transfer.setData('text/plain',paths.join('\n'));
  const row=rows[0];
  if(paths.length===1&&row&&!row.directory&&!row.symlink&&!row.linked&&!row.label.includes(':')){
    const uri=workspaceFileUri(paths[0]!);
    transfer.setData('DownloadURL',`application/octet-stream:${row.label}:${uri}`);
    transfer.setData('text/uri-list',uri);
  }
  if(paths.length>1){
    const preview=document.createElement('div');
    preview.className='pointer-events-none fixed -top-[9999px] -left-[9999px] flex flex-col gap-px';
    preview.style.width=width+'px';
    const labels=rows.slice(0,5).map(item=>item.label);
    if(rows.length>5)labels.push(`另有 ${rows.length-5} 项`);
    for(const [index,label] of labels.entries()){
      const el=document.createElement('div');
      el.className='bg-accent text-accent-foreground h-[26px] truncate rounded-sm py-1 pr-2 pl-10 text-xs';
      el.textContent=label;
      if(index===5)el.style.opacity='0.6';
      preview.appendChild(el);
    }
    document.body.appendChild(preview);
    transfer.setDragImage(preview,12,12);
    window.setTimeout(()=>preview.remove(),0);
  }
}

export function hasFileDrag(transfer:DataTransfer){return !!active && transfer.types.includes(workspaceType)}
export function readFileDrag(transfer:DataTransfer,scope:string){
  if(hasFileDrag(transfer)&&active?.scope===scope&&active.token===transfer.getData(workspaceType))return active;
  return undefined;
}
export function endFileDrag(){active=undefined}

