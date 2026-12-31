import { Fragment, useEffect, useRef, useState, type MouseEvent } from 'react';
import { ArrowUpRight, Check, ChevronDown, ChevronRight, Copy, SquareTerminal, X } from 'lucide-react';
import { Button } from '@/chat/ui/button';
import { useShell } from '@/chat/store';
import { groupResources, toggleResourceKey, type ResourceRow } from '@/chat/features/resources/lib/resource-manager';
import { projectNameFor } from '@/chat/features/sidebar/lib/sidebar-projects';

function TerminalDetails({ row, observedAt }: { row: ResourceRow; observedAt: number }) {
  const { shell, actions } = useShell();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(row.id);
      setCopied(true);
    } catch {
      actions.notifyToast('无法复制会话 ID');
    }
  };
  const values = [
    ['工作区', row.binding?.branch || row.workspace],
    ['项目', projectNameFor(row.workspace, shell.workspace.recent)],
    ['上次检测到的进程', row.process],
    ['标签页', row.otherWindow ? '其他窗口' : row.binding ? '有标签页' : row.attached ? '正在检查标签页…' : '无标签页'],
    ['上次报告的 cwd', row.directory],
    ['PID', row.pid],
    ['实例编号', row.startedAt],
    ['智能体所有权证据', row.agent ? '存在' : '不存在'],
    ['观察时间', new Date(observedAt).toLocaleTimeString('zh-CN')],
  ] as const;
  return (
    <div className="pt-1 pr-3 pb-2 pl-[26px]">
      <dl className="text-2xs grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
        <dt className="text-muted-foreground">Work 会话 ID</dt>
        <dd className="flex min-w-0 items-center gap-1">
          <span className="min-w-0 font-mono break-all select-text">{row.id}</span>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            className="size-4"
            aria-label="复制 Work 会话 ID"
            onClick={() => void copy()}
          >
            {copied ? <Check className="text-status-success size-3" /> : <Copy className="size-3" />}
          </Button>
        </dd>
        {values.map(([label, value]) => (
          <Fragment key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="break-all select-text">{value || '不可用'}</dd>
          </Fragment>
        ))}
      </dl>
    </div>
  );
}

export function ResourceTerminals({
  rows,
  observedAt,
  disabled,
  focus,
  requestEnd,
}: {
  rows: ResourceRow[];
  observedAt: number;
  disabled: boolean;
  focus: (row: ResourceRow) => void;
  requestEnd: (items: ResourceRow[]) => void;
}) {
  const groups = groupResources(rows, 'name', true);
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const [details, setDetails] = useState(() => new Set<string>());
  const [selected, setSelected] = useState(() => new Set<string>());
  const anchor = useRef('');
  const panel = useRef<HTMLDivElement>(null);
  const visible = groups.flatMap((group) => (expanded.has(group.id) ? group.rows.filter((row) => !row.otherWindow) : []));
  const selection = rows.filter((row) => selected.has(row.id) && !row.otherWindow);
  const clear = () => {
    setSelected(new Set());
    anchor.current = '';
  };
  useEffect(() => {
    if (!selection.length) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.isComposing ||
        !(event.target instanceof Node) ||
        !panel.current?.contains(event.target)
      )
        return;
      event.stopPropagation();
      event.preventDefault();
      clear();
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [selection.length]);
  const activate = (event: MouseEvent, row: ResourceRow) => {
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      if (disabled || row.otherWindow) return;
      const from = visible.findIndex((item) => item.id === anchor.current),
        to = visible.indexOf(row);
      if (event.shiftKey && from >= 0 && to >= 0) {
        const range = visible.slice(Math.min(from, to), Math.max(from, to) + 1);
        setSelected((old) => new Set([...old, ...range.map((item) => item.id)]));
      } else {
        setSelected((old) => toggleResourceKey(old, row.id));
        anchor.current = row.id;
      }
      return;
    }
    clear();
    anchor.current = row.id;
    setDetails((old) => toggleResourceKey(old, row.id));
  };
  return (
    <div
      ref={panel}
      className="flex min-h-0 flex-1 flex-col"
      data-resource-pty=""
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a' && visible.length && !disabled) {
          event.preventDefault();
          setSelected(new Set(visible.map((row) => row.id)));
        }
      }}
    >
      <div className="work-pane-tools px-3 text-[11px] tabular-nums">
        <span className="mr-auto" role="status">
          {selection.length ? `已选择 ${selection.length} 项` : `${rows.length} 个 PTY`}
        </span>
        {!!selection.length && (
          <Button size="xs" variant="ghost-muted" onClick={clear}>
            取消选择
          </Button>
        )}
        {selection.length ? (
          <Button size="xs" variant="destructive" disabled={disabled} onClick={() => requestEnd(selection)}>
            结束 {selection.length} 项
          </Button>
        ) : null}
      </div>
      <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto p-1" tabIndex={-1}>
        {groups.length === 0 && <div className="text-muted-foreground p-4 text-center text-xs">没有本地 Work PTY</div>}
        {groups.map((group) => {
          const open = expanded.has(group.id);
          const endable = group.rows.filter((row) => !row.otherWindow);
          return (
            <Fragment key={group.id}>
              <div className="group/line focus-within:bg-(--work-hover) hover:bg-(--work-hover) flex h-7 items-center gap-1.5 rounded-md px-2">
                <Button variant="plain"
                  type="button"
                  data-pty-group=""
                  aria-expanded={open}
                  className="focus-visible:ring-ring flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset"
                  onClick={() => setExpanded((old) => toggleResourceKey(old, group.id))}
                >
                  {open ? (
                    <ChevronDown className="text-muted-foreground size-3" />
                  ) : (
                    <ChevronRight className="text-muted-foreground size-3" />
                  )}
                  <span className="truncate">{group.title}</span>
                  <span className="text-muted-foreground text-2xs">{group.rows.length}</span>
                </Button>
                {!!endable.length && (
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="xs"
                    disabled={disabled}
                    aria-label={`结束 ${group.title} 中的所有 PTY`}
                    className="text-2xs hover:text-destructive can-hover:opacity-0 group-focus-within/line:opacity-100 group-hover/line:opacity-100"
                    onClick={() => requestEnd(endable)}
                  >
                    全部结束
                  </Button>
                )}
              </div>
              {open &&
                group.rows.map((row) => (
                  <Fragment key={row.id}>
                    <div
                      data-pty-row={row.id}
                      data-selected={selected.has(row.id) || undefined}
                      className="group/row focus-within:bg-(--work-hover) hover:bg-(--work-hover) data-selected:bg-theme-accent/15 flex h-7 items-center gap-1.5 rounded-md px-2"
                    >
                      <Button variant="plain"
                        type="button"
                        aria-expanded={details.has(row.id)}
                        className="focus-visible:ring-ring flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 pl-[18px] text-left text-xs outline-none select-none focus-visible:ring-2 focus-visible:ring-inset"
                        onClick={(event) => activate(event, row)}
                      >
                        <SquareTerminal className="text-muted-foreground size-3.5 shrink-0" />
                        <span className="min-w-0 truncate">{row.title}</span>
                        {!row.binding && <span className="text-muted-foreground truncate">{row.workspace}</span>}
                        {selected.has(row.id) && <span className="sr-only">已选择</span>}
                      </Button>
                      <span className="text-muted-foreground text-2xs max-w-[30%] truncate group-focus-within/row:hidden group-hover/row:hidden">
                        {row.agent ? '智能体运行中' : row.process}
                      </span>
                      <div className="can-hover:w-0 can-hover:overflow-hidden can-hover:opacity-0 flex shrink-0 items-center gap-0.5 group-focus-within/row:w-auto group-focus-within/row:opacity-100 group-hover/row:w-auto group-hover/row:opacity-100">
                        {row.binding && (
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost-muted"
                            className="size-5"
                            onClick={() => focus(row)}
                            aria-label={`打开 ${row.title}`}
                          >
                            <ArrowUpRight className="size-3" />
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost-muted"
                          className="hover:text-destructive size-5 disabled:pointer-events-auto disabled:cursor-not-allowed"
                          disabled={disabled || row.otherWindow}
                          aria-label={`结束 ${row.title}`}
                          tooltip={row.otherWindow ? '此终端属于其他窗口' : '结束此终端及其子进程'}
                          onClick={() => requestEnd([row])}
                        >
                          <X className="size-3" />
                        </Button>
                      </div>
                    </div>
                    {details.has(row.id) && <TerminalDetails row={row} observedAt={observedAt} />}
                  </Fragment>
                ))}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
