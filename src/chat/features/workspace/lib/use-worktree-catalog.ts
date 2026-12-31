import { lifeKey, lifePreferences, cleanupTargets, draftBlock } from './worktree-life';
import { worktreeCreationAnchor, type WorktreeCreationAnchor } from './worktree-creation';
import { recovery } from '../../chat/lib/recovery-drafts';
import { hostStorageKey } from '../../../shared/lib/remote-window';
import {
  globalVisibilityKey,
  visibilityOptions,
  visibleTree,
  worktreeSources,
  allowsWorkspaceNotification,
  worktreeDetailsKey,
  worktreeDetails,
  setParent,
} from '../../sidebar/lib/sidebar-worktrees';
import { projectMetaKey, projectMetadata } from '../../sidebar/lib/sidebar-projects';
import { branchSettingsKey, readBranchSettings, worktreeBranchOptions, type PickedBranch } from './worktree-naming';
import { readSidebarPreference, useSidebarPreferences } from '../../../shared/lib/use-sidebar-preferences';
import { createContext, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { isMyGo } from 'mygo-runtime';
import { AppService, events, type WorkspaceBoard, type WorkspaceColumn, type WorkspaceStatus } from '@/mygo';
import { useShellFields } from '@/chat/store';
import {
  boardPreferences,
  orderedCards,
  projectCards,
  removalBlock,
  removalIssue,
  removalPlan,
  type BoardCard,
  type BoardPreferences,
  type BoardProject,
} from './workspace-board';

const preferencesKey = hostStorageKey('work-workspace-board');
function loadPreferences() {
  try {
    return boardPreferences(JSON.parse(localStorage.getItem(preferencesKey) ?? 'null'));
  } catch {
    return boardPreferences();
  }
}
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
type Catalog = { request: string; boards: WorkspaceBoard[]; columns: WorkspaceColumn[]; failures: string[] };

export function useWorktreeCatalog() {
  const { shell, actions } = useShellFields(
    'workspace',
    'automationPage',
    'pluginPage',
    'gitBusy',
    'settingsOpen',
    'sidebarBody',
    'sidebarOpen',
    'workspaceActivity',
    'workspaceBusy',
    'workspaceView',
  );
  const { workspace } = shell;
  const [details, updateDetails] = useSidebarPreferences(worktreeDetailsKey, worktreeDetails);
  const [projectMeta, updateProjectMeta] = useSidebarPreferences(projectMetaKey, projectMetadata);
  const [globalVisibility, updateGlobalVisibility] = useSidebarPreferences(globalVisibilityKey, visibilityOptions);
  const [open, setOpen] = useState(false);
  const [creation, setCreation] = useState<{
    path: string;
    status: string;
    parent?: BoardCard;
    initialBranch?: string;
    anchor: WorktreeCreationAnchor;
  } | null>(null);
  const [settings, setPreferences] = useState(loadPreferences);
  const latestSettings = useRef(settings);
  const [columnError, setColumnError] = useState('');
  const [version, setVersion] = useState(0);
  const [snapshot, setSnapshot] = useState<Catalog>();
  const [writing, setWriting] = useState(false);
  const pending = useRef(false);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  const close = useCallback(() => {
    setOpen(false);
    document.querySelector<HTMLButtonElement>('[data-workspace-board-trigger]')?.focus({ preventScroll: true });
  }, []);
  if (
    open &&
    (shell.settingsOpen || shell.automationPage || shell.pluginPage || shell.sidebarBody === 'activity' || !shell.sidebarOpen)
  )
    setOpen(false);
  const toggle = () => {
    if (open) close();
    else {
      setOpen(true);
      refresh();
    }
  };
  const projects = useMemo(() => {
    const rows: BoardProject[] = workspace.recent.map((project) =>
      project.path === workspace.path ? { ...project, branch: workspace.branch } : project,
    );
    return rows.filter((project) => project.branch);
  }, [workspace.branch, workspace.path, workspace.recent]);
  const paths = JSON.stringify(projects.map((row) => row.path));
  const starting = shell.workspaceView === 'starting';
  const updatedAt = useRef(0);
  // Switching between known checkouts does not change their inventory.
  const request = JSON.stringify([projects, version]);
  useEffect(() => {
    if (!isMyGo() || starting || shell.workspaceBusy || writing || request === snapshot?.request) return;
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      const boards: WorkspaceBoard[] = [];
      const failures: string[] = [];
      const order: string[] = JSON.parse(paths);
      const remaining = order.slice();
      // Bound concurrent Git scans, and avoid rescanning a repository once
      // its listed worktrees already cover another registered directory.
      const scan = async () => {
        while (!signal.aborted && remaining.length) {
          const path = remaining.shift();
          if (!path || boards.some((board) => board.worktrees.some((tree) => tree.path === path))) continue;
          try {
            const board = await AppService.listWorktrees.with({ signal })(path);
            if (board.repositoryPath === path) boards.push(board);
          } catch (error) {
            failures.push(`${path.split(/[\\/]/).at(-1)}：${message(error)}`);
          }
        }
      };
      const [, , columns] = await Promise.all([
        scan(),
        scan(),
        AppService.workspaceColumns
          .with({ signal })()
          .catch((cause) => {
            failures.push(`工作树状态：${message(cause)}`);
            return [];
          }),
      ]);
      if (signal.aborted) return;
      boards.sort((a, b) => order.indexOf(a.repositoryPath) - order.indexOf(b.repositoryPath));
      if (boards.some((board) => board.worktrees.some((tree) => !columns.some((column) => column.id === tree.status)))) {
        failures.push('看板状态已变化，请刷新后重试');
      }
      updatedAt.current = performance.now();
      setSnapshot({ request, boards, columns, failures });
    };
    void load();
    return () => controller.abort();
  }, [request, paths, starting, shell.workspaceBusy, writing, snapshot?.request]);
  useEffect(() => {
    const syncPreferences = (event: StorageEvent) => {
      if (event.key !== preferencesKey && event.key !== null) return;
      latestSettings.current = loadPreferences();
      setPreferences(latestSettings.current);
    };
    window.addEventListener('storage', syncPreferences);
    const onFocus = () => {
      if (performance.now() - updatedAt.current > 3000) refresh();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('storage', syncPreferences);
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);
  // Keep confirmed rows mounted during navigation. projectCards drops unregistered
  // paths. Mutations still wait for the current request and Go revalidates IDs.
  const data = snapshot;
  const columns = data?.columns ?? [];
  const labels: Record<string, string> = Object.fromEntries(columns.map(({ id, label }) => [id, label]));
  const preferences = { ...settings, lanes: columns.map((column) => column.id), labels };
  const { cards: unordered, byPath } = useMemo(() => projectCards(projects, data?.boards ?? []), [projects, data]);
  const allCards = useMemo(() => orderedCards(unordered, settings.order), [unordered, settings.order]);
  const sources = useMemo(
    () => worktreeSources(allCards, projectMeta, globalVisibility),
    [allCards, projectMeta, globalVisibility],
  );
  const cards = useMemo(
    () =>
      allCards.filter((card) =>
        visibleTree(
          card,
          details[card.id],
          projectMeta[card.repository.path]?.visibility ?? { roots: [], enabled: {} },
          globalVisibility,
          sources.get(card.id) ?? 'other',
        ),
      ),
    [allCards, details, projectMeta, globalVisibility, sources],
  );
  const notifyTurn = useEffectEvent((event: Event) => {
    const { path, tabId, failed } = (event as CustomEvent<{ path: string; tabId: string; failed: boolean }>).detail;
    if (!allowsWorkspaceNotification(path, byPath.get(path), details, projectMeta, cards)) return;
    void AppService.notifyWorkspaceTurn(path, tabId, failed).catch(() => {});
  });
  const revealTurn = useEffectEvent(async (tabId: string) => {
    for (const [path, activity] of shell.workspaceActivity) {
      const target = activity.agents.find((agent) => agent.tabId === tabId);
      if (!target) continue;
      if (path !== workspace.path && !(await actions.openProject(path))) return;
      actions.closeSettings();
      actions.activateTab(target.groupId, tabId);
      actions.revealActiveWorkspace();
      setOpen(false);
      return;
    }
  });
  useEffect(() => {
    if (!isMyGo()) return;
    const off = events.workspaceNotificationClicked.on((id) => {
      void revealTurn(id);
    });
    const onTurn = (event: Event) => notifyTurn(event);
    window.addEventListener('work:workspace-turn', onTurn);
    return () => {
      off();
      window.removeEventListener('work:workspace-turn', onTurn);
    };
  }, []);
  const loading = isMyGo() && request !== data?.request;
  const locked = shell.workspaceBusy || shell.gitBusy || writing;
  const requestCreation = (
    path = workspace.path,
    lane?: string,
    parent?: BoardCard,
    initialBranch?: string,
    trigger?: HTMLElement,
  ) => {
    if (locked || pending.current) return;
    if (!projects.length) {
      void actions.chooseProject();
      return;
    }
    const status = columns.find((column) => column.id === (lane ?? 'in-progress'))?.id ?? columns[0]?.id ?? '';
    if (!loading && (!cards.length || !status)) return actions.notifyToast(data?.failures[0] ?? '没有可用的 Git 仓库');
    setCreation({
      path,
      status,
      anchor: worktreeCreationAnchor(trigger),
      ...(parent ? { parent } : {}),
      ...(initialBranch ? { initialBranch } : {}),
    });
  };
  const save = (patch: Partial<BoardPreferences>) => {
    const next = boardPreferences({ ...latestSettings.current, ...patch });
    latestSettings.current = next;
    setPreferences(next);
    try {
      localStorage.setItem(preferencesKey, JSON.stringify(next));
    } catch {
      actions.notifyToast('看板设置仅在本次窗口有效');
    }
  };
  const pin = (items: BoardCard[], pinned: boolean) => {
    const ids = new Set(latestSettings.current.pinned);
    for (const item of items) {
      if (pinned) ids.add(item.id);
      else ids.delete(item.id);
    }
    save({ pinned: [...ids] });
  };
  const mutate = async (operation: () => Promise<void>, needsScan = true) => {
    if (pending.current || locked || loading) throw new Error('工作区正在更新或有任务运行，请稍后再试');
    pending.current = true;
    setWriting(true);
    try {
      await operation();
    } finally {
      pending.current = false;
      setWriting(false);
      if (needsScan) refresh();
    }
  };
  const updateColumns = async (next: WorkspaceColumn[]) => {
    setColumnError('');
    try {
      await mutate(async () => {
        await AppService.updateWorkspaceColumns(columns, next);
        if (next.length >= columns.length) {
          setSnapshot((current) => (current === data && current ? { ...current, columns: next } : current));
        }
      }, next.length < columns.length);
    } catch (error) {
      setColumnError(message(error));
      refresh();
    }
  };
  const activate = async (card: BoardCard) => {
    if (locked || pending.current) return;
    const selected = card.registeredPath === workspace.path || (await actions.openWorktree(card.repository.path, card.id));
    if (selected) {
      actions.enterWorkspace();
      if (open) close();
    }
    return selected;
  };
  const move = async (items: BoardCard[], status: WorkspaceStatus, order?: string[]) => {
    if (!items.length || locked || pending.current || loading) return;
    const changed = items.filter((card) => card.status !== status);
    if (!changed.length) {
      if (order && order !== settings.order) save({ order });
      return;
    }
    try {
      await mutate(async () => {
        const groups = new Map<string, string[]>();
        for (const card of changed) {
          const path = card.repository.path;
          const ids = groups.get(path) ?? [];
          ids.push(card.id);
          groups.set(path, ids);
        }
        if ([...groups.values()].some((ids) => ids.length > 100)) throw new Error('每个仓库一次最多移动 100 张卡片');
        const previous = new Map(changed.map((card) => [card.id, card.status]));
        const confirmed = new Set<string>();
        const preview = (rollback = false) => {
          const updating = new Set([...previous.keys()].filter((id) => !confirmed.has(id)));
          setSnapshot(
            (current) =>
              current && {
                ...current,
                boards: current.boards.map((board) => ({
                  ...board,
                  worktrees: board.worktrees.map((tree) =>
                    updating.has(tree.id) ? { ...tree, status: rollback ? previous.get(tree.id)! : status } : tree,
                  ),
                })),
              },
          );
        };
        // Commit the visual move with pointer release, then reconcile with Git.
        if (order) save({ order });
        preview();
        let moved = 0;
        for (const [path, ids] of groups) {
          try {
            await AppService.moveWorktrees(path, ids, status);
            ids.forEach((id) => confirmed.add(id));
          } catch (error) {
            if (order) save({ order: settings.order });
            preview(true);
            throw new Error(`${moved ? `已移动 ${moved} 项；` : ''}${message(error)}`, { cause: error });
          }
          moved += ids.length;
        }
      });
    } catch (error) {
      actions.notifyToast(message(error));
    }
  };
  const create = (
    path: string,
    name: string,
    base: string,
    status: WorkspaceStatus,
    enter = false,
    parent?: BoardCard,
    pick: PickedBranch | null = null,
  ) =>
    mutate(async () => {
      if (
        parent &&
        !allCards.some(
          (row) => row.id === parent.id && row.path === parent.path && row.repository.path === parent.repository.path,
        )
      )
        throw new Error('父工作树已变化，请刷新后重试');
      const { branchPrefix, branchPrefixCustom } = readSidebarPreference(branchSettingsKey, readBranchSettings);
      const created = await AppService.createWorkspaceWorktree(path, {
        name,
        baseRef: base,
        status,
        branchPrefix,
        branchPrefixCustom,
        ...(parent ? { parentId: parent.id } : {}),
        ...worktreeBranchOptions(name, pick),
      });
      // Keep the newly registered checkout under its repository while the next
      // Git scan runs, including when navigation resolves before that scan.
      setSnapshot(
        (current) =>
          current && {
            ...current,
            boards: current.boards.map((board) =>
              board.repositoryPath === path && !board.worktrees.some((tree) => tree.id === created.id)
                ? { ...board, worktrees: [...board.worktrees, created] }
                : board,
            ),
          },
      );
      updateDetails((previous) => {
        const next = {
          ...previous,
          [created.id]: { created: true, baseRef: base.startsWith('refs/') ? base : 'refs/heads/' + base },
        };
        return parent ? setParent(next, [created.id], parent.id) : next;
      });
      if (enter && (await actions.openWorktree(path, created.id))) {
        actions.enterWorkspace();
        actions.revealActiveWorkspace();
      } else await actions.refreshWorkspace();
    });
  const [life, saveLife] = useSidebarPreferences(lifeKey, lifePreferences);
  const block = (card: BoardCard) =>
    (life.keep.includes(card.id) ? '已标记保留' : undefined) ??
    (card.registeredPath === workspace.path ? '窗口正在使用此工作树' : removalBlock(card)) ??
    actions.worktreeRemovalBlock(card.path) ??
    (card.registeredPath ? actions.worktreeRemovalBlock(card.registeredPath) : undefined);
  const remove = (targets: BoardCard[]) =>
    mutate(async () => {
      const issue = removalIssue(targets, allCards, block);
      if (issue) throw new Error(issue);
      await AppService.preflightWorktrees(cleanupTargets(targets));
      const verify = (card: BoardCard) => {
        const reason = readSidebarPreference(lifeKey, lifePreferences).keep.includes(card.id)
          ? '已标记保留'
          : (block(card) ?? draftBlock(card, recovery.list()));
        if (reason) throw new Error(card.name + ' · ' + reason);
      };
      targets.forEach(verify);
      const removed = new Set<string>();
      try {
        // Descendants first. A failure stops the batch; never retry a destructive call.
        for (const card of removalPlan(targets)) {
          verify(card);
          await AppService.removeWorktree(card.repository.path, card.id, card.removalKey);
          removed.add(card.id);
        }
      } catch (cause) {
        throw new Error(`${removed.size ? `已移除 ${removed.size} 项；` : ''}${message(cause)}`, { cause });
      } finally {
        if (removed.size) {
          updateDetails((previous) => {
            const next = { ...previous };
            for (const id of removed) delete next[id];
            return setParent(
              next,
              Object.keys(next).filter((id) => removed.has(next[id]?.parent ?? '')),
            );
          });
          save({
            pinned: latestSettings.current.pinned.filter((id) => !removed.has(id)),
            order: latestSettings.current.order.filter((id) => !removed.has(id)),
          });
        }
        await actions.refreshWorkspace();
      }
    });
  return {
    open,
    creation:
      creation && !creation.status && columns.length
        ? { ...creation, status: columns.find((column) => column.id === 'in-progress')?.id ?? columns[0]!.id }
        : creation,
    requestCreation,
    dismissCreation: () => setCreation(null),
    close,
    toggle,
    refresh,
    cards,
    allCards,
    sources,
    details,
    updateDetails,
    projectMeta,
    updateProjectMeta,
    globalVisibility,
    updateGlobalVisibility,
    byPath,
    data,
    columns,
    columnError,
    updateColumns,
    preferences,
    save,
    loading,
    locked,
    writing,
    activate,
    move,
    create,
    remove,
    pin,
    life,
    saveLife,
    block,
  };
}

export type WorktreeCatalog = ReturnType<typeof useWorktreeCatalog>;

export const WorktreeCatalogContext = createContext<WorktreeCatalog | null>(null);
