import { PageState } from '../../../ui/page-state';
import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { lazy, Suspense, useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, Copy, ExternalLink, Link, RefreshCw } from 'lucide-react';
import { AppService, type WorkspaceFileEntry, type WorkspaceDocument } from '@/mygo';
import { useShell, type FileTabState } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/chat/ui/dialog';
import { absoluteFilePath } from '@/chat/features/workspace/lib/workspace-drag';
import { fileName, fileParent, sortEntries } from '@/chat/features/files/lib/workspace-files';
import { visibleRowIndexes } from '@/chat/shared/lib/visible-rows';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import type { ConversationPreview, ExplorerRoute } from '@/chat/features/files/lib/conversation-files';
import { FileTypeIcon } from './file-type-icon';
import { WorkspaceFilePreview } from './workspace-file-preview';

const Source = lazy(() => import('../../editor/components/monaco-source-editor'));
const rowHeight = 26;
const empty: WorkspaceFileEntry[] = [];
type Linked = Extract<ExplorerRoute, { kind: 'linked' }>;

// A directly linked subfolder is its own navigation boundary. A refresh
// retains its rows, while navigating into a child unmounts the previous list.
export function LinkedFolderList({ route, onExit }: { route: Linked; onExit: () => void }) {
  const { folder, target } = route;
  const [path, show] = useState(target.path);
  const [revision, refresh] = useState(0);
  const back = useRef<HTMLButtonElement>(null);
  const load = useCallback(
    async (signal: AbortSignal) => sortEntries(await AppService.listConversationDirectory.with({ signal })(folder, path)),
    [folder, path],
  );
  const listing = useScopedRead(true, load, revision, JSON.stringify([folder, path]));
  const atRoot = path === target.path;
  const go = (next: string) => {
    back.current?.focus({ preventScroll: true });
    show(next);
  };
  const up = () => (atRoot ? onExit() : go(fileParent(path)));
  const label = atRoot ? '返回' : '上级文件夹';
  const entries = listing.value ?? empty;
  return (
    <div
      data-linked-folder={path}
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(e) => {
        if (e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === 'ArrowLeft' || e.key === 'Backspace') {
          e.preventDefault();
          up();
        }
      }}
    >
      <header className="flex h-7 min-h-7 items-center gap-1.5 px-2">
        <Button ref={back} type="button" variant="ghost-muted" size="icon-xs" aria-label={label} onClick={up}>
          <ArrowLeft className="size-3" />
        </Button>
        <span title={absoluteFilePath(target.root, path)} className="text-foreground min-w-0 flex-1 truncate text-xs font-medium">
          {fileName(path) || '文件'}
        </span>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label="刷新资源管理器"
          onClick={() => refresh((n) => n + 1)}
        >
          <RefreshCw className="size-3" />
        </Button>
      </header>
      {entries.length ? (
        <Rows key={path} route={route} entries={entries} go={go} />
      ) : (
        <PageState
          compact
          state={listing.error ? 'error' : listing.loading ? 'loading' : 'empty'}
          title={listing.error || (listing.loading ? '正在加载…' : '此文件夹为空')}
        >
          {listing.error && (
            <Button variant="outline" size="sm" onClick={() => refresh((n) => n + 1)}>
              重试
            </Button>
          )}
        </PageState>
      )}
    </div>
  );
}
function Rows({ route, entries, go }: { route: Linked; entries: WorkspaceFileEntry[]; go: (path: string) => void }) {
  const { actions } = useShell();
  const host = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ top: 0, height: 0 });
  const [current, select] = useState('');
  const pendingFocus = useRef<string | null>(null);
  const active = Math.max(
    0,
    entries.findIndex((entry) => entry.path === current),
  );
  const measure = useCallback(() => {
    const el = host.current;
    if (el) setViewport({ top: el.scrollTop, height: el.clientHeight });
  }, []);
  useLayoutEffect(() => {
    const node = host.current;
    if (!node) return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [measure]);
  const visible = visibleRowIndexes(entries.length, rowHeight, viewport.top, viewport.height, active, 8);
  // Move focus in the commit that mounts a virtual row. The old focused
  // button may already have been removed by the time a frame callback runs.
  useLayoutEffect(() => {
    const el = host.current;
    if (!el || pendingFocus.current === null) return;
    const path = pendingFocus.current;
    pendingFocus.current = null;
    if (entries[active]?.path === path)
      el.querySelector<HTMLElement>('[data-row-index="' + active + '"]')?.focus({ preventScroll: true });
  }, [active, entries, viewport]);
  const open = (row: WorkspaceFileEntry) => {
    if (row.directory) go(row.path);
    else void actions.openFileLink({ project: route.target.root, path: row.path, conversation: route.folder });
  };
  const move = (e: KeyboardEvent, index: number, row: WorkspaceFileEntry) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey) return;
    const el = host.current;
    if (!el) return;
    if (e.key === 'ArrowRight' && row.directory) {
      e.preventDefault();
      go(row.path);
      return;
    }
    const page = Math.max(1, Math.floor(el.clientHeight / rowHeight) - 1);
    const offset: Record<string, number> = {
      ArrowUp: -1,
      ArrowDown: 1,
      Home: -entries.length,
      End: entries.length,
      PageDown: page,
      PageUp: -page,
    };
    const delta = offset[e.key];
    if (delta === undefined) return;
    e.preventDefault();
    const next = Math.max(0, Math.min(entries.length - 1, index + delta));
    pendingFocus.current = entries[next]!.path;
    select(entries[next]!.path);
    const y = next * rowHeight + 8;
    if (y < el.scrollTop) el.scrollTop = y - 8;
    else if (y + rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = y + rowHeight - el.clientHeight + 8;
    measure();
  };
  return (
    <div
      ref={host}
      onScroll={measure}
      aria-label="聊天文件"
      role="group"
      data-explorer-scroll=""
      className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-1.5 py-2"
    >
      <div className="relative" style={{ height: rowHeight * entries.length }}>
        {visible.map((index) => {
          const row = entries[index]!,
            name = fileName(row.path);
          return (
            <Button
              type="button"
              variant="plain"
              key={row.path}
              data-linked-file={row.path}
              data-row-index={index}
              tabIndex={index === active ? 0 : -1}
              onFocus={() => select(row.path)}
              onKeyDown={(e) => move(e, index, row)}
              onClick={() => open(row)}
              style={{ top: index * rowHeight }}
              className="hover:bg-accent hover:text-foreground focus-visible:bg-accent absolute left-0 flex h-[26px] w-full items-center gap-1 rounded-sm px-2 text-left text-xs transition-colors focus-visible:ring-inset"
            >
              {row.symlink && !row.directory ? (
                <Link className="text-muted-foreground size-3 shrink-0" />
              ) : (
                <FileTypeIcon path={row.path} directory={row.directory} className="text-muted-foreground size-3.5 shrink-0" />
              )}
              <span className="truncate" ref={titleOnOverflow(name)}>
                {name}
              </span>
            </Button>
          );
        })}
      </div>
    </div>
  );
}

export function ConversationFileDialog({ preview }: { preview: ConversationPreview }) {
  const { actions } = useShell();
  const { folder, target } = preview;
  const [revision, refresh] = useState(0);
  const read = useScopedRead(
    true,
    useCallback(
      (signal: AbortSignal) => AppService.readConversationFile.with({ signal })(folder, target.path),
      [folder, target.path],
    ),
    revision,
  );
  const absolute = absoluteFilePath(target.root, target.path);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(absolute);
      actions.notifyToast('已复制文件路径');
    } catch {
      actions.notifyToast('复制文件路径失败');
    }
  };
  const reveal = () =>
    void AppService.openConversationItem(folder, target.path, true).catch(() => actions.notifyToast('无法显示此文件'));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) actions.closeConversationPreview();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="h-[min(760px,90dvh)] max-w-[1040px] gap-0 overflow-hidden p-0"
        data-conversation-preview={target.path}
      >
        <header className="border-border flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b py-2 pr-12 pl-4">
          <DialogTitle className="min-w-0 flex-1 basis-28 truncate text-sm font-medium" title={absolute}>
            {fileName(target.path)}
          </DialogTitle>
          <span className="text-muted-foreground mr-auto shrink-0 text-xs">只读</span>
          <Button variant="ghost-muted" size="icon-xs" aria-label="复制文件路径" onClick={() => void copy()}>
            <Copy />
          </Button>
          <Button variant="ghost-muted" size="icon-xs" aria-label="在文件管理器中显示" onClick={reveal}>
            <ExternalLink />
          </Button>
          <Button variant="ghost-muted" size="icon-xs" aria-label="刷新文件" onClick={() => refresh((v) => v + 1)}>
            <RefreshCw />
          </Button>
        </header>
        {read.value ? (
          <PreviewContent preview={preview} doc={read.value} />
        ) : (
          <div className="text-muted-foreground m-auto p-4 text-sm" role="status">
            {read.error || '正在读取文件…'}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
function PreviewContent({ preview, doc }: { preview: ConversationPreview; doc: WorkspaceDocument }) {
  const editorRef = useRef<HTMLElement | null>(null);
  const tab = useMemo<FileTabState>(
    () => ({
      id: crypto.randomUUID(),
      kind: 'file',
      title: fileName(preview.target.path),
      path: preview.target.path,
      projectPath: preview.target.root,
      readOnly: true,
      linked: true,
      content: doc.content,
      status: 'ready',
      error: '',
      ...(preview.location ? { revealLocation: preview.location } : {}),
    }),
    [preview, doc],
  );
  if (doc.kind !== 'text') return <WorkspaceFilePreview tab={tab} document={doc} />;
  return (
    <Suspense
      fallback={
        <span role="status" className="text-muted-foreground m-auto text-xs">
          正在加载文件…
        </span>
      }
    >
      <Source tab={tab} readOnly editorRef={editorRef} groupId="" />
    </Suspense>
  );
}
