import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { Input } from '@/chat/ui/input';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
  type RefObject,
} from 'react';
import { ChevronRight, CircleAlert, CircleSlash, Link, Loader2 } from 'lucide-react';
import { cn } from '@/lib/class-names';
import type { ExplorerRow } from '@/chat/features/files/lib/workspace-files';
import type { useDirectoryTree } from '@/chat/features/files/lib/use-directory-tree';
import type { useExplorerDrag } from '@/chat/features/files/lib/use-explorer-drag';
import { visibleRowIndexes } from '@/chat/shared/lib/visible-rows';
import { Button } from '@/chat/ui/button';
import { FileTypeIcon } from './file-type-icon';

export type InlineEdit = { kind: 'rename' | 'create-file' | 'create-folder'; parent: string; row?: ExplorerRow };
export type DirectoryTree = ReturnType<typeof useDirectoryTree>;
export const explorerHeight = 26;
const savedScroll = new Map<string, number>();
const statusLabels: Record<string, string> = {
  added: 'A',
  deleted: 'D',
  modified: 'M',
  untracked: 'U',
  renamed: 'R',
  copied: 'C',
  conflict: '!',
};
const indent = (depth: number) => 8 + depth * 12;

function FileInput({
  entry,
  depth,
  submit,
  cancel,
  busy,
}: {
  entry: InlineEdit;
  depth: number;
  submit: (name: string) => void;
  cancel: () => void;
  busy: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const refocus = useRef<number | undefined>(undefined);
  const settled = useRef(false);
  const submitting = useRef(false);
  const composing = useRef(false);
  const ended = useRef(-Infinity);
  const name = entry.kind === 'rename' ? (entry.row?.label ?? '') : '';
  const label = entry.kind === 'rename' ? '重命名' : entry.kind === 'create-file' ? '新文件' : '新建文件夹';
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      const input = ref.current;
      if (!input) return;
      input.scrollIntoView({ block: 'nearest' });
      input.focus({ preventScroll: true });
      const dot = name.lastIndexOf('.');
      input.setSelectionRange(0, dot > 0 ? dot : name.length);
    });
    const settle = window.setTimeout(() => {
      settled.current = true;
    }, 200);
    return () => {
      cancelAnimationFrame(frame);
      if (refocus.current !== undefined) cancelAnimationFrame(refocus.current);
      window.clearTimeout(timer.current);
      window.clearTimeout(settle);
    };
  }, [name]);
  useEffect(() => {
    if (!busy) submitting.current = false;
  }, [busy]);
  const apply = (value: string) => {
    if (busy || submitting.current) return;
    submitting.current = true;
    window.clearTimeout(timer.current);
    submit(value);
    // A failed validation leaves the input mounted and editable.
    queueMicrotask(() => {
      submitting.current = false;
    });
  };
  return (
    <div className="flex h-[26px] w-full items-center gap-1 px-2" style={{ paddingLeft: indent(depth) }}>
      <span className="size-3 shrink-0" />
      <FileTypeIcon path={name} directory={entry.kind === 'create-folder'} className="text-muted-foreground size-3 shrink-0" />
      <Input
        surface="plain"
        ref={ref}
        aria-label={label}
        defaultValue={name}
        spellCheck={false}
        readOnly={busy}
        className="text-foreground border-ring min-w-0 flex-1 rounded-sm border bg-transparent px-1 text-xs outline-none"
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
          ended.current = performance.now();
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (
            busy ||
            composing.current ||
            e.nativeEvent.isComposing ||
            e.keyCode === 229 ||
            (e.key === 'Enter' && performance.now() - ended.current < 30)
          )
            return;
          if (e.key === 'Escape') {
            e.preventDefault();
            submitting.current = true;
            window.clearTimeout(timer.current);
            cancel();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            apply(e.currentTarget.value);
          }
        }}
        onFocus={() => window.clearTimeout(timer.current)}
        onBlur={(e) => {
          composing.current = false;
          if (busy || submitting.current) return;
          if (!settled.current) {
            refocus.current = requestAnimationFrame(() => ref.current?.focus());
            return;
          }
          const value = e.currentTarget.value;
          timer.current = window.setTimeout(() => apply(value), 150);
        }}
      />
    </div>
  );
}

type TreeProps = {
  list: RefObject<HTMLDivElement | null>;
  tree: DirectoryTree;
  scope: string;
  root: string;
  current: string;
  focus: string;
  selected: ReadonlySet<string>;
  flashing: string;
  changes: ReadonlyMap<string, string>;
  inline: InlineEdit | null;
  busy: boolean;
  disabled: boolean;
  drag: ReturnType<typeof useExplorerDrag>;
  submit: (name: string) => void;
  cancel: () => void;
  click: (event: MouseEvent, row: ExplorerRow) => void;
  context: (x: number, y: number, row?: ExplorerRow) => void;
  clear: () => void;
  newFile: () => void;
};

export function ExplorerTree({
  list,
  tree,
  scope,
  root,
  current,
  focus,
  selected,
  flashing,
  changes,
  inline,
  busy,
  disabled,
  drag,
  submit,
  cancel,
  click,
  context,
  clear,
  newFile,
}: TreeProps) {
  const { rows, indexes, errors, pending } = tree;
  const [view, setView] = useState(() => ({ top: savedScroll.get(scope) ?? 0, height: 0 }));
  const restore = useRef(savedScroll.get(scope) ?? 0);
  const measure = useCallback(() => {
    const node = list.current;
    if (!node || !node.clientHeight) return;
    const height = node.clientHeight,
      top = node.scrollTop;
    setView((previous) => (previous.top === top && previous.height === height ? previous : { height, top }));
  }, [list]);
  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => {
      observer.disconnect();
      if (!restore.current) savedScroll.set(scope, node.scrollTop);
      if (savedScroll.size > 64) savedScroll.delete(savedScroll.keys().next().value!);
    };
  }, [measure, list, scope]);
  useLayoutEffect(() => {
    const node = list.current;
    if (focus || inline) restore.current = 0;
    if (!node || !restore.current || !tree.ready || !node.clientHeight) return;
    node.scrollTo({ top: restore.current, behavior: 'instant' });
    if (node.scrollTop >= restore.current || tree.visibleLoaded) restore.current = 0;
    measure();
  }, [tree.ready, tree.visibleLoaded, rows, focus, inline, list, measure]);

  const editing = inline?.kind === 'rename';
  const parent = inline?.parent ?? root;
  const parentIndex = parent === root ? -1 : (indexes.get(parent) ?? -1);
  const inputIndex = !inline
    ? -1
    : editing
      ? (indexes.get(inline.row!.path) ?? -1)
      : parent === root
        ? rows.length
        : parentIndex >= 0
          ? parentIndex + 1
          : -1;
  const inserted = inputIndex >= 0 && !editing;
  const total = rows.length + Number(inserted);
  const active = indexes.get(focus) ?? -1;
  const ordered = visibleRowIndexes(
    total,
    explorerHeight,
    view.top,
    Math.max(260, view.height),
    active + Number(inserted && active >= inputIndex),
    8,
  );
  if (inputIndex >= 0 && !ordered.includes(inputIndex)) ordered.push(inputIndex);
  const bg = (e: MouseEvent) =>
    e.target instanceof Element && !e.target.closest('[data-file-explorer-row],input,button,[data-inline-file]');
  const rootError = errors.get(root);
  const empty = !total;
  const loading = empty && ((!tree.ready && rootError === undefined) || pending.has(root));
  return (
    <div
      ref={list}
      data-right-sidebar-panel-card-body=""
      data-explorer-scroll=""
      role="tree"
      aria-label="工作区文件"
      aria-multiselectable
      tabIndex={0}
      aria-activedescendant={active >= 0 && !inline ? `file-tree-${active}` : undefined}
      className={cn(
        'h-full min-h-0 [scrollbar-width:thin] overflow-x-hidden overflow-y-auto py-2 outline-none',
        drag.rootOver && 'bg-border',
      )}
      onScroll={measure}
      onWheel={() => {
        restore.current = 0;
      }}
      onPointerDown={() => {
        restore.current = 0;
      }}
      {...drag.treeHandlers}
      onContextMenu={(e) => {
        if (!bg(e) || inline) return;
        e.preventDefault();
        context(e.clientX, e.clientY);
      }}
      onClick={(e) => {
        if (bg(e) && !inline) {
          list.current?.focus({ preventScroll: true });
          clear();
        }
      }}
      onDoubleClick={(e) => {
        if (bg(e) && !inline && !disabled && e.button === 0) newFile();
      }}
    >
      {rootError !== undefined && !loading ? (
        <div className="text-muted-foreground px-2 py-1 text-xs" role="status">
          {!empty ? <p className="wrap-anywhere">{rootError}</p> : null}
          <Button variant="ghost" size="xs" onClick={() => void tree.read(root)}>
            重试
          </Button>
        </div>
      ) : null}
      {empty ? (
        <div
          className="text-muted-foreground flex h-full items-center justify-center px-4 text-center text-[11px] wrap-anywhere"
          role="status"
        >
          {loading ? (
            <Loader2 className="size-4 animate-spin" />
          ) : rootError !== undefined ? (
            (root ? '无法加载此文件夹：' : '无法加载此工作区的文件：') + rootError
          ) : root ? (
            '此文件夹中没有文件'
          ) : (
            '此工作区中没有文件'
          )}
        </div>
      ) : (
        <div className="relative w-full" style={{ height: total * explorerHeight }}>
          {ordered.map((index) => {
            const style = { height: explorerHeight, transform: `translateY(${index * explorerHeight}px)` };
            if (index === inputIndex && inline) {
              const depth = editing ? (rows[index]?.depth ?? 0) : parentIndex < 0 ? 0 : (rows[parentIndex]?.depth ?? 0) + 1;
              return (
                <div
                  key={`edit:${inline.kind}:${inline.row?.path ?? parent}`}
                  data-inline-file=""
                  data-index={index}
                  style={style}
                  className="absolute inset-x-0 top-0"
                >
                  <FileInput entry={inline} depth={depth} busy={busy} submit={submit} cancel={cancel} />
                </div>
              );
            }
            const rowIndex = index - Number(inserted && index > inputIndex);
            const row = rows[rowIndex];
            if (!row) return null;
            const compact = !!row.segments;
            return (
              <div
                key={row.segments?.[0]?.path ?? row.path}
                className={cn('absolute inset-x-0 top-0', compact && 'flex items-center overflow-hidden pr-2')}
                data-index={index}
                style={{ ...style, paddingLeft: compact ? indent(row.depth) : undefined }}
              >
                {(row.segments ?? [row]).map((part, i) => {
                  const tail = part.path === row.path;
                  const chosen = selected.has(part.path) || current === part.path;
                  const status = changes.get(part.path) ?? changes.get(part.path.normalize('NFC'));
                  const ignored = !status && part.ignored;
                  const color = status
                    ? `var(--git-decoration-${status === 'conflict' ? 'deleted' : status})`
                    : ignored
                      ? 'var(--git-decoration-ignored)'
                      : undefined;
                  const target = part.directory ? part.path : part.parent;
                  const drop = drag.highlight === target;
                  const error = part.open && !pending.has(part.path) ? errors.get(part.path) : undefined;
                  const startDrag = (e: DragEvent<HTMLButtonElement>) => drag.start(e, part);
                  return (
                    <Button
                      variant="plain"
                      type="button"
                      role="treeitem"
                      key={part.path}
                      tabIndex={-1}
                      id={focus === part.path ? `file-tree-${rowIndex}` : undefined}
                      aria-selected={chosen}
                      aria-level={part.depth + 1}
                      aria-expanded={part.directory ? part.open : undefined}
                      title={error === undefined && part.path !== part.label ? part.path : undefined}
                      data-file-explorer-row=""
                      data-file-explorer-drop-dir={target}
                      data-row-path={part.path}
                      data-tree-dir={part.directory ? part.path : undefined}
                      data-tree-file={!part.directory ? part.path : undefined}
                      data-compact-path={compact ? part.path : undefined}
                      data-compact-tail={(compact && tail) || undefined}
                      data-selected={chosen || undefined}
                      data-active={current === part.path}
                      data-drop-target={drop || undefined}
                      data-flashing={flashing === part.path || undefined}
                      data-linked={part.linked || part.symlink || undefined}
                      className={cn(
                        'relative isolate flex h-[26px] cursor-default items-center gap-1 rounded-sm py-1 text-left text-[13px] transition-colors outline-none select-none before:pointer-events-none before:absolute before:inset-y-0 before:-z-10 before:rounded-sm before:transition-colors before:content-[""]',
                        compact ? 'min-w-0 before:inset-x-0 hover:underline' : 'w-full px-2 pr-3 before:inset-x-1',
                        compact && i > 0 && 'gap-0.5 pl-0.5',
                        compact && tail && 'grow',
                        !chosen && 'hover:text-foreground hover:before:bg-(--work-hover)',
                        chosen && 'text-accent-foreground',
                        drop && part.directory && 'before:outline-ring before:outline-1 before:-outline-offset-1',
                      )}
                      style={{ paddingLeft: compact ? undefined : indent(part.depth) }}
                      draggable={!inline && !part.linked && !part.symlink}
                      onDragStart={startDrag}
                      onDragEnd={drag.end}
                      onClick={(e) => {
                        const toggle = compact && e.target instanceof Element && e.target.closest('[data-folder-toggle]');
                        click(e, toggle ? row : part);
                      }}
                      onContextMenu={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        if (!inline) context(e.clientX, e.clientY, part);
                      }}
                    >
                      {compact && i > 0 ? (
                        <span className="text-muted-foreground" aria-hidden>
                          /
                        </span>
                      ) : part.directory ? (
                        <span data-folder-toggle="" className="flex shrink-0 items-center gap-1">
                          <ChevronRight
                            className={cn('text-muted-foreground size-3 shrink-0 transition-transform', row.open && 'rotate-90')}
                          />
                          {pending.has(row.path) ? (
                            <Loader2 className="text-muted-foreground size-3 shrink-0 animate-spin" />
                          ) : error !== undefined ? (
                            <CircleAlert className="text-destructive size-3 shrink-0" />
                          ) : (
                            <FileTypeIcon path={part.path} directory open={row.open} className="text-muted-foreground size-3.5 shrink-0" />
                          )}
                        </span>
                      ) : (
                        <>
                          <span className="size-3 shrink-0" />
                          {part.symlink ? <Link className="text-muted-foreground size-3 shrink-0" /> : <FileTypeIcon path={part.path} className="text-muted-foreground size-3.5 shrink-0" />}
                        </>
                      )}
                      <span
                        className={cn('truncate', ignored && 'pr-0.5 italic')}
                        ref={titleOnOverflow(part.path === part.label ? part.label : undefined)}
                        style={{ color }}
                      >
                        {part.label}
                      </span>
                      {error !== undefined ? (
                        <span className="text-destructive w-0 flex-1 truncate" ref={titleOnOverflow(error)}>
                          {error}
                        </span>
                      ) : null}
                      {!tail ? null : status ? (
                        <span className="ml-auto shrink-0 text-[10px] font-semibold tracking-wide" style={{ color }}>
                          {statusLabels[status]}
                        </span>
                      ) : ignored ? (
                        <CircleSlash aria-label="被 .gitignore 忽略" className="ml-auto size-3 shrink-0" style={{ color }} />
                      ) : null}
                    </Button>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
