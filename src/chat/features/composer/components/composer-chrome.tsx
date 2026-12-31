import { FileTypeIcon } from '../../files/components/file-type-icon';
import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { Input } from '@/chat/ui/input';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  CircleStop,
  CornerDownRight,
  GripVertical,
  Image as ImageIcon,
  ListEnd,
  Pencil,
  Play,
  Plus,
  Reply,
  Save,
  Send,
  Trash2,
  X,
} from 'lucide-react';

import { AgentIcon } from '@/chat/features/agents/components/agent-icon';
import { agentLabel } from '@/chat/features/agents/lib/option-copy';
import { applyImageEdit } from '../lib/image-draft';
import { MediaViewer } from '@/chat/features/editor/components/media-viewer';
import { applyMarkdownKeyEdit, PromptEditor } from '@/chat/features/composer/components/prompt-editor';
import { IS_MAC } from '@/chat/shared/lib/workbench-shortcuts';
import type { MarkdownKey } from '@/chat/features/markdown/lib/markdown-line-edits';
import { draftSlashCommand, retainedPicks, type PickedSkill } from '@/chat/features/composer/lib/slash-picker';
import { queueBatchBlock, type QueueBatchBlock } from '@/chat/features/chat/lib/turn-content';
import { readAttachments } from '@/chat/reply';
import { useChat } from '@/chat/store';
import type { AgentId, Attachment, QueuedMessage } from '@/chat/types';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

function RemoveAttachmentButton({ onRemove }: { onRemove: () => void }) {
  return (
    <Button
      variant="plain"
      type="button"
      onClick={onRemove}
      tooltip
      aria-label="移除附件"
      className="border-border bg-chat-canvas text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border transition-colors focus-visible:ring-2 focus-visible:outline-none"
    >
      <X className="size-3" />
    </Button>
  );
}

function ImageAttachmentPreview({
  attachment,
  onRemove,
  onOpen,
}: {
  attachment: Attachment;
  onRemove: () => void;
  onOpen?: (() => void) | undefined;
}) {
  return (
    <div className="relative size-14 shrink-0">
      <Button
        variant="plain"
        type="button"
        aria-label={`查看图片：${attachment.name}`}
        title={attachment.name}
        onClick={onOpen}
        className="border-border bg-chat-canvas hover:border-ring focus-visible:ring-ring relative flex size-full items-center justify-center overflow-hidden rounded-md border transition-colors focus-visible:ring-2 focus-visible:outline-none"
      >
        {attachment.dataUrl ? (
          <img src={attachment.dataUrl} alt={attachment.name} className="size-full object-cover" />
        ) : (
          <FileTypeIcon path={attachment.name} className="text-muted-foreground size-5" />
        )}
      </Button>
      <RemoveAttachmentButton onRemove={onRemove} />
    </div>
  );
}

function FileAttachmentPreview({ attachment, onRemove }: { attachment: Attachment; onRemove: () => void }) {
  return (
    <div className="relative h-14 w-40 max-w-full shrink-0">
      <div className="border-border bg-chat-canvas flex size-full items-center gap-2 overflow-hidden rounded-md border px-2 text-xs">
        <FileTypeIcon path={attachment.name} className="text-muted-foreground size-4 shrink-0" />
        <span className="text-foreground min-w-0 truncate" ref={titleOnOverflow(attachment.name)}>
          {attachment.name}
        </span>
      </div>
      <RemoveAttachmentButton onRemove={onRemove} />
    </div>
  );
}

export function ComposerAttachments() {
  const { state, actions } = useChat();
  const [viewing, setViewing] = useState<Attachment | null>(null);
  if (state.attachments.length === 0) {
    return null;
  }
  return (
    <>
      <div className="mb-2 flex w-full flex-wrap gap-2 px-1 pt-1.5">
        {state.attachments.map((attachment) =>
          attachment.kind === 'image' ? (
            <ImageAttachmentPreview
              key={attachment.id}
              attachment={attachment}
              onRemove={() => actions.removeAttachment(attachment.id)}
              onOpen={attachment.dataUrl ? () => setViewing(attachment) : undefined}
            />
          ) : (
            <FileAttachmentPreview
              key={attachment.id}
              attachment={attachment}
              onRemove={() => actions.removeAttachment(attachment.id)}
            />
          ),
        )}
      </div>
      <MediaViewer image={viewing} original={viewing} onClose={() => setViewing(null)} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Queued messages
// ---------------------------------------------------------------------------

function ReplyQuoteRow({
  quote,
  lineRef,
  clipped,
  expanded,
}: {
  quote: NonNullable<QueuedMessage['replyQuote']>;
  lineRef?: React.RefObject<HTMLSpanElement | null> | undefined;
  clipped?: boolean;
  expanded?: boolean | undefined;
}) {
  const label = quote.author === 'agent' ? `回复了 ${quote.label ?? '智能体'}` : '回复了你的消息';
  const firstLine = quote.excerpt.split(/\r?\n/).find((row) => row.trim()) ?? '';
  if (expanded) {
    return (
      <div className="border-border text-muted-foreground mt-1.5 flex min-w-0 gap-1 border-l-2 pl-2 text-xs">
        <Reply aria-hidden className="mt-0.5 size-3 shrink-0" />
        <div className="min-w-0">
          <div className="shrink-0">{label}</div>
          <div className="break-words whitespace-pre-wrap">{quote.excerpt}</div>
        </div>
      </div>
    );
  }
  return (
    <div
      className="text-muted-foreground mb-1.5 flex min-w-0 items-center gap-1 text-xs"
      title={quote.excerpt !== firstLine ? quote.excerpt : undefined}
    >
      <Reply aria-hidden className="size-3 shrink-0" />
      <span className="shrink-0">{label}</span>
      <span aria-hidden>·</span>
      <span ref={lineRef} className="min-w-0 truncate" title={clipped && quote.excerpt === firstLine ? firstLine : undefined}>
        {firstLine}
      </span>
    </div>
  );
}

function QueuedMessageCard({
  item,
  index,
  isWorking,
  targetsOtherAgent,
  switchesTo,
  editDisabled,
  dragging,
  insertion,
  onEdit,
  onDelete,
  onSend,
  onGripPointerDown,
  onGripKeyDown,
}: {
  item: QueuedMessage;
  index: number;
  isWorking: boolean;
  targetsOtherAgent: boolean;
  switchesTo: AgentId | undefined;
  editDisabled: boolean;
  dragging: boolean;
  insertion: 'before' | 'after' | undefined;
  onEdit: () => void;
  onDelete: () => void;
  onSend: () => void;
  onGripPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onGripKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [lineClipped, setLineClipped] = useState(false);
  const [quoteClipped, setQuoteClipped] = useState(false);
  const lineRef = useRef<HTMLParagraphElement>(null);
  const quoteRef = useRef<HTMLSpanElement>(null);
  const textId = useId();
  const line = item.markdown || (item.images.length === 1 ? (item.images[0]?.name ?? '附件') : `${item.images.length} 个附件`);
  const action = !isWorking ? 'send' : targetsOtherAgent ? 'interrupt' : 'steer';
  const actionLabel = action === 'send' ? '发送' : action === 'interrupt' ? '中断并切换' : '立即发送';
  const hint =
    action === 'send'
      ? '立即发送此消息'
      : action === 'interrupt'
        ? '中断当前任务，切换智能体并发送此消息'
        : '中断当前任务并立即发送此消息';
  const quote = item.replyQuote;
  const showShortcut = index === 0 && !targetsOtherAgent && !item.failure;
  const sendTitle =
    item.failure?.message ??
    (showShortcut ? `${hint} (${IS_MAC ? '⌘⇧⏎' : 'Ctrl+Shift+Enter'})` : action === 'send' ? undefined : hint);
  const switchBadge = switchesTo ? (
    <p className="text-muted-foreground flex items-center gap-1 text-xs">
      <span aria-hidden className="inline-flex shrink-0">
        <AgentIcon agent={switchesTo} size={12} />
      </span>
      <span className="truncate">切换到 {agentLabel(switchesTo)}</span>
    </p>
  ) : null;

  useLayoutEffect(() => {
    if (expanded) {
      return;
    }
    const element = lineRef.current;
    if (!element) {
      return;
    }
    const measure = () => setLineClipped(element.scrollWidth > element.clientWidth + 0.5);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded, line]);

  useLayoutEffect(() => {
    if (expanded || !quote) {
      return;
    }
    const element = quoteRef.current;
    if (!element) {
      return;
    }
    const measure = () => setQuoteClipped(element.scrollWidth > element.clientWidth + 0.5);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded, quote]);

  const maskClass =
    !expanded &&
    'group-hover/queued:[mask-image:linear-gradient(to_left,transparent_50px,#000_66px)] group-has-[:focus-visible]/queued:[mask-image:linear-gradient(to_left,transparent_50px,#000_66px)] [@media(hover:none)]:group-focus-within/queued:[mask-image:linear-gradient(to_left,transparent_50px,#000_66px)]';
  const showExpand = expanded || lineClipped || Boolean(quote && quoteClipped);
  const expandLabel = expanded ? '收起' : '展开完整消息';
  return (
    <li
      tabIndex={-1}
      data-queued-message-id={item.id}
      data-queued-message-state={item.failure ? 'failed' : 'waiting'}
      className={cn(
        'group/queued relative px-2.5 py-1.5 outline-none',
        dragging && 'opacity-60',
        showShortcut && '[[data-native-chat-root]:has([data-native-chat-steer-preview=steer-queued])_&]:bg-accent',
      )}
    >
      {insertion ? (
        <span
          aria-hidden
          className={cn('bg-primary pointer-events-none absolute inset-x-0 h-0.5', insertion === 'before' ? 'top-0' : 'bottom-0')}
        />
      ) : null}
      <div className={cn('flex gap-1', expanded ? 'items-start' : 'items-center')}>
        <span className="relative flex size-3.5 shrink-0 items-center justify-center">
          <ListEnd
            className="text-muted-foreground size-3.5 group-hover/queued:opacity-0 group-has-[:focus-visible]/queued:opacity-0 [@media(hover:none)]:opacity-0"
            aria-hidden
          />
          <span className="absolute inset-0 flex items-center justify-center opacity-0 group-hover/queued:opacity-100 group-has-[:focus-visible]/queued:opacity-100 [@media(hover:none)]:opacity-100">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="h-7 w-5 cursor-grab touch-none active:cursor-grabbing"
              tooltip="拖动或用上下方向键调整顺序。"
              aria-label="调整消息顺序"
              aria-keyshortcuts="ArrowUp ArrowDown"
              onPointerDown={onGripPointerDown}
              onKeyDown={onGripKeyDown}
            >
              <GripVertical className="size-3.5" />
            </Button>
          </span>
        </span>
        <div className={cn('min-w-0 flex-1', maskClass, expanded && 'pr-[calc(max(24px,var(--spacing)*6)*2+1px)]')}>
          {expanded ? (
            <div id={textId} className="scrollbar-sleek mt-1 max-h-60 overflow-y-auto">
              {line ? <p className="text-foreground text-sm break-words whitespace-pre-wrap">{line}</p> : null}
              {quote ? <ReplyQuoteRow quote={quote} expanded /> : null}
            </div>
          ) : (
            <>
              {line ? (
                <p ref={lineRef} className="text-foreground truncate text-sm" title={lineClipped ? line : undefined}>
                  {line}
                </p>
              ) : null}
              {quote ? <ReplyQuoteRow quote={quote} lineRef={quoteRef} clipped={quoteClipped} /> : null}
            </>
          )}
          {switchBadge}
          {item.failure ? (
            <p className="text-destructive flex items-center gap-1 text-xs">
              <AlertCircle aria-hidden className="size-3.5 shrink-0" />
              {item.failure.code === 'unconfirmed' ? '无法确认消息是否送达，请先检查对话' : '你的消息未发送'}
            </p>
          ) : null}
        </div>
        <div className="relative flex shrink-0 items-center gap-px [--queued-row-inset:calc((max(24px,var(--spacing)*6)-var(--spacing)*3.5)/2)]">
          <div className="pointer-events-none absolute inset-y-0 right-[calc(100%+1px)] flex items-center gap-px opacity-0 transition-opacity group-hover/queued:pointer-events-auto group-hover/queued:opacity-100 group-has-[:focus-visible]/queued:pointer-events-auto group-has-[:focus-visible]/queued:opacity-100 motion-reduce:transition-none [@media(hover:none)]:group-focus-within/queued:pointer-events-auto [@media(hover:none)]:group-focus-within/queued:opacity-100">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="min-h-[24px] min-w-[24px]"
              aria-label="编辑消息"
              disabled={editDisabled}
              onClick={onEdit}
            >
              <Pencil className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="min-h-[24px] min-w-[24px]"
              aria-label="删除"
              onClick={onDelete}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </div>
          {item.images.length > 0 ? (
            <span
              role="img"
              tabIndex={0}
              title={item.images.map((image) => image.name).join(', ')}
              aria-label={`${item.images.length} 个附件`}
              className="text-muted-foreground focus-visible:ring-ring flex h-6 shrink-0 items-center gap-0.5 px-[var(--queued-row-inset)] text-xs focus-visible:ring-2 focus-visible:outline-none"
            >
              <ImageIcon className="size-3.5" aria-hidden />
              <span aria-hidden>{item.images.length}</span>
            </span>
          ) : null}
          {showExpand ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="min-h-[24px] min-w-[24px]"
              aria-label={expandLabel}
              aria-expanded={expanded}
              aria-controls={expanded ? textId : undefined}
              onClick={() => setExpanded((value) => !value)}
            >
              <ChevronDown
                className={cn('size-4 transition-transform motion-reduce:transition-none', expanded && 'rotate-180')}
              />
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className={cn(
              'min-h-[24px] min-w-[24px]',
              showShortcut &&
                'hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50 [[data-native-chat-root]:has([data-native-chat-steer-preview=steer-queued])_&]:bg-primary [[data-native-chat-root]:has([data-native-chat-steer-preview=steer-queued])_&]:text-primary-foreground',
            )}
            tooltip={sendTitle ?? true}
            data-queued-message-send=""
            disabled={!!item.failure && (isWorking || editDisabled)}
            onClick={onSend}
          >
            {item.failure ? (
              <AlertCircle aria-hidden className="text-destructive size-3" />
            ) : action === 'steer' ? (
              <CornerDownRight className="ml-[calc(var(--queued-row-inset)-var(--spacing)*1.5)] size-3" />
            ) : action === 'interrupt' ? (
              <CircleStop className="ml-[calc(var(--queued-row-inset)-var(--spacing)*1.5)] size-3" />
            ) : (
              <Send className="ml-[calc(var(--queued-row-inset)-var(--spacing)*1.5)] size-3" />
            )}
            {item.failure ? '重试' : actionLabel}
          </Button>
        </div>
      </div>
    </li>
  );
}

function QueuedMessageInlineEditor({
  item,
  onSave,
  onCancel,
}: {
  item: QueuedMessage;
  onSave: (markdown: string, images: Attachment[], skills: PickedSkill[]) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(item.markdown);
  const [skills, setSkills] = useState(item.pickedSkills ?? []);
  const [attachments, setAttachments] = useState<Attachment[]>(item.images);
  const [viewing, setViewing] = useState<Attachment | null>(null);
  const [, setCaret] = useState(item.markdown.length);
  const editorRef = useRef<Editor | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const rowRef = useRef<HTMLLIElement>(null);
  const hasContent = draft.trim() !== '' || attachments.length > 0;

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      editorRef.current?.commands.focus('end');
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useLayoutEffect(() => {
    const element = rowRef.current;
    const list = element?.closest('ul');
    if (!element || !list) {
      return;
    }
    const reveal = (): void => {
      const bounds = list.getBoundingClientRect();
      const viewportTop = bounds.top + list.clientTop;
      const viewportBottom = viewportTop + list.clientHeight;
      if (!list.clientHeight) {
        return;
      }
      const content = element.getBoundingClientRect();
      const delta =
        content.height > list.clientHeight
          ? content.bottom - viewportBottom
          : content.top < viewportTop
            ? content.top - viewportTop
            : Math.max(0, content.bottom - viewportBottom);
      if (delta) {
        list.scrollTop += delta;
      }
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(element);
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  const { actions } = useChat();
  const addFiles = async (files: File[]) => {
    try {
      const added = await readAttachments(files, attachments.length);
      setAttachments((prev) => [...prev, ...added]);
    } catch (e) {
      actions.pushNotice({ kind: 'error', text: e instanceof Error ? e.message : '无法读取附件' });
    }
  };

  const save = () => {
    if (!hasContent) {
      return;
    }
    const command = draftSlashCommand(draft, item.targetAgent, skills);
    if (command?.name === 'mcp') {
      // Keep editing the same row. Saving the command would send it when the queue drains.
      setDraft(command.argument);
      setSkills(retainedPicks(command.argument, skills, -draft.lastIndexOf(command.argument)));
      actions.openMcpTray();
      return;
    }
    onSave(draft, attachments, skills);
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    const markdownKey = event.key === 'Enter' || event.key === 'Tab' || event.key === 'ArrowDown' || event.key === 'ArrowRight';
    if (
      markdownKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      editorRef.current &&
      applyMarkdownKeyEdit(editorRef.current, event.key as MarkdownKey, event.shiftKey)
    ) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      save();
    }
  };

  return (
    <li ref={rowRef} data-queued-message-id={item.id} data-queued-message-state="waiting">
      <div data-queued-message-editor="" className="px-2.5 py-1.5">
        {item.images.length > 0 ? (
          <div className="text-muted-foreground flex min-h-7 items-center gap-1.5 pl-4.5 text-xs">
            <span className="inline-flex items-center gap-0.5">
              <ImageIcon className="size-3.5" aria-hidden />
              <span>{item.images.length}</span>
            </span>
          </div>
        ) : null}
        <div className="group/composer native-chat-input">
          {item.replyQuote ? (
            <div className="mb-1 px-1.5 pt-1">
              <ReplyQuoteRow quote={item.replyQuote} />
            </div>
          ) : null}
          {attachments.length > 0 ? (
            <div className="mb-2 flex w-full flex-wrap gap-2 px-1 pt-1.5">
              {attachments.map((attachment) =>
                attachment.kind === 'image' ? (
                  <ImageAttachmentPreview
                    key={attachment.id}
                    attachment={attachment}
                    onRemove={() => setAttachments((prev) => prev.filter((entry) => entry.id !== attachment.id))}
                    onOpen={attachment.dataUrl ? () => setViewing(attachment) : undefined}
                  />
                ) : (
                  <FileAttachmentPreview
                    key={attachment.id}
                    attachment={attachment}
                    onRemove={() => setAttachments((prev) => prev.filter((entry) => entry.id !== attachment.id))}
                  />
                ),
              )}
            </div>
          ) : null}
          <PromptEditor
            agent={item.targetAgent}
            value={draft}
            pickedSkills={skills}
            onChange={(text, picks) => {
              setDraft(text);
              setSkills(picks);
            }}
            onCaretChange={(_text, nextCaret) => setCaret(nextCaret)}
            onFiles={addFiles}
            onKeyDown={handleKeyDown}
            placeholder="编辑消息"
            editorRef={editorRef}
            className="max-h-[calc(8lh+0.5rem)] min-h-7 pointer-coarse:min-h-11"
          />
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <Button
              type="button"
              variant="chat-ghost"
              size="icon-sm"
              aria-label="添加附件"
              onClick={() => fileRef.current?.click()}
              className="pointer-coarse:size-11"
            >
              <Plus className="size-4" />
            </Button>
            <Input
              surface="plain"
              ref={fileRef}
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp,image/gif,text/*,.md,.json,.csv,.ts,.tsx,.js,.jsx,.go,.css,.html"
              className="hidden"
              onChange={(event) => {
                const files = [...(event.currentTarget.files ?? [])];
                if (files.length > 0) {
                  addFiles(files);
                }
                event.currentTarget.value = '';
              }}
            />
            <div className="ml-auto flex items-center gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
                取消
              </Button>
              <Button
                type="button"
                variant="composer-primary"
                size="sm"
                aria-label="保存"
                disabled={!hasContent}
                onMouseDown={(event) => event.preventDefault()}
                onClick={save}
              >
                <span data-composer-primary-label>保存</span>
                <span data-composer-primary-icon aria-hidden="true" className="hidden">
                  <Save className="size-4" />
                </span>
              </Button>
            </div>
          </div>
        </div>
      </div>
      <MediaViewer
        image={viewing}
        original={viewing}
        onClose={() => setViewing(null)}
        onApply={(edit) => {
          const next = applyImageEdit(attachments, draft, edit);
          setAttachments(next.attachments);
          setDraft(next.draft);
        }}
      />
    </li>
  );
}

type QueueDragState = {
  id: string;
  overId: string | null;
  position: 'before' | 'after';
};

const QUEUE_BATCH_BLOCK_COPY: Record<QueueBatchBlock, string> = {
  stopping: '请等待当前任务停止后再合并发送。',
  working: '当前任务结束后才能合并发送。',
  editing: '请先完成消息编辑，再合并发送。',
  command: '队列中的斜杠命令需要单独发送。',
  settings: '队列中的模型、推理强度或权限不同，请分别发送。',
  limits: '合并后的附件超过 6 个，请分别发送。',
};

export function ComposerQueue() {
  const { state, actions } = useChat();
  const [expanded, setExpanded] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const [shortPane, setShortPane] = useState(false);
  const [dragState, setDragState] = useState<QueueDragState | null>(null);
  const dragRef = useRef<{ id: string; pointerId: number } | null>(null);
  const regionRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const reasonId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const count = state.queue.length;
  const editing = state.editingQueueId !== null;
  const failedItem = state.queue.find((item) => item.failure);
  const paused = !state.isWorking && count > 0 && !failedItem;
  const batchBlock = queueBatchBlock(state);
  const sendAll = count >= 2 && !failedItem ? { block: batchBlock, onPress: () => actions.sendAllQueued() } : undefined;
  const batchReason = sendAll?.block ? QUEUE_BATCH_BLOCK_COPY[sendAll.block] : undefined;
  const hasBatchAndPause = Boolean(sendAll && paused);

  useEffect(() => {
    if (editing || failedItem) {
      setExpanded(true);
    }
  }, [editing, failedItem]);

  // The queue keeps at most six rows; a short pane shows one with "+N more" until opened.
  const hasQueue = count > 0;
  useLayoutEffect(() => {
    if (!hasQueue) {
      return;
    }
    const root = regionRef.current?.closest<HTMLElement>('[data-native-chat-root]');
    if (!root || typeof ResizeObserver === 'undefined') {
      return;
    }
    const read = () => setShortPane(root.clientHeight < 660);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(root);
    return () => observer.disconnect();
  }, [hasQueue]);

  useLayoutEffect(() => {
    if (expanded && listRef.current) {
      listRef.current.scrollTop = failedItem ? 0 : listRef.current.scrollHeight;
    }
  }, [count, expanded, failedItem]);

  const beginDrag = (id: string) => (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || count < 2) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { id, pointerId: event.pointerId };
    setDragState({ id, overId: null, position: 'before' });
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLUListElement>) => {
    const drag = dragRef.current;
    const list = listRef.current;
    if (!drag || !list) {
      return;
    }
    const rows = [...list.querySelectorAll<HTMLElement>('[data-queued-message-id]')];
    const fromIndex = rows.findIndex((row) => row.dataset['queuedMessageId'] === drag.id);
    if (fromIndex < 0) {
      return;
    }
    let overRow: HTMLElement | null = null;
    let overIndex = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    rows.forEach((row, index) => {
      if (row.dataset['queuedMessageId'] === drag.id) {
        return;
      }
      const rect = row.getBoundingClientRect();
      const distance = Math.abs(event.clientY - (rect.top + rect.height / 2));
      if (distance < bestDistance) {
        bestDistance = distance;
        overRow = row;
        overIndex = index;
      }
    });
    const overId = overRow ? ((overRow as HTMLElement).dataset['queuedMessageId'] ?? null) : null;
    if (!overId || overIndex < 0) {
      setDragState((prev) => (prev && prev.id === drag.id ? { ...prev, overId: null } : prev));
      return;
    }
    const position = fromIndex < overIndex ? 'after' : 'before';
    setDragState({ id: drag.id, overId, position });
  };

  const endDrag = () => {
    const drag = dragRef.current;
    const target = dragState;
    dragRef.current = null;
    setDragState(null);
    if (drag && target?.overId && target.overId !== drag.id) {
      actions.reorderQueued(drag.id, target.overId, target.position);
    }
  };

  if (count === 0) {
    return null;
  }

  const rowCap = shortPane ? 1 : 6;
  const hiddenCount = Math.max(0, count - rowCap);
  const offersMore = expanded && !editing && shortPane && hiddenCount > 0;
  const shownQueue = offersMore && !showAll ? state.queue.slice(0, rowCap) : state.queue;

  return (
    <div ref={regionRef} data-native-chat-composer-tray-stack="" className="@container/composer-tray-stack mx-2 -mb-3 shrink-0">
      <div
        data-native-chat-composer-tray-frame=""
        className="border-chat-composer-border bg-muted text-muted-foreground overflow-hidden rounded-xl border pb-3 text-xs"
      >
        <div
          data-native-chat-queue=""
          data-composer-tray-item=""
          data-editing={editing || undefined}
          aria-live="polite"
          className="relative shrink-0"
        >
          <div
            data-composer-tray-row=""
            className="text-muted-foreground @container text-xs transition-opacity duration-150 motion-reduce:transition-none starting:opacity-0"
          >
            <div data-native-chat-dock-pinned="">
              <div className={cn('flex items-center gap-1 px-1.5', sendAll ? 'min-h-8 flex-wrap py-1' : 'h-8')}>
                <Button
                  variant="plain"
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={listId}
                  onClick={() => setExpanded((value) => !value)}
                  className={cn(
                    'group/queue-header hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1.5 text-left outline-none focus-visible:ring-2',
                    hasBatchAndPause && 'max-w-full min-w-36 @max-xs:basis-full',
                  )}
                >
                  <span className="min-w-0 truncate">
                    {paused && !expanded ? <span>已暂停 · </span> : null}
                    <span className="text-foreground group-hover/queue-header:text-accent-foreground font-medium">
                      {expanded ? (paused ? '已暂停' : '已排队') : `${count} 条待发送`}
                    </span>
                  </span>
                  {expanded ? (
                    <ChevronUp className="size-3 shrink-0" aria-hidden />
                  ) : (
                    <ChevronDown className="size-3 shrink-0" aria-hidden />
                  )}
                </Button>
                {sendAll ? (
                  <Button
                    type="button"
                    variant="chat-tool"
                    size="xs"
                    className={cn('shrink-0', hasBatchAndPause && 'ml-auto')}
                    disabled={Boolean(batchReason)}
                    aria-describedby={batchReason ? reasonId : undefined}
                    onClick={sendAll.onPress}
                  >
                    <Send className="size-3" />
                    合并发送
                  </Button>
                ) : null}
                {paused ? (
                  <>
                    <Button type="button" variant="chat-tool" size="xs" className="shrink-0" onClick={() => actions.clearQueue()}>
                      <Trash2 className="size-3" />
                      清空
                    </Button>
                    <Button type="button" variant="default" size="xs" className="shrink-0" onClick={() => actions.resumeQueue()}>
                      <Play className="size-3" />
                      继续
                    </Button>
                  </>
                ) : null}
              </div>
              {batchReason ? (
                <p id={reasonId} className={cn('text-muted-foreground px-3 text-xs', !expanded && 'pb-1')}>
                  {batchReason}
                </p>
              ) : null}
            </div>
            {expanded ? (
              <ul
                ref={listRef}
                id={listId}
                aria-label="排队消息"
                onPointerMove={handlePointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                className={cn('scrollbar-sleek overflow-y-auto px-1.5 pb-1.5', editing ? 'max-h-72' : 'max-h-40')}
              >
                {(() => {
                  let cursor = state.activeAgent;
                  return shownQueue.map((item, index) => {
                    const target = item.targetAgent;
                    const switchesTo = target && target !== cursor ? target : undefined;
                    if (target) {
                      cursor = target;
                    }
                    const targetsOtherAgent = Boolean(target && target !== state.activeAgent);
                    return state.editingQueueId === item.id ? (
                      <QueuedMessageInlineEditor
                        key={item.id}
                        item={item}
                        onSave={(markdown, images, skills) => {
                          actions.saveQueuedEdit(item.id, markdown, images, skills);
                        }}
                        onCancel={() => actions.cancelEditQueued()}
                      />
                    ) : (
                      <QueuedMessageCard
                        key={item.id}
                        item={item}
                        index={index}
                        isWorking={state.isWorking}
                        targetsOtherAgent={targetsOtherAgent}
                        switchesTo={switchesTo}
                        editDisabled={editing}
                        dragging={dragState?.id === item.id}
                        insertion={dragState?.overId === item.id ? dragState.position : undefined}
                        onEdit={() => actions.beginEditQueued(item.id)}
                        onDelete={() => actions.removeQueued(item.id)}
                        onSend={() => actions.sendQueuedNow(item.id, !!item.failure)}
                        onGripPointerDown={beginDrag(item.id)}
                        onGripKeyDown={(event) => {
                          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
                            return;
                          }
                          event.preventDefault();
                          actions.moveQueued(item.id, event.key === 'ArrowUp' ? 'up' : 'down');
                        }}
                      />
                    );
                  });
                })()}
              </ul>
            ) : null}
            {offersMore ? (
              <Button
                variant="plain"
                type="button"
                aria-controls={listId}
                aria-expanded={showAll}
                onClick={() => setShowAll((value) => !value)}
                className="text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:outline-foreground/45 mx-1 mb-1 shrink-0 rounded-md px-1.5 py-1 text-left text-xs font-medium focus-visible:outline-[1.5px]"
              >
                {showAll ? '收起' : `另有 ${hiddenCount} 条`}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
