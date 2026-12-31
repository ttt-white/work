import {createContext, useContext, useLayoutEffect, useRef} from 'react';
import type {ConversationFolder, FileLinkTarget} from '@/mygo';
import {AppService} from '@/mygo';
import type {FileLocation} from '../../markdown/lib/markdown-file-target';

export type ExplorerRoute = {kind:'workspace';path:string;directory:boolean} | {kind:'linked';folder:ConversationFolder;target:FileLinkTarget};
export type ConversationPreview = {folder:ConversationFolder; target:FileLinkTarget; location?: FileLocation};
export type RunFileSource = {kind:'automation'|'orchestration';runId:string;repository:string;worktreeId?:string;branch?:string;blocked?:boolean};
export const RunFiles=createContext<RunFileSource|undefined>(undefined);
export type FileLinkRequest = {result?:RunFileSource|undefined;current?:(()=>boolean)|undefined;project:string;path:string;groupId?:string;ptyId?:string;location?:FileLocation|undefined;conversation?:ConversationFolder|undefined};

// Keep a link's lifetime separate from the page (which can switch from
// run details to an editable draft without ever closing the modal).
export function useFileLinkOwner(){
 const result=useContext(RunFiles);
 const generation=useRef(0);
 useLayoutEffect(()=>()=>{generation.current++},[result?.kind,result?.runId,result?.blocked,result?.worktreeId]);
 return ()=>{
  const token=generation.current;
  return {result,current:()=>token===generation.current&&!result?.blocked};
 };
}

// Markdown can also be rendered in a project document or a different
// split. The handler must use the owner of the link, not the focused pane.
export const ConversationFiles = createContext<ConversationFolder | undefined>(undefined);
export function useConversationFolder(path:string,workspace:string) {
 const owner=useContext(ConversationFiles);
 if (owner?.chatId && owner.workspace?.path===workspace && /^(?:[a-z]:[\\/]|\/).*?[\\/]chat-scratch[\\/][0-9a-f]{32}(?:[\\/]|$)/i.test(path))return owner;
 return undefined;
}
export async function conversationImage(folder:ConversationFolder,source:string) {
 const target=await AppService.resolveConversationItem(folder,source);
 if(target.directory) return '';
 const doc=await AppService.readConversationFile(folder,target.path);
 return doc.kind==='image'?doc.content:'';
}
