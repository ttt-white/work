import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { IS_MAC } from '@/chat/shared/lib/workbench-shortcuts';
import { Input } from '@/chat/ui/input';
import { Textarea } from '@/chat/ui/textarea';
import {SelectField} from '@/chat/ui/select';
import { useMemo, useRef, useState, useLayoutEffect, type KeyboardEvent } from 'react';
import { ChevronDown, Copy, ClipboardPaste, Pencil } from 'lucide-react';
import { Button } from '@/chat/ui/button';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/chat/ui/dropdown-menu';
import { type FileTabState, useShellActions } from '@/chat/store';
import {
  checkTableRange,
  detectDelimiter,
  encodeCell,
  inspectTable,
  parseTable,
  updateTable,
  visibleTableColumns,
  writeCell,
  type Delimiter,
  type TableDocument,
  type TableSort,
} from '@/chat/features/editor/lib/table-document';
import { visibleRowIndexes } from '@/chat/shared/lib/visible-rows';
import { cn } from '@/lib/class-names';

type Position = { row: number; col: number };
type Preferences = { filter: string; sort: TableSort | null; delimiter: Delimiter | 'auto'; widths: number[] };
const views = new WeakMap<FileTabState, Preferences>();
const zero = { row: 0, col: 0 };
const height = 28;
function Menu({ name, items }: { name: string; items: [string, () => void, boolean?][] }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost-muted" size="xs">
          {name}
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {items.map(([label, onSelect, disabled]) => (
          <DropdownMenuItem key={label} onSelect={onSelect} disabled={!!disabled}>
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
export default function TableEditor({ tab, content, readOnly }: { tab: FileTabState; content: string; readOnly: boolean }) {
  const actions = useShellActions();
  const [prefs, setPrefs] = useState<Preferences>(
    () => views.get(tab) ?? { filter: '', sort: null, delimiter: 'auto', widths: [] },
  );
  function change(patch: Partial<Preferences>) {
    const next = { ...prefs, ...patch };
    views.set(tab, next);
    setPrefs(next);
  }
  const { filter, sort, widths } = prefs;
  const delimiter = prefs.delimiter === 'auto' ? detectDelimiter(content, tab.path) : prefs.delimiter;
  const parsed = useMemo(() => {
    try {
      return { doc: parseTable(content, delimiter), size: new TextEncoder().encode(content).length };
    } catch (error) {
      return { error: error instanceof Error ? error.message : '表格解析失败' };
    }
  }, [content, delimiter]);
  const [cursor, setCursor] = useState(zero),
    [anchor, setAnchor] = useState(zero);
  const [edit, setEditing] = useState<{ original: string; expected: string; indexes: number[]; row: number; col: number } | null>(
    null,
  );
  // Never restore stale bytes with Escape after a disk reload or a change
  // made by another view of this document.
  const editing = edit?.expected === content ? edit : null;
  if (edit && !editing) setEditing(null);
  const grid = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ top: 0, height: 400, left: 0, width: 800 });
  const rows = useMemo(
    () => editing?.indexes ?? (parsed.doc ? inspectTable(parsed.doc, filter, sort) : []),
    [parsed, filter, sort, editing],
  );
  const [error, setError] = useState('');
  const drag = useRef<{ column: number; width: number; x: number } | null>(null);
  useLayoutEffect(() => {
    const root = grid.current;
    if (!root) return;
    const refresh = () =>
      setViewport({ top: root.scrollTop, height: root.clientHeight, left: root.scrollLeft, width: root.clientWidth });
    refresh();
    const observer = new ResizeObserver(refresh);
    observer.observe(root);
    return () => observer.disconnect();
  }, [parsed.error]);
  if (!parsed.doc)
    return (
      <div className="file-pane-status" role="alert">
        {parsed.error}
        <Button variant="outline" size="xs" onClick={() => actions.setEditorMode(tab.id, 'source')}>
          查看源码
        </Button>
      </div>
    );
  const doc = parsed.doc;
  const locked = readOnly || parsed.size >= 1048576;
  const maxRow = Math.max(rows.length - 1, 0);
  const safe = (p: Position) => ({
    row: Math.max(0, Math.min(p.row, maxRow)),
    col: Math.max(0, Math.min(p.col, doc.columns - 1)),
  });
  const at = safe(cursor),
    from = safe(anchor);
  const first = Math.min(at.row, from.row),
    last = Math.max(at.row, from.row);
  const left = Math.min(at.col, from.col),
    right = Math.max(at.col, from.col);
  const source = rows[at.row] ?? 0;
  const selectedRows = () => rows.slice(first, last + 1);
  const empty = !doc.rows.length;
  const columns = Array.from({ length: doc.columns }, (_, col) => widths[col] ?? 160);
  const { cells, total } = visibleTableColumns(columns, viewport.left, viewport.width, at.col);
  const select = (row: number, col: number, extend = false) => {
    const pos = safe({ row, col });
    setCursor(pos);
    if (!extend) setAnchor(pos);
    const el = grid.current;
    if (el) {
      el.focus({ preventScroll: true });
      const x = columns.slice(0, pos.col).reduce((a, b) => a + b, 0);
      if (pos.row && pos.row * height < el.scrollTop + height) el.scrollTop = (pos.row - 1) * height;
      if ((pos.row + 1) * height > el.scrollTop + el.clientHeight) el.scrollTop = (pos.row + 1) * height - el.clientHeight;
      const right = x + 44 + columns[pos.col]!;
      if (x < el.scrollLeft) el.scrollLeft = x;
      else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth;
    }
  };
  const warn = (err: unknown) => setError(err instanceof Error ? err.message : '无法修改表格');
  const apply = (mutation: (next: TableDocument) => void, editingCell = false) => {
    if (locked) return;
    try {
      const next = updateTable(doc, mutation);
      if (actions.editDocument(tab.id, content, next)) {
        if (editingCell && editing) setEditing({ ...editing, expected: next });
        if (prefs.delimiter === 'auto') change({ delimiter });
        setError('');
      }
    } catch (err) {
      warn(err);
    }
  };
  const startEdit = (row = at.row, col = at.col) => {
    if (locked || empty) return;
    setCursor({ row, col });
    setAnchor({ row, col });
    setEditing({ original: content, expected: content, indexes: rows, row, col });
  };
  const clear = () =>
    apply((next) => {
      for (const index of selectedRows()) {
        const end = Math.min(right + 1, next.rows[index]?.fields.length ?? 0);
        for (let col = left; col < end; col++) writeCell(next, index, col, '');
      }
    });
  const copy = () => {
    try {
      checkTableRange(last - first + 1, right - left + 1);
      const text = selectedRows()
        .map((i) =>
          Array.from(
            { length: right - left + 1 },
            (_, c) => encodeCell(doc.rows[i]?.fields[left + c]?.value ?? '', '\t').raw,
          ).join('\t'),
        )
        .join('\n');
      setError('');
      void navigator.clipboard.writeText(text).catch(() => setError('无法写入剪贴板'));
    } catch (err) {
      warn(err);
    }
  };
  const paste = (text: string) => {
    if (!text || locked) return;
    apply((next) => {
      if (text.length >= 1048576) throw new Error('粘贴内容需小于 1 MB');
      const block = parseTable(text, '\t');
      if (block.columns + at.col > doc.columns || block.rows.length + at.row > rows.length)
        throw new Error('粘贴范围超出表格，请先增加行或列');
      checkTableRange(block.rows.length, at.col + block.columns);
      block.rows.forEach((row, r) => row.fields.forEach((cell, c) => writeCell(next, rows[r + at.row]!, at.col + c, cell.value)));
    });
  };
  const insertRow = (after: boolean) =>
    apply((next) =>
      next.rows.splice(source + Number(after), 0, {
        ending: doc.newline,
        fields: columns.map((_, c) => encodeCell(empty ? '列 ' + (c + 1) : '', delimiter)),
      }),
    );
  const insertColumn = (index: number) =>
    apply((next) => {
      for (const [row, r] of next.rows.entries()) {
        if (r.fields.length < index) continue;
        r.fields.splice(index, 0, encodeCell(row ? '' : '列 ' + (doc.columns + 1), delimiter));
      }
    });
  const moveColumn = (delta: number) =>
    apply((next) => {
      for (const r of next.rows) {
        const target = at.col + delta;
        if (Math.min(target, at.col) >= r.fields.length) continue;
        while (r.fields.length <= Math.max(target, at.col)) r.fields.push(encodeCell('', delimiter));
        [r.fields[target], r.fields[at.col]] = [r.fields[at.col]!, r.fields[target]!];
      }
    });
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || e.nativeEvent.isComposing || e.defaultPrevented) return;
    if (e.metaKey || e.ctrlKey) {
      if (e.key.toLowerCase() === 'a') {
        setAnchor(zero);
        setCursor({ row: maxRow, col: doc.columns - 1 });
      } else if (e.key.toLowerCase() === 'c') copy();
      else return;
    } else if (e.key === 'Enter' || e.key === 'F2') startEdit();
    else if (e.key === 'Delete' || e.key === 'Backspace') clear();
    else if (e.key === 'Escape') setAnchor(at);
    else if (e.key === 'ArrowUp') select(at.row - 1, at.col, e.shiftKey);
    else if (e.key === 'ArrowDown') select(at.row + 1, at.col, e.shiftKey);
    else if (e.key === 'ArrowLeft') select(at.row, at.col - 1, e.shiftKey);
    else if (e.key === 'ArrowRight') select(at.row, at.col + 1, e.shiftKey);
    else if (e.key === 'Home') select(at.row, 0, e.shiftKey);
    else if (e.key === 'End') select(at.row, doc.columns - 1, e.shiftKey);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const draw = (row: number) => {
    const index = rows[row]!;
    const header = row === 0;
    return (
      <div
        key={index}
        role="row"
        aria-rowindex={row + 1}
        className={cn('bg-background flex h-7 border-b', header ? 'bg-muted sticky top-0 z-20 font-medium' : 'absolute left-0')}
        style={{ top: row * height, width: total }}
      >
        <div
          role="rowheader"
          className="bg-muted text-muted-foreground sticky left-0 z-10 w-11 shrink-0 border-r px-1 text-right text-[11px] leading-7 tabular-nums"
        >
          {index + 1}
        </div>
        {cells.map(({ width, col, x }) => {
          const cell = doc.rows[index]?.fields[col]?.value ?? '';
          const selected = row >= first && row <= last && col >= left && col <= right;
          const active = row === at.row && col === at.col;
          return (
            <div
              key={col}
              role={header ? 'columnheader' : 'gridcell'}
              id={tab.id + '-cell-' + row + '-' + col}
              aria-colindex={col + 1}
              aria-selected={selected}
              className={cn(
                'absolute inset-y-0 shrink-0 border-r px-2 leading-7',
                selected && 'bg-primary/10',
                active && 'ring-primary ring-1 ring-inset',
              )}
              style={{ width, left: x }}
              onMouseDown={(e) => {
                if (e.button === 0 && (e.target === e.currentTarget || e.target instanceof HTMLSpanElement)) {
                  e.preventDefault();
                  select(row, col, e.shiftKey);
                }
              }}
              onDoubleClick={() => startEdit(row, col)}
            >
              {editing?.row === row && editing.col === col ? (
                <Textarea variant="plain"
                  ref={(el) => {
                    if (el && el !== document.activeElement) {
                      el.focus({ preventScroll: true });
                      el.select();
                    }
                  }}
                  aria-label="编辑单元格"
                  value={cell}
                  readOnly={locked}
                  className="bg-popover border-primary absolute inset-x-0 top-0 z-30 min-h-7 w-full resize-none rounded-sm border px-1 py-1 leading-5 outline-none"
                  rows={Math.min(4, cell.split('\n').length)}
                  onBlur={() => setEditing(null)}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onChange={(e) => apply((next) => writeCell(next, index, col, e.target.value), true)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === 'Escape') actions.editDocument(tab.id, content, editing.original);
                    else if ((e.key !== 'Enter' || e.shiftKey) && e.key !== 'Tab') return;
                    e.preventDefault();
                    e.stopPropagation();
                    setEditing(null);
                    select(e.key === 'Enter' ? row + 1 : row, e.key === 'Tab' ? col + (e.shiftKey ? -1 : 1) : col);
                  }}
                />
              ) : (
                <span className="block truncate" ref={titleOnOverflow(cell)}>
                  {cell}
                </span>
              )}
              {header && (
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={'调整第 ' + (col + 1) + ' 列宽度'}
                  className="hover:bg-primary/40 absolute inset-y-0 right-0 w-1 cursor-col-resize touch-none"
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.preventDefault();
                    drag.current = { x: e.clientX, column: col, width };
                    e.currentTarget.setPointerCapture(e.pointerId);
                  }}
                  onPointerMove={(e) => {
                    const d = drag.current;
                    if (!d || d.column !== col || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
                    const list = [...widths];
                    list[col] = Math.min(1200, Math.max(48, d.width + e.clientX - d.x));
                    change({ widths: list });
                  }}
                  onLostPointerCapture={() => {
                    drag.current = null;
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
    );
  };
  return (
    <div data-table-editor="" className="flex min-h-0 flex-1 flex-col text-xs">
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b px-2 py-1">
        <Input surface="plain"
          className="bg-background min-w-24 flex-1 rounded-md border px-2 py-1 outline-none focus:ring-1"
          aria-label="筛选行"
          placeholder="筛选行"
          value={filter}
          onChange={(e) => {
            change({ filter: e.target.value });
            setCursor(zero);
            setAnchor(zero);
            if (grid.current) grid.current.scrollTop = 0;
          }}
        />
        <Button
          aria-label="编辑单元格"
          tooltip="编辑单元格 (Enter / F2)"
          variant="ghost-muted"
          size="icon-xs"
          disabled={locked || empty}
          onClick={() => startEdit()}
        >
          <Pencil />
        </Button>
        <Button
          aria-label="复制"
          tooltip={IS_MAC ? '复制 (⌘C)' : '复制 (Ctrl+C)'}
          variant="ghost-muted"
          size="icon-xs"
          disabled={empty}
          onClick={copy}
        >
          <Copy />
        </Button>
        <Button
          aria-label="粘贴"
          tooltip={IS_MAC ? '粘贴 (⌘V)' : '粘贴 (Ctrl+V)'}
          variant="ghost-muted"
          size="icon-xs"
          disabled={locked || empty}
          onClick={() =>
            void navigator.clipboard.readText().then(paste, () => setError('无法读取剪贴板，请在表格中使用粘贴快捷键'))
          }
        >
          <ClipboardPaste />
        </Button>
        <Menu
          name="行"
          items={[
            ['在上方插入行', () => insertRow(false), locked],
            ['在下方插入行', () => insertRow(true), locked],
            [
              '删除所选行',
              () =>
                apply((next) => {
                  const drop = new Set(selectedRows());
                  next.rows = next.rows.filter((_, i) => !i || !drop.has(i));
                }),
              locked || last === 0,
            ],
          ]}
        />
        <Menu
          name="列"
          items={[
            ['在前面插入列', () => insertColumn(left), locked || empty],
            ['在后面插入列', () => insertColumn(right + 1), locked || empty],
            ['向左移动列', () => moveColumn(-1), locked || !at.col],
            ['向右移动列', () => moveColumn(1), locked || at.col >= doc.columns - 1],
            [
              '删除所选列',
              () =>
                apply((next) => {
                  for (const row of next.rows) row.fields.splice(left, right - left + 1);
                }),
              locked || right - left + 1 >= doc.columns,
            ],
          ]}
        />
        <Menu
          name="排序"
          items={[
            ['按所选列升序', () => change({ sort: { column: at.col, direction: 1 } })],
            ['按所选列降序', () => change({ sort: { column: at.col, direction: -1 } })],
            ['原始行顺序', () => change({ sort: null }), !sort],
          ]}
        />
      </div>
      {error && (
        <div role="alert" className="text-destructive border-b p-2">
          {error}
        </div>
      )}
      <div
        ref={grid}
        role="grid"
        aria-label="数据表格"
        tabIndex={0}
        aria-colcount={doc.columns}
        aria-rowcount={rows.length}
        aria-readonly={locked}
        aria-activedescendant={empty ? undefined : tab.id + '-cell-' + at.row + '-' + at.col}
        className="min-h-0 flex-1 overflow-auto outline-none select-none"
        onKeyDown={key}
        onPaste={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault();
            paste(e.clipboardData.getData('text/plain'));
          }
        }}
        onScroll={(e) =>
          setViewport({
            top: e.currentTarget.scrollTop,
            height: e.currentTarget.clientHeight,
            left: e.currentTarget.scrollLeft,
            width: e.currentTarget.clientWidth,
          })
        }
      >
        {empty ? (
          <div className="text-muted-foreground p-3">空文件</div>
        ) : (
          <div className="relative" style={{ height: height * rows.length, width: total }}>
            {draw(0)}
            {visibleRowIndexes(rows.length, height, viewport.top, viewport.height, at.row, 5)
              .filter((i) => i !== 0)
              .map(draw)}
          </div>
        )}
      </div>
      <div className="text-muted-foreground flex shrink-0 flex-wrap items-center gap-2 border-t px-3 py-1.5">
        <span>
          {maxRow} 行 · {doc.columns} 列
        </span>
        {sort && (
          <span>
            第 {sort.column + 1} 列{sort.direction === 1 ? '升序' : '降序'} · 文件中的行序不变
          </span>
        )}
        {parsed.size >= 1048576 && <span>表格超过 1 MB，请切换至源码编辑</span>}
        <SelectField label="分隔符" size="xs" className="ml-auto w-auto" value={prefs.delimiter} change={value=>{change({delimiter:value as Preferences['delimiter'],sort:null});setAnchor(zero);setCursor(zero)}} options={{auto:'自动检测',',':'逗号',';':'分号','\t':'制表符'}}/>
      </div>
    </div>
  );
}
