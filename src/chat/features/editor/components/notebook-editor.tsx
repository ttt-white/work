import { Textarea } from '@/chat/ui/textarea';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { trackNotebookEdit } from '@/chat/features/editor/lib/notebook-sessions';
import { ArrowDown, ArrowUp, Ellipsis, Plus, Save, Trash2 } from 'lucide-react';
import { Button } from '@/chat/ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/chat/ui/dropdown-menu';
import {
  changeNotebook,
  parseNotebook,
  clearNotebookResults,
  type CellKind,
  type NotebookEdit,
} from '@/chat/features/editor/lib/notebook-document';
import { useNotebookKernel } from './notebook-kernel';
import { useShellActions, type FileTabState } from '@/chat/store';
import { FileMarkdown } from '../../markdown/components/markdown';
import { cn } from '@/lib/class-names';

const kinds: CellKind[] = ['code', 'markdown', 'raw'];
const labels = { code: '代码', markdown: 'Markdown', raw: '原始文本' };
const noBlocks = () => () => {};
const positions = new WeakMap<FileTabState, number>();

export default function NotebookEditor({ tab, content, readOnly }: { tab: FileTabState; content: string; readOnly: boolean }) {
  const actions = useShellActions();
  const result = useMemo(() => {
    try {
      return { book: parseNotebook(content) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : '无效的笔记本' };
    }
  }, [content]);
  const [editing, setEditing] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [undo, setUndo] = useState<{ before: string; after: string }>();
  const root = useRef<HTMLDivElement>(null);
  const book = result.book;
  const ready = !!book;
  useLayoutEffect(() => {
    const surface = root.current;
    if (!surface || !ready) return;
    surface.scrollTop = positions.get(tab) ?? 0;
    return () => {
      if (surface.scrollTop || surface.scrollHeight > surface.clientHeight) positions.set(tab, surface.scrollTop);
    };
  }, [tab, ready]);
  const applyEdit = (after: string) => {
    if (after === content || !actions.editDocument(tab.id, content, after)) return false;
    trackNotebookEdit(tab, content, after);
    return true;
  };
  const kernel = useNotebookKernel(tab, book, readOnly, () => {
    if (!book) return;
    const after = clearNotebookResults(book);
    if (applyEdit(after)) setUndo({ before: content, after });
  });
  const disabled = readOnly || kernel.busy;
  if (!book)
    return (
      <div className="file-pane-status" role="alert">
        {result.error}
        <Button size="xs" variant="outline" onClick={() => actions.setEditorMode(tab.id, 'source')}>
          查看源码
        </Button>
      </div>
    );
  const change = (index: number, edit: NotebookEdit) => {
    if (disabled) return;
    try {
      const after = changeNotebook(book, index, edit);
      if (!applyEdit(after)) return;
      setError('');
      if (edit.action === 'source') return;
      setUndo({ before: content, after });
      setEditing(null);
      const next = index + (edit.action === 'insert' ? Number(edit.after) : edit.action === 'move' ? edit.by : 0);
      requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[data-cell-index="' + next + '"]')?.focus());
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法修改笔记本');
    }
  };
  const markdown = (value: string) => (
    <FileMarkdown content={value} path={tab.path} workspacePath={tab.projectPath} blocks={noBlocks} />
  );
  return (
    <div ref={root} data-notebook-editor="" className="min-h-0 flex-1 overflow-auto text-xs">
      {kernel.dialog}
      <div className="work-pane-tools bg-background sticky top-0 z-20 flex-wrap border-b border-(--work-divider) py-1">
        <span className="min-w-0 flex-1 truncate">
          {book.language || '笔记本'} · {book.cells.length} 个单元格
        </span>
        {kernel.toolbar}
        {undo?.after === content && (
          <Button
            variant="ghost"
            size="xs"
            disabled={disabled}
            onClick={() => {
              if (applyEdit(undo.before)) setUndo(undefined);
            }}
          >
            撤销操作
          </Button>
        )}
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={disabled}
          onClick={() => change(book.cells.length, { action: 'insert', after: false, kind: 'code' })}
        >
          <Plus />
          添加单元格
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          disabled={disabled || tab.draft === undefined}
          aria-label="保存笔记本"
          shortcut="save"
          onClick={() => void actions.saveFile(tab.id)}
        >
          <Save />
        </Button>
      </div>
      {(error || kernel.error) && (
        <p role="alert" className="text-destructive p-3">
          {error || kernel.error}
        </p>
      )}
      <div className="flex flex-col gap-5 p-4 pt-6">
        {book.cells.map((cell, i) => {
          const locked = disabled || !cell.editable;
          const insert = (kind: CellKind, after: boolean) => change(i, { action: 'insert', kind, after });
          return (
            <section
              key={i}
              data-cell-index={i}
              tabIndex={0}
              className="group focus-within:border-primary/50 focus-visible:border-primary relative rounded-md border outline-none"
              aria-label={'第 ' + (i + 1) + ' 个单元格'}
              onKeyDown={(e) => {
                if (
                  cell.kind === 'code' &&
                  e.key === 'Enter' &&
                  (e.shiftKey || e.ctrlKey || e.metaKey) &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  e.stopPropagation();
                  kernel.run(i);
                  return;
                }
                if (!locked && e.target === e.currentTarget && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  setEditing(i);
                }
              }}
            >
              <div className="can-hover:opacity-0 bg-background absolute -top-3 right-1 z-10 flex items-center gap-0.5 rounded-lg border group-focus-within:opacity-100 group-hover:opacity-100 has-[[data-state=open]]:opacity-100">
                {cell.kind === 'code' && kernel.runButton(i)}
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="上移单元格"
                  disabled={disabled || i === 0}
                  onClick={() => change(i, { action: 'move', by: -1 })}
                >
                  <ArrowUp />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="下移单元格"
                  disabled={disabled || i === book.cells.length - 1}
                  onClick={() => change(i, { action: 'move', by: 1 })}
                >
                  <ArrowDown />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  tooltip
                  aria-label="删除单元格"
                  disabled={disabled || !cell.deletable}
                  onClick={() => change(i, { action: 'delete' })}
                >
                  <Trash2 />
                </Button>
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-xs" aria-label="更多单元格操作">
                      <Ellipsis />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {kinds.map((kind) => (
                      <DropdownMenuItem
                        key={kind}
                        onSelect={() => change(i, { action: 'kind', kind })}
                        disabled={locked || cell.kind === kind}
                      >
                        转换为{labels[kind]}
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                    {[false, true].flatMap((after) =>
                      kinds.map((kind) => (
                        <DropdownMenuItem key={kind + after} disabled={disabled} onSelect={() => insert(kind, after)}>
                          在{after ? '下' : '上'}方插入{labels[kind]}
                        </DropdownMenuItem>
                      )),
                    )}
                    {cell.kind === 'code' && (
                      <DropdownMenuItem disabled={locked || !cell.outputs.length} onSelect={() => change(i, { action: 'clear' })}>
                        清空输出
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              <div className="text-muted-foreground flex items-center gap-1 px-3 pt-2 font-mono text-[11px]">
                {cell.kind === 'code' ? '[' + (cell.count ?? ' ') + '] ' : null}
                {labels[cell.kind]}
                {!cell.editable ? ' · 只读' : ''}
              </div>
              {editing === i && cell.editable ? (
                <Textarea
                  variant="plain"
                  aria-label="编辑单元格源码"
                  autoFocus
                  value={cell.source}
                  readOnly={locked}
                  className="bg-muted/30 mt-1 block min-h-14 w-full resize-y rounded p-3 font-mono text-[13px] leading-5 outline-none"
                  spellCheck={false}
                  rows={Math.min(24, cell.source.split('\n').length + 1)}
                  onChange={(e) => change(i, { action: 'source', text: e.target.value })}
                  onBlur={() => setEditing(null)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      e.stopPropagation();
                      setEditing(null);
                      e.currentTarget.closest('section')?.focus();
                    }
                  }}
                />
              ) : (
                <div
                  className="min-h-10 cursor-text overflow-auto p-3"
                  onDoubleClick={() => {
                    if (!locked) setEditing(i);
                  }}
                >
                  {cell.source ? (
                    cell.kind === 'markdown' ? (
                      markdown(cell.source)
                    ) : (
                      <pre className="font-mono text-[13px] leading-5">{cell.source}</pre>
                    )
                  ) : (
                    <span className="text-muted-foreground">{locked ? '空单元格' : '双击编辑'}</span>
                  )}
                </div>
              )}
              {cell.outputs.map((item, n) => (
                <div className="max-h-96 overflow-auto border-t px-3 py-2" key={n} data-cell-output={item.kind}>
                  {item.kind === 'image' ? (
                    <img src={item.value} loading="lazy" alt="单元格输出" className="h-auto max-w-full" />
                  ) : item.kind === 'markdown' ? (
                    markdown(item.value)
                  ) : (
                    <pre className={cn('font-mono break-words whitespace-pre-wrap', item.kind === 'error' && 'text-destructive')}>
                      {item.value}
                    </pre>
                  )}
                </div>
              ))}
            </section>
          );
        })}
        {!book.cells.length && <div className="text-muted-foreground text-center">空笔记本</div>}
      </div>
    </div>
  );
}
