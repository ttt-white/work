import { useState } from 'react';
import type { WorkChatProps } from '../../../../packages/plugin-sdk/src/sdk';
import { externalChatState, useShellFields, type ChatActions, type ChatState } from '../../store';

const noAction = () => {};
const noAsync = async () => {};

/** External sessions never inherit actions that mutate native workbench conversations. */
const inactiveActions = {
  decidePlan: noAction,
  refreshModels: noAsync,
  refreshWorkspace: noAsync,
  chooseProject: noAsync,
  openProject: noAsync,
  switchBranch: noAsync,
  toggleTheme: noAction,
  captureDictationTarget: () => null,
  rewindTo: noAsync,
  addFiles: noAsync,
  removeAttachment: noAction,
  setOption: noAction,
  switchTo: noAction,
  steer: noAction,
  sendQueuedNow: noAction,
  sendAllQueued: noAction,
  reorderQueued: noAction,
  removeQueued: noAction,
  moveQueued: noAction,
  clearQueue: noAction,
  resumeQueue: noAction,
  beginEditQueued: noAction,
  saveQueuedEdit: noAction,
  cancelEditQueued: noAction,
  dismissNotice: noAction,
  pushNotice: noAction,
  requestPicker: noAction,
  consumePickerRequest: noAction,
  runSlashCommand: () => false,
  closeResume: noAction,
  resumeHere: noAsync,
  openMcpTray: noAction,
  closeMcpTray: noAction,
  clearConversation: noAction,
  compactConversation: noAction,
  rotateSuggestion: noAction,
  forkFromMessage: noAction,
  requestHandoff: noAction,
};

export function useExternalChat(props: WorkChatProps, clearConversation = noAction) {
  const { shell } = useShellFields('theme');
  const [find, setFind] = useState({ id: props.id, open: false, query: '' });
  const send = (value: string) => {
    if (props.visible === false || props.working || props.disabled || !value.trim()) return;
    props.onSend(value, props.reply?.target ? { replyTo: props.reply.target } : undefined);
  };
  const state: ChatState = {
    ...externalChatState(shell, props.id),
    messages: props.messages,
    draft: props.draft,
    replyTarget: props.reply?.target ?? null,
    findOpen: find.id === props.id && find.open,
    findQuery: find.id === props.id ? find.query : '',
    isActiveGroup: props.visible ?? true,
    isWorking: props.working ?? false,
    externalSendBlock: props.disabled || (props.working ? '正在处理消息' : null),
  };
  const actions: ChatActions = {
    ...inactiveActions,
    setDraft: props.onDraft,
    appendQuote: (quote) => props.onDraft(props.draft + (props.draft ? '\n\n' : '') + quote),
    setReplyTarget: (target) => props.reply?.onChange(target),
    setFindOpen: (open) => setFind((current) => ({ id: props.id, open, query: current.id === props.id ? current.query : '' })),
    setFindQuery: (query) => setFind((current) => ({ id: props.id, query, open: current.id === props.id && current.open })),
    send: () => send(props.draft),
    submitPrompt: send,
    stop: () => props.onStop?.(),
    clearConversation,
  };
  return { state, actions };
}
