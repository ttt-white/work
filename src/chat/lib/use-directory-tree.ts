import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { isMyGo } from 'mygo-runtime';
import { watchDirectory } from './directory-watch';
import {
  explorerIndex,
  explorerRows,
  fileParent,
  folderChain,
  immediateEntries,
  inFolder,
  renamePath,
  explorerListingChanges,
  sortEntries,
  type ExplorerOptions,
} from './workspace-files';
import { type ShellActions } from '@/chat/store';
import { AppService, type Workspace, type WorkspaceFileEntry } from '@/mygo';

const openDirectories = new Map<string, Set<string>>();
const maxWatches = 64;
const readConcurrency = 6;

type Request = { controller: AbortController; promise: Promise<WorkspaceFileEntry[] | undefined> };
type TreeOptions = {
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
  { root, editingPath, onRename, onPrune }: TreeOptions,
) {
  const { path, files } = workspace;
  const key = JSON.stringify([path, workspace.branch, workspace.detached]);
  const [expanded, setExpanded] = useState(() => openDirectories.get(key) ?? new Set<string>());
  const [directories, setDirectories] = useState(new Map<string, WorkspaceFileEntry[]>());
  const [errors, setErrors] = useState(new Map<string, string>());
  const [pending, setPending] = useState(new Set<string>());
  const [schedule] = useState(createReader);
  const requests = useRef(new Map<string, Request>());
  const subscriptions = useRef(new Map<string, () => void>());
  const links = useRef(new Map<string, string>());
  const filesRef = useRef(files);
  const mounted = useRef(true);
  useEffect(() => {
    filesRef.current = files;
  }, [files]);

  // Keep the last accepted listing available to concurrent reads. Never mutate
  // the React snapshot, even if multiple watches complete in the same batch.
  const cache = useRef(directories);
  const polled = useRef(new Set<string>());
  const publish = useCallback((next: Map<string, WorkspaceFileEntry[]>) => {
    cache.current = next;
    setDirectories(next);
  }, []);
  const purge = useCallback((next: Map<string, WorkspaceFileEntry[]>, removed: Set<string>) => {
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
  }, []);

  const read = useCallback(
    (dir: string, force = true): Promise<WorkspaceFileEntry[] | undefined> => {
      if (!path || !mounted.current) return Promise.resolve(undefined);
      const previous = requests.current.get(dir);
      if (!force && previous) return previous.promise;
      previous?.controller.abort();
      const controller = new AbortController();
      const { signal } = controller;
      setPending((old) => (old.has(dir) ? old : new Set(old).add(dir)));
      const promise = schedule(async () => {
        if (signal.aborted) return;
        if (!isMyGo()) return immediateEntries(filesRef.current, dir);
        const throughLink = links.current.has(dir) || folderChain(dir).some((parent) => links.current.has(parent));
        const list = throughLink ? AppService.listLinkedWorkspaceDirectory : AppService.listWorkspaceDirectory;
        const rows = sortEntries(await list.with({ signal })(path, dir));
        if (signal.aborted) return;
        for (const row of rows) {
          if (row.symlink && links.current.get(row.path) === row.version) row.directory = true;
          else links.current.delete(row.path);
        }
        return rows;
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
          setPending((old) => {
            const next = new Set(old);
            next.delete(dir);
            return next;
          });
        });
      requests.current.set(dir, { controller, promise });
      return promise;
    },
    [path, schedule, publish, purge, onPrune],
  );

  useEffect(() => {
    mounted.current = true;
    const watchers = subscriptions.current,
      reads = requests.current;
    return () => {
      mounted.current = false;
      for (const cancel of watchers.values()) cancel();
      watchers.clear();
      for (const request of reads.values()) request.controller.abort();
      reads.clear();
    };
  }, []);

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
  const polling = visible.size > maxWatches || [...visible].some(dir => {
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
  const renamed = useEffectEvent((from: string, to: string) => {
    actions.followFileRename(path, from, to);
    moveExpansion(from, to);
    onRename(from, to);
  });
  useEffect(() => {
    openDirectories.set(key, expanded);
    if (openDirectories.size > 64) openDirectories.delete(openDirectories.keys().next().value!);
  }, [key, expanded]);

  useEffect(() => {
    if (!path) return;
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
      if (subscriptions.current.has(dir)) continue;
      void read(dir, false);
      subscriptions.current.set(
        dir,
        watchDirectory(path, dir, (events) => {
          if (events.length && dir !== root && inFolder(dir, root)) void read(fileParent(dir));
          for (const event of events) if (event.op === 'rename' && event.previous) renamed(event.previous, event.path);
          if (events.some((event) => event.path === '.gitignore' || event.path.endsWith('/.gitignore'))) {
            for (const folder of [...subscriptions.current.keys(), ...polled.current])
              if (inFolder(folder, dir)) void read(folder);
          } else void read(dir, events.length > 0);
        }),
      );
    }
    for (const dir of poll) if (!directories.has(dir) && !errors.has(dir)) void read(dir, false);
  }, [visible, path, read, byPath, directories, errors, root]);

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
  }, [path, read,polling]);

  useEffect(() => {
    if (path && files.length) void read(root, false);
  }, [path, files, root, read]);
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

  const allFiles = useMemo(() => {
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
