import { Button } from '@/chat/ui/button';
import {
  FolderOpen,
  MessageSquarePlus,
  MessageSquareShare,
  Minus,
  Plus,
  RotateCcw,
  Settings,
  SquareSplitHorizontal,
  SquareTerminal,
} from 'lucide-react';

import { DEFAULT_CHAT_FONT_SIZE, MAX_CHAT_FONT_SIZE, MIN_CHAT_FONT_SIZE, useChat, useShellFields } from '@/chat/store';
import type { ChatAppearanceWidth } from '@/chat/types';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/chat/ui/dropdown-menu';
import { useKeyboardBindings } from '@/chat/lib/use-keyboard-bindings';
import { cn } from '@/lib/class-names';



const WIDTH_OPTIONS: ReadonlyArray<{ value: ChatAppearanceWidth; label: string }> = [
  { value: 'comfortable', label: '舒适' },
  { value: 'wide', label: '宽' },
  { value: 'full', label: '全宽' },
];

const HEADER_BTN_CLASS =
  'pane-title-trigger focus-visible:ring-ring inline-flex size-[22px] items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:opacity-40 [&_svg]:pointer-events-none';

export function ChatPaneHeader() {
  const { labels } = useKeyboardBindings();
  const { state, actions } = useChat();
  const { shell, actions: shellActions } = useShellFields(
    'activeGroupId',
    'chatAppearance',
    'handoffRequest',
    'showContinueInTerminalButton',
  );
  const { fontSize, width } = shell.chatAppearance;
  const focused = shell.activeGroupId === state.groupId;
  const handoffBlocked = state.loadingHistory ? '正在加载聊天记录，请稍后再试' : shell.handoffRequest ? '已有交接正在进行' : null;

  const keepOpenAndStep =
    (action: 'increase' | 'decrease' | 'reset') =>
    (event: Event): void => {
      event.preventDefault();
      shellActions.setChatFontSize(action);
    };

  return (
    <div
      data-native-chat-pane-header=""
      data-chromeless=""
      data-active-pane={focused ? '' : undefined}
      className="pane-title-bar pointer-events-none absolute top-0.5 right-1 z-20 flex h-[22px] items-center px-0.5 select-none"
    >
      <div className="pane-title-actions pointer-events-auto ml-auto flex shrink-0 items-center gap-0">
        {focused && state.messages.some((message) => message.kind !== 'harness-switch' && message.markdown.trim()) && (
          <Button
            type="button"
            variant="plain"
            aria-label="交接给智能体"
            tooltip={handoffBlocked ?? '将当前对话交接给智能体'}
            aria-description={handoffBlocked ?? undefined}
            data-chat-header-action="handoff"
            className={HEADER_BTN_CLASS}
            disabled={!!handoffBlocked}
            onClick={(event) => {
              event.stopPropagation();
              actions.requestHandoff(event.currentTarget);
            }}
          >
            <MessageSquareShare className="size-3" />
          </Button>
        )}
        {shell.showContinueInTerminalButton ? (
          <Button
            variant="plain"
            type="button"
            aria-label="在终端中继续"
            tooltip={state.sourceSessionId ? '在终端中继续当前对话' : '在终端中启动当前智能体'}
            data-chat-header-action="continue-in-terminal"
            onClick={(event) => {
              event.stopPropagation();
              const agent = state.pendingSwitch ?? state.activeAgent;
              const modelId = state.selections[agent]?.model ?? '';
              void shellActions.continueInTerminal({
                workspacePath: state.workspace.path,
                agent,
                sessionId: state.sourceSessionId ?? '',
                model: modelId,
              });
            }}
            className={HEADER_BTN_CLASS}
          >
            <SquareTerminal className="relative size-3" />
          </Button>
        ) : null}
        <Button
          variant="plain"
          type="button"
          aria-label="新建聊天"
          shortcut="new-agent"
          data-chat-header-action="new-chat"
          onClick={(event) => {
            event.stopPropagation();
            shellActions.createTab(state.groupId);
          }}
          className={HEADER_BTN_CLASS}
        >
          <MessageSquarePlus className="relative size-3" />
        </Button>

        <Button
          variant="plain"
          type="button"
          aria-label="向右拆分"
          shortcut="split-right"
          data-chat-header-action="split-right"
          onClick={(event) => {
            event.stopPropagation();
            shellActions.splitGroup(state.groupId, 'row');
          }}
          className={HEADER_BTN_CLASS}
        >
          <SquareSplitHorizontal className="relative size-3" />
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="plain"
              type="button"
              aria-label="聊天设置"
              tooltip="聊天设置（文字大小、宽度）"
              data-chat-header-action="settings"
              onClick={(event) => event.stopPropagation()}
              className={cn(HEADER_BTN_CLASS, 'data-[state=open]:text-chat-foreground')}
            >
              <Settings className="relative size-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={6} className="w-56" data-native-chat-settings-menu="">
            <DropdownMenuLabel>
              <span className="flex items-center justify-between gap-4">
                <span>文字大小</span>
                <span data-chat-font-size-value="" className="text-muted-foreground font-normal tabular-nums">
                  {fontSize} px
                </span>
              </span>
            </DropdownMenuLabel>
            <DropdownMenuItem disabled={fontSize >= MAX_CHAT_FONT_SIZE} onSelect={keepOpenAndStep('increase')}>
              <Plus className="size-3.5" />
              <span>增大字体大小</span>
              <DropdownMenuShortcut>{labels['zoom-in']}</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={fontSize <= MIN_CHAT_FONT_SIZE} onSelect={keepOpenAndStep('decrease')}>
              <Minus className="size-3.5" />
              <span>减小字体大小</span>
              <DropdownMenuShortcut>{labels['zoom-out']}</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={fontSize === DEFAULT_CHAT_FONT_SIZE} onSelect={keepOpenAndStep('reset')}>
              <RotateCcw className="size-3.5" />
              <span>重置</span>
              <DropdownMenuShortcut>{labels['zoom-reset']}</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>宽度</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={width}
              onValueChange={(next) => {
                if (next === 'comfortable' || next === 'wide' || next === 'full') {
                  shellActions.setChatWidth(next);
                }
              }}
            >
              {WIDTH_OPTIONS.map((option) => (
                <DropdownMenuRadioItem key={option.value} value={option.value}>
                  {option.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            {state.workspace.path && state.messages.length > 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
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
                  <FolderOpen className="size-3.5" />
                  聊天文件
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
