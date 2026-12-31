import { ChevronRight, Files } from 'lucide-react';
import { memo, useContext, useLayoutEffect } from 'react';
import { Button } from '@/chat/ui/button';
import { ChangePanelContext, useChatChanges } from '../lib/use-chat-changes';

export function ChangeCounts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-xs tabular-nums">
      <span className="text-chat-diff-added">+{added}</span>
      <span className="text-chat-diff-removed">−{removed}</span>
    </span>
  );
}

export const ChatChangeBar = memo(function ChatChangeBar({
  path,
  conversationId,
  groupId,
  tabId,
}: {
  path: string;
  conversationId: string;
  groupId: string;
  tabId: string;
}) {
  const [target, setTarget] = useContext(ChangePanelContext)!;
  const {
    scope,
    summary: { value },
  } = useChatChanges(path, conversationId, false);
  const open = target?.tabId === tabId && target.scope.conversationId === conversationId && target.scope.path === path;
  useLayoutEffect(
    () => () => {
      setTarget((current) =>
        current?.tabId === tabId && current.scope.conversationId === conversationId && current.scope.path === path
          ? null
          : current,
      );
    },
    [setTarget, tabId, conversationId, path],
  );
  // Keep listening for the first confirmed edit without occupying any space.
  if (!value?.files) return null;
  const label = `${value.files} 个文件 · ${value.edits} 次修改，累计新增 ${value.added} 行，删除 ${value.removed} 行`;
  return (
    <Button
      type="button"
      variant="plain"
      data-chat-change-bar=""
      aria-expanded={open}
      aria-controls={open ? 'chat-change-panel' : undefined}
      aria-label={`对话变更，${label}${value.truncated ? '，部分记录已截断' : ''}`}
      title={label}
      onClick={(event) => setTarget(open ? null : { scope, groupId, tabId, trigger: event.currentTarget })}
      className="border-chat-composer-border text-chat-foreground-faint hover:bg-accent/50 hover:text-chat-foreground focus-visible:ring-ring aria-expanded:bg-accent/45 flex h-9 w-full min-w-0 cursor-pointer items-center gap-2 rounded-t-[inherit] border-b px-3 text-left text-xs whitespace-nowrap tabular-nums transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset"
    >
      <Files aria-hidden className="size-3.5 shrink-0" />
      <span className="text-chat-foreground shrink-0 font-medium @max-[235px]/composer-field:hidden">对话变更</span>
      <span className="min-w-0 truncate">
        {value.files} 个文件<span className="@max-[420px]/composer-field:hidden"> · {value.edits} 次修改</span>
      </span>
      <span className="ml-auto inline-flex items-center gap-2 @max-[335px]/composer-field:hidden">
        累计 <ChangeCounts added={value.added} removed={value.removed} />
      </span>
      <ChevronRight aria-hidden className="size-3.5 shrink-0 @max-[335px]/composer-field:ml-auto" />
    </Button>
  );
});
