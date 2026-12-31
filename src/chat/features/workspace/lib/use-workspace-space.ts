import { useEffect, useMemo, useRef, useState } from 'react';
import { AppService, type WorkspaceSpace } from '@/mygo';
import type { WorktreeCatalog } from './use-worktree-catalog';
import type { BoardCard } from './workspace-board';
import { useShellFields } from '@/chat/store';

export type SpaceLocation = { id: string; name: string; repository: string; path: string; card?: BoardCard };
export type SpaceEntry = { location: SpaceLocation; space?: WorkspaceSpace; error?: string };
export function useWorkspaceSpace(catalog: WorktreeCatalog) {
  const { shell } = useShellFields('workspace');
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [report, setReport] = useState<{ time: number; entries: SpaceEntry[] }>();
  const [ready, setReady] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const { cards, byPath } = catalog;
  const { recent } = shell.workspace;
  const { locations, identity } = useMemo(() => {
    const locations: SpaceLocation[] = cards.map((card) => ({
      id: card.id,
      name: card.name,
      repository: card.repository.path,
      path: card.path,
      card,
    }));
    const paths = new Set(locations.map((row) => row.path));
    for (const folder of recent) {
      if (byPath.has(folder.path) || paths.has(folder.path)) continue;
      paths.add(folder.path);
      locations.push({ id: folder.path, name: folder.name, repository: folder.path, path: folder.path });
    }
    const identity = JSON.stringify(
      locations.map((row) => [row.id, row.path, row.card?.removalKey]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
    return { locations, identity };
  }, [cards, byPath, recent]);
  useEffect(
    () => () => {
      controller.current?.abort();
      controller.current = null;
    },
    [identity],
  );
  const [version, setVersion] = useState(identity);
  if (version !== identity) {
    setVersion(identity);
    setReport(undefined);
    setProgress(undefined);
    setReady(false);
    setCancelled(false);
  }
  const scan = async () => {
    if (controller.current || !locations.length || catalog.loading) return;
    const active = new AbortController();
    controller.current = active;
    setReady(false);
    setCancelled(false);
    setProgress({ done: 0, total: locations.length });
    const entries: SpaceEntry[] = [];
    const queue = locations.slice();
    const worker = async () => {
      while (!active.signal.aborted) {
        const location = queue.shift();
        if (!location) return;
        try {
          const space = await AppService.inspectWorkspaceSpace.with({ signal: active.signal })(
            location.repository,
            location.card?.id ?? '',
            true,
          );
          if (location.card && space.path !== location.path) throw new Error('工作树已移动，请重新扫描');
          entries.push({ location, space });
        } catch (error) {
          if (active.signal.aborted) return;
          entries.push({ location, error: error instanceof Error ? error.message : String(error) });
        }
        if (!active.signal.aborted) setProgress({ done: entries.length, total: locations.length });
      }
    };
    await Promise.all([worker(), worker()]);
    if (active.signal.aborted || controller.current !== active) return;
    controller.current = null;
    setProgress(undefined);
    setReady(true);
    setReport({ time: Date.now(), entries: entries.sort((a, b) => (b.space?.bytes ?? -1) - (a.space?.bytes ?? -1)) });
  };
  const cancel = () => {
    controller.current?.abort();
    controller.current = null;
    setProgress(undefined);
    setCancelled(true);
  };
  const linkedBytes =
    report?.entries.reduce(
      (sum, row) => sum + (row.location.card && !row.location.card.primary ? (row.space?.bytes ?? 0) : 0),
      0,
    ) ?? 0;
  const unavailable = report?.entries.filter((row) => !row.space || row.space.partial).length ?? 0;
  return {
    report,
    progress,
    ready,
    scan,
    cancel,
    cancelled,
    linkedBytes,
    unavailable,
    available: !!locations.length && !catalog.loading,
    reviewed: () => setReady(false),
  };
}
export type WorkspaceSpaceModel = ReturnType<typeof useWorkspaceSpace>;
