import { diffLines } from 'diff';
import { RefreshCw } from 'lucide-react';
import * as Dialog from '@/chat/ui/dialog-base';
import { useEffect, useMemo, useState, type RefObject } from 'react';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';
import { AppService } from '@/mygo';

type DiskRead = { kind: 'loading' } | { kind: 'ready'; text: string } | { kind: 'error'; message: string };
type DiffLine = { number: number; text: string; changed: boolean };
type DiffRow = { disk?: DiffLine; draft?: DiffLine };

function alignLines(disk: string, draft: string): DiffRow[] | undefined {
  // Bound both the diff computation and the number of rendered rows.
  if (disk.length + draft.length > 750_000) return;
  if (disk.split('\n').length + draft.split('\n').length > 4000) return;
  const changes = diffLines(disk, draft, { maxEditLength: 800, timeout: 40 });
  if (!changes) return;

  const rows: DiffRow[] = [];
  const removed: DiffLine[] = [];
  const added: DiffLine[] = [];
  let diskLine = 0;
  let draftLine = 0;
  const flush = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      const row: DiffRow = {};
      const left = removed[i];
      const right = added[i];
      if (left) row.disk = left;
      if (right) row.draft = right;
      rows.push(row);
    }
    removed.length = 0;
    added.length = 0;
  };
  for (const change of changes) {
    // Preserve the terminator long enough for diffLines to detect a missing final newline.
    const lines = change.value.replace(/\n$/, '').split('\n');
    if (change.removed) {
      for (const text of lines) removed.push({ number: ++diskLine, text, changed: true });
    } else if (change.added) {
      for (const text of lines) added.push({ number: ++draftLine, text, changed: true });
    } else {
      flush();
      for (const text of lines) {
        rows.push({ disk: { number: ++diskLine, text, changed: false }, draft: { number: ++draftLine, text, changed: false } });
      }
    }
  }
  flush();
  return rows;
}

function DiffCell({ line, side }: { line: DiffLine | undefined; side: 'disk' | 'draft' }) {
  return (
    <div
      role="cell"
      className={cn(
        'flex min-w-0 gap-3 px-3',
        side === 'disk' && 'border-border border-r',
        line?.changed && (side === 'disk' ? 'bg-chat-diff-removed/15' : 'bg-chat-diff-added/15'),
      )}
    >
      <span aria-hidden="true" className="text-muted-foreground w-10 shrink-0 text-right">
        {line ? `${line.changed ? (side === 'disk' ? '−' : '+') : ' '} ${line.number}` : ''}
      </span>
      <span className="min-w-0 wrap-anywhere whitespace-pre-wrap">{line?.text.replace(/\r$/, '') || '\u00a0'}</span>
    </div>
  );
}

function FileTextComparison({ disk, draft }: { disk: string; draft: string }) {
  const rows = useMemo(() => alignLines(disk, draft), [disk, draft]);
  return (
    <>
      <div aria-hidden="true" className="border-border bg-muted grid grid-cols-2 border-b text-xs font-medium">
        <div className="border-border border-r px-4 py-2">磁盘版本</div>
        <div className="px-4 py-2">未保存的编辑</div>
      </div>
      {rows ? (
        <div
          tabIndex={0}
          className="min-h-0 flex-1 overflow-auto font-mono text-xs leading-6"
          role="table"
          aria-label="左列磁盘版本，右列未保存的编辑"
        >
          {rows.map((row) => (
            <div key={`${row.disk?.number ?? ''}:${row.draft?.number ?? ''}`} role="row" className="grid grid-cols-2">
              <DiffCell line={row.disk} side="disk" />
              <DiffCell line={row.draft} side="draft" />
            </div>
          ))}
          {disk === draft ? (
            <p role="status" className="text-muted-foreground px-4 py-2">
              两侧内容相同。
            </p>
          ) : null}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <p role="status" className="border-border text-muted-foreground border-b px-4 py-2 text-xs">
            内容较大，仅并排显示原文，不标记逐行差异。
          </p>
          <div className="grid min-h-0 flex-1 grid-cols-2 font-mono text-xs leading-6">
            <pre tabIndex={0} aria-label="磁盘版本" className="border-border min-w-0 overflow-auto border-r p-4">
              {disk}
            </pre>
            <pre tabIndex={0} aria-label="未保存的编辑" className="min-w-0 overflow-auto p-4">
              {draft}
            </pre>
          </div>
        </div>
      )}
    </>
  );
}

export function ExternalFileCompareDialog({
  projectPath,
  path,
  draft,
  editorRef,
  reloadDisabled,
  reloadError,
  keepDisabled,
  keepError,
  onReload,
  onKeep,
}: {
  projectPath: string;
  path: string;
  draft: string;
  editorRef: RefObject<HTMLElement | null>;
  reloadDisabled: boolean;
  reloadError: string | null;
  keepDisabled: boolean;
  keepError: string | null;
  onReload: () => void;
  onKeep: (disk: string) => void;
}) {
  const [disk, setDisk] = useState<DiskRead>({ kind: 'loading' });
  useEffect(() => {
    let cancelled = false;
    // Fetch at dialog open, not when the banner first detects a change.
    void AppService.readFile(projectPath, path).then(
      (text) => {
        if (!cancelled) setDisk({ kind: 'ready', text });
      },
      (error: unknown) => {
        if (!cancelled) setDisk({ kind: 'error', message: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [projectPath, path]);

  return (
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/35" />
      <Dialog.Content
        className="work-dialog fixed top-1/2 left-1/2 z-[101] flex h-[80vh] w-[90vw] max-w-5xl -translate-1/2 flex-col overflow-hidden"
        onCloseAutoFocus={(event) => {
          // The polling check may remove the original trigger (for example if the file disappeared).
          const editor = editorRef.current;
          if (editor && !editor.closest('[data-file-pane]')?.querySelector('[data-file-disk-compare]')) {
            event.preventDefault();
            editor.focus();
          }
        }}
      >
        <header className="border-border border-b p-4">
          <Dialog.Title className="text-sm font-semibold">文件已在磁盘上更改</Dialog.Title>
          <Dialog.Description className="text-muted-foreground mt-1 text-xs break-all">
            {path} · 左侧为磁盘版本，右侧为未保存的编辑。
          </Dialog.Description>
        </header>
        {disk.kind === 'ready' ? (
          <FileTextComparison disk={disk.text} draft={draft} />
        ) : (
          <div
            role={disk.kind === 'error' ? 'alert' : 'status'}
            className="text-muted-foreground flex min-h-0 flex-1 items-center justify-center gap-2 px-6 text-center text-sm"
          >
            {disk.kind === 'loading' ? (
              <>
                <RefreshCw className="size-4 animate-spin" />
                正在读取磁盘文件…
              </>
            ) : (
              `无法读取磁盘文件：${disk.message}。未保存的编辑仍保留在编辑器中。`
            )}
          </div>
        )}
        {keepError ? (
          <p role="alert" className="border-border text-destructive border-t px-4 py-2 text-xs">
            {keepError}
          </p>
        ) : reloadError && disk.kind !== 'error' ? (
          <p role="alert" className="border-border text-destructive border-t px-4 py-2 text-xs">
            重载失败：{reloadError}。未保存的编辑已保留。
          </p>
        ) : null}
        <footer className="border-border flex justify-end gap-2 border-t p-4">
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-file-compare-reload=""
            disabled={reloadDisabled}
            onClick={onReload}
          >
            从磁盘重载
          </Button>
          {disk.kind === 'ready' ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-file-compare-keep=""
              disabled={keepDisabled}
              onClick={() => onKeep(disk.text)}
            >
              保留我的编辑
            </Button>
          ) : null}
          <Dialog.Close asChild>
            <Button type="button" size="sm" variant="outline">
              关闭
            </Button>
          </Dialog.Close>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  );
}
