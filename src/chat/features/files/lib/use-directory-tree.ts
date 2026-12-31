import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Channel, isMyGo } from 'mygo-runtime';
import { watchDirectory } from './directory-watch';
import { isRemote } from '../../../shared/lib/remote-window';
import {
  explorerIndex,
  explorerRows,
  fileParent,
  folderChain,
  immediateEntries,
  inFolder,
  mergeDirectoryEntries,
  renamePath,
  explorerListingChanges,
  sortEntries,
  type ExplorerOptions,
} from './workspace-files';
import { type ShellActions } from '@/chat/store';
import { AppService, type Workspace, type WorkspaceFileEntry, type WorkspaceFileEvent } from '@/mygo';

const openDirectories = new Map<string, Set<string>>();
const maxWatches = 64;
const readConcurrency = 6;
const watchRetentionMs = 30_000;
const maxChangedPaths = 64;
const incrementalThreshold = 512;
type ChangedPaths = Set<string> | null;

async function listDirectory(path: string, dir: string, throughLink: boolean, signal: AbortSignal) {
  if (throughLink) return AppService.listLinkedWorkspaceDirectory.with({ signal })(path, dir);
  if (!isRemote) {
    const entries: WorkspaceFileEntry[] = [];
    const chunks = new Channel<WorkspaceFileEntry[]>((rows) => {
      if (!signal.aborted) entries.push(...rows);
    });
    const count = await AppService.streamWorkspaceDirectory.with({ signal })(path, dir, chunks);
    signal.throwIfAborted();
    if (count === entries.length) return entries;
  }
  // Remote hosts use the request/response API. It also recovers a missing chunk.
  return AppService.listWorkspaceDirectory.with({ signal })(path, dir);
}

function changedEntryPaths(dir: string, events: WorkspaceFileEvent[]): ChangedPaths {
  if (!events.length || events.length > maxChangedPaths) return null;
  const paths = new Set<string>();
  for (const event of events) {
    if (!event.path || event.path === '.' || fileParent(event.path) !== dir) return null;
    if (event.op === 'rename') {
      if (!event.previous || fileParent(event.previous) !== dir) return null;
      paths.add(event.previous);
    } else if (event.op !== 'create' && event.op !== 'remove' && event.op !== 'write') return null;
    paths.add(event.path);
  }
  return paths.size <= maxChangedPaths ? paths : null;
}

// The owner is outside Activity and keyed by project, branch and detached state.
// Preserve local watches across short panel switches, never idle remote long polls.
export function useDirectoryWatches(visible: boolean) {
  const subscriptions = useRef(new Map<string, () => void>());
  const stop = useCallback(() => {
    for (const cancel of subscriptions.current.values()) cancel();
    subscriptions.current.clear();
  }, []);
  useEffect(() => stop, [stop]);
  useEffect(() => {
    if (visible) return;
    if (isRemote) return stop();
    const timer = window.setTimeout(stop, watchRetentionMs);
    return () => window.clearTimeout(timer);
  }, [visible, stop]);
  return subscriptions;
}

type Request = { controller: AbortController; promise: Promise<WorkspaceFileEntry[] | undefined> };
type TreeOptions = {
  subscriptions: ReturnType<typeof useDirectoryWatches>;
  root: string;
  editingPath: string;
  onRename: (from: string, to: string) => void;
  onPrune: (stale: (path: string) => boolean) => void;
};

function sameListing(before: WorkspaceFileEntry[] | undefined, next: WorkspaceFileEntry[]) {
  return (
    before?.length === next.length &&
    before.every((item, i) => {
      const row = next[i];
      return (
        row &&
        item.path === row.path &&
        item.directory === row.directory &&
        item.version === row.version &&
        item.identity === row.identity &&
        item.ignored === row.ignored &&
        item.linked === row.linked &&
        item.symlink === row.symlink
      );
    })
  );
}

// Limit simultaneous directory/Git reads on refresh and worktree restoration.
function createReader() {
  const waiting: (() => void)[] = [];
  let running = 0;
  return async <T>(run: () => Promise<T>) => {
    if (running >= readConcurrency) await new Promise<void>((resolve) => waiting.push(resolve));
    else running++;
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}

export function useDirectoryTree(
  workspace: Workspace,
  options: ExplorerOptions,
  actions: ShellActions,
  { subscriptions, root, editingPath, onRename, onPrune }: TreeOptions,
) {
  const { path, files } = workspace;
  const key = JSON.stringify([path, workspace.branch, workspace.detached]);
  const [expanded, setExpanded] = useState(() => openDirectories.get(key) ?? new Set<string>());
  const [directories, setDirectories] = useState(new Map<string, WorkspaceFileEntry[]>());
  const [errors, setErrors] = useState(new Map<string, string>());
  const [pending, setPending] = useState(new Set<string>());
  const [schedule] = useState(createReader);
  const requests = useRef(new Map<string, Request>());
  const dirty = useRef(new Map<string, ChangedPaths>());
  const hiddenRenames = useRef<WorkspaceFileEvent[]>([]);
  const links = useRef(new Map<string, string>());
  const filesRef = useRef(files);
  const mounted = useRef(true);

  // Keep the last accepted listing available to concurrent reads. Never mutate
  // the React snapshot, even if multiple watches complete in the same batch.
  const cache = useRef(directories);
  const polled = useRef(new Set<string>());
  const publish = useCallback((next: Map<string, WorkspaceFileEntry[]>) => {
    cache.current = next;
    setDirectories(next);
  }, []);
  const purge = useCallback(
    (next: Map<string, WorkspaceFileEntry[]>, removed: Set<string>) => {
      if (!removed.size) return;
      const stale = (dir: string) => removed.has(dir) || folderChain(dir).some((parent) => removed.has(parent));
      for (const dir of next.keys()) if (stale(dir)) next.delete(dir);
      for (const dir of links.current.keys()) if (stale(dir)) links.current.delete(dir);
      for (const dir of polled.current) if (stale(dir)) polled.current.delete(dir);
      for (const [dir, stop] of subscriptions.current)
        if (stale(dir)) {
          stop();
          subscriptions.current.delete(dir);
        }
      for (const [dir, request] of requests.current)
        if (stale(dir)) {
          request.controller.abort();
          requests.current.delete(dir);
        }
      setPending((current) => new Set([...current].filter((dir) => !stale(dir))));
      setErrors((current) => new Map([...current].filter(([dir]) => !stale(dir))));
    },
    [subscriptions],
  );

  const read = useCallback(
    (dir: string, force = true, changedPaths: ChangedPaths = null): Promise<WorkspaceFileEntry[] | undefined> => {
      if (!path || !mounted.current) return Promise.resolve(undefined);
      const previous = requests.current.get(dir);
      if (!force && previous) return previous.promise;
      previous?.controller.abort();
      const controller = new AbortController();
      const { signal } = controller;
      // A background validation keeps the cached rows and folder icons intact.
      const loading = !cache.current.has(dir);
      if (loading) setPending((old) => (old.has(dir) ? old : new Set(old).add(dir)));
      const promise = schedule(async () => {
        if (signal.aborted) return;
        if (!isMyGo()) return immediateEntries(filesRef.current, dir);
        const throughLink = links.current.has(dir) || folderChain(dir).some((parent) => links.current.has(parent));
        const before = cache.current.get(dir);
        let rows: WorkspaceFileEntry[] | undefined;
        // If an older read was interrupted, its changes may be missing from this
        // batch. Reconcile the whole directory in that case.
        if (
          !isRemote &&
          !throughLink &&
          !previous &&
          !errors.has(dir) &&
          before &&
          before.length >= incrementalThreshold &&
          changedPaths
        ) {
          try {
            rows = await AppService.readWorkspaceDirectoryEntries.with({ signal })(path, dir, [...changedPaths]);
          } catch {
            // A failed partial read cannot be treated as deletion of all requested entries.
            signal.throwIfAborted();
          }
        }
        const partial = rows !== undefined;
        rows ??= await listDirectory(path, dir, throughLink, signal);
        signal.throwIfAborted();
        for (const [index, row] of rows.entries()) {
          if (row.symlink && links.current.get(row.path) === row.version) rows[index] = { ...row, directory: true };
          else links.current.delete(row.path);
        }
        const current = cache.current.get(dir);
        if (partial && current && changedPaths) return mergeDirectoryEntries(current, changedPaths, rows);
        return sortEntries(rows, current);
      })
        .then((rows) => {
          if (!rows || signal.aborted) return;
          const before = cache.current.get(dir);
          if (!sameListing(before, rows)) {
            const next = new Map(cache.current);
            if (before) {
              const { invalidated, removed, stale } = explorerListingChanges(before, rows);
              if (invalidated.size) {
                purge(next, invalidated);
                setExpanded((current) => {
                  const kept = new Set([...current].filter((path) => !stale(path)));
                  return kept.size === current.size ? current : kept;
                });
              }
              if (invalidated.size || removed.size) onPrune(stale);
            }
            next.set(dir, rows);
            publish(next);
          }
          setErrors((current) => {
            if (!current.has(dir)) return current;
            const next = new Map(current);
            next.delete(dir);
            return next;
          });
          return rows;
        })
        .catch((cause: unknown) => {
          if (signal.aborted) return;
          const alias = [...folderChain(dir), dir].reverse().find((folder) => links.current.has(folder));
          if (alias !== undefined && alias === dir) {
            // An unreadable or replaced link must be activated again. A retry via
            // the old read-only listing could otherwise keep stale children visible.
            const next = new Map(cache.current);
            const parent = fileParent(alias);
            const before = next.get(parent);
            if (before)
              next.set(
                parent,
                before.map((row) => (row.path === alias && row.symlink ? { ...row, directory: false } : row)),
              );
            purge(next, new Set([alias]));
            publish(next);
          } else if (alias !== undefined) {
            const next = new Map(cache.current);
            purge(next, new Set([dir]));
            publish(next);
          }
          setErrors((current) => new Map(current).set(dir, cause instanceof Error ? cause.message : String(cause)));
          return undefined;
        })
        .finally(() => {
          if (requests.current.get(dir)?.controller !== controller) return;
          requests.current.delete(dir);
          if (!loading) return;
          setPending((old) => {
            const next = new Set(old);
            next.delete(dir);
            return next;
          });
        });
      requests.current.set(dir, { controller, promise });
      return promise;
    },
    [path, schedule, publish, purge, onPrune, errors],
  );

  useEffect(() => {
    mounted.current = true;
    const reads = requests.current;
    const stale = dirty.current;
    return () => {
      mounted.current = false;
      for (const [dir, request] of reads) {
        stale.set(dir, null);
        request.controller.abort();
      }
      reads.clear();
    };
  }, []);

  useEffect(() => {
    if (filesRef.current === files) return;
    filesRef.current = files;
    if (path && files.length) void read(root, false);
  }, [path, files, root, read]);

  const rows = useMemo(
    () => explorerRows(directories, expanded, options, root, editingPath, errors),
    [directories, expanded, options, root, editingPath, errors],
  );
  const { byPath, indexes } = useMemo(() => explorerIndex(rows), [rows]);
  const visible = useMemo(() => {
    const shown = new Set([root]);
    for (const row of byPath.values()) if (row.open) shown.add(row.path);
    return shown;
  }, [root, byPath]);
  // An expanded directory can appear in the projection one commit before its read is scheduled.
  const polling =
    visible.size > maxWatches ||
    [...visible].some((dir) => {
      const entry = byPath.get(dir);
      return !!entry?.linked || !!entry?.symlink;
    });
  const visibleLoaded = useMemo(() => {
    for (const dir of visible) if (!directories.has(dir) && !errors.has(dir)) return false;
    return true;
  }, [visible, directories, errors]);
  const reload = useCallback(async () => {
    await Promise.all([...visible].map((dir) => read(dir)));
  }, [visible, read]);

  const moveExpansion = useCallback((from: string, to: string) => {
    setExpanded((current) => {
      const next = new Set<string>();
      let changed = false;
      for (const dir of current) {
        if (!inFolder(dir, from)) next.add(dir);
        else {
          changed = true;
          if (to) next.add(renamePath(dir, from, to));
        }
      }
      return changed ? next : current;
    });
  }, []);
  const renamed = useEffectEvent(({ previous, path: to }: WorkspaceFileEvent) => {
    actions.followFileRename(path, previous, to);
    moveExpansion(previous, to);
    onRename(previous, to);
  });
  useEffect(() => {
    openDirectories.set(key, expanded);
    if (openDirectories.size > 64) openDirectories.delete(openDirectories.keys().next().value!);
  }, [key, expanded]);

  const changed = useEffectEvent((dir: string, events: WorkspaceFileEvent[]) => {
    // A hidden tree needs only one invalidation per affected directory, even
    // during a build. Include the parent's version and inherited ignore rules.
    const invalidate = (folder: string, paths: ChangedPaths = null) => {
      if (mounted.current) {
        void read(folder, events.length > 0, paths);
        return;
      }
      const queued = dirty.current.get(folder);
      if (queued === null) return;
      if (queued && paths) for (const path of queued) paths.add(path);
      dirty.current.set(folder, paths && paths.size <= maxChangedPaths ? paths : null);
    };
    if (events.length && dir !== root && inFolder(dir, root)) invalidate(fileParent(dir), new Set([dir]));
    for (const event of events) {
      if (event.op !== 'rename' || !event.previous) continue;
      if (mounted.current) renamed(event);
      else if (hiddenRenames.current.length < maxChangedPaths) hiddenRenames.current.push(event);
    }
    const ignoreFile = (path: string) => path === '.gitignore' || path.endsWith('/.gitignore');
    if (events.some((event) => ignoreFile(event.path) || (event.previous && ignoreFile(event.previous)))) {
      for (const folder of [...subscriptions.current.keys(), ...polled.current]) if (inFolder(folder, dir)) invalidate(folder);
    } else invalidate(dir, changedEntryPaths(dir, events));
  });

  useEffect(() => {
    if (!path) return;
    for (const event of hiddenRenames.current) renamed(event);
    hiddenRenames.current = [];
    const watched = new Set<string>();
    const poll = new Set<string>();
    for (const dir of visible) {
      const row = byPath.get(dir);
      if (watched.size < maxWatches && !row?.linked && !row?.symlink) watched.add(dir);
      else poll.add(dir);
    }
    polled.current = poll;
    for (const [dir, stop] of subscriptions.current)
      if (!watched.has(dir)) {
        stop();
        subscriptions.current.delete(dir);
      }
    for (const dir of watched) {
      if (subscriptions.current.has(dir)) {
        if (dirty.current.has(dir)) void read(dir, false, dirty.current.get(dir));
        continue;
      }
      void read(dir, false);
      subscriptions.current.set(
        dir,
        watchDirectory(path, dir, (events) => changed(dir, events)),
      );
    }
    for (const dir of poll) if (dirty.current.has(dir) || (!directories.has(dir) && !errors.has(dir))) void read(dir, false);
    dirty.current.clear();
  }, [visible, path, read, byPath, directories, errors, subscriptions]);

  // Listing updates must not restart the clock for directories beyond the
  // watch limit. Background windows catch up when shown again.
  useEffect(() => {
    if (!path || !polling) return;
    const refresh = () => {
      if (document.hidden) return;
      for (const dir of polled.current) void read(dir, false);
    };
    const timer = window.setInterval(refresh, 4000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [path, read, polling]);

  useEffect(() => {
    const focus = () => {
      void reload();
    };
    window.addEventListener('focus', focus);
    return () => window.removeEventListener('focus', focus);
  }, [reload]);

  const expand = useCallback(
    (dir: string, open = true, subtree = false) => {
      if (!inFolder(dir, root)) return;
      setExpanded((current) => {
        const next = new Set(current);
        if (open) {
          for (const item of [...folderChain(dir), dir]) if (item && item !== root && inFolder(item, root)) next.add(item);
        } else if (subtree) {
          for (const item of next) if (inFolder(item, dir)) next.delete(item);
        } else next.delete(dir);
        return next.size === current.size ? current : next;
      });
    },
    [root],
  );
  const openLink = async (entry: WorkspaceFileEntry) => {
    const directory = await AppService.openWorkspaceLink(path, entry.path, entry.version);
    if (!directory || !mounted.current) return directory;
    links.current.set(entry.path, entry.version);
    const listing = await read(entry.path);
    if (!listing) {
      links.current.delete(entry.path);
      throw new Error('无法打开符号链接目标');
    }
    if (!mounted.current || links.current.get(entry.path) !== entry.version) throw new Error('链接已更改，请重新打开');
    const parent = fileParent(entry.path);
    const before = cache.current.get(parent);
    if (!before?.some((row) => row.path === entry.path && row.version === entry.version)) {
      const next = new Map(cache.current);
      purge(next, new Set([entry.path]));
      publish(next);
      throw new Error('链接已更改，请重新打开');
    }
    publish(
      new Map(cache.current).set(
        parent,
        before.map((row) => (row.path === entry.path ? { ...row, directory: true } : row)),
      ),
    );
    expand(entry.path);
    return true;
  };

  // Only filename search without a host listing needs this workspace-wide fallback.
  const allFiles = useCallback(() => {
    const paths = new Set<string>();
    const ignored = new Set<string>();
    for (const children of directories.values())
      for (const row of children) {
        if (row.ignored) ignored.add(row.path);
        if (!row.linked && !row.directory) paths.add(row.path);
      }
    for (const path of files) {
      const listing = directories.get(fileParent(path));
      if (!listing) paths.add(path);
    }
    return [...paths].filter(
      (path) =>
        inFolder(path, root) &&
        (options.dotfiles || !/(^|\/)\./.test(path)) &&
        (options.ignored ||
          (!ignored.has(path) &&
            !path.split('/').includes('node_modules') &&
            !folderChain(path).some((parent) => ignored.has(parent)))),
    );
  }, [files, options.dotfiles, options.ignored, directories, root]);

  return {
    rows,
    byPath,
    indexes,
    expanded,
    expand,
    moveExpansion,
    read,
    openLink,
    errors,
    pending,
    reload,
    allFiles,
    ready: directories.has(root),
    visibleLoaded,
  };
}
