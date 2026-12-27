import { useEffect, useMemo, useState } from 'react';
import { isMyGo } from 'mygo-runtime';
import { AppService, type ExplorerFiles, type WorkspaceFileScope } from '@/mygo';
import type { ExplorerOptions } from './workspace-files';

const empty = new Set<string>();
type Listing = { key: object; paths?: string[]; ignored: Set<string>; truncated: boolean; error?: string };
function listed(key: object, value: ExplorerFiles): Listing {
  return { key, paths: value.paths, ignored: new Set(value.ignored), truncated: value.truncated };
}

/** Ordinary workspaces reuse one listing. Only a capped listing needs a
 * cancelable host-side scan when the name filter changes. */
export function useExplorerNames(
  { path, branch, detached }: WorkspaceFileScope,
  root: string,
  options: ExplorerOptions | undefined,
  query: string,
  revision: number,
) {
  const [result, setResult] = useState<Listing>();
  const [filtered, setFiltered] = useState<Listing & { query: string }>();
  const enabled = !!query && !!options && !!path && isMyGo();
  const dotfiles = options?.dotfiles ?? false,
    ignored = options?.ignored ?? false;
  const key = useMemo(
    () => (enabled ? { scope: { path, branch, detached }, root, dotfiles, ignored, revision } : null),
    [enabled, path, branch, detached, root, dotfiles, ignored, revision],
  );
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      void AppService.listExplorerFiles
        .with({ signal })(key.scope, key.root, key.dotfiles, key.ignored)
        .then(
          (value) => {
            if (signal.aborted) return;
            setResult(value?.paths ? listed(key, value) : { key, ignored: empty, truncated: false });
          },
          () => {
            if (!signal.aborted)
              setResult({ key, ignored: empty, truncated: false, error: '无法读取完整文件列表，请刷新后重试。' });
          },
        );
    }, 80);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [key]);
  const base = result?.key === key ? result : undefined;
  const nameFilter = base?.truncated ? query.trim().replace(/\s+/g, ' ') : '';
  useEffect(() => {
    if (!key || !nameFilter) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      void AppService.filterExplorerFiles
        .with({ signal })(key.scope, key.root, key.dotfiles, key.ignored, nameFilter)
        .then((value) => {
          if (!signal.aborted) setFiltered({ ...listed(key, value), query: nameFilter });
        })
        .catch(() => {
          // A host without this method can still search the partial listing.
          if (!signal.aborted)
            setFiltered({
              key,
              query: nameFilter,
              ignored: empty,
              truncated: true,
              error: '无法筛选完整文件列表，请刷新后重试。',
            });
        });
    }, 120);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [key, nameFilter]);
  // A failure falls back to the partial listing for this query only.
  const match = filtered?.key === key && filtered.query === nameFilter ? filtered : undefined;
  const pending = !!key && (!base || (!!nameFilter && !match));
  const listing = match?.paths ? match : base;
  return {
    paths: listing?.paths,
    ignored: listing?.ignored ?? empty,
    truncated: !pending && listing?.truncated,
    error: match?.error ?? base?.error,
    pending,
  };
}
