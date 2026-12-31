import { actionPopoverAnchor, type ActionPopoverAnchor } from '@/chat/shared/lib/action-popover';
import { scopedShortcut } from '@/chat/shared/lib/keyboard-bindings';
import {
  Activity,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from 'react';
import type { ExplorerRoute } from '@/chat/features/files/lib/conversation-files';
import { useShell, useShellFields, type WorkbenchNode } from '@/chat/store';
import {
  createNameError,
  explorerStatuses,
  fileName,
  fileNameError,
  fileParent,
  fileScopeOf,
  folderChain,
  hasWorktreeFile,
  inFolder,
  joinFile,
  renamePath,
  type ExplorerOptions,
  type ExplorerRow,
} from '@/chat/features/files/lib/workspace-files';
import type { FileChange } from '@/mygo';
import { useDirectoryTree, useDirectoryWatches } from '@/chat/features/files/lib/use-directory-tree';
import { useExplorerDrag } from '@/chat/features/files/lib/use-explorer-drag';
import { useExplorerOperations } from '@/chat/features/files/lib/use-explorer-operations';
import { navigateExplorer, selectExplorerPath, singleSelection, updateSelectionPaths } from '@/chat/features/files/lib/explorer-selection';
import { explorerFindEvent, takeExplorerFind } from '@/chat/features/files/lib/explorer-find';
import { ContextMenu, type ContextMenuState } from '../../../shared/components/context-menu';
import { AddFolderDialog, copyExplorerPaths, macExplorer, useExplorerMenu } from './explorer-menu';
import { ExplorerTree, explorerHeight, type InlineEdit } from './explorer-tree';
import { ExplorerRoot, ExplorerToolbar } from './explorer-toolbar';
import { WorkspaceSearch, type ExplorerSearchControl, type ExplorerSearchOpen } from './workspace-search';
import { retryableLazy } from '../../../shared/components/retryable-lazy';

const ExplorerResults = retryableLazy(
  '搜索结果',
  async () => ({
    default: (await import('./right-sidebar-search')).SearchResults,
  }),
  {
    // Keep the keyboard on the query when the retry control disappears. A
    // later completion must not steal it back from the editor or another panel.
    wrapError: (alert, { inputRef, explorer }) => (
      <div
        className="m-auto"
        onClickCapture={(event) => {
          if (event.target instanceof Element && event.target.closest('button')) inputRef.current?.focus({ preventScroll: true });
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          event.stopPropagation();
          explorer?.close();
        }}
      >
        {alert}
      </div>
    ),
  },
);

function activeFile(node: WorkbenchNode, id: string, changes: readonly FileChange[]): string | undefined {
  if (node.kind === 'split') return activeFile(node.first, id, changes) ?? activeFile(node.second, id, changes);
  if (node.group.id !== id) return;
  const tab = node.group.tabs.find((t) => t.id === node.group.activeTabId);
  if (tab?.kind !== 'file' || tab.sessionLog) return;
  return !tab.gitView || (tab.gitView.kind === 'file' && hasWorktreeFile(tab.path, changes)) ? tab.path : undefined;
}
function readOption(key: string) {
  try {
    return localStorage.getItem('work.explorer.' + key);
  } catch {
    return null;
  }
}
function saveOption(key: string, value: string) {
  try {
    localStorage.setItem('work.explorer.' + key, value);
  } catch {
    /* Keep the current window's choice. */
  }
}
function readOptions(path: string): ExplorerOptions {
  return {
    dotfiles: readOption('dotfiles:' + path) !== 'false',
    ignored: readOption('ignored') !== 'false',
    compact: readOption('compact') !== 'false',
  };
}
type Reveal = Extract<ExplorerRoute, { kind: 'workspace' }> | null;
export function ExplorerPanel({ route, visible }: { route: Reveal; visible: boolean }) {
  const {
    shell: { workspace },
  } = useShellFields('workspace');
  const scope = JSON.stringify(fileScopeOf(workspace));
  return workspace.path ? (
    <WorkspaceExplorer key={scope} scope={scope} route={route} visible={visible} />
  ) : visible ? (
    <div className="text-muted-foreground flex h-full items-center justify-center p-4 text-center text-xs">
      选择工作区以浏览文件
    </div>
  ) : null;
}
type ExplorerProps = { scope: string; route: Reveal };
function WorkspaceExplorer({ scope, route, visible }: ExplorerProps & { visible: boolean }) {
  const subscriptions = useDirectoryWatches(visible);
  return (
    <Activity mode={visible ? 'visible' : 'hidden'}>
      <Explorer scope={scope} route={route} subscriptions={subscriptions} />
    </Activity>
  );
}
function Explorer({ scope, route, subscriptions }: ExplorerProps & { subscriptions: ReturnType<typeof useDirectoryWatches> }) {
  const { shell, actions } = useShell();
  const { workspace } = shell;
  const { path } = workspace;
  const dirs = workspace.isSparse ? (workspace.sparseDirectories ?? []) : [];
  const [{ choice, dismissed }, setRoot] = useState(() => ({ choice: readOption('root:' + scope), dismissed: null as Reveal }));
  const preferred = choice === '' || (choice && dirs.includes(choice)) ? choice : dirs.length === 1 ? dirs[0]! : '';
  // Resolve an out-of-scope reveal before mounting the tree. A manual choice wins until the next request.
  const returnRoot = route && route !== dismissed && !inFolder(route.path, preferred) ? preferred : '';
  const root = returnRoot ? '' : preferred;
  const [options, setOptions] = useState(() => readOptions(path));
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [adding, setAdding] = useState<{ dir: string; anchor: ActionPopoverAnchor } | null>(null);
  const [inline, setInline] = useState<InlineEdit | null>(null);
  const [selection, setSelection] = useState(() => singleSelection());
  const [flashing, setFlashing] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchActive, setSearchActive] = useState(false);
  const [hasFilters, setHasFilters] = useState(false);
  const search = useRef<ExplorerSearchControl>(null);
  const searchId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const menuRequest = useRef(0);
  const scrollTarget = useRef('');
  const flashTarget = useRef('');
  const onRename = (from: string, to: string) => setSelection((old) => updateSelectionPaths(old, (p) => renamePath(p, from, to)));
  const onPrune = useCallback((stale: (path: string) => boolean) => {
    setSelection((old) => updateSelectionPaths(old, (p) => (stale(p) ? '' : p)));
    setInline((old) => (old && stale(old.kind === 'rename' ? old.row!.path : old.parent) ? null : old));
    setFlashing((old) => (stale(old) ? '' : old));
    if (stale(scrollTarget.current)) scrollTarget.current = '';
    if (stale(flashTarget.current)) flashTarget.current = '';
  }, []);
  const tree = useDirectoryTree(workspace, options, actions, {
    subscriptions,
    root,
    editingPath: inline?.kind === 'rename' ? inline.row!.path : (inline?.parent ?? ''),
    onRename,
    onPrune,
  });
  const { rows, byPath, indexes, expand } = tree;
  const changes = useMemo(() => explorerStatuses(workspace.changes), [workspace.changes]);
  const current = activeFile(shell.root, shell.activeGroupId, workspace.changes) ?? '';
  const focused = byPath.get(selection.active);
  const focusTree = () => list.current?.focus({ preventScroll: true });
  const select = useCallback((paths: string[], focus: boolean) => {
    const active = paths[0] ?? '';
    scrollTarget.current = active;
    setSelection({ active, anchor: active, paths: new Set(paths) });
    if (focus) list.current?.focus({ preventScroll: true });
  }, []);
  // Opening or closing a changed file can move focus. The next Undo still belongs to the tree.
  const firstPress = useRef(false);
  const operations = useExplorerOperations({
    scope,
    root,
    tree,
    select,
    onMutation: () => {
      firstPress.current = true;
      search.current?.refresh();
    },
  });
  const { disabled, busy, execute, remove, duplicate, importDrop, fail } = operations;
  const selected = (row?: ExplorerRow) => {
    if (row && !selection.paths.has(row.path)) return [row];
    return [...byPath.values()].filter((item) => selection.paths.has(item.path));
  };
  const drag = useExplorerDrag({
    scope,
    project: path,
    root,
    list,
    byPath,
    disabled: disabled || !!inline,
    expand,
    selected,
    execute,
    importDrop,
    error: fail,
  });
  const toggle = (key: keyof ExplorerOptions) => {
    const value = !options[key];
    setOptions({ ...options, [key]: value });
    saveOption(key + (key === 'dotfiles' ? ':' + path : ''), String(value));
  };
  const openSearch = (options?: ExplorerSearchOpen) => {
    if (inline) return;
    ExplorerResults.preload();
    setSearchOpen(true);
    search.current?.open(options);
  };
  const closeSearch = (focus = true) => {
    search.current?.clear();
    setSearchOpen(false);
    if (focus) panel.current?.querySelector<HTMLElement>('[data-explorer-search-toggle]')?.focus({ preventScroll: true });
  };
  const find = (folder: string) => openSearch({ folder, select: true, text: true });
  const changeRoot = (dir: string) => {
    if (inline || busy || drag.dragging) return;
    setRoot({ choice: dir, dismissed: route });
    saveOption('root:' + scope, dir);
    setMenu(null);
    select([], false);
    flashTarget.current = '';
    setFlashing('');
    menuRequest.current++;
  };
  const refresh = async () => {
    search.current?.refresh();
    await Promise.all([tree.reload(), actions.refreshWorkspace()]).catch(fail);
  };
  // Resolve a reveal against the projection, even when its row is outside the virtual viewport.
  const consumed = useRef<Reveal>(null);
  const followed = useRef('');
  useLayoutEffect(() => {
    if (route && consumed.current !== route) {
      const reveal = route.path;
      closeSearch(false);
      consumed.current = route;
      followed.current = current;
      if (!reveal || reveal === root) {
        select([], true);
        if (list.current) list.current.scrollTop = 0;
        return;
      }
      flashTarget.current = reveal;
      expand(route.directory ? reveal : fileParent(reveal));
      select([reveal], route.directory);
      return;
    }
    if (searchActive || inline || current === followed.current) return;
    followed.current = current;
    if (current && inFolder(current, root)) {
      expand(fileParent(current));
      select([current], false);
    }
  }, [route, current, root, searchActive, inline, expand, select]);
  useLayoutEffect(() => {
    const path = scrollTarget.current;
    if (!path || searchActive || inline) return;
    const index = indexes.get(path),
      node = list.current;
    if (index === undefined || !node || !node.clientHeight) return;
    scrollTarget.current = '';
    const top = index * explorerHeight + 8;
    if (top < node.scrollTop || top + explorerHeight > node.scrollTop + node.clientHeight)
      node.scrollTop = Math.max(0, top - (node.clientHeight - explorerHeight) / 2);
    if (flashTarget.current === path) {
      setFlashing(path);
      flashTarget.current = '';
    }
  }, [indexes, selection, searchActive, inline]);
  useEffect(() => {
    if (!flashing) return;
    const timer = window.setTimeout(() => setFlashing(''), 2000);
    return () => window.clearTimeout(timer);
  }, [flashing]);
  const activate = async (row: ExplorerRow, permanent = false) => {
    try {
      if (row.symlink && !row.directory) {
        if ((await tree.openLink(row)) || !panel.current) return;
      }
      if (row.directory) {
        if (row.open && tree.errors.has(row.path)) void tree.read(row.path);
        else expand(row.path, !row.open);
      } else actions.openFile(row.path, undefined, undefined, permanent ? 'permanent' : 'preview');
    } catch (cause) {
      fail(cause);
    }
  };
  const click = (event: MouseEvent, row: ExplorerRow) => {
    if (inline || event.button !== 0 || (macExplorer && event.ctrlKey)) return;
    const toggle = macExplorer ? event.metaKey : event.ctrlKey;
    focusTree();
    scrollTarget.current = '';
    setSelection(selectExplorerPath(selection, byPath, row.path, event.shiftKey, toggle));
    if (!event.shiftKey && !toggle && (!row.directory || event.detail <= 1)) void activate(row, event.detail > 1);
  };
  const startNew = (kind: InlineEdit['kind'], row?: ExplorerRow) => {
    if (disabled || inline || row?.linked || row?.symlink || !panel.current) return;
    if (kind === 'rename' && !row?.version) return;
    const parent = row ? (kind !== 'rename' && row.directory ? row.path : row.parent) : root;
    if (!inFolder(parent, root)) return;
    if (searchActive) search.current?.clear();
    followed.current = current;
    expand(parent);
    setInline({ kind, parent, ...(row ? { row } : {}) });
  };
  const cancel = () => {
    setInline(null);
    focusTree();
  };
  const refocus = () =>
    requestAnimationFrame(() => panel.current?.querySelector<HTMLInputElement>('[data-inline-file] input')?.focus());
  const submit = async (value: string) => {
    if (!inline || busy) return;
    const { kind, row, parent } = inline;
    const name = value.trim();
    if (!name || (kind === 'rename' && name === row?.label)) {
      cancel();
      return;
    }
    const error = kind === 'rename' ? fileNameError(name) : createNameError(name);
    if (error) {
      fail(error);
      refocus();
      return;
    }
    const path = joinFile(parent, name);
    const ok = await execute([
      kind === 'rename' && row ? { kind: 'move', path: row.path, target: path, version: row.version } : { kind, path },
    ]);
    if (ok) setInline(null);
    else refocus();
  };
  const collapse = (path: string) => {
    expand(path, false, true);
    select(path ? [path] : [], false);
  };
  const buildMenu = useExplorerMenu({
    disabled,
    edit: startNew,
    activate: (row) => void activate(row, true),
    remove,
    duplicate,
    collapse,
    find,
    add: (dir) => {
      const row = Array.from(document.querySelectorAll<HTMLElement>('[data-row-path]')).find(
        (node) => node.dataset['rowPath'] === dir,
      );
      setAdding({
        dir,
        anchor: row ? actionPopoverAnchor(row) : { trigger: null, rect: new DOMRect(menu?.x ?? 16, menu?.y ?? 72, 0, 0) },
      });
    },
    fail,
  });
  const context = (x: number, y: number, row?: ExplorerRow) => {
    menuRequest.current++;
    focusTree();
    if (row && !selection.paths.has(row.path)) select([row.path], false);
    setMenu(buildMenu(x, y, row, selected(row)));
  };
  const searchRow = (path: string): ExplorerRow =>
    byPath.get(path) ?? {
      path,
      label: fileName(path),
      parent: fileParent(path),
      depth: folderChain(path).length,
      open: false,
      directory: false,
      symlink: false,
      ignored: false,
      version: '',
    };
  const nameContext = async (path: string, x: number, y: number) => {
    const request = ++menuRequest.current;
    const row = searchRow(path);
    const entry = (await tree.read(row.parent, false))?.find((item) => item.path === path);
    if (!panel.current || menuRequest.current !== request) return;
    if (!entry || entry.directory) {
      fail('文件已变更，请刷新后重试');
      return;
    }
    const current = { ...row, ...entry };
    setMenu(buildMenu(x, y, current, [current]));
  };
  const closeMenu = useCallback(() => {
    menuRequest.current++;
    setMenu(null);
    requestAnimationFrame(() => {
      if (document.activeElement === document.body && document.hasFocus())
        (
          panel.current?.querySelector<HTMLInputElement>('[data-inline-file] input,[data-file-search-input]') ?? list.current
        )?.focus({ preventScroll: true });
    });
  }, []);
  const findRequested = useEffectEvent(() => {
    const seed = takeExplorerFind(scope);
    if (seed === undefined || inline) return;
    if (
      !seed &&
      !searchActive &&
      focused?.directory &&
      !focused.linked &&
      !focused.symlink &&
      list.current?.contains(document.activeElement)
    )
      find(focused.path);
    else openSearch({ ...(seed ? { seed } : {}), select: true, text: true });
  });
  const handleKey = useEffectEvent((event: KeyboardEvent) => {
    const first = firstPress.current;
    if (!event.repeat && !['Alt', 'Control', 'Meta', 'Shift'].includes(event.key)) firstPress.current = false;
    if (
      inline ||
      menu ||
      adding ||
      shell.settingsOpen ||
      event.defaultPrevented ||
      event.keyCode === 229 ||
      event.isComposing ||
      event.key === 'Process'
    )
      return;
    const target = event.target instanceof Element ? event.target : document.activeElement;
    const inside = !!target && panel.current?.contains(target);
    const dock = panel.current?.closest('[data-sidebar-content-shell]');
    const inDock = !!target && dock?.contains(target);
    if (!first && !inDock) return;
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    const editable = !!target?.closest('input,textarea,[contenteditable="true"]');
    const key = event.key.toLowerCase();
    const shortcut = scopedShortcut('explorer', event, true);
    const stop = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (
      document.querySelector(
        'dialog[open],[role="alertdialog"],[role="dialog"][data-state="open"],[role="menu"],[data-workspace-board],.tab-context-menu',
      )
    )
      return;
    if (shortcut === 'find' && (!editable || target?.hasAttribute('data-file-search-input')) && inDock) {
      stop();
      if (!event.repeat) openSearch({ select: true });
      return;
    }
    if (searchActive) return;
    const ignored = editable || target?.closest('[data-ignore-file-explorer-keys="true"]');
    if ((first || (inside && !ignored)) && (shortcut === 'undo-file' || shortcut === 'redo-file')) {
      if (operations.replay(shortcut === 'redo-file' ? 'redo' : 'undo') || first) stop();
      return;
    }
    if (!inside || ignored) return;
    if (shortcut === 'toggle-dotfiles') {
      stop();
      if (!event.repeat) toggle('dotfiles');
      return;
    }
    if (plain) {
      const nav = navigateExplorer(rows, indexes.get(selection.active) ?? -1, selection.active, event.key, event.shiftKey);
      if (nav) {
        stop();
        focusTree();
        scrollTarget.current = nav.path;
        if (nav.expanded !== undefined) expand(nav.path, nav.expanded);
        else setSelection(selectExplorerPath(selection, byPath, nav.path, event.shiftKey, false));
        return;
      }
      if (event.key.length === 1 && event.key !== ' ') {
        stop();
        openSearch(event.key === '/' ? {} : { seed: event.key });
        return;
      }
    }
    if (target?.closest('[data-explorer-toolbar]')) return;
    if (plain && focused && !event.shiftKey) {
      if (key === ' ') {
        stop();
        if (!event.repeat) void activate(focused);
        return;
      }
      if (key === 'enter') {
        stop();
        if (!event.repeat) startNew('rename', focused);
        return;
      }
    }
    if (key === 'contextmenu' || (event.shiftKey && key === 'f10')) {
      const rect = (panel.current?.querySelector('[id^="file-tree-"]') ?? list.current)?.getBoundingClientRect();
      if (rect) {
        stop();
        context(rect.left + 16, rect.top + 13, focused);
      }
      return;
    }
    const deleting = shortcut === 'delete-file';
    const copy = shortcut === 'copy-path' || shortcut === 'copy-relative';
    if (!deleting && !copy) return;
    const chosen = selected();
    if (!chosen.length) return;
    stop();
    if (event.repeat) return;
    if (deleting) remove(chosen);
    else copyExplorerPaths(path, chosen, shortcut === 'copy-path');
  });
  useLayoutEffect(() => {
    const key = (event: KeyboardEvent) => handleKey(event);
    const reset = () => {
      firstPress.current = false;
      menuRequest.current++;
    };
    const find = () => findRequested();
    find();
    window.addEventListener(explorerFindEvent, find);
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerdown', reset, true);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener(explorerFindEvent, find);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('pointerdown', reset, true);
      window.removeEventListener('blur', reset);
    };
  }, []);
  return (
    <div ref={panel} className="orca-explorer-panel" data-orca-explorer-shell="">
      <ExplorerToolbar
        options={options}
        toggle={toggle}
        canCollapse={!searchActive && !inline && tree.expanded.size > 0}
        collapse={() => collapse('')}
        refresh={refresh}
        searchOpen={searchOpen || searchActive}
        hasFilters={hasFilters}
        searchId={searchId}
        onSearch={() => (searchOpen || searchActive ? closeSearch() : openSearch())}
      />
      {workspace.isSparse ? (
        <ExplorerRoot
          dirs={dirs}
          root={root}
          returnRoot={returnRoot}
          select={changeRoot}
          disabled={busy || !!inline || drag.dragging}
        />
      ) : null}
      <WorkspaceSearch
        Results={ExplorerResults}
        fallbackFiles={tree.allFiles}
        explorer={{
          control: search,
          scope,
          root,
          options,
          id: searchId,
          open: searchOpen || searchActive,
          active: setSearchActive,
          filters: setHasFilters,
          close: () => closeSearch(),
          onNameContext: nameContext,
          onNameOpen: (path, permanent) => void activate(searchRow(path), permanent),
          onNameDrag: (event, path) => drag.start(event, searchRow(path), true),
        }}
      >
        <ExplorerTree
          key={root}
          list={list}
          tree={tree}
          scope={scope + '|' + root}
          root={root}
          current={current}
          focus={selection.active}
          selected={selection.paths}
          flashing={flashing}
          changes={changes}
          inline={inline}
          busy={busy}
          disabled={disabled}
          drag={drag}
          submit={submit}
          cancel={cancel}
          click={click}
          context={context}
          clear={() => select([], false)}
          newFile={() => startNew('create-file')}
        />
      </WorkspaceSearch>
      {menu ? <ContextMenu menu={menu} onClose={closeMenu} /> : null}
      {adding ? <AddFolderDialog dir={adding.dir} anchor={adding.anchor} close={() => setAdding(null)} /> : null}
    </div>
  );
}
