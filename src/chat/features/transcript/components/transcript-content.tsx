import { RotateCcw } from 'lucide-react';
import { useChatExtension } from '../../chat/lib/chat-extension';
import { inlineImage } from '@/chat/features/editor/lib/preview-bytes';
import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/chat/ui/collapsible';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  commandPreview,
  firstRealCommandLine,
  formatDuration,
  formatTime,
  formatToolRunSummary,
  formatUserMessageForDisplay,
  shouldFoldUserMessage,
  turnStatus,
} from '@/chat/features/transcript/lib/transcript-display';
import { ConversationPlan, ConversationWorkflow } from '../../orchestration/components/conversation';
import { useCodeHighlight } from '@/chat/features/editor/lib/use-code-highlight';
import {
  AlertCircle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Brain,
  Check,
  ChevronRight,
  Copy,
  Eye,
  FileMinus2,
  FilePen,
  FilePlus2,
  GitFork,
  History,
  Loader2,
  Pencil,
  Quote,
  Reply,
  Search,
  SquareTerminal,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';

import { isMyGo } from 'mygo-runtime';
import type { ChatRewindPreview } from '@/mygo';
import { AgentIcon } from '@/chat/features/agents/components/agent-icon';
import { FileActionLink } from '@/chat/features/files/components/file-action-link';
import { RAIL_MIN_WIDTH } from '@/chat/features/transcript/lib/message-rail';
import { MessageTurnRail } from '@/chat/features/transcript/components/message-turn-rail';
import { useNativeChatPacedText } from '@/chat/features/transcript/lib/use-native-chat-paced-text';
import { ChatMarkdown, isLocalRasterImagePath } from '@/chat/features/markdown/components/markdown';
import { TranscriptWindow, useTranscriptPosition, type TranscriptNavigation } from './transcript-window';
import { TranscriptFindBar } from '@/chat/features/transcript/components/transcript-find-bar';
import { MediaViewer, type ViewerImage } from '@/chat/features/editor/components/media-viewer';
import { agentLabel } from '@/chat/features/agents/lib/option-copy';
import { formatNativeChatQuote } from '@/chat/features/composer/lib/quote';
import { focusChatComposer, NATIVE_CHAT_REVEAL_EVENT, announceNativeChatMessagesChanged } from '@/chat/features/chat/lib/message-reveal';
import { NativeChatReplyRevealsContext, useNativeChatReplyReveals } from '@/chat/features/transcript/lib/native-chat-reply-reveals';
import { useChat, useShellFields, useTranscriptMessages } from '@/chat/store';
import type { AgentId, ChatMessage, HarnessSwitchInfo, ReplyQuote, ToolDiffFile, ToolLine, ToolRun } from '@/chat/types';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';
import { Dialog, DialogContent, DialogTitle, DialogHeader, DialogDescription, DialogFooter } from '@/chat/ui/dialog';
import { cn } from '@/lib/class-names';

const NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS = 'mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-4 px-[5px]';

// A rewind can only originate from a rendered turn. Its form ships with those
// turns so it is immediately available, including for the first context click.
export function RewindConfirmDialog({
  messageId,
  onCancel,
  onConfirm,
}: {
  messageId: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { actions } = useChat();
  const [preview, setPreview] = useState<ChatRewindPreview | null>(null);
  const [reason, setReason] = useState('正在核对文件快照…');
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const previewRewind = actions.previewRewind;
  useEffect(() => {
    if (!previewRewind) return;
    let current = true;
    void previewRewind(messageId).then(
      (result) => {
        if (current) setPreview(result);
      },
      (error: unknown) => {
        if (current) setReason(error instanceof Error ? error.message : String(error));
      },
    );
    return () => {
      current = false;
    };
  }, [messageId, previewRewind]);

  const confirm = async () => {
    if (busy || (checked && !preview)) return;
    setBusy(true);
    try {
      await actions.rewindTo(messageId, checked && preview ? preview : undefined);
      onConfirm();
    } catch (error) {
      setBusy(false);
      setFailure(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onCancel()}>
      <DialogContent showClose={false} className="max-w-[420px]">
        <DialogHeader>
          <DialogTitle>回溯到此处？</DialogTitle>
          <DialogDescription>此消息及之后的所有内容都将被丢弃。此消息会回到输入框，你可以编辑后重新发送。</DialogDescription>
        </DialogHeader>
        {previewRewind && (
          <div className="border-border/70 bg-muted/20 space-y-2 rounded-lg border px-3 py-2.5">
            <label className="flex items-start gap-3">
              <Checkbox
                checked={checked}
                onCheckedChange={(yes) => {
                  setChecked(yes === true);
                  setFailure('');
                }}
                disabled={!preview || busy}
                className="mt-0.5"
                aria-label="同时回溯工作区文件"
              />
              <span className="min-w-0 flex-1">
                <span className="text-foreground block text-sm font-medium">同时回溯工作区文件</span>
                <span className="text-muted-foreground mt-0.5 block text-xs leading-relaxed" role="status">
                  {preview
                    ? '仅恢复以下 ' +
                      preview.files.length +
                      ' 个文件到发送前的状态。命令行等未报告的变更不会撤销，Git 暂存区不变。'
                    : reason}
                </span>
              </span>
            </label>
            {preview && (
              <ul className="max-h-40 space-y-1 overflow-auto text-xs">
                {preview.files.map((file) => (
                  <li key={file.path} className="flex items-start justify-between gap-2">
                    <span className="break-all">{file.path}</span>
                    <span className="text-muted-foreground shrink-0">{file.action}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {failure && (
          <p role="alert" className="text-destructive text-xs break-all">
            {failure}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onCancel}>
            取消
          </Button>
          <Button type="button" size="sm" disabled={busy} onClick={() => void confirm()}>
            {busy ? '正在回溯…' : checked ? '回溯对话和文件' : '回溯'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function WorkingStatus({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return (
    <div
      data-native-chat-turn-status="active"
      aria-label="智能体，智能体正在回复"
      className="text-chat-foreground-faint flex min-h-6 items-center gap-1 text-sm tabular-nums"
    >
      <span>已工作 {formatDuration(seconds)}</span>
    </div>
  );
}

function SendingStatusLine({ agent }: { agent: AgentId | undefined }) {
  const extension = useChatExtension();
  const name = extension?.title ?? agentLabel(agent ?? 'pi');
  return (
    <div
      data-native-chat-turn-activity="true"
      aria-live="polite"
      aria-atomic="true"
      className="text-chat-foreground flex min-h-6 items-center gap-1.5 text-sm leading-relaxed"
    >
      <Loader2 className="text-chat-foreground-faint size-3.5 shrink-0 animate-spin" aria-hidden />
      <span className="min-w-0 truncate">{extension ? '正在检索 ' + name + '…' : '正在发送给 ' + name + '...'}</span>
    </div>
  );
}

function HarnessSwitchDividerRow({ info, timestamp }: { info: HarnessSwitchInfo; timestamp: number }) {
  const timeText = formatTime(timestamp);
  const fullTime = new Date(timestamp).toLocaleString();
  const label = `从 ${info.fromModelLabel} 切换至 ${info.toModelLabel}`;
  const viaNote = info.via === 'cli' ? '通过 CLI 变更' : '在此聊天中更改';
  return (
    <div
      role="separator"
      aria-label={label}
      data-native-chat-harness-switched="true"
      className="text-chat-foreground-faint flex items-center gap-3 py-2 text-xs select-none"
    >
      <span className="bg-border h-px flex-1" />
      <span
        title={`${viaNote} · ${fullTime}`}
        tabIndex={0}
        className="focus-visible:ring-ring inline-flex min-w-0 items-center gap-1.5 rounded-sm focus-visible:ring-2 focus-visible:outline-none"
      >
        <span className="inline-flex min-w-0 items-center gap-1 whitespace-nowrap">
          <AgentIcon agent={info.fromAgent} size={12} />
          <span className="truncate">{info.fromModelLabel}</span>
        </span>
        <ArrowRight aria-hidden className="size-3 shrink-0 opacity-60" />
        <span className="text-chat-foreground inline-flex min-w-0 items-center gap-1 font-medium whitespace-nowrap">
          <AgentIcon agent={info.toAgent} size={12} />
          <span className="truncate">{info.toModelLabel}</span>
        </span>
        <span className="shrink-0 whitespace-nowrap tabular-nums">· {timeText}</span>
      </span>
      <span className="bg-border h-px flex-1" />
    </div>
  );
}

function ForkActionButton({ messageId, disabled }: { messageId: string; disabled?: boolean }) {
  const { actions } = useChat();
  const extension = useChatExtension();
  if (extension) return null;
  return (
    <Button
      variant="plain"
      type="button"
      tooltip="从此回复创建分支。新聊天将包含本轮结束前的完整回复"
      aria-label="从此回复创建分支"
      aria-disabled={disabled || undefined}
      onClick={() => {
        if (!disabled) actions.forkFromMessage(messageId);
      }}
      className="text-chat-hint hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring flex size-6 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none aria-disabled:opacity-50"
    >
      <GitFork className="size-3.5" />
    </Button>
  );
}

function MessageTimestamp({ timestamp, focusable = false }: { timestamp: number; focusable?: boolean | undefined }) {
  const date = new Date(timestamp);
  const full = date.toLocaleString();
  return (
    <time
      dateTime={date.toISOString()}
      title={full}
      aria-label={full}
      tabIndex={focusable ? 0 : undefined}
      className="text-chat-foreground-faint focus-visible:ring-ring rounded-md text-xs whitespace-nowrap tabular-nums focus-visible:ring-2 focus-visible:outline-none"
    >
      {formatTime(timestamp)}
    </time>
  );
}

function CopyButton({ text, className }: { text: string; className?: string | undefined }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
      }
    },
    [],
  );
  const label = copied ? '已复制' : '复制消息';
  return (
    <Button
      variant="plain"
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          if (timer.current !== null) {
            window.clearTimeout(timer.current);
          }
          timer.current = window.setTimeout(() => {
            timer.current = null;
            setCopied(false);
          }, 1500);
        });
      }}
      aria-label={label}
      tooltip
      className={cn(
        'text-chat-foreground-faint hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring flex size-6 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none',
        className,
        copied && 'text-status-success',
      )}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </Button>
  );
}

function ReplyAction({
  messageId,
  author,
  text,
  agent,
  className,
}: {
  messageId: string;
  author: 'user' | 'agent';
  text: string;
  agent?: ChatMessage['agent'] | undefined;
  className?: string | undefined;
}) {
  const { actions } = useChat();
  const extension = useChatExtension();
  if (extension && !extension.reply) return null;
  return (
    <Button
      variant="plain"
      type="button"
      data-native-chat-reply-action=""
      tooltip
      aria-label="回复"
      onClick={(event) => {
        actions.setReplyTarget({
          messageId,
          author,
          excerpt: text,
          ...(author === 'agent' && agent ? { agentLabel: agentLabel(agent) } : {}),
        });
        focusChatComposer(event.currentTarget);
      }}
      className={cn(
        'text-chat-foreground-faint hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring flex size-6 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none',
        className,
      )}
    >
      <Reply className="size-3.5" />
    </Button>
  );
}

function ReplyQuoteChip({ quote }: { quote: ReplyQuote }) {
  const label = quote.author === 'agent' ? `回复了 ${quote.label ?? '智能体'}` : '回复了你的消息';
  const firstLine = quote.excerpt.split(/\r?\n/).find((line) => line.trim()) ?? '';
  return (
    <div
      className="text-muted-foreground mb-1.5 flex min-w-0 items-center gap-1 text-xs"
      title={quote.excerpt !== firstLine ? quote.excerpt : undefined}
    >
      <Reply aria-hidden className="size-3 shrink-0" />
      <span className="shrink-0">{label}</span>
      <span aria-hidden>·</span>
      <span className="min-w-0 truncate" ref={titleOnOverflow(quote.excerpt === firstLine ? firstLine : undefined)}>
        {firstLine}
      </span>
    </div>
  );
}

function RewindActionButton({ disabledReason, onClick }: { disabledReason: string | null; onClick: () => void }) {
  const extension = useChatExtension();
  if (extension) return null;
  const label = '回溯到此处';
  return (
    <Button
      variant="plain"
      type="button"
      aria-label={label}
      aria-description={disabledReason ?? undefined}
      tooltip={disabledReason ?? true}
      aria-disabled={Boolean(disabledReason)}
      onClick={() => {
        if (!disabledReason) {
          onClick();
        }
      }}
      className={cn(
        'text-chat-foreground-faint hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring flex size-6 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none',
        disabledReason && 'cursor-not-allowed opacity-50',
      )}
    >
      <History className="size-3.5" />
    </Button>
  );
}

const UserMessageRow = memo(function UserMessageRow({
  message,
  rewindDisabledReason,
  onRewind,
}: {
  message: ChatMessage;
  rewindDisabledReason: string | null;
  onRewind: (messageId: string) => void;
}) {
  const extension = useChatExtension();
  const markdown = message.markdown;
  const { display, skillName } = useMemo(() => formatUserMessageForDisplay(markdown), [markdown]);
  const foldable = useMemo(() => shouldFoldUserMessage(display), [display]);
  const [expanded, setExpanded] = useState(false);
  const [viewing, setViewing] = useState<ViewerImage | null>(null);
  return (
    <div
      data-native-chat-message-id={markdown ? message.id : undefined}
      data-native-chat-message-author="user"
      data-native-chat-rail-prompt={message.id}
      data-native-chat-rewind-item={message.id}
      className="group relative flex flex-col items-end gap-0.5"
    >
      <div
        data-native-chat-user-bubble=""
        data-native-chat-user-folded={foldable && !expanded ? 'true' : undefined}
        className="border-chat-user-border bg-chat-user-surface text-chat-foreground-strong max-w-[80%] min-w-0 rounded-lg border px-3 py-2 text-sm select-text"
      >
        {message.images && message.images.length > 0 ? (
          <div className="mb-2 flex flex-wrap gap-2">
            {message.images.map((image) =>
              image.kind === 'file' ? (
                <span
                  key={image.id}
                  ref={titleOnOverflow(image.name)}
                  className="bg-chat-canvas max-w-full truncate rounded-md border px-2 py-1 text-xs"
                >
                  {image.name}
                </span>
              ) : (
                <Button
                  variant="plain"
                  key={image.id}
                  type="button"
                  aria-label={`查看图片：${image.name}`}
                  title={image.dataUrl ? image.name : undefined}
                  onClick={image.dataUrl ? () => setViewing({ name: image.name, dataUrl: image.dataUrl }) : undefined}
                  className="border-border bg-chat-canvas hover:border-ring focus-visible:ring-ring size-20 overflow-hidden rounded-md border transition-colors focus-visible:ring-2 focus-visible:outline-none"
                >
                  {image.dataUrl ? (
                    <img src={image.dataUrl} alt={image.name} className="size-full object-cover" />
                  ) : (
                    <span className="text-muted-foreground grid size-full place-items-center text-xs">{image.name}</span>
                  )}
                </Button>
              ),
            )}
          </div>
        ) : null}
        {message.replyQuote ? <ReplyQuoteChip quote={message.replyQuote} /> : null}
        {skillName ? (
          <div className="text-chat-foreground-faint mb-1.5 flex items-center gap-1.5 text-xs">
            <span className="bg-chat-canvas border-border/70 rounded px-1.5 py-0.5 font-mono text-[11px]">
              /skill:{skillName}
            </span>
          </div>
        ) : null}
        {display ? (
          <div className="relative">
            <div className={foldable ? 'native-chat-user-fold' : undefined} data-open={foldable ? expanded : undefined}>
              <div className="min-h-0 overflow-hidden">
                <ChatMarkdown content={display} workspacePath={message.sourceWorkspacePath} className="text-sm" />
              </div>
            </div>
            {foldable && !expanded ? (
              <div
                aria-hidden="true"
                className="from-chat-user-surface via-chat-user-surface/85 pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t to-transparent"
              />
            ) : null}
          </div>
        ) : null}
        {foldable ? (
          <div className="mt-1.5 flex justify-start">
            <Button
              variant="plain"
              type="button"
              data-native-chat-user-message-fold-toggle={expanded ? 'collapse' : 'expand'}
              onClick={() => setExpanded((value) => !value)}
              className="text-chat-foreground-faint hover:text-chat-foreground focus-visible:ring-ring rounded-md px-1 py-0.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none"
            >
              {expanded ? '折叠消息' : '显示完整消息'}
            </Button>
          </div>
        ) : null}
      </div>
      {extension?.message(message)}
      {markdown || message.timestamp ? (
        <div
          data-native-chat-find-skip=""
          className="can-hover:pointer-events-none can-hover:opacity-0 mt-0.5 flex h-6 items-center gap-1 transition-opacity select-none group-hover:pointer-events-auto group-hover:opacity-100 [.group:has(:focus-visible)_&]:pointer-events-auto [.group:has(:focus-visible)_&]:opacity-100"
        >
          {markdown ? <CopyButton text={markdown} /> : null}
          {markdown ? <ReplyAction messageId={message.id} author="user" text={markdown} /> : null}
          <MessageTimestamp timestamp={message.timestamp} focusable />
          <RewindActionButton disabledReason={rewindDisabledReason} onClick={() => onRewind(message.id)} />
        </div>
      ) : null}
      <MediaViewer image={viewing} onClose={() => setViewing(null)} />
    </div>
  );
});

const TOOL_ICONS: Record<ToolLine['kind'], LucideIcon> = {
  read: Eye,
  edit: Pencil,
  run: SquareTerminal,
  search: Search,
};

const TOOL_LABEL_MAP: Record<string, string> = {
  read: '读取',
  view_file: '读取',
  read_file: '读取',
  grep: '搜索',
  ripgrep: '搜索',
  search: '搜索',
  glob: '查找',
  find: '查找',
  find_files: '查找',
  ls: '列出',
  list_dir: '列出',
  edit: '编辑',
  multi_edit: '编辑',
  str_replace: '编辑',
  patch: '编辑',
  write: '写入',
  write_file: '写入',
  bash: '运行',
  shell: '运行',
  run: '运行',
  exec: '运行',
  command: '运行',
};

function formatToolLineLabel(line: ToolLine): string {
  const mapped = TOOL_LABEL_MAP[line.label.trim().toLowerCase()];
  return mapped ?? line.label;
}

function latestToolCallDetail(lines: readonly ToolLine[]): string | null {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const detail = lines[i]?.detail?.trim();
    if (detail) {
      return detail;
    }
  }
  return null;
}

function TranscriptDisclosure({ open, children }: { open: boolean; children: ReactNode }) {
  const [seen, setSeen] = useState(open);
  const [entered, setEntered] = useState(open);
  if (open && !seen) setSeen(true);
  useEffect(() => {
    if (!open || entered) return undefined;
    const frame = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(frame);
  }, [open, entered]);
  const visible = open && entered;
  return (
    <div className="native-chat-disclosure" data-open={visible} inert={!open}>
      <div className="min-h-0 min-w-0 overflow-hidden">{open || seen ? children : null}</div>
    </div>
  );
}

type ViewedImageItem = {
  key: string;
  label: string;
  dataUrl?: string;
  localPath?: string;
};

function ToolViewedImageTile({
  item,
  workspacePath,
  onOpen,
}: {
  item: ViewedImageItem;
  workspacePath: string;
  onOpen: (image: ViewerImage) => void;
}) {
  const [loaded, setLoaded] = useState<{ path: string; workspacePath: string; data: string }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (item.dataUrl || !item.localPath || !isMyGo()) return;
    let active = true;
    const controller = new AbortController();
    void inlineImage(workspacePath, item.localPath, controller.signal).then(
      (data) => {
        if (active) setLoaded({ path: item.localPath!, workspacePath, data });
      },
      () => {
        if (active) setLoaded({ path: item.localPath!, workspacePath, data: '' });
      },
    );
    return () => {
      active = false;
      controller.abort();
    };
  }, [item.dataUrl, item.localPath, workspacePath]);
  const src =
    item.dataUrl ??
    (item.localPath && loaded?.path === item.localPath && loaded?.workspacePath === workspacePath ? loaded.data : undefined);
  if (!src || failed) {
    return null;
  }
  return (
    <Button
      variant="plain"
      type="button"
      aria-label={`查看图片：${item.label}`}
      title={item.label}
      onClick={() =>
        onOpen({ name: item.label, dataUrl: src, ...(item.localPath ? { sourcePath: item.localPath, workspacePath } : {}) })
      }
      className="border-border bg-chat-canvas hover:border-ring focus-visible:ring-ring size-20 cursor-zoom-in overflow-hidden rounded-md border transition-colors focus-visible:ring-2 focus-visible:outline-none"
    >
      <img src={src} alt={item.label} className="size-full object-cover" decoding="async" onError={() => setFailed(true)} />
    </Button>
  );
}

function collectToolRunViewedImages(lines: readonly ToolLine[]): ViewedImageItem[] {
  const items: ViewedImageItem[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const fileLabel = line.filePath?.split('/').pop() || line.detail?.split('/').pop() || '图片';
    if (line.images && line.images.length > 0) {
      for (let i = 0; i < line.images.length; i += 1) {
        const dataUrl = line.images[i];
        if (!dataUrl) continue;
        const dedupeKey = line.filePath ? `file:${line.filePath}:${i}` : `data:${dataUrl.slice(0, 96)}:${dataUrl.length}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        items.push({
          key: dedupeKey,
          label: line.images.length > 1 ? `${fileLabel} (${i + 1})` : fileLabel,
          dataUrl,
          ...(line.filePath && isLocalRasterImagePath(line.filePath) ? { localPath: line.filePath } : {}),
        });
      }
      continue;
    }
    if (line.kind === 'read' && line.filePath && isLocalRasterImagePath(line.filePath)) {
      const dedupeKey = `file:${line.filePath}:0`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      items.push({ key: dedupeKey, label: fileLabel, localPath: line.filePath });
    }
  }
  return items;
}

function ToolLineDetails({
  line,
  defaultOpen = false,
  workspacePath,
}: {
  line: ToolLine;
  defaultOpen?: boolean;
  workspacePath: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [viewing, setViewing] = useState<ViewerImage | null>(null);
  const Icon = TOOL_ICONS[line.kind];
  const label = formatToolLineLabel(line);
  const isCommand = line.kind === 'run';
  const rawCommand = line.command ?? (isCommand ? line.detail : undefined);
  const commandSummary = isCommand && rawCommand ? firstRealCommandLine(rawCommand) : undefined;
  const displayTarget = commandSummary || line.detail;
  const showFullCommand = Boolean(
    line.command && (line.command.includes('\n') || line.command !== commandSummary || line.command.length > 100),
  );
  const highlightedCommand = useCodeHighlight(open && showFullCommand ? (line.command ?? '') : '', 'bash');
  const expandable = Boolean(showFullCommand || line.output || line.images?.length);
  const Trigger = expandable ? Button : 'div';
  const commandTitle = rawCommand ? commandPreview(rawCommand) : line.detail;
  const targetClass = cn(
    'min-w-0 truncate transition-colors',
    line.isError ? 'text-destructive font-medium' : 'text-chat-foreground group-hover/tool-line:text-chat-foreground-strong',
    expandedWrapClass(open, isCommand, showFullCommand),
  );
  return (
    <div>
      <Trigger
        {...(expandable
          ? {
              type: 'button' as const,
              variant: 'plain' as const,
              'aria-expanded': open,
              onClick: () => setOpen((value) => !value),
            }
          : {})}
        title={!open && commandTitle !== displayTarget ? commandTitle : undefined}
        className={cn(
          'group/tool-line group/timeline-row focus-visible:ring-ring flex min-h-6 w-full min-w-0 items-center gap-1 rounded-md text-left font-sans text-[length:var(--chat-font-size)] focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset',
          expandable ? 'cursor-pointer' : 'cursor-default',
        )}
      >
        <Icon aria-hidden className={cn('size-3.5 shrink-0', line.isError ? 'text-destructive' : 'text-chat-foreground-faint')} />
        {line.isError ? (
          <span data-native-chat-tool-line-failed="" className="sr-only">
            工具调用失败{' '}
          </span>
        ) : null}
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          {isCommand && displayTarget ? (
            <span className="sr-only">{label} </span>
          ) : (
            <span
              className={cn(
                'shrink-0 text-sm transition-colors',
                line.isError
                  ? 'text-destructive font-medium'
                  : 'text-chat-foreground-faint group-hover/tool-line:text-chat-foreground',
              )}
            >
              {label}
            </span>
          )}
          {displayTarget ? (
            line.filePath && !isCommand ? (
              <FileActionLink path={line.filePath} workspacePath={workspacePath} className={targetClass}>
                {displayTarget}
              </FileActionLink>
            ) : (
              <span
                dir={isCommand ? 'auto' : undefined}
                ref={titleOnOverflow(commandTitle === displayTarget ? commandTitle : undefined)}
                className={targetClass}
              >
                {displayTarget}
              </span>
            )
          ) : null}
        </span>
        {line.lifecycle === 'interrupted' ? (
          <span data-native-chat-tool-line-interrupted="" className="text-chat-foreground-faint shrink-0 text-xs">
            已中断
          </span>
        ) : null}
        {expandable ? (
          <ChevronRight
            aria-hidden
            className={cn(
              'text-chat-foreground-faint group-hover/tool-line:text-chat-foreground ms-auto size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
              open && 'rotate-90',
            )}
          />
        ) : null}
      </Trigger>
      {expandable ? (
        <TranscriptDisclosure open={open}>
          <div className="ml-5 space-y-1.5 py-1" data-native-chat-tool-detail="">
            {showFullCommand && line.command ? (
              <pre
                data-native-chat-code-content=""
                className="bg-chat-code-surface text-chat-code text-chat-foreground scrollbar-sleek m-0 max-h-64 overflow-auto rounded-md p-2 font-mono break-words whitespace-pre-wrap"
              >
                {highlightedCommand === null ? (
                  <code className="native-chat-code">{line.command}</code>
                ) : (
                  <code className="native-chat-code language-bash" dangerouslySetInnerHTML={{ __html: highlightedCommand }} />
                )}
              </pre>
            ) : null}
            {line.output ? (
              <pre
                data-native-chat-code-content=""
                className={cn(
                  'bg-chat-code-surface text-chat-code scrollbar-sleek m-0 max-h-64 overflow-auto rounded-md p-2 font-mono break-words whitespace-pre-wrap',
                  line.isError ? 'text-destructive' : 'text-chat-foreground',
                )}
              >
                {line.output}
              </pre>
            ) : null}
            {line.images && line.images.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {line.images.map((src, index) => (
                  <Button
                    variant="plain"
                    key={index}
                    type="button"
                    aria-label={`查看工具输出图片 ${index + 1}`}
                    onClick={() => setViewing({ name: `工具输出图片 ${index + 1}`, dataUrl: src })}
                    className="border-border bg-chat-canvas hover:border-ring focus-visible:ring-ring size-20 cursor-zoom-in overflow-hidden rounded-md border transition-colors focus-visible:ring-2 focus-visible:outline-none"
                  >
                    <img src={src} alt={`工具输出图片 ${index + 1}`} className="size-full object-cover" decoding="async" />
                  </Button>
                ))}
              </div>
            ) : null}
          </div>
        </TranscriptDisclosure>
      ) : null}
      <MediaViewer image={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}

function expandedWrapClass(open: boolean, isCommand: boolean, showFullCommand: boolean): string {
  return open && isCommand && !showFullCommand ? 'whitespace-normal break-words' : '';
}

function DiffCardView({ file }: { file: ToolDiffFile }) {
  const [open, setOpen] = useState(false);
  const hasLines = Boolean(file.lines && file.lines.length > 0);
  const verb = file.changeKind === 'added' ? '新增' : file.changeKind === 'deleted' ? '删除' : '编辑';
  const Icon = file.changeKind === 'added' ? FilePlus2 : file.changeKind === 'deleted' ? FileMinus2 : FilePen;
  const baseName = file.path.split('/').pop() || file.path;
  const patchText = file.lines?.join('\n') ?? '';

  return (
    <div data-native-chat-diff-card={file.path} className="my-1 min-w-0">
      <div className="flex min-w-0 items-center gap-2">
        <Button
          variant="plain"
          type="button"
          onClick={() => hasLines && setOpen((v) => !v)}
          aria-expanded={hasLines ? open : undefined}
          className={cn(
            'group/timeline-row focus-visible:ring-ring flex min-h-6.5 min-w-0 flex-1 items-center gap-2 rounded-md px-1 text-left font-sans text-sm focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset',
            hasLines ? 'hover:bg-accent/30 cursor-pointer' : 'cursor-default',
          )}
        >
          <Icon aria-hidden className="text-chat-foreground-faint size-3.5 shrink-0" />
          <span className="text-chat-foreground-faint shrink-0 text-xs">{verb}</span>
          <span
            className="text-chat-foreground min-w-0 truncate font-mono text-xs"
            title={file.path !== baseName ? file.path : undefined}
            ref={titleOnOverflow(file.path === baseName ? file.path : undefined)}
          >
            {baseName}
          </span>
          {file.path !== baseName ? (
            <span
              className="text-chat-foreground-faint hidden min-w-0 truncate text-xs sm:inline"
              ref={titleOnOverflow(file.path)}
            >
              {file.path}
            </span>
          ) : null}
          <span className="ml-auto flex shrink-0 items-center gap-1.5 font-mono text-xs tabular-nums">
            {file.added > 0 ? <span className="text-chat-diff-added">+{file.added}</span> : null}
            {file.removed > 0 ? <span className="text-chat-diff-removed">-{file.removed}</span> : null}
          </span>
          {hasLines ? (
            <ChevronRight
              aria-hidden
              className={cn(
                'text-chat-foreground-faint size-3.5 shrink-0 transition-transform duration-150',
                open && 'rotate-90',
              )}
            />
          ) : null}
        </Button>
        {hasLines ? <CopyButton text={patchText} className="text-chat-hint" /> : null}
      </div>
      {hasLines && file.lines ? (
        <TranscriptDisclosure open={open}>
          <pre className="bg-chat-code-surface scrollbar-sleek mt-1 max-h-64 overflow-x-auto overflow-y-auto rounded-md p-2 font-mono text-xs leading-5">
            {file.lines.map((line, i) => {
              const added = line.startsWith('+') && !line.startsWith('+++');
              const removed = line.startsWith('-') && !line.startsWith('---');
              const hunk = line.startsWith('@@');
              return (
                <div
                  key={i}
                  className={cn(
                    'px-1.5 whitespace-pre',
                    added && 'text-chat-diff-added bg-green-500/10',
                    removed && 'text-chat-diff-removed bg-red-500/10',
                    hunk && 'text-chat-foreground-faint',
                  )}
                >
                  {line}
                </div>
              );
            })}
          </pre>
        </TranscriptDisclosure>
      ) : null}
    </div>
  );
}

function ToolRunView({
  run,
  live,
  sourceWorkspacePath,
}: {
  run: ToolRun;
  live: boolean;
  sourceWorkspacePath?: string | undefined;
}) {
  const { shell } = useShellFields('workspace');
  const workspacePath = sourceWorkspacePath ?? shell.workspace.path;
  const [open, setOpen] = useState(false);
  const [viewing, setViewing] = useState<ViewerImage | null>(null);
  const diffs = run.diffs ?? [];
  const totalAdded = diffs.reduce((acc, d) => acc + d.added, 0);
  const totalRemoved = diffs.reduce((acc, d) => acc + d.removed, 0);
  const summary = formatToolRunSummary(run, live);
  const latestDetail = live ? latestToolCallDetail(run.lines) : null;
  const hasLines = run.lines.length > 0;
  const failedCount = run.lines.reduce((count, line) => count + (line.isError === true ? 1 : 0), 0);
  const interruptedCount = run.lines.reduce((count, line) => count + (line.lifecycle === 'interrupted' ? 1 : 0), 0);
  const loneCommand = useMemo(() => {
    if (live || run.lines.length !== 1) return null;
    const only = run.lines[0];
    if (!only || only.kind !== 'run') return null;
    const raw = only.command || only.detail || '';
    const text = firstRealCommandLine(raw);
    if (!text) return null;
    const preview = commandPreview(raw);
    return { text, detail: preview !== text ? preview : undefined };
  }, [live, run.lines]);
  const viewedImages = useMemo(() => collectToolRunViewedImages(run.lines), [run.lines]);

  return (
    <div className="min-w-0">
      <div className="flex w-full min-w-0 items-center gap-1">
        <Button
          variant="plain"
          type="button"
          onClick={() => hasLines && setOpen((value) => !value)}
          aria-expanded={hasLines ? open : undefined}
          title={open ? undefined : loneCommand?.detail}
          data-native-chat-tool-run-state={live ? 'live' : 'settled'}
          aria-live="polite"
          className={cn(
            'group/tool-run focus-visible:ring-ring flex min-h-6 w-full min-w-0 flex-1 items-baseline gap-1.5 rounded-md py-0.5 text-left text-sm leading-relaxed focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset',
            hasLines ? 'cursor-pointer' : 'cursor-default',
          )}
        >
          {loneCommand ? <SquareTerminal aria-hidden className="text-chat-foreground-faint size-3.5 shrink-0" /> : null}
          <span
            dir={loneCommand ? 'auto' : undefined}
            ref={titleOnOverflow(loneCommand?.detail ? undefined : loneCommand?.text)}
            className={cn(
              'min-w-0 truncate text-sm leading-relaxed transition-colors',
              live
                ? 'text-chat-foreground animate-pulse motion-reduce:animate-none'
                : 'text-chat-foreground-faint group-hover/tool-run:text-chat-foreground',
              (live || !loneCommand) && failedCount === 0 && 'shrink-0',
            )}
          >
            {loneCommand ? loneCommand.text : summary}
          </span>
          {failedCount > 0 ? (
            <span
              data-native-chat-tool-run-failures={failedCount}
              aria-label={`${failedCount} 个工具调用失败`}
              className="text-destructive shrink-0 font-sans text-xs font-semibold tabular-nums"
            >
              <span aria-hidden className="text-chat-foreground-faint font-normal">
                ·
              </span>{' '}
              {failedCount} 个失败
            </span>
          ) : null}
          {interruptedCount > 0 ? (
            <span
              data-native-chat-tool-run-interrupted={interruptedCount}
              aria-label={`已中断的工具调用：${interruptedCount}`}
              className="text-chat-foreground-faint group-hover/tool-run:text-chat-foreground shrink-0 font-sans text-xs tabular-nums transition-colors"
            >
              · {interruptedCount} 个中断
            </span>
          ) : null}
          {latestDetail ? (
            <span
              className="text-chat-foreground-faint min-w-0 flex-1 truncate font-mono text-xs"
              ref={titleOnOverflow(latestDetail)}
            >
              {latestDetail}
            </span>
          ) : null}
          {diffs.length > 0 ? (
            <span className="flex shrink-0 items-center gap-1 font-mono text-xs tabular-nums">
              <span className="text-chat-foreground-faint">· {diffs.length} 个文件</span>
              {totalAdded > 0 ? <span className="text-chat-diff-added">+{totalAdded}</span> : null}
              {totalRemoved > 0 ? <span className="text-chat-diff-removed">-{totalRemoved}</span> : null}
            </span>
          ) : null}
          {hasLines ? (
            <ChevronRight
              aria-hidden
              className={cn(
                'text-chat-foreground-faint size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none',
                open && 'rotate-90',
                live && !open && 'opacity-0 group-hover/tool-run:opacity-100',
              )}
            />
          ) : null}
        </Button>
      </div>
      {/* Orca parity (NativeChatToolRun.tsx): images viewed by read calls show without opening the run. */}
      {viewedImages.length > 0 ? (
        <div data-native-chat-tool-viewed-images="" className="mt-1 flex flex-wrap gap-1.5">
          {viewedImages.map((item) => (
            <ToolViewedImageTile key={item.key} item={item} workspacePath={workspacePath} onOpen={setViewing} />
          ))}
        </div>
      ) : null}
      {hasLines ? (
        <TranscriptDisclosure open={open}>
          <ul
            data-native-chat-tool-run-members=""
            className="border-chat-code-border relative mt-1 ml-2 space-y-0.5 border-l pl-3"
          >
            {run.lines.map((line, index) => (
              <li key={line.callId ? `call:${line.callId}` : `${line.kind}:${line.label}:${index}`}>
                <ToolLineDetails line={line} workspacePath={workspacePath} defaultOpen={Boolean(loneCommand && index === 0)} />
              </li>
            ))}
          </ul>
        </TranscriptDisclosure>
      ) : null}
      {diffs.length > 0 ? (
        <div data-native-chat-turn-diff-rollup="" className="mt-1 space-y-0.5">
          {diffs.map((file, idx) => (
            <DiffCardView key={`${file.path}:${idx}`} file={file} />
          ))}
        </div>
      ) : null}
      <MediaViewer image={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}

function scrollMessageToTop(node: HTMLElement | null): void {
  const scroller = node?.closest<HTMLElement>('[data-native-chat-scroll]');
  if (!node || !scroller) return;
  const top = scroller.scrollTop + node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 24;
  scroller.scrollTo({ top, behavior: 'smooth' });
}

function ReasoningRow({ reasoning, streaming }: { reasoning: string; streaming: boolean }) {
  const [open, setOpen] = useState(false);
  if (!reasoning.trim()) return null;
  return (
    <div className="text-chat-foreground-faint min-w-0 text-sm">
      <Button
        variant="plain"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="group/timeline-row focus-visible:ring-ring flex min-h-6 w-full min-w-0 items-center gap-1.5 rounded-md py-0.5 text-left focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset"
      >
        <Brain className="text-chat-foreground-faint size-3.5 shrink-0" aria-hidden />
        <span className="text-chat-foreground-faint group-hover/timeline-row:text-chat-foreground min-w-0 truncate text-sm leading-relaxed transition-colors">
          推理
        </span>
        <ChevronRight
          aria-hidden
          className={cn('text-chat-foreground-faint size-3.5 shrink-0 transition-transform duration-150', open && 'rotate-90')}
        />
      </Button>
      <TranscriptDisclosure open={open}>
        <div
          data-native-chat-message-tone="faint"
          className="scrollbar-sleek text-chat-foreground-faint mt-1 max-h-80 overflow-y-auto pl-5.5 text-sm"
        >
          <ChatMarkdown content={reasoning} streaming={streaming} className="text-chat-foreground-faint text-sm" />
        </div>
      </TranscriptDisclosure>
    </div>
  );
}

function TurnNotice({ message, detail, warning = false }: { message: string; detail?: string; warning?: boolean }) {
  const Icon = warning ? TriangleAlert : AlertCircle;
  return (
    <div
      role={warning ? 'status' : 'alert'}
      data-turn-notice={warning ? 'warning' : 'failure'}
      className={cn(
        'border-border bg-muted/20 space-y-2 rounded-md border p-3 text-sm leading-relaxed select-text',
        warning ? 'text-amber-700 dark:text-amber-400' : 'text-destructive',
      )}
    >
      <div className="flex items-start gap-2">
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
        <p className="min-w-0 flex-1 break-words whitespace-pre-wrap">{message}</p>
      </div>
      {detail ? (
        <Collapsible className="group/detail text-chat-foreground-faint text-xs">
          <CollapsibleTrigger
            type="button"
            className="hover:bg-accent/20 focus-visible:ring-ring flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 font-mono focus-visible:ring-2"
          >
            {warning ? <span className="text-chat-foreground font-medium">codex</span> : null}
            详情
            <ChevronRight
              aria-hidden
              className="size-3.5 opacity-0 transition-transform group-focus-within/detail:opacity-100 group-hover/detail:opacity-100 group-data-[state=open]/detail:rotate-90"
            />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <pre className="scrollbar-sleek border-border bg-muted text-foreground mt-1 max-h-64 overflow-auto rounded-md border p-2 font-mono whitespace-pre-wrap">
              {detail}
            </pre>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  );
}

function CodexWarning({ text }: { text: string }) {
  return (
    <Collapsible className="group/warning text-chat-foreground-faint text-xs">
      <CollapsibleTrigger
        type="button"
        className="hover:bg-accent/20 focus-visible:ring-ring flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 font-mono focus-visible:ring-2"
      >
        Codex 配置警告。查看详情
        <ChevronRight
          aria-hidden
          className="size-3.5 opacity-0 group-focus-within/warning:opacity-100 group-hover/warning:opacity-100 group-data-[state=open]/warning:rotate-90"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-4">
          <TurnNotice warning message={text} detail={JSON.stringify({ provider: 'codex', summary: text }, null, 2)} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

const AssistantMessageRow = memo(function AssistantMessageRow({
  message: initialMessage,
  index,
  latest,
  canFork,
  userMessageId,
  onLeaveEnd,
}: {
  message: ChatMessage;
  index: number;
  latest: boolean;
  canFork: boolean;
  userMessageId: string | null;
  onLeaveEnd: () => void;
}) {
  const live = useTranscriptMessages(!!initialMessage.streaming)[index];
  const message = live?.id === initialMessage.id ? live : initialMessage;
  const streaming = message.streaming === true;
  const rootRef = useRef<HTMLDivElement>(null);
  // Finish the introduction in the same render as the plan. A late line of
  // text would move the action buttons while the user is clicking them.
  const settledPlan = !streaming && message.id.startsWith('orchestration-plan:');
  const paced = useNativeChatPacedText(message.id, message.markdown, streaming, rootRef, settledPlan);
  const extension = useChatExtension();
  const hasMarkdown = message.markdown.length > 0;
  const hasBlocks = !!message.blocks?.some((block) => block.kind !== 'text');
  const hasReasoning = Boolean(message.reasoning?.trim());
  const hasTurnDetails = hasReasoning || Boolean(message.toolRun) || hasBlocks;
  const [turnExpanded, setTurnExpanded] = useState(false);
  const answerIndex = message.blocks?.reduce((last, block, index) => (block.kind === 'text' ? index : last), -1);
  const isConnecting = streaming && message.streamingPhase === 'connecting' && !hasMarkdown && !hasReasoning;
  const turnStatusText = turnStatus(message);
  const jumpToPrompt = () => {
    onLeaveEnd();
    const scroller = rootRef.current?.closest<HTMLElement>('[data-native-chat-scroll]');
    const target =
      userMessageId && scroller
        ? scroller.querySelector<HTMLElement>(`[data-native-chat-message-id="${CSS.escape(userMessageId)}"]`)
        : null;
    scrollMessageToTop(target ?? rootRef.current);
  };
  const actions =
    !streaming && (hasMarkdown || message.toolRun) ? (
      <div
        data-native-chat-find-skip=""
        data-native-chat-reply-actions=""
        className={cn(
          'mt-2 -ml-1.25 flex h-5 w-fit items-center gap-1 select-none',
          !latest &&
            'can-hover:pointer-events-none can-hover:opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 [.group:has(:focus-visible)_&]:pointer-events-auto [.group:has(:focus-visible)_&]:opacity-100',
        )}
      >
        {hasMarkdown ? <CopyButton text={message.markdown} className="text-chat-hint" /> : null}
        {hasMarkdown ? (
          <ReplyAction
            messageId={message.id}
            author="agent"
            text={message.markdown}
            agent={message.agent}
            className="text-chat-hint"
          />
        ) : null}
        {extension ? (
          extension.retry && (
            <Button
              variant="plain"
              size="icon-toolbar"
              aria-label="重新回答"
              disabled={!canFork || extension.canRetry?.(message.id) === false}
              onClick={() => extension.retry?.(message.id)}
            >
              <RotateCcw className="size-3.5" />
            </Button>
          )
        ) : (
          <ForkActionButton messageId={message.id} disabled={!canFork} />
        )}
        <Button
          variant="plain"
          type="button"
          onClick={jumpToPrompt}
          tooltip
          aria-label="跳转至对应用户消息"
          className="text-chat-hint hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring flex size-6 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none"
        >
          <ArrowUp className="size-3.5" />
        </Button>
        <MessageTimestamp timestamp={message.timestamp} />
      </div>
    ) : null;
  return (
    <div
      ref={rootRef}
      data-native-chat-message-id={!streaming && (hasMarkdown || hasTurnDetails) ? message.id : undefined}
      data-native-chat-message-author="agent"
      className="group text-chat-foreground relative max-w-full text-sm leading-relaxed select-text"
    >
      <div className={cn('flex flex-col gap-2', turnStatusText && !hasTurnDetails && 'gap-4')}>
        {isConnecting ? (
          <SendingStatusLine agent={message.agent} />
        ) : streaming ? (
          <WorkingStatus startedAt={message.timestamp} />
        ) : turnStatusText ? (
          hasTurnDetails ? (
            <Button
              variant="plain"
              type="button"
              data-native-chat-turn-status="settled"
              aria-expanded={turnExpanded}
              onClick={() => setTurnExpanded((value) => !value)}
              className="group/timeline-row text-chat-foreground-faint hover:text-chat-foreground focus-visible:ring-ring flex min-h-6 w-fit items-center gap-1 rounded-md text-sm tabular-nums transition-colors focus-visible:ring-2 focus-visible:outline-none"
            >
              <span>{turnStatusText}</span>
              <ChevronRight
                aria-hidden
                className={cn(
                  'size-3.5 shrink-0 opacity-60 transition-all duration-150 group-hover/timeline-row:opacity-100',
                  turnExpanded && 'rotate-90 opacity-100',
                )}
              />
            </Button>
          ) : (
            <div
              data-native-chat-turn-status="settled"
              className="text-chat-foreground-faint flex min-h-6 items-center gap-1 text-sm tabular-nums"
            >
              <span>{turnStatusText}</span>
            </div>
          )
        ) : null}
        {hasBlocks && !streaming ? (
          <>
            {message.blocks!.map((block, idx) => {
              if (turnStatusText && !turnExpanded && idx !== answerIndex) return null;
              if (block.kind === 'reasoning') {
                return (
                  <div
                    key={`blk-r-${idx}`}
                    data-native-chat-reasoning-inline=""
                    data-native-chat-message-tone="faint"
                    className="text-chat-foreground-faint text-sm leading-relaxed"
                  >
                    <ChatMarkdown
                      content={block.text}
                      workspacePath={message.sourceWorkspacePath}
                      className="text-chat-foreground-faint text-sm"
                    />
                  </div>
                );
              }
              if (block.kind === 'tool-run') {
                return (
                  <ToolRunView
                    key={`blk-t-${idx}`}
                    run={block.run}
                    live={false}
                    sourceWorkspacePath={message.sourceWorkspacePath}
                  />
                );
              }
              return (
                <div key={`blk-m-${idx}`}>
                  <ChatMarkdown
                    content={block.text}
                    workspacePath={message.sourceWorkspacePath}
                    quoteSource
                    className="text-sm"
                  />
                </div>
              );
            })}
            {actions}
          </>
        ) : (
          <>
            {hasReasoning || message.toolRun ? (
              <TranscriptDisclosure open={streaming || turnExpanded || !turnStatusText}>
                <div className="flex flex-col gap-2">
                  {hasReasoning ? <ReasoningRow reasoning={message.reasoning ?? ''} streaming={streaming} /> : null}
                  {message.toolRun ? (
                    <ToolRunView run={message.toolRun} live={streaming} sourceWorkspacePath={message.sourceWorkspacePath} />
                  ) : null}
                </div>
              </TranscriptDisclosure>
            ) : null}
            <div>
              {hasMarkdown
                ? (extension?.body?.(message) ?? (
                    <ChatMarkdown
                      content={paced.text}
                      streaming={streaming || paced.revealing}
                      fadeFrom={paced.fadeFrom}
                      fadeHold={paced.fadeHold}
                      fadeAnimates={paced.fadeAnimates}
                      workspacePath={message.sourceWorkspacePath}
                      quoteSource
                      className="text-sm"
                    />
                  ))
                : null}
              {settledPlan && <ConversationPlan id={message.id} />}
              {message.id.startsWith('orchestration:') && message.id.endsWith(':workflow') && (
                <ConversationWorkflow id={message.id.slice('orchestration:'.length, -':workflow'.length)} />
              )}
              {extension?.message(message)}
              {actions}
            </div>
          </>
        )}
      </div>
    </div>
  );
});

function JumpToLatest({ visible, unread, onJump }: { visible: boolean; unread: boolean; onJump: () => void }) {
  const name = unread ? '有新消息 · 跳到最新消息' : '跳到最新消息';
  return (
    <Button
      variant="plain"
      type="button"
      aria-label={name}
      tooltip={visible}
      data-shown={visible}
      data-unread={unread ? 'true' : undefined}
      data-native-chat-jump-latest=""
      inert={!visible}
      aria-hidden={!visible || undefined}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onJump}
      className="border-chat-composer-border bg-popover/80 text-popover-foreground hover:bg-popover/95 focus-visible:ring-ring dark:bg-secondary/95 dark:hover:bg-accent absolute bottom-3 left-1/2 flex size-8 -translate-x-1/2 items-center justify-center rounded-full border shadow-sm focus-visible:ring-2 focus-visible:outline-none data-[shown=false]:pointer-events-none data-[shown=false]:translate-y-1 data-[shown=false]:opacity-0 data-[shown=true]:backdrop-blur-md motion-safe:[transition:opacity_150ms_var(--ease-out),translate_150ms_var(--ease-out),background-color_150ms_var(--ease-out),backdrop-filter_150ms_step-end] motion-safe:data-[shown=true]:[transition:opacity_150ms_var(--ease-out),translate_150ms_var(--ease-out),background-color_150ms_var(--ease-out),backdrop-filter_0ms] dark:border-white/18"
    >
      <ArrowDown className="size-4" />
      {unread ? (
        <span aria-hidden className="bg-chat-unread ring-chat-canvas absolute -top-0.5 -right-0.5 size-2 rounded-full ring-2" />
      ) : null}
    </Button>
  );
}

function SelectionQuotePopover({
  containerRef,
  onQuote,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  onQuote: (text: string) => void;
}) {
  const [floating, setFloating] = useState<{ text: string; left: number; top: number } | null>(null);
  const pillRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let timer: number | undefined;
    const clear = () => {
      window.clearTimeout(timer);
      setFloating(null);
    };
    const inspect = (delay = 0) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
          setFloating(null);
          return;
        }
        const text = selection.toString().trim();
        if (!text) {
          setFloating(null);
          return;
        }
        const anchorNode = selection.anchorNode;
        const focusNode = selection.focusNode;
        const anchorEl = anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement;
        const focusEl = focusNode instanceof Element ? focusNode : focusNode?.parentElement;
        if (!anchorEl || !focusEl || !container.contains(anchorEl) || !container.contains(focusEl)) {
          setFloating(null);
          return;
        }
        const quoteSource = anchorEl.closest('[data-native-chat-quote-source]');
        if (!quoteSource || focusEl.closest('[data-native-chat-quote-source]') !== quoteSource) {
          setFloating(null);
          return;
        }
        const range = selection.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        const hostRect = container.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) {
          setFloating(null);
          return;
        }
        const rawLeft = rect.left + rect.width / 2 - hostRect.left;
        const left = Math.max(64, Math.min(hostRect.width - 64, rawLeft));
        const top = Math.max(8, rect.top - hostRect.top - 36);
        setFloating({ text, left, top });
      }, delay);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (pillRef.current && event.target instanceof Node && pillRef.current.contains(event.target)) return;
      clear();
    };
    const onMouseUp = (event: MouseEvent) => {
      if (pillRef.current && event.target instanceof Node && pillRef.current.contains(event.target)) return;
      inspect(event.detail >= 2 ? 320 : 20);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.shiftKey || event.key === 'a') inspect(30);
    };
    const onScroll = () => clear();
    container.addEventListener('pointerdown', onPointerDown, true);
    container.addEventListener('mouseup', onMouseUp);
    container.addEventListener('keyup', onKeyUp);
    container.addEventListener('scroll', onScroll, true);
    return () => {
      window.clearTimeout(timer);
      container.removeEventListener('pointerdown', onPointerDown, true);
      container.removeEventListener('mouseup', onMouseUp);
      container.removeEventListener('keyup', onKeyUp);
      container.removeEventListener('scroll', onScroll, true);
    };
  }, [containerRef]);

  if (!floating) return null;
  return (
    <Button
      variant="plain"
      ref={pillRef}
      type="button"
      data-native-chat-selection-quote=""
      style={{ left: `${floating.left}px`, top: `${floating.top}px` }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        const text = floating.text;
        window.getSelection()?.removeAllRanges();
        setFloating(null);
        onQuote(text);
      }}
      className="border-menu-border bg-popover/95 text-popover-foreground hover:bg-accent hover:text-accent-foreground shadow-floating absolute z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium backdrop-blur-md transition-colors select-none"
    >
      <Quote className="size-3.5 shrink-0" />
      <span>添加到聊天</span>
    </Button>
  );
}

type ScrollGeometry = { scrollTop: number; scrollHeight: number; clientHeight: number };

const BOTTOM_THRESHOLD_PX = 48;
const FOLLOW_REARM_PX = 4;

function distanceFromBottom(geometry: ScrollGeometry): number {
  return Math.max(0, geometry.scrollHeight - geometry.clientHeight - geometry.scrollTop);
}

// A scrollable code block or tool result gets the gesture before the conversation.
function reachesTranscript(target: EventTarget, scroller: HTMLElement) {
  if (!(target instanceof Element) || !scroller.contains(target)) return false;
  for (let node: Element | null = target; node && node !== scroller; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.overflowY !== 'scroll' && style.overflowY !== 'auto') continue;
    if (node.scrollTop > 0 || style.overscrollBehaviorY === 'contain' || style.overscrollBehaviorY === 'none') return false;
  }
  return true;
}

type TranscriptContentProps = {
  transcriptRef: RefObject<HTMLDivElement | null>;
  requestRewind: (messageId: string) => void;
  closeFind: () => void;
  findInputRef: RefObject<HTMLInputElement | null>;
  findBarRef: RefObject<HTMLDivElement | null>;
  requestFindFocusRef: RefObject<boolean>;
};

export default function TranscriptContent({
  transcriptRef,
  requestRewind,
  closeFind,
  findInputRef,
  findBarRef,
  requestFindFocusRef,
}: TranscriptContentProps) {
  const { state, actions } = useChat();
  const { findOpen, findQuery } = state;
  const scrollRef = useRef<HTMLDivElement>(null);
  const navigation = useRef<TranscriptNavigation>(null);
  useEffect(() => {
    if (!findOpen || !requestFindFocusRef.current) return;
    requestFindFocusRef.current = false;
    findInputRef.current?.focus();
    findInputRef.current?.select();
  }, [findOpen, findInputRef, requestFindFocusRef]);
  const contentRef = useRef<HTMLDivElement>(null);
  const { following: followingRef, initial } = useTranscriptPosition(
    { scrollRef, navigation },
    state.tabId,
    state.revealLatestVersion,
  );
  const lastRevealVersion = useRef(state.revealLatestVersion);
  const previousGeometryRef = useRef<ScrollGeometry | null>(null);
  const [showJump, setShowJump] = useState(false);
  const [hasUnread, setHasUnread] = useState(false);
  const messages = useTranscriptMessages(findOpen || showJump, state.messages);
  // Stream patches replace only the current reply. IDs and prompt order change on a pane snapshot.
  const rowKeys = useMemo(() => state.messages.map((message) => message.id), [state.messages]);
  const reveals = useNativeChatReplyReveals(state.tabId, rowKeys);
  const latestSignature = useMemo(() => {
    const last = messages.at(-1);
    return last ? `${last.id}:${last.markdown.length}:${last.reasoning?.length ?? 0}` : '';
  }, [messages]);
  const lastSeenSignatureRef = useRef(latestSignature);

  useEffect(() => {
    if (latestSignature !== lastSeenSignatureRef.current) {
      lastSeenSignatureRef.current = latestSignature;
      if (!followingRef.current && showJump) {
        setHasUnread(true);
      }
    }
  }, [followingRef, latestSignature, showJump]);

  const detachFromEnd = useCallback(() => {
    followingRef.current = false;
  }, [followingRef]);

  // A streaming reply can change scrollHeight before the scroll event arrives.
  // Relinquish follow mode on the reader's input, ahead of that layout update.
  const touchY = useRef<number | undefined>(undefined);
  const scrollAway = (event: React.SyntheticEvent<HTMLDivElement>) => {
    if (!followingRef.current || event.defaultPrevented || event.currentTarget.scrollTop <= 0) return;
    if (reachesTranscript(event.target, event.currentTarget)) detachFromEnd();
  };

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const scroller = scrollRef.current;
    if (!scroller) {
      return;
    }
    if (behavior === 'smooth') {
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' });
    } else {
      scroller.scrollTop = scroller.scrollHeight;
    }
  }, []);

  useLayoutEffect(() => {
    // A local send/steer/resume follows the live tail; automatic queue delivery doesn't re-arm it.
    if (lastRevealVersion.current !== state.revealLatestVersion) {
      lastRevealVersion.current = state.revealLatestVersion;
      followingRef.current = true;
      previousGeometryRef.current = null;
    }
    if (followingRef.current) scrollToBottom();
  }, [followingRef, messages, scrollToBottom, state.revealLatestVersion]);

  const failures = [...new Set(state.queue.map((item) => item.failure).filter((failure) => !!failure))];
  const hasTranscript = messages.length > 0 || failures.length > 0 || state.configWarnings.length > 0;
  useEffect(() => {
    const scroller = scrollRef.current;
    const inner = contentRef.current;
    if (!scroller || !inner) {
      return;
    }
    const sync = () => {
      const geometry: ScrollGeometry = {
        scrollTop: scroller.scrollTop,
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
      };
      if (followingRef.current) {
        scroller.scrollTop = scroller.scrollHeight;
      }
      const distance = distanceFromBottom(geometry);
      const nextShowJump = !followingRef.current && distance > BOTTOM_THRESHOLD_PX;
      setShowJump((previous) => (previous === nextShowJump ? previous : nextShowJump));
    };
    const resize = new ResizeObserver((entries) => {
      const size = entries.find((entry) => entry.target === scroller)?.contentRect;
      if (size?.width) scroller.toggleAttribute('data-native-chat-wide-scroll', size.width >= RAIL_MIN_WIDTH);
      sync();
    });
    resize.observe(inner);
    resize.observe(scroller);
    return () => resize.disconnect();
  }, [followingRef, hasTranscript]);

  const handleScroll = (event: React.UIEvent<HTMLDivElement>) => {
    const target = event.currentTarget;
    const geometry: ScrollGeometry = {
      scrollTop: target.scrollTop,
      scrollHeight: target.scrollHeight,
      clientHeight: target.clientHeight,
    };
    const previous = previousGeometryRef.current;
    previousGeometryRef.current = geometry;
    const distance = distanceFromBottom(geometry);
    if (followingRef.current) {
      if (
        previous &&
        previous.scrollHeight === geometry.scrollHeight &&
        previous.clientHeight === geometry.clientHeight &&
        geometry.scrollTop < previous.scrollTop - 0.5 &&
        distance > FOLLOW_REARM_PX
      ) {
        followingRef.current = false;
      }
    } else if (distance <= FOLLOW_REARM_PX && (!previous || distance <= distanceFromBottom(previous))) {
      followingRef.current = true;
    }
    const nextShowJump = !followingRef.current && distance > BOTTOM_THRESHOLD_PX;
    setShowJump((prev) => (prev === nextShowJump ? prev : nextShowJump));
    if (!nextShowJump) setHasUnread(false);
  };

  const jumpToLatest = () => {
    followingRef.current = true;
    setShowJump(false);
    setHasUnread(false);
    scrollToBottom('smooth');
  };

  const messagesRef = useRef(messages);
  useLayoutEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  useLayoutEffect(() => {
    if (!hasTranscript) return;
    const root = scrollRef.current?.closest<HTMLElement>('[data-native-chat-root]');
    if (!root) return;
    const onReveal = (event: Event) => {
      const detail =
        event instanceof CustomEvent
          ? (event.detail as { messageId?: string; found?: string | null; probe?: boolean } | null)
          : null;
      if (!detail?.messageId || detail.found) return;
      const message = messagesRef.current.find((item) => item.id === detail.messageId);
      if (!message || message.kind === 'harness-switch' || message.streaming) return;
      detail.found = message.id;
      if (!detail.probe) {
        followingRef.current = false;
        if (!root.querySelector('[data-native-chat-message-id="' + CSS.escape(message.id) + '"]')) {
          navigation.current?.reveal(message.id, 'center');
        }
      }
    };
    root.addEventListener(NATIVE_CHAT_REVEAL_EVENT, onReveal);
    return () => {
      root.removeEventListener(NATIVE_CHAT_REVEAL_EVENT, onReveal);
      // The transcript leaving (an empty view) is a change too.
      announceNativeChatMessagesChanged(root);
    };
  }, [followingRef, hasTranscript]);

  useLayoutEffect(() => {
    if (hasTranscript) {
      announceNativeChatMessagesChanged(scrollRef.current);
    }
  }, [messages, hasTranscript]);

  let latestAssistantId: string | undefined;
  let liveAssistant: ChatMessage | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const row = messages[i]!;
    if (row.role !== 'assistant' || row.kind === 'harness-switch') continue;
    latestAssistantId ??= row.id;
    if (row.streaming) liveAssistant = row;
    if (!state.isWorking || liveAssistant) break;
  }
  const liveStartedAt = liveAssistant?.timestamp ?? messages.at(-1)?.timestamp;
  const renderMessage = (message: ChatMessage, idx: number) => {
    if (message.kind === 'harness-switch' && message.harnessSwitch) {
      return <HarnessSwitchDividerRow key={message.id} info={message.harnessSwitch} timestamp={message.timestamp} />;
    }
    if (message.role === 'user') {
      return (
        <UserMessageRow
          key={message.id}
          message={message}
          rewindDisabledReason={state.isWorking || state.isStopping || state.loadingHistory ? '聊天空闲时可用' : null}
          onRewind={requestRewind}
        />
      );
    }
    let userMessageId: string | null = null;
    for (let j = idx - 1; j >= 0; j -= 1) {
      const candidate = messages[j];
      if (candidate && candidate.role === 'user' && candidate.kind !== 'harness-switch') {
        userMessageId = candidate.id;
        break;
      }
    }
    return (
      <AssistantMessageRow
        index={idx}
        key={message.id}
        message={message}
        latest={message.id === latestAssistantId}
        canFork={!state.isWorking && !state.isStopping}
        userMessageId={userMessageId}
        onLeaveEnd={detachFromEnd}
      />
    );
  };
  const content: ReactNode = (
    <div className="native-chat-transcript-inset overflow-x-clip pt-10 pb-8">
      <div data-native-chat-transcript-column="" className={NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS}>
        {state.configWarnings.map((text) => (
          <CodexWarning key={text} text={text} />
        ))}
        {messages.length > 64 ? (
          <TranscriptWindow
            rowKeys={rowKeys}
            messages={messages}
            scrollRef={scrollRef}
            navigation={navigation}
            following={followingRef}
            initial={initial}
            finding={findOpen && !!findQuery.trim()}
            render={renderMessage}
          />
        ) : (
          messages.map(renderMessage)
        )}
        {failures.map((failure, index) => (
          <TurnNotice key={`failure-${index}`} message={failure.message} detail={failure.detail} />
        ))}
        {state.isWorking && !liveAssistant && liveStartedAt !== undefined ? (
          <WorkingStatus key="working" startedAt={liveStartedAt} />
        ) : null}
      </div>
    </div>
  );

  return (
    <>
      {hasTranscript ? (
        <div
          ref={scrollRef}
          data-native-chat-scroll=""
          aria-label="对话记录"
          role="region"
          tabIndex={0}
          className="scrollbar-sleek scrollbar-sleek-contained relative h-full overflow-x-hidden overflow-y-auto [overflow-anchor:none] focus-visible:outline-none"
          onWheel={(event) => {
            if (!event.ctrlKey && event.deltaY < 0) scrollAway(event);
          }}
          onTouchStart={(event) => {
            touchY.current = event.touches[0]?.clientY;
          }}
          onTouchMove={(event) => {
            const y = event.touches[0]?.clientY;
            if (event.touches.length === 1 && y !== undefined && touchY.current !== undefined && y > touchY.current)
              scrollAway(event);
            touchY.current = y;
          }}
          onKeyDown={(event) => {
            if (event.ctrlKey || event.altKey || event.metaKey || event.nativeEvent.isComposing) return;
            if (
              event.target instanceof HTMLElement &&
              (event.target.isContentEditable || event.target.closest('input, textarea, select'))
            )
              return;
            if (event.shiftKey ? event.key === ' ' : ['ArrowUp', 'PageUp', 'Home'].includes(event.key)) scrollAway(event);
          }}
          onScroll={handleScroll}
        >
          <div ref={contentRef} className="flex min-h-full flex-col">
            <NativeChatReplyRevealsContext.Provider value={reveals}>{content}</NativeChatReplyRevealsContext.Provider>
          </div>
        </div>
      ) : null}
      {hasTranscript ? (
        <MessageTurnRail messages={state.messages} scrollRef={scrollRef} navigation={navigation} onLeaveEnd={detachFromEnd} />
      ) : null}
      {hasTranscript ? (
        <SelectionQuotePopover
          containerRef={transcriptRef}
          onQuote={(text) => {
            actions.appendQuote(formatNativeChatQuote(text));
            focusChatComposer(transcriptRef.current);
          }}
        />
      ) : null}
      {hasTranscript ? <JumpToLatest visible={showJump} unread={hasUnread} onJump={jumpToLatest} /> : null}
      {findOpen ? (
        <TranscriptFindBar
          messages={messages}
          navigation={navigation}
          query={findQuery}
          setQuery={actions.setFindQuery}
          close={closeFind}
          inputRef={findInputRef}
          barRef={findBarRef}
          transcriptRef={transcriptRef}
          scrollRef={scrollRef}
          detach={detachFromEnd}
        />
      ) : null}
    </>
  );
}
