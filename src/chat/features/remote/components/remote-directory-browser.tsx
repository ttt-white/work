import { useEffect, useRef, useState } from 'react';
import { ArrowUp, File, Folder, LoaderCircle } from 'lucide-react';
import { RemoteService, type RemoteDirectory } from '@/mygo';
import { Button } from '@/chat/ui/button';

export function RemoteDirectoryBrowser({ onSelect, disabled }: { onSelect: (path: string) => void; disabled: boolean }) {
  const [directory, setDirectory] = useState<RemoteDirectory>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const selected = useRef(onSelect);
  useEffect(() => {
    selected.current = onSelect;
  }, [onSelect]);
  async function browse(path: string, offset = 0) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      const next = await RemoteService.browseDirectory.with({ signal: controller.signal })(path, offset);
      if (controller.signal.aborted) return;
      setDirectory((previous) =>
        offset && previous?.path === next.path ? { ...next, entries: [...previous.entries, ...next.entries] } : next,
      );
      selected.current(next.path);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void browse('');
    });
    return () => {
      active = false;
      pending.current?.abort();
    };
  }, []);
  return (
    <div className="flex min-w-0 flex-col gap-3" role="group" aria-label="远程文件浏览器">
      <div className="flex flex-wrap gap-1">
        {directory?.roots.map((root) => (
          <Button
            key={root.path}
            aria-pressed={directory.path === root.path}
            size="xs"
            variant="outline"
            disabled={busy || disabled}
            onClick={() => void browse(root.path)}
          >
            {root.name}
          </Button>
        ))}
        {directory && directory.parent !== directory.path && (
          <Button size="xs" variant="outline" disabled={busy || disabled} onClick={() => void browse(directory.parent)}>
            <ArrowUp data-icon="inline-start" />
            上级目录
          </Button>
        )}
      </div>
      {directory && (
        <p className="text-muted-foreground font-mono text-xs wrap-anywhere select-text" aria-live="polite">
          {directory.path}
        </p>
      )}
      <div
        className="scrollbar-sleek bg-card max-h-60 overflow-auto overscroll-contain rounded-xl border border-(--work-divider) p-1"
        aria-busy={busy}
      >
        {directory?.entries.map((entry) => (
          <Button
            key={entry.path}
            className="min-h-8 w-full justify-start"
            variant="ghost"
            size="sm"
            disabled={busy || disabled || !entry.directory}
            onClick={() => void browse(entry.path)}
            title={entry.path}
          >
            {entry.directory ? <Folder data-icon="inline-start" /> : <File data-icon="inline-start" />}
            <span className="truncate">{entry.name}</span>
          </Button>
        ))}
        {directory?.entries.length === 0 && <p className="text-muted-foreground p-3 text-xs">此目录为空，可直接添加。</p>}
        {busy && (
          <p role="status" className="flex items-center gap-2 p-3 text-xs">
            <LoaderCircle aria-hidden className="size-3.5 animate-spin" />
            正在读取远程目录…
          </p>
        )}
        {directory && directory.next >= 0 && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy || disabled}
            onClick={() => void browse(directory.path, directory.next)}
          >
            加载更多
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-destructive text-xs">
          {error}
          <Button size="xs" variant="outline" onClick={() => void browse(directory?.path ?? '')}>
            重试
          </Button>
        </p>
      )}
      <p className="text-muted-foreground text-xs">
        浏览远程账户有权访问的所有目录，包含隐藏目录。添加所在目录后可打开文件；也可在下方直接填写绝对路径。
      </p>
    </div>
  );
}
