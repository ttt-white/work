import {fileScopeOf} from './workspace-files';
import type {WorkspaceFileScope} from '@/mygo';

// The shortcut may mount a closed sidebar. Consume its seed only in the matching explorer.
let request:{scope:string;seed:string}|undefined;
export const explorerFindEvent='work:find-in-explorer';
export function requestExplorerFind(workspace:WorkspaceFileScope,target:EventTarget|null){
  if(!workspace.path)return;
  const selection=target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && ['text','search','url'].includes(target.type))
    ? target.value.slice(target.selectionStart??0,target.selectionEnd??0)
    : target instanceof HTMLInputElement ? '' : window.getSelection()?.toString()??'';
  const seed=selection.trim()&&!/[\r\n]/.test(selection)&&selection.length<=1024?selection:'';
  request={scope:JSON.stringify(fileScopeOf(workspace)),seed};
  window.dispatchEvent(new Event(explorerFindEvent));
}
export function takeExplorerFind(scope:string){
  const current=request;
  request=undefined;
  return current?.scope===scope ? current.seed : undefined;
}
