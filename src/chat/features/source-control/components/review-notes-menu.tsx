import * as Dialog from '@/chat/ui/dialog-base';
import { ChevronDown, Copy, Loader2, Send, Trash2, X } from 'lucide-react';
import { useReviewNotes } from '@/chat/features/source-control/lib/use-review-notes';
import type { ReviewNote } from '@/chat/features/source-control/lib/review-notes';
import { AGENT_NAMES, AGENT_ORDER } from '@/chat/data';
import { fileName } from '@/chat/features/files/lib/workspace-files';
import { tabTitle, useShell, type WorkbenchNode, type ReviewTarget } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from '@/chat/ui/dropdown-menu';
import { AgentIcon } from '../../agents/components/agent-icon';

export function ClearReviewNotes() {
  const { confirmation, dismiss, remove } = useReviewNotes();
  if (!confirmation) return null;
  const { notes, path } = confirmation;
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/35" />
        <Dialog.Content
          onKeyDown={(event) => event.stopPropagation()}
          className="work-dialog fixed top-1/2 left-1/2 z-[101] grid w-[calc(100%-2rem)] max-w-md -translate-1/2 gap-4 p-4 outline-none"
        >
          <div className="space-y-2 pr-5">
            <Dialog.Title className="text-sm font-semibold">清除笔记</Dialog.Title>
            <Dialog.Description className="text-muted-foreground text-xs wrap-anywhere">
              清除{path ? ' ' + fileName(path) + ' ' : '此工作区'}中的 {notes.length} 条备注？
            </Dialog.Description>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={dismiss}>
              取消
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                remove(notes);
                dismiss();
              }}
            >
              <Trash2 />
              清除笔记
            </Button>
          </div>
          <Dialog.Close className="text-muted-foreground hover:text-foreground absolute top-4 right-4" aria-label="关闭">
            <X className="size-4" />
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type ChatChoice = { label: string; target: ReviewTarget; busy: boolean };
function chatChoices(node: WorkbenchNode): ChatChoice[] {
  if (node.kind === 'split') return [...chatChoices(node.first), ...chatChoices(node.second)];
  return node.group.tabs.flatMap((tab) => {
    if (tab.kind !== 'chat') return [];
    const { session } = tab;
    return [
      {
        label: tabTitle(tab),
        target: { tabId: tab.id, groupId: node.group.id, agent: session.pendingSwitch ?? session.activeAgent },
        busy: !!(session.loadingHistory || session.isWorking || session.isStopping || session.queue.length),
      },
    ];
  });
}
function Targets({ batch, groupId, content }: { batch: ReviewNote[]; groupId: string; content?: string | undefined }) {
  const { shell } = useShell();
  const { send } = useReviewNotes();
  const disabled = shell.workspaceBusy || shell.catalogBusy || !batch.length;
  return (
    <>
      <DropdownMenuLabel>发送注释至</DropdownMenuLabel>
      {chatChoices(shell.root).map(({ target, label, busy }) => (
        <DropdownMenuItem
          key={target.tabId}
          disabled={disabled || busy || !shell.available.includes(target.agent)}
          onSelect={() => void send(batch, target, content)}
        >
          <AgentIcon agent={target.agent} size={15} />
          <span className="max-w-52 truncate">{label}</span>
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuLabel>新智能体</DropdownMenuLabel>
      {AGENT_ORDER.filter((agent) => shell.available.includes(agent)).map((agent) => (
        <DropdownMenuItem disabled={disabled} key={agent} onSelect={() => void send(batch, { agent, groupId }, content)}>
          <AgentIcon agent={agent} size={15} />
          {AGENT_NAMES[agent]}
        </DropdownMenuItem>
      ))}
    </>
  );
}
export function ReviewNotesMenu({
  path,
  groupId,
  markdownContent,
}: {
  path?: string | undefined;
  groupId: string;
  markdownContent?: string | undefined;
}) {
  const { notes, groups, pending, clear, copy } = useReviewNotes();
  const markdown = markdownContent !== undefined;
  const file = path ? groups.get(path) : notes;
  const request = markdown ? file?.filter((n) => n.source === 'markdown') : file;
  if (!request?.length) return null;
  const available = (markdown ? request : notes).filter((n) => !pending.has(n.id));
  const primary = path ? available.filter((n) => n.filePath === path) : available;
  const count = primary.length || request.length;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button aria-label={'将 ' + count + ' 条备注发送给智能体'} disabled={!primary.length} size="xs" className="gap-1 text-xs">
          {primary.length ? (
            <>
              <Send className="size-3.5" />
              <span>发送 {count} 条备注</span>
              <ChevronDown className="size-3" />
            </>
          ) : (
            <>
              <Loader2 className="size-3.5 animate-spin" />
              正在发送…
            </>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[180px]">
        {path && !markdown ? (
          <>
            <DropdownMenuLabel>发送笔记</DropdownMenuLabel>
            {[
              { label: '这个文件', batch: primary },
              { label: '所有未发送的笔记', batch: available },
            ].map(({ label, batch }) => (
              <DropdownMenuSub key={label}>
                <DropdownMenuSubTrigger disabled={!batch.length}>
                  <span className="flex flex-1 items-center justify-between gap-3">
                    {label}
                    <span className="text-muted-foreground text-xs tabular-nums">{batch.length}</span>
                  </span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="min-w-[180px]">
                  <Targets batch={batch} groupId={groupId} content={markdownContent} />
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ))}
          </>
        ) : (
          <Targets batch={primary} groupId={groupId} content={markdownContent} />
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void copy(request, markdownContent)}>
          <Copy className="size-3.5" />
          复制备注
        </DropdownMenuItem>
        <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => clear(request, path)}>
          <Trash2 className="size-3.5" />
          清除备注…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
