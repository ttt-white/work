import { ChatAppearanceMenu } from './chat-appearance-menu';
import { FolderOpen, MessageSquareShare, SquareTerminal, ChartNoAxesColumn } from 'lucide-react';
import { terminalResumeSource, useChat, useShellFields } from '@/chat/store';
import {
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSubTrigger,
} from '@/chat/ui/dropdown-menu';

export function ChatPaneMenu({ trigger }: { trigger: React.RefObject<HTMLButtonElement | null> }) {
  const { state, actions } = useChat();
  const { shell, actions: shellActions } = useShellFields('chatAppearance', 'handoffRequest', 'showContinueInTerminalButton');
  const agent = state.pendingSwitch ?? state.activeAgent;
  const model = state.selections[agent]?.model ?? '';
  const tokens = state.usage?.tokens ?? 0;
  const context = state.usage?.window || state.agents[agent]?.models.find((row) => row.value === model)?.contextWindow;
  const handoffBlocked = state.loadingHistory ? '正在加载聊天记录，请稍后再试' : shell.handoffRequest ? '已有交接正在进行' : null;

  return (
    <>
      <DropdownMenuItem
        disabled={!state.workspace.path || !state.messages.length}
        onSelect={() =>
          void shellActions.openFileLink({
            project: state.workspace.path,
            path: '',
            conversation: {
              workspace: {
                path: state.workspace.path,
                branch: state.workspace.branch,
                detached: state.workspace.detached,
              },
              chatId: state.tabId,
            },
          })
        }
      >
        <FolderOpen /> 本会话文档
      </DropdownMenuItem>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <ChartNoAxesColumn /> 本会话用量
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="w-56 px-3 py-2 text-xs">
          <div className="flex items-center justify-between gap-3">
            <span>上下文</span>
            <span className="tabular-nums">
              {tokens.toLocaleString()}
              {context ? ' / ' + context.toLocaleString() : ''} tokens
            </span>
          </div>
          {context ? (
            <div className="bg-muted mt-2 h-1 overflow-hidden rounded-full">
              <div className="bg-primary h-full" style={{ width: Math.min(100, (tokens / context) * 100) + '%' }} />
            </div>
          ) : null}
          {model && (
            <div className="text-muted-foreground mt-2 truncate" title={model}>
              {model}
            </div>
          )}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      {state.messages.some((message) => message.kind !== 'harness-switch' && message.markdown.trim()) && (
        <DropdownMenuItem
          disabled={!!handoffBlocked}
          aria-description={handoffBlocked ?? undefined}
          data-chat-header-action="handoff"
          onSelect={() => actions.requestHandoff(trigger.current ?? undefined)}
        >
          <MessageSquareShare /> 交接给智能体
        </DropdownMenuItem>
      )}
      {shell.showContinueInTerminalButton && (
        <DropdownMenuItem
          data-chat-header-action="continue-in-terminal"
          onSelect={() =>
            void shellActions.continueInTerminal({
              workspacePath: state.workspace.path,
              agent,
              ...terminalResumeSource(state, agent),
              model,
            })
          }
        >
          <SquareTerminal /> 在终端中继续
        </DropdownMenuItem>
      )}
      <ChatAppearanceMenu />
      <DropdownMenuSeparator />
    </>
  );
}
