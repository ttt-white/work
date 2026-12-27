import { useRailPreferences } from '@/chat/lib/use-rail-preferences';
import { localPlugins, requestPlugin } from '@/chat/plugins/client';
import { PanelIcon, PluginsIcon } from '@/chat/plugins/icons';
import { useRailPanels } from '@/chat/plugins/rail';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/chat/ui/dropdown-menu';
import { preloadMarket, preloadMarketCards } from '@/chat/plugins/market-loader';
import { railTarget } from '@/chat/plugins/model';
import { retryableDialog, retryableLazy } from './retryable-lazy';
import { ExplorerSlot } from './explorer-dock';
import { ToggleGroup, ToggleGroupItem } from '@/chat/ui/toggle-group';
import { AddProjectMenu } from './add-project-menu';
import { Button } from '@/chat/ui/button';
import { Suspense } from 'react';
import { useTerminalPorts } from '@/chat/lib/use-terminal-ports';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Circle,
  Ellipsis,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  List,
  Pin,
  Plus,
  RotateCw,
  Search,
  X,
} from 'lucide-react';
import { useShell } from '@/chat/store';
import { cn } from '@/lib/class-names';
import { ProjectMenu, type SidebarMenuTarget, type ProjectActions } from './sidebar-project-menu';

import { ProjectGroupHeader, ProjectGroupMenu, HiddenProjects } from './sidebar-project-groups';
import type { SidebarDialogState } from './sidebar-dialogs';
import { ProjectBadge } from './project-icon';
import { nestedSections, type NestedSection, type NestedEntry, descendants } from '@/chat/lib/sidebar-worktrees';
import { isMenuKey, menuPoint, SidebarWorkspaceCard, type MenuPoint } from './sidebar-workspace-card';
import type { BoardDialogAction } from './workspace-board-dialog';
import type { WorktreeCatalog } from '@/chat/lib/use-worktree-catalog';
import { actionCards, emptySelection, selectCards, type BoardCard } from '@/chat/lib/workspace-board';
import { listenForWorkbenchKeys, shortcutCovered, terminalOwnsShortcut, workbenchShortcutTargetAllows } from '@/chat/lib/workbench-shortcuts';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/chat/ui/tooltip';
import { shortcutAction, shortcutKey, shortcutParts, withShortcut } from '@/chat/lib/keyboard-bindings';
import { useKeyboardBindings } from '@/chat/lib/use-keyboard-bindings';
import { resolveProjectMarks } from '@/chat/lib/repo-mark';
import {
  cycleWorkspace,
  orderBefore,
  projectRows,
  setWorkspaceRead,
  projectNameFor,
  formatCompactTime,
  sidebarLayoutKey,
  sidebarPreferences,
  type SidebarProjectMeta,
  type SidebarRow,
} from '@/chat/lib/sidebar-projects';
import {
  hasSidebarFilters,
  noSidebarFilters,
  sidebarSections,
  reorderSidebarRows,
  revealSidebarEntry,
  type SidebarEntry,
  type SidebarSection,
  type SidebarView,
} from '@/chat/lib/sidebar-sections';
import { useSidebarPreferences } from '@/chat/lib/use-sidebar-preferences';
import { SidebarOptions } from './sidebar-options';
import { columnVisual } from './workspace-column-appearance';

const ActivityInbox = retryableLazy('活动列表', () => import('./activity-inbox'));
const SidebarDialog = retryableDialog(
  '工作区设置',
  async () => ({ default: (await import('./sidebar-dialogs')).SidebarDialog }),
  ({ close }) => close(),
);
const WorktreeDialog = retryableDialog(
  '工作区操作',
  async () => ({ default: (await import('./workspace-board-dialog')).WorktreeDialog }),
  ({ onClose }) => onClose(),
);
const WorktreeMenu = retryableDialog(
  '工作区菜单',
  async () => ({ default: (await import('./sidebar-worktree-menu')).WorktreeMenu }),
  ({ close }) => close(),
);
const WorkspaceJump = retryableDialog(
  '工作区搜索',
  () => import('./workspace-jump'),
  ({ close }) => close(),
);
function SidebarSearch({ open }: { open: () => void }) {
  const { aria } = useKeyboardBindings();
  const key = aria.palette?.split(' ')[0];
  return (
    <div className="app-sidebar-nav" data-contextual-tour-target="sidebar-navigation">
      <Button
        variant="plain"
        type="button"
        className="app-sidebar-search group min-w-0 text-left"
        aria-label="搜索工作树和标签页" aria-keyshortcuts={aria.palette}
        aria-description="搜索工作区、项目、标签页和操作"
        onClick={open}
      >
        <Search />
        <span className="min-w-0 flex-1 truncate">搜索</span>
        <span className="pointer-events-none hidden shrink-0 gap-0.5 group-hover:flex group-focus-visible:flex">
          {key && shortcutParts(key).map((part, i) => <kbd key={i}>{part}</kbd>)}
        </span>
      </Button>
    </div>
  );
}

export function WorkspaceSidebar({ catalog, children }: { catalog: WorktreeCatalog; children: ReactNode }) {
  const { shell, actions } = useShell();
  const { workspace } = shell;
  const { aria, hints } = useKeyboardBindings();
  const filesShortcut = workspace.path && shell.explorerSide === 'left' ? 'show-files' : undefined;
  const [layout, setLayout] = useSidebarPreferences(sidebarLayoutKey, sidebarPreferences);
  const [{ showActivity, showPlugins }] = useRailPreferences();
  const { visible } = useRailPanels();
  const single = visible.length === 1 ? visible[0] : undefined;
  useEffect(() => {
    if (shell.sidebarOpen && showPlugins && localPlugins() && window.matchMedia('(max-width: 760px)').matches) {
      preloadMarketCards();
    }
  }, [shell.sidebarOpen, showPlugins]);
  const inbox = shell.sidebarBody === 'activity' && showActivity;
  const files = shell.leftSidebarView === 'files';
  const { projectMeta, updateProjectMeta: setProjectMeta } = catalog;
  const { collapsed, sectionCollapsed, names: cardNames, order: projectOrder } = layout;
  const view = useMemo(
    () => ({ ...layout.view, projects: layout.view.projects.filter((path) => !projectMeta[path]?.hidden) }),
    [layout.view, projectMeta],
  );
  const ports = useTerminalPorts(!view.hidePorts && !sectionCollapsed);
  const unreadCards = useMemo(() => {
    const ids = new Set(layout.unread);
    for (const [path, data] of shell.workspaceActivity)
      if (data.agents.some((agent) => agent.unread)) ids.add(catalog.byPath.get(path)?.id ?? path);
    return ids;
  }, [layout.unread, shell.workspaceActivity, catalog.byPath]);
  const patchLayout = (patch: Partial<typeof layout>) => setLayout((prev) => ({ ...prev, ...patch }));
  const patchView = (patch: Partial<SidebarView>) =>
    setLayout((prev) => {
      const next = { ...prev.view, ...patch };
      return { ...prev, view: next };
    });
  const markRead = (ids: string[], read: boolean) => {
    if (read)
      for (const [path, data] of shell.workspaceActivity) {
        if (ids.includes(catalog.byPath.get(path)?.id ?? path))
          for (const agent of data.agents) if (agent.unread) actions.markAgentRead(agent.tabId, true);
      }
    setLayout((prev) => ({ ...prev, unread: [...setWorkspaceRead(new Set(prev.unread), ids, read)] }));
  };
  const [dragOver, setDragOver] = useState<{ id: string; after: boolean } | null>(null);
  const draggingRows = useRef<{ section: string; ids: Set<string> } | null>(null);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [dialog, setDialog] = useState<SidebarDialogState | null>(null);
  const [selection, setSelection] = useState(emptySelection);
  const [deleteModifier, setDeleteModifier] = useState(false);
  const [projectDrop, setProjectDrop] = useState<{ path: string; after: boolean } | null>(null);
  const draggingProject = useRef<string | null>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const projectListRef = useRef<HTMLDivElement>(null);
  const [removeAction, setRemoveAction] = useState<Extract<BoardDialogAction, { kind: 'remove' }> | null>(null);
  const [menu, setMenu] = useState<SidebarMenuTarget | null>(null);
  const activeRowRef = useRef<HTMLButtonElement>(null);
  const projectName = workspace.path
    ? projectMeta[workspace.path]?.displayName || projectNameFor(workspace.path, workspace.recent)
    : '';

  const projects = useMemo(() => {
    const rows = workspace.recent.map((project) => ({
      path: project.path,
      name: projectMeta[project.path]?.displayName || project.name,
      branch: project.path === workspace.path ? workspace.branch : project.branch,
    }));
    if (workspace.path && !rows.some((row) => row.path === workspace.path)) {
      rows.unshift({ path: workspace.path, name: projectName, branch: workspace.branch });
    }
    return rows;
  }, [projectMeta, projectName, workspace.branch, workspace.path, workspace.recent]);

  const setProjectMetadata = (path: string, patch: SidebarProjectMeta) => {
    setProjectMeta((current) => ({ ...current, [path]: { ...current[path], ...patch } }));
  };
  const latestByProject = useMemo(() => {
    const times = new Map<string, number>();
    for (const session of shell.sessionHistory) {
      const path = session.projectPath;
      if (path) times.set(path, Math.max(times.get(path) ?? 0, session.updatedAt));
    }
    return times;
  }, [shell.sessionHistory]);

  const rowsByProject = useMemo(() => {
    const cardsByRepository = new Map<string, BoardCard[]>();
    for (const card of catalog.cards) {
      const members = cardsByRepository.get(card.repository.path) ?? [];
      members.push(card);
      cardsByRepository.set(card.repository.path, members);
    }
    const rows = new Map<string, SidebarRow[]>();
    for (const project of projects) {
      const root = catalog.byPath.get(project.path);
      if (root && root.repository.path !== project.path) continue;
      rows.set(project.path, projectRows(project, root, cardsByRepository.get(project.path) ?? [], '', {}));
    }
    return rows;
  }, [catalog.byPath, catalog.cards, projects]);
  const allRows = useMemo(() => [...rowsByProject.values()].flat(), [rowsByProject]);
  const repositories = useMemo(() => projects.filter((p) => rowsByProject.has(p.path)), [projects, rowsByProject]);
  const hiddenProjects = repositories.filter((project) => projectMeta[project.path]?.hidden);
  const groups = useMemo(
    () => [...new Set(repositories.map((p) => projectMeta[p.path]?.group).filter((name): name is string => !!name))],
    [repositories, projectMeta],
  );
  const commands: ProjectActions = {
    groups,
    patch: setProjectMetadata,
    group: (project) => setDialog({ kind: 'group', project }),
    remove: (project) => setDialog({ kind: 'remove', project }),
    visibility: (project) => setDialog({ kind: 'visibility', project }),
    hide: (project) => {
      const hiddenAt = Date.now();
      setProjectMetadata(project.path, { hidden: true, hiddenAt });
      actions.notifyToast('已隐藏 ' + project.name, () =>
        setProjectMeta((prev) => {
          const current = prev[project.path];
          return current?.hidden && current.hiddenAt === hiddenAt
            ? { ...prev, [project.path]: { ...current, hidden: false, hiddenAt: undefined } }
            : prev;
        }),
      );
    },
  };
  const labelFor = useCallback(
    (row: SidebarRow) => {
      const active = row.path === workspace.path;
      const branch = active && row.tree?.branch !== workspace.branch ? workspace.branch : row.tree?.name || row.branch;
      const detached = active ? workspace.detached : row.tree?.detached;
      return cardNames[row.id] || (detached ? '分离头指针 · ' + (branch || 'HEAD') : branch || '本地文件夹');
    },
    [workspace.path, workspace.branch, workspace.detached, cardNames],
  );
  // Linked checkouts register as recents too. Only repositories consume a
  // monogram and a palette slot, so selecting a linked row never recolors its siblings.
  const marks = useMemo(() => resolveProjectMarks(repositories), [repositories]);
  const pinned = useMemo(() => new Set(catalog.preferences.pinned), [catalog.preferences.pinned]);
  const locked = shell.workspaceBusy || shell.gitBusy;
  const entriesByProject = useMemo(() => {
    const result = new Map<string, SidebarEntry[]>();
    for (const [path, rows] of rowsByProject) {
      if (projectMeta[path]?.hidden) continue;
      const entries = rows.map((row): SidebarEntry => {
        const { tree, id } = row;
        const data = shell.workspaceActivity.get(row.path);
        const label = labelFor(row);
        return {
          row,
          label,
          activity: Math.max(data?.visited ?? 0, latestByProject.get(row.path) ?? 0),
          working: data?.agents.some((a) => a.working) ?? false,
          sleeping: !!data?.sleeping,
          inactive: !data?.terminalCount && !data?.agents.length,
          failed: data?.agents.some((a) => a.failed) ?? false,
          unread: unreadCards.has(id),
          pinned: pinned.has(id),
          status: tree?.status ?? projectMeta[row.path]?.status,
        };
      });
      if (entries.length) result.set(path, entries);
    }
    return result;
  }, [rowsByProject, projectMeta, shell.workspaceActivity, labelFor, latestByProject, unreadCards, pinned]);
  const sortedProjects = useMemo(() => {
    const ranks = new Map(projectOrder.map((id, index) => [id, index]));
    const rank = (id: string) => ranks.get(id) ?? ranks.size;
    const latest = new Map(
      Array.from(entriesByProject, ([path, entries]) => [path, Math.max(0, ...entries.map((entry) => entry.activity))]),
    );
    return repositories
      .filter((p) => entriesByProject.has(p.path))
      .sort((a, b) =>
        view.projectOrder === 'recent' ? (latest.get(b.path) ?? 0) - (latest.get(a.path) ?? 0) : rank(a.path) - rank(b.path),
      );
  }, [projectOrder, entriesByProject, repositories, view.projectOrder]);
  const entries = useMemo(
    () => sortedProjects.flatMap((p) => entriesByProject.get(p.path) ?? []),
    [entriesByProject, sortedProjects],
  );
  const sections = useMemo(
    () =>
      nestedSections(
        sidebarSections(entries, catalog.columns, view),
        catalog.details,
        new Set(collapsed.filter((key) => key.startsWith('children:')).map((key) => key.slice(9))),
      ),
    [entries, catalog.columns, view, catalog.details, collapsed],
  );
  const groupedSections = useMemo(() => {
    const groups = new Map<string | null, NestedSection[]>();
    for (const section of sections) {
      const group = section.project ? (projectMeta[section.project.path]?.group ?? '') : section.kind === 'pinned' ? null : '';
      const bucket = groups.get(group) ?? [];
      bucket.push(section);
      groups.set(group, bucket);
    }
    return [...groups];
  }, [projectMeta, sections]);
  const reveal = useRef(0);
  const activeSection = sections.find((section) => section.entries.some((entry) => entry.row.path === workspace.path));
  const activeRepository = catalog.byPath.get(workspace.path)?.repository.path ?? workspace.path;
  useLayoutEffect(() => {
    if (!shell.sidebarOpen || !shell.sidebarReveal || reveal.current === shell.sidebarReveal || catalog.loading) return;
    const active = entries.find((e) => e.row.path === workspace.path);
    if (!activeSection && active && hasSidebarFilters(view)) {
      const next = revealSidebarEntry(view, active);
      if (
        next.projects !== view.projects ||
        next.hideSleeping !== view.hideSleeping ||
        next.hidePrimary !== view.hidePrimary ||
        next.hideDetached !== view.hideDetached
      ) {
        setLayout((prev) => ({ ...prev, view: next }));
        return;
      }
    }
    const toExpand = new Set<string>();
    const group = projectMeta[activeSection?.project?.path ?? activeRepository]?.group;
    if (group) toExpand.add('group:' + group);
    if (activeSection) toExpand.add(activeSection.id);
    let parent = catalog.details[catalog.byPath.get(workspace.path)?.id ?? '']?.parent;
    while (parent && !toExpand.has('children:' + parent)) {
      toExpand.add('children:' + parent);
      parent = catalog.details[parent]?.parent;
    }
    if (sectionCollapsed || collapsed.some((key) => toExpand.has(key))) {
      setLayout((prev) => ({
        ...prev,
        sectionCollapsed: false,
        collapsed: prev.collapsed.filter((id) => !toExpand.has(id)),
      }));
      return;
    }
    reveal.current = shell.sidebarReveal;
    activeRowRef.current?.scrollIntoView({ block: 'nearest' });
  }, [
    activeSection,
    activeRepository,
    entries,
    collapsed,
    sectionCollapsed,
    shell.sidebarOpen,
    shell.sidebarReveal,
    catalog.loading,
    view,
    projectMeta,
    catalog.byPath,
    catalog.details,
    workspace.path,
    setLayout,
  ]);
  useEffect(() => {
    const jump = (event: KeyboardEvent) => {
      if (shortcutAction(event) !== 'palette' || shortcutCovered() || terminalOwnsShortcut(event, 'palette')) return;
      if (!workbenchShortcutTargetAllows(event) && !(event.target instanceof Element &&
        event.target.closest('[data-native-chat-prompt-editor], .xterm, .monaco-editor textarea.inputarea'))) return;
      event.preventDefault();
      event.stopPropagation();
      setJumpOpen(true);
    };
    window.addEventListener('keydown', jump, true);
    return () => window.removeEventListener('keydown', jump, true);
  }, []);
  const allCollapsed = sections.length > 0 && sections.every((section) => collapsed.includes(section.id));
  const toggleAllCollapsed = () => {
    const ids = new Set(collapsed);
    for (const section of sections) {
      if (allCollapsed) ids.delete(section.id);
      else ids.add(section.id);
    }
    patchLayout({ collapsed: [...ids] });
  };
  function toggleProject(path: string) {
    patchLayout({ collapsed: collapsed.includes(path) ? collapsed.filter((id) => id !== path) : [...collapsed, path] });
  }

  const workspaceButtons = () => [
    ...(projectListRef.current?.querySelectorAll<HTMLButtonElement>('[data-sidebar-row-path]') ?? []),
  ];
  const visibleCardIds = () =>
    workspaceButtons().map((button) => button.closest<HTMLElement>('[data-worktree-card-id]')?.dataset['worktreeCardId'] ?? '');
  const selectCard = (event: React.MouseEvent<HTMLButtonElement>, id: string, activate: () => void) => {
    if (event.altKey) return;
    const intent = event.shiftKey ? 'range' : event.metaKey || event.ctrlKey ? 'toggle' : 'replace';
    const visible = visibleCardIds();
    setSelection((current) =>
      intent === 'replace' ? { ids: new Set(), anchor: id } : selectCards(current, visible, id, intent),
    );
    if (intent === 'replace') activate();
  };
  const selectedWorktrees = (card: BoardCard) => {
    const visible = new Set(visibleCardIds());
    return actionCards(
      catalog.cards.filter((item) => visible.has(item.id)),
      selection,
      card,
    );
  };
  const requestRemove = (targets: BoardCard[], children: BoardCard[] = []) => {
    if (targets.length) setRemoveAction({ kind: 'remove', targets, children });
  };
  const removeCards = (card: BoardCard) => {
    const selected = selectedWorktrees(card).filter((row) => !row.primary);
    const ids = new Set(descendants(catalog.details, card.id, new Set(catalog.cards.map((item) => item.id))));
    requestRemove(selected, selected.length === 1 ? catalog.cards.filter((item) => ids.has(item.id) && !item.primary) : []);
  };
  const selectWorkspaceFor = (row: SidebarRow) => {
    if (row.path === workspace.path) return Promise.resolve(true);
    if (catalog.locked) return Promise.resolve(false);
    return row.tree && !row.tree.registeredPath
      ? actions.openWorktree(row.tree.repository.path, row.tree.id)
      : actions.openProject(row.path);
  };

  const activateRow = async (row: SidebarRow, agent?: { groupId: string; tabId: string }) => {
    if (!(await selectWorkspaceFor(row))) return;
    // Opening a project shows only its selected tab. Preserve unread replies
    // on sibling tabs until opened or explicitly marked read as a group.
    if (!agent && layout.unread.includes(row.id)) {
      setLayout((prev) => ({ ...prev, unread: prev.unread.filter((id) => id !== row.id) }));
    }
    if (catalog.open) catalog.close();
    if (!agent || shell.workspaceActivity.get(row.path)?.sleeping) actions.enterWorkspace();
    if (agent) actions.activateTab(agent.groupId, agent.tabId);
  };
  const handleWorkspaceKey = useEffectEvent((event: KeyboardEvent) => {
    const key = shortcutAction(event);
    if (!key || shell.settingsOpen || terminalOwnsShortcut(event, key) || shortcutCovered()) return;
    const target = event.target instanceof Element ? event.target : null;
    const prompt = target?.closest('[data-native-chat-prompt-editor]');
    const pane = prompt || target?.closest('.xterm, .monaco-editor textarea.inputarea');
    if (!workbenchShortcutTargetAllows(event) && !pane) return;
    if (key === 'focus-list') {
      event.preventDefault();
      actions.revealActiveWorkspace();
      requestAnimationFrame(() => (activeRowRef.current ?? workspaceButtons()[0] ?? sidebarRef.current?.querySelector('button'))?.focus());
      return;
    }
    if (key === 'workspace-board') {
      event.preventDefault();
      catalog.toggle();
      return;
    }
    if (key === 'fold-projects') {
      if (!sections.length) return;
      event.preventDefault();
      if (!shell.sidebarOpen || inbox || files) actions.revealActiveWorkspace();
      if (sectionCollapsed) patchLayout({ sectionCollapsed: false });
      else toggleAllCollapsed();
      return;
    }
    if (key === 'create') {
      if (catalog.locked) return;
      event.preventDefault();
      catalog.requestCreation();
      return;
    }
    if (locked || catalog.locked) return;
    if (key === 'rename-workspace' || key === 'remove-workspace') {
      const focused = target?.closest<HTMLElement>('[data-worktree-card-id]')?.dataset['worktreeCardId'];
      const row = allRows.find((r) => focused ? r.id === focused : r.path === workspace.path);
      if (!row) return;
      if (key === 'rename-workspace') {
        event.preventDefault();
        setDialog({kind:'details', row});
      } else if (focused && !pane && row.tree && !row.tree.primary && !catalog.loading && !catalog.block(row.tree)) {
        // Use the same confirmation and child-workspace checks as the row menu.
        event.preventDefault();
        removeCards(row.tree);
      }
      return;
    }
    if (key !== 'workspace-index' && key !== 'previous' && key !== 'next') return;
    if (key !== 'workspace-index' && pane && !prompt && !target?.closest('.xterm')) return;
    const visible = workspaceButtons().filter((button) => button.getAttribute('aria-disabled') !== 'true');
    const rows = visible.length && !sectionCollapsed ? visible.map((button) => ({path: button.dataset['sidebarRowPath'] ?? '', button})) :
      entries.map(({row}) => ({ path: row.path, button: null, row }));
    const next = key === 'workspace-index' ? rows[Number(shortcutKey(event)?.at(-1)) - 1] :
      cycleWorkspace<(typeof rows)[number]>(rows, workspace.path, key === 'next' ? 1 : -1);
    if (!next) return;
    event.preventDefault();
    if (next.button) next.button.click();
    else if ('row' in next) void activateRow(next.row);
  });
  useEffect(() => {
    const clearOnOutside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !sidebarRef.current?.contains(event.target) &&
        !event.target.parentElement?.closest('[role="menu"], dialog')
      ) {
        setSelection((current) => (current.anchor === null ? current : emptySelection()));
      }
    };
    const resetAlt = () => setDeleteModifier(false);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Alt' && !event.ctrlKey && !event.metaKey && !event.shiftKey) setDeleteModifier(true);
      handleWorkspaceKey(event);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!event.altKey) resetAlt();
    };
    document.addEventListener('pointerdown', clearOnOutside, true);
    const removeWorkbenchKeys = listenForWorkbenchKeys(onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', resetAlt);
    return () => {
      document.removeEventListener('pointerdown', clearOnOutside, true);
      removeWorkbenchKeys();
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', resetAlt);
    };
  }, []);

  const openWorktreeMenu = (point: MenuPoint, id: string, agent?: string) => {
    const selected = !agent && selection.ids.has(id);
    if (!selected) setSelection(emptySelection());
    const ids = selected ? visibleCardIds().filter((key) => selection.ids.has(key)) : [id];
    setMenu({ kind: 'workspace', point, id, ids, ...(agent ? { agent } : {}) });
  };
  const closeMenu = useCallback(() => setMenu(null), []);
  // Drop a stale menu before paint, including when a hidden workspace list is restored.
  if (menu) {
    const exists =
      menu.kind === 'workspace'
        ? menu.ids.every((id) => entries.some((e) => e.row.id === id)) &&
          (!menu.agent ||
            shell.workspaceActivity
              .get(entries.find((e) => e.row.id === menu.id)?.row.path ?? '')
              ?.agents.some((agent) => agent.tabId === menu.agent))
        : menu.kind === 'group'
          ? groups.includes(menu.name)
          : entriesByProject.has(menu.project.path);
    if (!shell.sidebarOpen || !exists) setMenu(null);
  }
  const pinRow = (row: SidebarRow, pin: boolean) => {
    if (row.tree) catalog.pin([row.tree], pin);
    else catalog.save({ pinned: pin ? [...pinned, row.id] : [...pinned].filter((id) => id !== row.id) });
  };
  const dropAfter = (event: React.DragEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY > rect.top + rect.height / 2;
  };
  const finishDrag = () => {
    draggingRows.current = null;
    draggingProject.current = null;
    setDragOver(null);
    setProjectDrop(null);
  };
  const canDropRows = (section: SidebarSection, id: string) => {
    const drag = draggingRows.current;
    return drag && drag.section === section.id && !drag.ids.has(id) && view.sort === 'manual' && !catalog.locked;
  };
  const renderCard = (entry: NestedEntry, section: NestedSection) => {
    const { row, label, activity, unread, sleeping, pinned, childCount, depth } = entry;
    const { id, tree } = row;
    const active = row.path === workspace.path;
    return (
      <div
        key={id}
        className="relative"
        style={depth ? { marginLeft: 'min(' + depth * 18 + 'px, 50%)' } : undefined}
        data-workspace-row-drop={dragOver?.id === id ? (dragOver.after ? 'after' : 'before') : undefined}
        onDragStart={(event) => {
          if (view.sort !== 'manual' || catalog.locked) {
            event.preventDefault();
            return;
          }
          const ids = selection.ids.has(id)
            ? new Set(section.entries.filter((e) => selection.ids.has(e.row.id)).map((e) => e.row.id))
            : new Set([id]);
          draggingRows.current = { section: section.id, ids };
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('application/x-work-workspaces', JSON.stringify([...ids]));
        }}
        onDragOver={(event) => {
          if (!canDropRows(section, id)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          const after = dropAfter(event);
          setDragOver((previous) => (previous?.id === id && previous.after === after ? previous : { id, after }));
        }}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
            setDragOver((prev) => (prev?.id === id ? null : prev));
        }}
        onDrop={(event) => {
          if (!canDropRows(section, id) || !draggingRows.current) return;
          event.preventDefault();
          const order = reorderSidebarRows(
            view.order,
            [...rowsByProject.values()].flat().map((e) => e.id),
            section.entries.map((e) => e.row.id),
            draggingRows.current.ids,
            id,
            dropAfter(event),
          );
          if (order !== view.order) patchView({ order });
          finishDrag();
        }}
        onDragEnd={finishDrag}
      >
        <SidebarWorkspaceCard
          row={row}
          ports={ports.get(row.path)}
          label={label}
          time={formatCompactTime(activity)}
          view={view}
          projectLabel={
            view.hideProjectName || section.project?.path === row.project.path || repositories.length < 2
              ? undefined
              : row.project.name
          }
          projectIcon={
            view.group !== 'repo' && !view.hideProjectIcon ? (
              <ProjectBadge meta={projectMeta[row.project.path]} mark={marks.get(row.project.path)} size={14} />
            ) : null
          }
          childCount={childCount}
          collapsed={collapsed.includes('children:' + id)}
          toggleChildren={() => {
            toggleProject('children:' + id);
          }}
          menuOpen={menu?.kind === 'workspace' && menu.id === id}
          agentMenu={menu?.kind === 'workspace' && menu.id === id ? menu.agent : undefined}
          notes={view.hideNotes ? undefined : catalog.details[id]?.notes}
          active={active}
          selected={selection.ids.has(id)}
          pinned={pinned}
          unread={unread}
          sleeping={sleeping}
          locked={catalog.locked}
          activeRef={active ? activeRowRef : undefined}
          draggable={view.sort === 'manual' && !catalog.locked}
          onSelect={(event) => selectCard(event, id, () => void activateRow(row))}
          onAgent={(groupId, tabId) => void activateRow(row, { groupId, tabId })}
          onRemove={
            tree && deleteModifier && !catalog.loading && !catalog.locked && !catalog.block(tree)
              ? () => removeCards(tree)
              : undefined
          }
          onRename={(name) => setLayout((current) => ({ ...current, names: { ...current.names, [id]: name } }))}
          onToggleRead={() => markRead([id], unread)}
          onMenu={(point, agent) => openWorktreeMenu(point, id, agent)}
        />
      </div>
    );
  };
  const renderSection = (section: NestedSection, group: NestedSection[]) => {
    const { project, id, label, column } = section;
    const isCollapsed = collapsed.includes(id);
    const meta = projectMeta[id] ?? {};
    const mark = marks.get(id);
    const visual = column && columnVisual(column);
    const Icon = visual?.icon ?? (section.kind === 'pinned' ? Pin : section.kind === 'all' ? List : Circle);
    const canDrag = !!project && view.projectOrder === 'manual' && group.length > 1;
    const validDrop = () => {
      const moved = draggingProject.current;
      return canDrag && moved && moved !== id && group.some((item) => item.id === moved) ? moved : null;
    };
    const expanded = () => {
      toggleProject(id);
    };
    const openMenu = (event: React.MouseEvent<HTMLButtonElement> | React.KeyboardEvent<HTMLButtonElement>) => {
      if (project) setMenu({ kind: 'project', point: menuPoint(event), project });
    };
    return (
      <section
        key={id}
        className="app-project"
        data-project-path={project?.path}
        data-sidebar-group={section.kind}
        data-workspace-status={column?.id}
      >
        <div className="app-project-header-wrap">
          <Button
            variant="plain"
            type="button"
            className="app-project-header"
            draggable={canDrag}
            data-project-drop={projectDrop?.path === id ? (projectDrop.after ? 'after' : 'before') : undefined}
            onDragStart={(event) => {
              draggingProject.current = id;
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('application/x-work-project', id);
            }}
            onDragOver={(event) => {
              if (!validDrop()) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              const after = dropAfter(event);
              setProjectDrop((prev) => (prev?.path === id && prev.after === after ? prev : { path: id, after }));
            }}
            onDragLeave={() => setProjectDrop((prev) => (prev?.path === id ? null : prev))}
            onDrop={(event) => {
              const moved = validDrop();
              finishDrag();
              if (!moved) return;
              event.preventDefault();
              const known = new Set(repositories.map((p) => p.path));
              const order = [...new Set([...projectOrder.filter((path) => known.has(path)), ...known])];
              patchLayout({ order: orderBefore(order, moved, id, dropAfter(event)) });
            }}
            onDragEnd={finishDrag}
            aria-expanded={!isCollapsed}
            aria-description={project?.path}
            onKeyDown={(event) => {
              if (isMenuKey(event)) openMenu(event);
              if ((event.key === 'ArrowRight' && isCollapsed) || (event.key === 'ArrowLeft' && !isCollapsed)) {
                event.preventDefault();
                toggleProject(id);
              }
            }}
            onClick={expanded}
            onContextMenu={openMenu}
          >
            {project ? (
              <ProjectBadge meta={meta} mark={mark} />
            ) : (
              <span
                className="text-muted-foreground inline-flex size-4 shrink-0 items-center justify-center"
                style={{ color: visual?.color }}
              >
                <Icon className="size-3.5" />
              </span>
            )}
            <span className="app-project-name">{label}</span>
            {isCollapsed ? <ChevronRight className="text-muted-foreground size-3 shrink-0" /> : null}
          </Button>
          <div className="app-project-header-controls" data-repo-header-actions="">
            <Button
              variant="plain"
              type="button"
              className="app-sidebar-icon-btn"
              data-repo-header-collapse-affordance=""
              tooltip
              aria-label={(isCollapsed ? '展开 ' : '折叠 ') + label}
              onClick={expanded}
            >
              <ChevronDown className={isCollapsed ? '-rotate-90' : ''} />
            </Button>
            {project ? (
              <Button
                variant="plain"
                type="button"
                className="app-sidebar-icon-btn"
                tooltip aria-label={project.name + ' 项目操作'}
                aria-haspopup="menu"
                aria-expanded={menu?.kind === 'project' && menu.project.path === project.path}
                onClick={openMenu}
              >
                <Ellipsis />
              </Button>
            ) : null}
            {project?.branch || column ? (
              <Button
                variant="plain"
                type="button"
                className="app-sidebar-icon-btn"
                tooltip aria-label={project ? '在 ' + project.name + ' 中创建工作树' : '在 ' + label + ' 中创建工作树'}
                disabled={catalog.locked}
                onClick={() => catalog.requestCreation(project?.path, column?.id)}
              >
                <Plus />
              </Button>
            ) : null}
          </div>
        </div>
        {!isCollapsed ? (
          <div className="app-project-worktrees">{section.entries.map((entry) => renderCard(entry, section))}</div>
        ) : null}
      </section>
    );
  };

  const revealProject = (path: string, group?: string) => {
    actions.setLeftSidebarView('workspaces');
    const owner = group || projectMeta[path]?.group;
    const entry = entries.find((e) => e.row.project.path === path);
    setLayout((prev) => ({
      ...prev,
      sectionCollapsed: false,
      collapsed: prev.collapsed.filter((id) => id !== path && id !== 'group:' + owner),
      view: { ...(entry ? revealSidebarEntry(prev.view, entry) : prev.view), group: 'repo' },
    }));
    window.requestAnimationFrame(() => {
      const selector = group
        ? '[data-project-group="' + CSS.escape(group) + '"]'
        : '[data-project-path="' + CSS.escape(path) + '"]';
      const row = projectListRef.current?.querySelector<HTMLElement>(selector + ' button');
      row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      row?.animate([{ backgroundColor: 'var(--accent)' }, { backgroundColor: 'transparent' }], { duration: 1000 });
    });
  };
  const filtered = hasSidebarFilters(view);
  const folded = sectionCollapsed;
  return (
    <div
      ref={sidebarRef}
      className="app-sidebar-shell"
      data-sidebar-content-shell=""
      hidden={!shell.sidebarOpen}
      style={{ width: shell.sidebarWidth }}
    >
      <div className="app-sidebar-mobile-header">
        <span className="app-sidebar-mobile-title min-w-0 flex-1 truncate">{inbox ? '活动' : '工作区'}</span>
        {single ? (
          <Button
            variant="plain"
            className="app-sidebar-icon-btn mr-1"
            aria-label={single.label}
            tooltip
            onClick={() => requestPlugin({ kind: 'page', ...single.panel })}
          >
            <PanelIcon name={single.panel.item.icon} />
          </Button>
        ) : visible.length > 1 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="plain" className="app-sidebar-icon-btn mr-1" aria-label="插件页面" tooltip>
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {visible.map(({ id, label, panel }) => (
                <DropdownMenuItem key={id} onSelect={() => requestPlugin({ kind: 'page', ...panel })}>
                  <span className="max-w-48 truncate">{label}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {showPlugins && localPlugins() && (
          <Button
            variant="plain"
            type="button"
            className="app-sidebar-icon-btn mr-1"
            aria-label="插件"
            shortcut="open-plugins"
            onPointerEnter={preloadMarket}
            onFocus={preloadMarket}
            onClick={() => actions.openSettings('plugins', null, railTarget)}
          >
            <PluginsIcon />
          </Button>
        )}
        <Button
          variant="plain"
          type="button"
          className="app-sidebar-icon-btn app-sidebar-mobile-close"
          aria-label="关闭侧边栏"
          shortcut="toggle-left"
          onClick={() => actions.setSidebarOpen(false)}
        >
          <X />
        </Button>
      </div>
      <div className="app-sidebar-viewport" data-sidebar-content-viewport="" id="workspace-list-region">
        {inbox ? (
          <ActivityInbox />
        ) : (
          <>
            <ToggleGroup
              type="single"
              variant="segmented"
              size="xs"
              spacing={1}
              aria-label="左侧栏视图"
              className="mx-2 my-1 grid w-auto shrink-0 grid-cols-2 rounded-md bg-(--work-field) p-0.5"
              value={shell.leftSidebarView}
              onValueChange={(value) => {
                if (value === 'files' || value === 'workspaces') actions.setLeftSidebarView(value);
              }}
            >
              <ToggleGroupItem data-left-view="workspaces" value="workspaces" className="work-segment">
                工作区
              </ToggleGroupItem>
              <Tooltip>
                <ToggleGroupItem asChild data-left-view="files" value="files" disabled={!workspace.path}
                  className="work-segment disabled:pointer-events-auto disabled:cursor-default">
                  <TooltipTrigger type="button" aria-keyshortcuts={filesShortcut && aria[filesShortcut]}>文件</TooltipTrigger>
                </ToggleGroupItem>
                <TooltipContent side="bottom" sideOffset={6}>
                  {!workspace.path ? '请先打开工作区' : filesShortcut ? withShortcut('显示资源管理器', hints[filesShortcut]) : '将资源管理器移到左侧'}
                </TooltipContent>
              </Tooltip>
            </ToggleGroup>
            {files && shell.sidebarOpen && <ExplorerSlot side="left" />}
            <div className="flex min-h-0 flex-1 flex-col" hidden={files}>
              <SidebarSearch open={() => setJumpOpen(true)} />
              <div className="app-sidebar-header" data-sidebar-section-header="projects">
                <div data-sidebar-section="projects" className="group/header relative flex h-full min-w-0 flex-1 items-center">
                  <Button
                    variant="plain"
                    className="focus-visible:ring-sidebar-ring absolute inset-0 cursor-pointer rounded-md focus-visible:ring-2 disabled:cursor-default"
                    type="button"
                    data-sidebar-section-fold="projects"
                    aria-expanded={!folded}
                    aria-controls="sidebar-project-list"
                    tooltip
                    aria-label={folded ? '展开项目列表' : '折叠项目列表'}
                    disabled={!projects.length}
                    onClick={(event) => {
                      patchLayout({ sectionCollapsed: !folded });
                      if (event.detail > 0) event.currentTarget.blur();
                    }}
                  />
                  <span className="app-sidebar-header-title pointer-events-none" data-sidebar-section-title="projects">
                    项目
                  </span>
                  {projects.length ? (
                    <ChevronDown
                      aria-hidden
                      data-sidebar-header-reveal=""
                      className={cn(
                        'text-muted-foreground pointer-events-none ml-1 size-3 transition-[opacity,transform] motion-reduce:transition-none',
                        folded && '-rotate-90',
                      )}
                    />
                  ) : null}
                  {sections.length && !folded ? (
                    <Button
                      variant="plain"
                      type="button"
                      className="app-sidebar-icon-btn app-sidebar-fold-all relative"
                      data-sidebar-header-reveal=""
                      shortcut="fold-projects" aria-label={allCollapsed ? '展开全部项目' : '折叠全部项目'}
                      onClick={toggleAllCollapsed}
                    >
                      {allCollapsed ? <ChevronsUpDown /> : <ChevronsDownUp />}
                    </Button>
                  ) : null}
                </div>
                <div className="app-sidebar-header-actions">
                  <SidebarOptions
                    hasGroups={!!groups.length}
                    view={view}
                    change={patchView}
                    projects={repositories.filter((p) => !projectMeta[p.path]?.hidden)}
                  />
                  <AddProjectMenu>
                    <Button
                      variant="ghost-muted"
                      type="button"
                      size="icon-xs"
                      className="app-sidebar-icon-btn"
                      aria-label="添加项目" tooltip
                      data-sidebar-header-reveal=""
                      disabled={locked}
                    >
                      <FolderPlus className="size-3.5" strokeWidth={2.25} />
                    </Button>
                  </AddProjectMenu>
                  <Button
                    variant="plain"
                    type="button"
                    className="app-sidebar-icon-btn"
                    aria-label="新建工作区" shortcut="create"
                    disabled={catalog.locked}
                    onClick={() => catalog.requestCreation()}
                  >
                    <Plus />
                  </Button>
                </div>
              </div>
              <div
                ref={projectListRef}
                className="app-projects"
                data-sidebar-projects-list=""
                id="sidebar-project-list"
                aria-label="项目列表"
                hidden={folded}
                onKeyDown={(event) => {
                  if (
                    event.defaultPrevented ||
                    event.nativeEvent.isComposing ||
                    event.keyCode === 229 ||
                    event.altKey ||
                    event.ctrlKey ||
                    event.metaKey
                  )
                    return;
                  const target = event.target;
                  if (!(target instanceof HTMLButtonElement)) return;
                  if (event.key === 'Escape' && selection.ids.size) {
                    setSelection(emptySelection());
                    event.preventDefault();
                    return;
                  }
                  if (!target.hasAttribute('data-sidebar-row-path')) return;
                  const rows = workspaceButtons().map((button) => ({ button, path: button.dataset['sidebarRowPath'] ?? '' }));
                  const path = target.dataset['sidebarRowPath'] ?? '';
                  const id = target.closest<HTMLElement>('[data-worktree-card-id]')?.dataset['worktreeCardId'];
                  const next =
                    event.key === 'Home'
                      ? rows[0]
                      : event.key === 'End'
                        ? rows.at(-1)
                        : event.key === 'ArrowDown' || event.key === 'ArrowUp'
                          ? cycleWorkspace(rows, path, event.key === 'ArrowDown' ? 1 : -1)
                          : undefined;
                  if (!next) return;
                  event.preventDefault();
                  if (event.shiftKey && id) {
                    const nextId = next.button.closest<HTMLElement>('[data-worktree-card-id]')?.dataset['worktreeCardId'];
                    const visible = visibleCardIds();
                    if (nextId)
                      setSelection((prev) => selectCards({ ...prev, anchor: prev.anchor ?? id }, visible, nextId, 'range'));
                  }
                  next.button.focus();
                }}
              >
                {!sections.length && !filtered && hiddenProjects.length > 0 ? (
                  <div className="text-muted-foreground px-3 py-4 text-xs">
                    所有项目都已隐藏，可从下方的“已隐藏的项目”中重新显示
                  </div>
                ) : !sections.length ? (
                  <div className="app-sidebar-empty">
                    <FolderGit2 />
                    <span>{filtered ? '未找到匹配项目' : shell.workspaceBusy ? '正在读取项目…' : '还没有最近项目'}</span>
                    {filtered ? (
                      <Button
                        variant="plain"
                        type="button"
                        className="file-pane-retry"
                        onClick={() => {
                          patchView(noSidebarFilters);
                        }}
                      >
                        清除筛选条件
                      </Button>
                    ) : (
                      <AddProjectMenu>
                        <Button variant="plain" type="button" className="file-pane-retry" disabled={locked}>
                          <FolderOpen />
                          添加项目…
                        </Button>
                      </AddProjectMenu>
                    )}
                  </div>
                ) : (
                  groupedSections.map(([group, members]) => (
                    <div
                      key={group === null ? 'pins' : 'group:' + group}
                      data-project-group={group ?? undefined}
                      className={group ? '[&_.app-project]:pl-2.5' : undefined}
                    >
                      {group ? (
                        <ProjectGroupHeader
                          name={group}
                          expanded={!collapsed.includes('group:' + group)}
                          menuOpen={menu?.kind === 'group' && menu.name === group}
                          toggle={() => {
                            toggleProject('group:' + group);
                          }}
                          onMenu={(point) => setMenu({ kind: 'group', name: group, point })}
                        />
                      ) : null}
                      {(!group || !collapsed.includes('group:' + group)) &&
                        members.map((section) => renderSection(section, members))}
                    </div>
                  ))
                )}
                {catalog.data?.failures.length ? (
                  <div className="text-muted-foreground px-2 py-1 text-xs">
                    <Button
                      variant="plain"
                      className="hover:bg-foreground/5 flex w-full cursor-pointer items-center gap-1 rounded px-1 py-1 text-left"
                      type="button"
                      disabled={catalog.loading}
                      onClick={catalog.refresh}
                      aria-description={catalog.data.failures.join(' · ')}
                    >
                      <RotateCw className="size-3 shrink-0" />
                      <span className="truncate">{catalog.data.failures[0]}</span>
                    </Button>
                  </div>
                ) : null}
              </div>
              {!folded && hiddenProjects.length > 0 ? (
                <HiddenProjects
                  projects={hiddenProjects}
                  meta={projectMeta}
                  marks={marks}
                  show={(path) => setProjectMetadata(path, { hidden: false, hiddenAt: undefined })}
                />
              ) : null}
            </div>
          </>
        )}
      </div>
      {children}
      {jumpOpen ? (
        <WorkspaceJump
          entries={entries}
          view={view}
          catalog={catalog}
          projects={sortedProjects}
          close={() => setJumpOpen(false)}
          activate={activateRow}
          reveal={revealProject}
          remove={removeCards}
        />
      ) : null}
      <Suspense fallback={null}>
        {menu?.kind === 'project' ? <ProjectMenu target={menu} commands={commands} catalog={catalog} close={closeMenu} /> : null}
        {menu?.kind === 'group' ? (
          <ProjectGroupMenu
            target={menu}
            close={closeMenu}
            rename={() => setDialog({ kind: 'rename', name: menu.name })}
            remove={() =>
              setDialog({
                kind: 'delete-group',
                name: menu.name,
                projects: repositories.filter((p) => projectMeta[p.path]?.group === menu.name),
              })
            }
          />
        ) : null}
        {menu?.kind === 'workspace' ? (
          <WorktreeMenu
            target={menu}
            commands={commands}
            catalog={catalog}
            rows={allRows}
            labelFor={labelFor}
            close={closeMenu}
            unread={unreadCards}
            markRead={markRead}
            edit={(row) => setDialog({ kind: 'details', row })}
            open={(row, agent) => void activateRow(row, agent)}
            chooseParent={(row) => setDialog({ kind: 'parent', row, point: menu.point })}
            remove={requestRemove}
            pin={pinRow}
          />
        ) : null}
        {dialog ? (
          <SidebarDialog
            dialog={dialog}
            rows={allRows}
            catalog={catalog}
            labelFor={labelFor}
            layout={layout}
            setLayout={setLayout}
            close={() => setDialog(null)}
          />
        ) : null}
        {removeAction ? (
          <WorktreeDialog
            catalog={catalog}
            action={removeAction}
            active={workspace.path}
            onClose={() => {
              setRemoveAction(null);
              setSelection(emptySelection());
            }}
          />
        ) : null}
      </Suspense>
    </div>
  );
}
