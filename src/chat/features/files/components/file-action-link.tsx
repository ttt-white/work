import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { useConversationFolder, useFileLinkOwner } from '@/chat/features/files/lib/conversation-files';
import { absoluteFilePath } from '@/chat/features/workspace/lib/workspace-drag';
import { Button } from '@/chat/ui/button';
import { useMemo, useState, type ReactNode, type MouseEvent } from 'react';
import { isMyGo } from 'mygo-runtime';
import { AppService } from '@/mygo';
import { Check, Copy, ExternalLink, Settings } from 'lucide-react';
import { Popover, PopoverAnchor, PopoverContent } from '@/chat/ui/popover';
import { ShortcutKeyCombo } from '@/chat/ui/shortcut-key-combo';
import { useShell } from '@/chat/store';
import { cn } from '@/lib/class-names';
import { getFileLinkClickBehavior } from '@/chat/features/files/lib/file-link-preferences';
import type { FileLocation } from '@/chat/features/markdown/lib/markdown-file-target';

/** Orca-style file target. Plain click reveals actions; modifier clicks run the matching action. */
export function FileActionLink({
  path,
  children,
  className,
  imageSource,
  workspacePath,
  location,
  onOpen,
  onSettings,
  triggerLabel,
}: {
  path: string;
  children: ReactNode;
  className?: string;
  imageSource?: string;
  workspacePath?: string | undefined;
  location?: FileLocation | undefined;
  onOpen?: () => void | Promise<void>;
  onSettings?: () => void;
  triggerLabel?: string;
}) {
  const { shell, actions } = useShell();
  const [request, setRequest] = useState<{ x: number; y: number; trigger: HTMLSpanElement } | null>(null);
  const absolute = path.startsWith('/') || /^[a-z]:[\\/]/i.test(path);
  const projectPath = workspacePath ?? shell.workspace.path;
  const conversation = useConversationFolder(path, projectPath);
  const fileOwner = useFileLinkOwner();
  const absolutePath = absolute || !projectPath ? path : absoluteFilePath(projectPath, path);
  const locationHint = location ? `:${location.line}${location.column > 1 ? `:${location.column}` : ''}` : '';
  const targetLabel = path + locationHint;
  const visibleLabel = children ?? path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  const openEditor = () => {
    if (onOpen) {
      setRequest(null);
      void onOpen();
      return;
    }
    setRequest(null);
    void actions.openFileLink({ project: projectPath, path, location, conversation, ...fileOwner() });
  };
  const openSystem = async (reveal: boolean) => {
    if (!isMyGo()) return;
    setRequest(null);
    try {
      if (conversation) await AppService.openConversationItem(conversation, path, reveal);
      else if (imageSource) await AppService.openTranscriptImage(projectPath, imageSource, reveal);
      else await AppService.openProjectItem(projectPath, path, reveal);
    } catch (error) {
      actions.notifyToast(error instanceof Error ? error.message : String(error));
    }
  };
  const openAtTrigger = (trigger: HTMLSpanElement) => {
    const rect = trigger.getBoundingClientRect();
    if (triggerLabel) setRequest((current) => (current ? null : { x: rect.right, y: rect.bottom, trigger }));
    else setRequest({ x: rect.left, y: rect.top, trigger });
  };
  const activate = (event: MouseEvent<HTMLSpanElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (triggerLabel) {
      openAtTrigger(event.currentTarget);
    } else if ((event.metaKey || event.ctrlKey) && event.shiftKey) {
      void openSystem(false);
    } else if (event.metaKey || event.ctrlKey) {
      openEditor();
    } else {
      const behavior = getFileLinkClickBehavior();
      if (behavior === 'open') openEditor();
      else if (behavior === 'actions') openAtTrigger(event.currentTarget);
    }
  };
  return (
    <>
      <span
        role={triggerLabel ? 'button' : 'link'}
        data-file-action-link=""
        tabIndex={0}
        aria-haspopup="dialog"
        aria-expanded={request !== null}
        aria-label={triggerLabel}
        title={targetLabel !== visibleLabel ? targetLabel : undefined}
        ref={titleOnOverflow(targetLabel === visibleLabel ? targetLabel : undefined)}
        className={cn(
          'focus-visible:ring-ring cursor-pointer rounded-sm underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:outline-none',
          className,
        )}
        onClick={activate}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setRequest({ x: event.clientX, y: event.clientY, trigger: event.currentTarget });
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.stopPropagation();
            if (triggerLabel) openAtTrigger(event.currentTarget);
            else if ((event.metaKey || event.ctrlKey) && event.shiftKey) void openSystem(false);
            else if (event.metaKey || event.ctrlKey || getFileLinkClickBehavior() === 'open') openEditor();
            else openAtTrigger(event.currentTarget);
          } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault();
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            setRequest({ x: rect.left, y: rect.top, trigger: event.currentTarget });
          }
        }}
      >
        {visibleLabel}
      </span>
      {request && (
        <FileActionsPopover
          point={request}
          absolutePath={absolutePath}
          location={location}
          directory={/[\\/]$/.test(path)}
          trigger={request.trigger}
          close={() => setRequest(null)}
          onSettings={onSettings}
          openEditor={triggerLabel ? undefined : openEditor}
          openSystem={openSystem}
        />
      )}
    </>
  );
}

export function FileActionsPopover({
  point: request,
  absolutePath,
  location,
  directory,
  trigger,
  close,
  onSettings,
  openEditor,
  openSystem,
}: {
  point: { x: number; y: number };
  absolutePath: string;
  location?: FileLocation | undefined;
  directory: boolean;
  trigger: HTMLElement | null;
  close: () => void;
  onSettings?: (() => void) | undefined;
  openEditor?: (() => void) | undefined;
  openSystem: (reveal: boolean) => Promise<void>;
}) {
  const { actions } = useShell();
  const [copied, setCopied] = useState(false);
  const anchor = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () => (request ? new DOMRect(request.x, request.y, 0, 0) : new DOMRect()),
      },
    }),
    [request],
  );
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform);
  const modifier = isMac ? '⌘' : 'Ctrl';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(absolutePath);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      actions.notifyToast('复制文件路径失败');
    }
  };
  return (
    <Popover open onOpenChange={(open) => !open && close()}>
      <PopoverAnchor virtualRef={anchor} />

      <PopoverContent
        align={!openEditor ? 'end' : 'start'}
        side={!openEditor ? 'bottom' : 'top'}
        sideOffset={6}
        collisionPadding={8}
        tone="menu"
        className="w-[min(21rem,calc(100vw-1rem))] p-1"
        aria-label="文件操作"
        data-link-action-popover=""
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          close();
          trigger?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (document.activeElement === document.body) trigger?.focus({ preventScroll: true });
        }}
        onInteractOutside={(event) => {
          if (event.target instanceof Node && trigger?.contains(event.target)) event.preventDefault();
        }}
      >
        <div className="border-border text-muted-foreground mb-1 flex items-center gap-1 border-b px-1.5 py-1">
          <span className="line-clamp-2 min-w-0 flex-1 font-mono text-xs break-all" ref={titleOnOverflow(absolutePath)}>
            {absolutePath}
          </span>
          <Button
            variant="plain"
            type="button"
            className="hover:bg-accent rounded p-1"
            tooltip
            aria-label={copied ? '已复制文件路径' : '复制文件路径'}
            onClick={() => void copy()}
          >
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          </Button>
          <Button
            variant="plain"
            type="button"
            className="hover:bg-accent rounded p-1"
            tooltip
            aria-label="文件链接设置"
            onClick={() => {
              close();
              onSettings?.();
              actions.openSettings('links');
            }}
          >
            <Settings className="size-3.5" />
          </Button>
        </div>
        {openEditor ? (
          <Button
            variant="plain"
            type="button"
            className="hover:bg-accent flex h-8 w-full items-center gap-2 rounded px-2 text-left text-[13px]"
            onClick={openEditor}
          >
            <span className="flex-1">
              {directory ? '打开文件夹' : '打开文件'}
              {location ? `（第 ${location.line} 行）` : ''}
            </span>
            <ShortcutKeyCombo keys={[modifier, 'Click']} size="compact" />
          </Button>
        ) : null}
        <Button
          variant="plain"
          type="button"
          className="hover:bg-accent flex h-8 w-full items-center gap-2 rounded px-2 text-left text-[13px]"
          onClick={() => void openSystem(false)}
        >
          <span className="flex-1">用默认应用打开</span>
          <ShortcutKeyCombo keys={['⇧', modifier, 'Click']} size="compact" />
        </Button>
        <Button
          variant="plain"
          type="button"
          className="hover:bg-accent flex h-8 w-full items-center gap-2 rounded px-2 text-left text-[13px]"
          onClick={() => void openSystem(true)}
        >
          <ExternalLink className="size-3.5" />
          <span>{isMac ? '在 Finder 中显示' : '在文件管理器中显示'}</span>
        </Button>
      </PopoverContent>
    </Popover>
  );
}
