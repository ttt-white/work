import { useLayoutEffect, useRef } from 'react';
import { mountSharedStyles } from './shared-styles';
import type { WorkChatProps, WorkUI } from '../../../../packages/plugin-sdk/src/sdk';
import { ChatPane } from '../../features/chat/components/chat-pane';
import { ChatExtensionContext } from '../../features/chat/lib/chat-extension';
import { ExternalChat, BoundChat, PaneScope } from '../../store';
import { useExternalChat } from './external-chat';
function ControlledChat(props: WorkChatProps) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (root.current ? mountSharedStyles(root.current) : undefined), []);
  const { state, actions } = useExternalChat(props);
  return (
    <div ref={root} style={{ display: 'contents' }}>
      <ChatExtensionContext.Provider
        value={{
          title: props.title,
          placeholder: props.placeholder ?? '输入消息',
          toolbar: props.toolbar,
          message: (message) => props.renderMessage?.(message),
          reply: !!props.reply,
          stop: props.onStop,
          retry: props.onRetry,
          canRetry: props.canRetry,
        }}
      >
        <ExternalChat state={state} actions={actions}>
          <ChatPane />
        </ExternalChat>
      </ChatExtensionContext.Provider>
    </div>
  );
}
export function WorkspaceChat({ groupId, tabId }: { groupId: string; tabId: string }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (root.current ? mountSharedStyles(root.current) : undefined), []);
  return (
    <div ref={root} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PaneScope groupId={groupId}>
        <BoundChat groupId={groupId} tabId={tabId}>
          <ChatPane />
        </BoundChat>
      </PaneScope>
    </div>
  );
}
export const pluginUI: Omit<WorkUI, 'FilePreview'> = Object.freeze({ Chat: ControlledChat, WorkspaceChat });
