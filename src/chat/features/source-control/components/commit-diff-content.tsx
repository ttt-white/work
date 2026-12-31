import { lazy, Suspense, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppService, type CommitFileDiff } from '@/mygo';
import { useGitRead } from '@/chat/features/source-control/lib/use-git-read';
import { limitDiffText } from '@/chat/features/source-control/lib/combined-diff';
import type { DiffPreferences } from '@/chat/features/source-control/lib/use-diff-preferences';
import { Button } from '@/chat/ui/button';

const MonacoCommitDiff = lazy(() => import('./monaco-commit-diff'));

// Keep immutable file pairs only for this open tab. Navigating to the end of a
// large commit must not retain every blob or keep its Monaco models alive.
export class CommitFileCache {
  private files = new Map<string, CommitFileDiff>();
  private size = 0;
  private readonly root: string;
  private readonly hash: string;
  readonly base: string;
  constructor(root: string, hash: string, base = '') {
    this.base = base;
    this.root = root;
    this.hash = hash;
  }
  async read(signal: AbortSignal, path: string, oldPath: string) {
    const cached = this.files.get(path);
    if (cached) {
      this.files.delete(path);
      this.files.set(path, cached);
      return cached;
    }
    const result = this.base
      ? await AppService.readComparedFileDiff.with({ signal })(this.root, this.base, this.hash, path, oldPath)
      : await AppService.readCommitFileDiff.with({ signal })(this.root, this.hash, path, oldPath);
    if (signal.aborted) return result;
    if (result.kind === 'text' && limitDiffText(result.original, result.modified)) {
      result.kind = 'large';
      result.original = '';
      result.modified = '';
    }
    const size = result.original.length + result.modified.length;
    while (this.files.size && (this.size + size > 12_000_000 || this.files.size >= 128)) {
      const [key, value] = this.files.entries().next().value!;
      this.files.delete(key);
      this.size -= value.original.length + value.modified.length;
    }
    if (size <= 12_000_000) {
      this.files.set(path, result);
      this.size += size;
    }
    return result;
  }
}

type Props = {
  path: string;
  oldPath?: string | undefined;
  options: DiffPreferences;
  cache: CommitFileCache;
  preview?: boolean;
  measure?: (height: number) => void;
  onViewed?: (path: string) => void;
};
const waiting = (
  <div role="status" className="text-muted-foreground flex h-full items-center justify-center p-4 text-xs">
    加载差异...
  </div>
);
function ImageComparison({ data, measure }: { data: CommitFileDiff; measure: Props['measure'] }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !measure) return;
    const obs = new ResizeObserver(() => measure(Math.max(84, node.offsetHeight)));
    obs.observe(node);
    return () => obs.disconnect();
  }, [measure]);
  return (
    <div className="h-full overflow-auto">
      <div ref={ref} className="flex items-start justify-around gap-4 p-4 text-center text-xs">
        {[data.original, data.modified].map((src, i) => (
          <figure key={i} className="min-w-0 flex-1">
            <figcaption className="text-muted-foreground mb-2">{i ? '更改后' : '更改前'}</figcaption>
            {src ? (
              <img
                src={src}
                className="mx-auto max-h-[65vh] max-w-full object-contain"
                alt={i ? '更改后的图片' : '更改前的图片'}
              />
            ) : (
              <span>无</span>
            )}
          </figure>
        ))}
      </div>
    </div>
  );
}

export function CommitDiffContent({ path, oldPath, options, measure, onViewed, cache, preview }: Props) {
  const [attempt, retry] = useState(0);
  const load = useCallback((signal: AbortSignal) => cache.read(signal, path, oldPath ?? ''), [cache, path, oldPath]);
  const { value: data, error } = useGitRead(true, load, attempt);
  const message = useMemo(() => {
    if (error) return error;
    if (!data) return '';
    if (data.kind === 'large') return '文件过大，无法在差异编辑器中显示。';
    if (data.kind === 'binary') return '二进制文件有更改';
    if (data.kind === 'text' && data.original === data.modified) {
      if (data.originalMode === '000000') return '新增空文件';
      if (data.modifiedMode === '000000') return '删除空文件';
      if (data.originalMode !== data.modifiedMode) return '文件模式从 ' + data.originalMode + ' 更改为 ' + data.modifiedMode;
      return oldPath && oldPath !== path ? oldPath + ' → ' + path : '文件内容没有更改';
    }
    return '';
  }, [data, error, path, oldPath]);
  useLayoutEffect(() => {
    if (data) onViewed?.(path);
    if (message) measure?.(data?.kind === 'large' ? 160 : 84);
  }, [data, message, measure, path, onViewed]);
  if (message)
    return (
      <div
        role={error ? 'alert' : 'status'}
        className="text-muted-foreground flex h-full items-center justify-center gap-2 overflow-auto p-3 text-xs wrap-anywhere"
      >
        {message}
        {error && (
          <Button variant="outline" size="xs" onClick={() => retry((n) => n + 1)}>
            重试
          </Button>
        )}
      </div>
    );
  if (!data) return waiting;
  if (data.kind === 'image') return <ImageComparison data={data} measure={measure} />;
  return (
    <Suspense fallback={waiting}>
      <MonacoCommitDiff
        path={path}
        allowNotes={!cache.base && !preview}
        original={data.original}
        modified={data.modified}
        options={options}
        {...(measure ? { measure } : {})}
      />
    </Suspense>
  );
}
