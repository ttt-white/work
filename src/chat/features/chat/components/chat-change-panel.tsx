import { useVirtualizer } from '@tanstack/react-virtual';
import { type RefObject, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Copy, FileOutput, Files, History, X } from 'lucide-react';
import { AppService, type ChatChangeRecord, type ChatChangeScope } from '@/mygo';
import { useShellActions } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';
import { FileTypeIcon } from '../../files/components/file-type-icon';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import { ChangePanelContext, useChatChanges, type ChangePanelTarget } from '../lib/use-chat-changes';
import { groupChanges, patchSections, type ChangeView, type PatchSection } from '../lib/chat-changes';
import { ChangeCounts } from './chat-change-bar';

const empty: ChatChangeRecord[] = [];
const fileName = (path: string) => path.split('/').at(-1) || path;
const time = (at: number) =>
  at > 0 ? new Date(at).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
const kind = (row: ChatChangeRecord) => (row.kind === 'added' ? '新增' : row.kind === 'deleted' ? '删除' : '编辑');
const withdrawn = (row: ChatChangeRecord) => (row.restored ? '已撤回' : row.withdrawn ? '已回溯对话，文件保留' : '');
const entryClass =
  'focus-visible:ring-ring hover:bg-accent/65 flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-xs focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset';

function PatchLines({ section }: { section: PatchSection }) {
  return (
    <>
      {section.blocks.map(({ kind, text }, index) => (
        <span
          key={index}
          className={cn(
            'block px-3',
            kind === 'add' && 'text-chat-diff-added bg-green-500/10',
            kind === 'remove' && 'text-chat-diff-removed bg-red-500/10',
            kind === 'hunk' && 'bg-muted/70 text-muted-foreground',
          )}
        >
          {text}
        </span>
      ))}
    </>
  );
}

function PatchText({ sections, scroll }: { sections: PatchSection[]; scroll: RefObject<HTMLDivElement | null> }) {
  // Short patches use the normal text flow, keeping text selection continuous.
  const large = sections.length > 8;
  const list = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    enabled: large,
    count: sections.length,
    getScrollElement: () => scroll.current,
    estimateSize: (index) => (sections[index]?.lines ?? 1) * 20,
    overscan: 2,
    useAnimationFrameWithResizeObserver: true,
  });
  return (
    <pre
      className="relative font-mono text-xs leading-5 break-all whitespace-pre-wrap [tab-size:2] select-text"
      style={large ? { height: list.getTotalSize() } : undefined}
    >
      {large
        ? list.getVirtualItems().map((item) => (
            <div
              key={item.key}
              data-index={item.index}
              ref={list.measureElement}
              className="absolute inset-x-0 top-0"
              style={{ transform: 'translateY(' + item.start + 'px)' }}
            >
              <PatchLines section={sections[item.index]!} />
            </div>
          ))
        : sections.map((section, i) => <PatchLines key={i} section={section} />)}
    </pre>
  );
}

function PatchView({
  scope,
  groupId,
  record,
  previous,
  next,
}: {
  scope: ChatChangeScope;
  groupId: string;
  record: ChatChangeRecord;
  previous: (() => void) | undefined;
  next: (() => void) | undefined;
}) {
  const actions = useShellActions();
  const [copied, setCopied] = useState(false);
  const [retry, setRetry] = useState(0);
  const read = useCallback(
    (signal: AbortSignal) => AppService.chatChangePatch.with({ signal })(scope, record.id),
    [scope, record.id],
  );
  const { value, loading, error } = useScopedRead(record.hasPatch, read, `${record.revision}:${retry}`, record.id);
  const scroll = useRef<HTMLDivElement>(null);
  const sections = useMemo(() => patchSections(value ?? ''), [value]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      actions.notifyToast('无法复制补丁，请检查剪贴板权限');
    }
  };
  return (
    <section
      className="border-border bg-background flex min-h-0 flex-1 flex-col border-t"
      aria-label="差异预览"
      data-chat-change-preview={record.id}
    >
      <div className="flex min-w-0 shrink-0 items-center gap-1.5 px-3 pt-2.5">
        <FileTypeIcon path={record.path} className="text-muted-foreground size-3.5 shrink-0" />
        <span title={record.path} className="min-w-0 flex-1 truncate text-xs font-medium">
          {fileName(record.path)}
        </span>
        <Button
          size="icon-toolbar"
          variant="plain"
          type="button"
          aria-label={copied ? '已复制' : '复制补丁'}
          tooltip
          disabled={!value}
          onClick={() => void copy()}
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </Button>
        <Button
          size="icon-toolbar"
          variant="plain"
          type="button"
          aria-label="打开文件"
          tooltip
          onClick={() => void actions.openFileLink({ project: scope.path, path: record.path, groupId })}
        >
          <FileOutput className="size-3.5" />
        </Button>
      </div>
      <div className="text-muted-foreground flex shrink-0 items-center gap-1.5 px-3 pb-2 text-xs">
        <span className="min-w-0 flex-1 truncate" title={time(record.at)}>
          第 {record.turn} 轮 · {kind(record)}
          {record.withdrawn && ' · ' + withdrawn(record)}
        </span>
        <ChangeCounts added={record.added} removed={record.removed} />
        <Button
          size="icon-toolbar"
          variant="plain"
          type="button"
          tooltip
          aria-label="上一项"
          disabled={!previous}
          onClick={previous}
        >
          <ChevronLeft className="size-3.5" />
        </Button>
        <Button size="icon-toolbar" variant="plain" type="button" tooltip aria-label="下一项" disabled={!next} onClick={next}>
          <ChevronRight className="size-3.5" />
        </Button>
      </div>
      {record.truncated && (
        <p role="status" className="bg-muted text-muted-foreground px-3 py-1 text-xs">
          {record.hasPatch ? '补丁过大，仅显示已保存的部分。' : '已达到本轮补丁保存上限。'}
        </p>
      )}
      <div
        ref={scroll}
        data-chat-patch-scroll=""
        role="region"
        aria-label="代码差异"
        tabIndex={0}
        className="border-border scrollbar-sleek focus-visible:ring-ring min-h-0 flex-1 overflow-auto overscroll-contain border-t focus-visible:ring-1 focus-visible:outline-none focus-visible:ring-inset"
      >
        {loading && !value ? (
          <p className="text-muted-foreground p-4 text-center text-xs" role="status">
            正在读取差异…
          </p>
        ) : error ? (
          <Button variant="plain" size="sm" onClick={() => setRetry((v) => v + 1)}>
            读取失败，重试
          </Button>
        ) : value ? (
          <PatchText sections={sections} scroll={scroll} />
        ) : (
          !record.truncated && <p className="text-muted-foreground p-4 text-center text-xs">未返回差异</p>
        )}
      </div>
    </section>
  );
}

function ChangeList({ target, records }: { target: ChangePanelTarget; records: ChatChangeRecord[] }) {
  const [view, setView] = useState<ChangeView>('file');
  const groups = useMemo(() => groupChanges(records, view), [records, view]);
  const [selectedId, select] = useState<string>();
  const current = records.find((row) => row.id === selectedId) ?? records[0];
  // Pin the first selection. A later edit, including one to this file, should
  // never replace the patch being read or reset its scroll container.
  if (current && current.id !== selectedId) select(current.id);
  const selectedKey = current && (view === 'file' ? current.path : String(current.turn));
  const [collapsed, setCollapsed] = useState(false);
  const history = (selectedKey && groups.get(selectedKey)?.records) || empty;
  const index = history.findIndex((row) => row.id === current?.id);
  const choose = (record: ChatChangeRecord) => {
    select(record.id);
    setCollapsed(false);
  };
  const listRef = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ id: string; offset: number }>(null);
  const remember = useCallback(() => {
    const list = listRef.current;
    const selected = list?.querySelector<HTMLElement>('[aria-current="true"]');
    if (list && selected && selectedId)
      anchor.current = { id: selectedId, offset: selected.getBoundingClientRect().top - list.getBoundingClientRect().top };
  }, [selectedId]);
  useLayoutEffect(() => {
    const list = listRef.current;
    const selected = list?.querySelector<HTMLElement>('[aria-current="true"]');
    if (list && selected && anchor.current && anchor.current.id === selectedId) {
      list.scrollTop += selected.getBoundingClientRect().top - list.getBoundingClientRect().top - anchor.current.offset;
    }
    remember();
  }, [records, remember, selectedId]);
  return (
    <>
      <div className="bg-muted mx-3 mb-2 flex shrink-0 gap-0.5 rounded-lg p-0.5" role="group" aria-label="变更分组">
        {(['file', 'turn'] as const).map((key) => {
          const Icon = key === 'file' ? Files : History;
          return (
            <Button
              key={key}
              variant="plain"
              type="button"
              aria-pressed={key === view}
              className="text-muted-foreground aria-pressed:text-foreground aria-pressed:bg-background flex h-7 flex-1 items-center justify-center gap-1.5 rounded-md text-xs aria-pressed:font-medium aria-pressed:shadow-xs"
              onClick={() => {
                anchor.current = null;
                setView(key);
                setCollapsed(false);
              }}
            >
              <Icon className="size-3.5" />
              {key === 'file' ? '按文件' : '按轮次'}
            </Button>
          );
        })}
      </div>
      <div
        ref={listRef}
        onScroll={remember}
        data-chat-change-list=""
        className={cn(
          'scrollbar-sleek min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain px-1.5 pb-2 [overflow-anchor:none]',
          current ? 'basis-[42%]' : 'flex-1',
        )}
      >
        {!current && (
          <div className="text-muted-foreground mx-auto mt-6 max-w-72 space-y-1 px-4 text-center text-xs leading-5">
            <Files className="mx-auto mb-2 size-6 opacity-60" />
            <p className="text-foreground font-medium">暂无变更</p>
            <p>这里只记录智能体确认成功的文件修改。较早的会话可能缺少记录。</p>
          </div>
        )}
        {Array.from(groups.values(), (group) => {
          const first = group.records[0]!;
          const expanded = selectedKey === group.key && !collapsed;
          const file = view === 'file';
          const title = file ? fileName(first.path) : `第 ${first.turn} 轮`;
          return (
            <div key={view + group.key}>
              <Button
                type="button"
                variant="plain"
                aria-expanded={expanded}
                title={file ? first.path : time(first.at)}
                data-chat-change-group={group.key}
                onClick={() => {
                  if (selectedKey === group.key) setCollapsed(!collapsed);
                  else choose(first);
                }}
                className={cn(entryClass, 'py-1.5')}
              >
                <ChevronRight
                  aria-hidden
                  className={cn(
                    'text-muted-foreground size-3 shrink-0 motion-safe:transition-transform',
                    expanded && 'rotate-90',
                  )}
                />
                {file && <FileTypeIcon path={first.path} className="text-muted-foreground size-3.5 shrink-0" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{title}</span>
                  <span className="text-muted-foreground flex min-w-0 gap-1 text-[11px]">
                    <span className="shrink-0">{group.records.length} 次修改</span>
                    {file && first.path !== title && <span className="truncate">· {first.path.slice(0, -title.length)}</span>}
                  </span>
                </span>
                <ChangeCounts added={group.added} removed={group.removed} />
              </Button>
              {expanded && (
                <div className="border-border ml-3.5 space-y-0.5 border-l pl-1">
                  {group.records.map((record) => (
                    <Button
                      key={record.id}
                      variant="plain"
                      type="button"
                      data-chat-change-id={record.id}
                      aria-current={record.id === selectedId}
                      onClick={() => choose(record)}
                      title={record.path + ' · ' + time(record.at)}
                      className={cn(
                        entryClass,
                        'text-muted-foreground aria-current:bg-accent aria-current:text-accent-foreground min-h-7 py-1',
                      )}
                    >
                      {!file && <FileTypeIcon path={record.path} className="size-3.5 shrink-0" />}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">
                          {file ? `第 ${record.turn} 轮` : fileName(record.path)}{' '}
                          <span className="text-muted-foreground text-[11px]">· {kind(record)}</span>
                        </span>
                        {record.withdrawn && <span className="text-muted-foreground block text-[11px]">{withdrawn(record)}</span>}
                      </span>
                      <ChangeCounts added={record.added} removed={record.removed} />
                    </Button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {current && (
        <PatchView
          key={current.id}
          scope={target.scope}
          groupId={target.groupId}
          record={current}
          previous={index > 0 ? () => choose(history[index - 1]!) : undefined}
          next={index >= 0 && index + 1 < history.length ? () => choose(history[index + 1]!) : undefined}
        />
      )}
    </>
  );
}

export function ChatChangePanel({ target }: { target: ChangePanelTarget }) {
  const [, setTarget] = useContext(ChangePanelContext)!;
  const { summary, records, retry } = useChatChanges(target.scope.path, target.scope.conversationId, true);
  const close = useCallback(() => {
    setTarget(null);
    if (target.trigger.isConnected) target.trigger.focus({ preventScroll: true });
  }, [target, setTarget]);
  const closeRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || document.querySelector('[aria-modal="true"]'))
        return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [close]);
  const totals = summary.value;
  return (
    <section
      id="chat-change-panel"
      aria-label="对话变更"
      className="native-chat-appearance app-right-column bg-sidebar text-foreground w-full min-w-0 select-none"
    >
      <div className="app-right-header pl-3">
        <h2 className="flex-1 truncate text-sm font-medium">对话变更</h2>
        <div className="app-right-header-actions">
          <Button
            ref={closeRef}
            type="button"
            variant="plain"
            size="icon-toolbar"
            aria-label="关闭对话变更"
            tooltip
            onClick={close}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>
      <div className="text-muted-foreground flex min-h-10 shrink-0 items-center gap-1.5 px-3 text-xs tabular-nums">
        <span className="min-w-0 flex-1 truncate">
          {totals?.files ?? 0} 个文件 · {totals?.edits ?? 0} 次修改
        </span>
        累计 <ChangeCounts added={totals?.added ?? 0} removed={totals?.removed ?? 0} />
      </div>
      {totals?.truncated && <p className="text-muted-foreground px-3 pb-2 text-xs">已达到保存上限，累计仅包含已保留的内容。</p>}
      {records.error || summary.error ? (
        <Button variant="plain" size="sm" type="button" onClick={retry}>
          变更读取失败，重试
        </Button>
      ) : records.loading && !records.value ? (
        <p className="text-muted-foreground p-4 text-center text-xs" role="status">
          正在读取变更…
        </p>
      ) : (
        <ChangeList records={records.value ?? empty} target={target} />
      )}
    </section>
  );
}
