import { hostName, isRemote, remoteID } from '@/chat/shared/lib/remote-window';
import { cn } from '@/lib/class-names';
import { Input } from '@/chat/ui/input';
import * as AlertDialog from '@/chat/ui/alert-dialog-base';
import { Boxes, ArrowLeft, Search, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/chat/ui/button';
import { AGENT_NAMES, AGENT_ORDER } from '@/chat/data';
import {
  queryTooLong,
  runState,
  statusLabels,
  templates,
  type AutomationTemplate,
} from '@/chat/features/automations/lib/automations';
import type { AutomationRun } from '@/mygo';
import { AgentIcon } from '../../agents/components/agent-icon';
import { pageCard } from '../../../shared/components/page-layout';

export const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
export const field =
  'h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-60 aria-invalid:border-destructive';
export const hint = 'text-xs leading-relaxed text-muted-foreground';
export const gutter = 'px-(--rail-page-gutter)';
export const panel = pageCard;
export const rowFocus =
  'hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50';

export function Decision({
  title,
  children,
  confirm,
  busy = false,
  destructive = true,
  onCancel,
  onConfirm,
}: {
  title: string;
  children: ReactNode;
  confirm: string;
  busy?: boolean;
  destructive?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-[80] bg-black/35" />
        <AlertDialog.Content className="work-dialog fixed top-1/2 left-1/2 z-[81] w-[min(420px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 p-4 outline-none">
          <AlertDialog.Title className="text-base font-semibold">{title}</AlertDialog.Title>
          <AlertDialog.Description className="text-muted-foreground mt-2 text-sm leading-relaxed wrap-anywhere">
            {children}
          </AlertDialog.Description>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button variant="outline" size="sm" disabled={busy}>
                取消
              </Button>
            </AlertDialog.Cancel>
            <Button variant={destructive ? 'destructive' : 'default'} size="sm" disabled={busy} onClick={onConfirm}>
              {confirm}
            </Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
export function TemplateCards({ choose }: { choose: (t: AutomationTemplate) => void }) {
  return templates.map((t) => (
    <Button
      variant="plain"
      key={t.label}
      type="button"
      onPointerEnter={() => void import('./editor')}
      onFocus={() => void import('./editor')}
      className="bg-card hover:border-ring/50 hover:bg-secondary flex min-w-0 flex-col items-start rounded-xl border border-(--work-divider) p-4 text-left transition-colors focus-visible:ring-[3px]"
      onClick={() => choose(t)}
    >
      <span className="text-muted-foreground block text-[11px] font-medium uppercase">{t.category}</span>
      <span className="work-section-title mt-1 block">{t.label}</span>
      <span className="text-muted-foreground mt-1 line-clamp-2 text-xs">{t.description}</span>
    </Button>
  ));
}
export function AgentLabel({ value, compact = false }: { value: string; compact?: boolean }) {
  if (value === 'plugin')
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5" title="插件动作">
        <Boxes size={compact ? 16 : 14} />
        <span className={compact ? 'sr-only' : ''}>插件动作</span>
      </span>
    );
  if (value === 'build')
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5" title="流水线">
        <Boxes size={compact ? 16 : 14} />
        <span className={compact ? 'sr-only' : ''}>流水线</span>
      </span>
    );
  const id = AGENT_ORDER.find((a) => a === value),
    name = id ? AGENT_NAMES[id] : value === '待分配' ? value : '历史智能体';
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5" title={compact ? name : undefined}>
      <AgentIcon agent={id} size={compact ? 16 : 14} />
      <span className={compact ? 'sr-only' : ''}>{name}</span>
    </span>
  );
}
const stateStyle = {
  success: 'bg-status-success',
  failed: 'bg-destructive',
  running: 'bg-primary animate-pulse motion-reduce:animate-none',
  skipped: 'border-[1.5px] border-muted-foreground',
  cancelled: 'border-[1.5px] border-muted-foreground',
};
export function StatusDot({ run }: { run: AutomationRun }) {
  return <span aria-hidden className={cn('size-2 shrink-0 rounded-full', stateStyle[runState(run)])} />;
}
export function RunStatus({ run, pill = false }: { run: AutomationRun; pill?: boolean }) {
  const state = runState(run);
  return (
    <span
      title={!pill && run.status !== 'skipped_precheck' && run.error ? run.error : undefined}
      className={cn(
        'inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap',
        state === 'failed' ? 'text-destructive' : pill ? 'text-foreground' : 'text-muted-foreground',
        pill && 'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
        pill && (state === 'failed' ? 'bg-destructive/10' : 'bg-muted'),
      )}
    >
      <StatusDot run={run} />
      <span className="min-w-0 truncate">{statusLabels[run.status] ?? run.status}</span>
    </span>
  );
}
export function DetailTitle({ back, backLabel, children }: { back: () => void; backLabel: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Button type="button" variant="ghost-muted" size="icon-sm" onClick={back} aria-label={'返回' + backLabel}>
        <ArrowLeft className="size-4" />
      </Button>
      <h2 className="min-w-0 truncate text-lg font-semibold">{children}</h2>
    </div>
  );
}
const mac = /Mac|iPhone|iPad/i.test(navigator.platform);
export const localHostName = mac ? '本地 Mac' : /Win/.test(navigator.platform) ? '本地 Windows' : '本地 Linux';
// Each window is pinned to one scheduler. The name is for display, never RPC routing.
export const automationHost = isRemote ? { id: 'remote:' + remoteID, name: hostName } : { id: 'local', name: localHostName };
export const hostTimeZone = isRemote ? '跟随执行主机' : '跟随本机';
export function FilterSearch({
  value,
  change,
  label,
  navigate,
}: {
  value: string;
  change: (s: string) => void;
  label: string;
  navigate?: (key: string) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [expanded, expand] = useState(false);
  const id = useId();
  const close = () => {
    expand(false);
    if (trigger.current?.getClientRects().length) trigger.current.focus({ preventScroll: true });
    else ref.current?.blur();
  };
  useLayoutEffect(() => {
    if (expanded) {
      ref.current?.focus({ preventScroll: true });
      ref.current?.select();
    }
  }, [expanded]);
  useEffect(() => {
    const focus = (e: KeyboardEvent) => {
      const input = ref.current;
      if (
        !input ||
        (!input.getClientRects().length && !trigger.current?.getClientRects().length) ||
        e.defaultPrevented ||
        e.isComposing ||
        e.altKey ||
        e.shiftKey ||
        !(e.ctrlKey || e.metaKey) ||
        e.key.toLowerCase() !== 'f' ||
        document.querySelector('[role="dialog"],[role="menu"],[role="alertdialog"]')
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      if (!input.getClientRects().length) expand(true);
      input.focus({ preventScroll: true });
      input.select();
    };
    window.addEventListener('keydown', focus, true);
    return () => window.removeEventListener('keydown', focus, true);
  }, []);
  return (
    <div data-rail-page-search="" className="flex w-[204px] shrink-0 items-center @max-[40rem]:w-7">
      <Button
        type="button"
        ref={trigger}
        size="icon-sm"
        variant="outline"
        aria-label={label}
        aria-expanded={expanded}
        aria-controls={id}
        data-rail-page-search-trigger=""
        className="hidden size-7 @max-[40rem]:inline-flex"
        tabIndex={expanded ? -1 : undefined}
        onClick={() => expand(true)}
      >
        <Search className="size-3.5" />
      </Button>
      <div
        id={id}
        data-rail-page-search-field=""
        data-expanded={expanded || undefined}
        className="group/search @max-[40rem]:bg-background relative flex w-full min-w-0 items-center @max-[40rem]:absolute @max-[40rem]:inset-x-(--rail-page-gutter) @max-[40rem]:top-1/2 @max-[40rem]:z-10 @max-[40rem]:hidden @max-[40rem]:w-auto @max-[40rem]:-translate-y-1/2 @max-[40rem]:gap-1 @max-[40rem]:rounded-md @max-[40rem]:focus-within:flex @max-[40rem]:data-[expanded=true]:flex"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) expand(false);
        }}
      >
        <div className="work-search relative flex-1 gap-1 pr-1">
          <Search className="size-3.5 shrink-0 @max-[23rem]:hidden" />
          <Input
            surface="embedded"
            ref={ref}
            data-automations-page-search=""
            type="text"
            className="text-foreground placeholder:text-muted-foreground h-full min-w-0 flex-1 py-0 pl-1 text-xs outline-none md:text-xs @max-[23rem]:pl-0"
            aria-label={label}
            placeholder={label === '搜索自动化' ? '搜索…' : '搜索运行…'}
            value={value}
            aria-invalid={queryTooLong(value) || undefined}
            onChange={(e) => change(e.target.value.slice(0, 2049))}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                if (value) change('');
                else close();
              } else if (
                navigate &&
                !e.shiftKey &&
                !e.metaKey &&
                !e.ctrlKey &&
                !e.altKey &&
                ['ArrowUp', 'ArrowDown', 'Enter'].includes(e.key)
              ) {
                e.preventDefault();
                navigate(e.key);
              }
            }}
          />
          {value ? (
            <>
              {queryTooLong(value) && (
                <span className="text-destructive mr-1 shrink-0 text-[10px]" title="搜索内容过长，列表未筛选">
                  过长
                </span>
              )}
              <Button
                variant="ghost"
                size="icon-xs"
                className="-mr-0.5"
                onMouseDown={(e) => e.preventDefault()}
                aria-label="清空搜索"
                onClick={() => {
                  ref.current?.focus();
                  change('');
                }}
              >
                <X className="size-3.5" />
              </Button>
            </>
          ) : (
            <span aria-hidden className="pointer-events-none flex gap-1 group-focus-within/search:hidden @max-[40rem]:hidden">
              {[mac ? '⌘' : 'Ctrl', 'F'].map((key) => (
                <kbd
                  key={key}
                  className="bg-background/75 inline-flex h-[18px] min-w-4 items-center justify-center rounded-sm px-1 font-sans text-[11px] font-medium"
                >
                  {key}
                </kbd>
              ))}
            </span>
          )}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="hidden size-7 @max-[40rem]:inline-flex"
          data-rail-page-search-close=""
          aria-label="关闭搜索"
          onClick={close}
        >
          <X className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}
export function NoResults({ query, reset }: { query: string; reset: () => void }) {
  return (
    <div className="text-muted-foreground flex flex-col items-center gap-2 p-10 text-center text-sm" role="status">
      {queryTooLong(query) ? '搜索内容过长，请缩短至 2048 字节内。' : '没有符合条件的结果'}
      <Button variant="outline" size="sm" onClick={reset}>
        清除筛选
      </Button>
    </div>
  );
}
