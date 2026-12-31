import { useSyncExternalStore } from 'react';
import type { ActionPopoverAnchor } from '../shared/lib/action-popover';
import { desktopDraft } from './workspace/desktop-draft';
import { isMyGo } from 'mygo-runtime';
import {
  PluginService,
  type Manifest,
  type PluginInstall,
  type PluginRef,
  type PluginSnapshot,
  type SlashCatalog,
} from '../../mygo';
import type { panelAutomation, panelBuild, TaskDestination } from './panels/panel-task';
import { isRemote } from '../shared/lib/remote-window';
import { sessionCommands, type SlashItem, type SlashTrigger } from '../features/composer/lib/slash-picker';
import type { AgentId } from '../types';
import {
  contributionKey,
  contributions,
  hasAuthorization,
  isRead,
  readOnlyCatalog,
  slashExtensions,
  type ChatExtension,
  type Extension,
} from './model';

export const localPlugins = () => isMyGo() && !isRemote && !/Android|iPhone|iPad|iPod/.test(navigator.userAgent);
export const pluginError = (error: unknown) => (error instanceof Error ? error.message : String(error));
type State = {
  snapshot: PluginSnapshot | null;
  error: string;
  panel?: Extension | undefined;
  lastCatalog?: PluginSnapshot | undefined;
};
export function selectPanel(key: string) {
  const panel = contributions(state.snapshot, 'panels').find((p) => contributionKey(p.manifest, p.item) === key);
  if (panel === state.panel) return false;
  state = { ...state, panel };
  listeners.forEach((fn) => fn());
  return true;
}
export const hasSelectedPanel = () => !!state.panel;
let state: State = { snapshot: null, error: '' },
  generation = 0;
const listeners = new Set<() => void>();
export function subscribePlugins(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
const read = () => state;
export const usePlugins = () => useSyncExternalStore(subscribePlugins, read);
export function getPlugins() {
  return state.snapshot;
}

// Access covers all registered Work projects. Restoring a revoked permission
// still binds the release and window selection to reject stale requests.
export async function grantPluginAccess(scope: PluginRef, capabilities: string[]) {
  const current = () => {
    const snapshot = getPlugins();
    const install = snapshot?.installed.find((i) => i.current.manifest.key === scope.key);
    if (
      !snapshot ||
      snapshot.epoch !== scope.epoch ||
      snapshot.identity !== scope.identity ||
      snapshot.project !== scope.project ||
      !install?.enabled ||
      install.current.manifest.hash !== scope.hash ||
      install.current.manifest.problems.length
    )
      throw new Error('插件或项目已变化，请重新核对权限');
    return install;
  };
  const install = current();
  if (capabilities.some((cap) => !isRead(cap) || !install.current.manifest.capabilities.includes(cap)))
    throw new Error('此权限不支持统一授权');
  try {
    for (const cap of new Set(capabilities)) {
      if (!hasAuthorization(current(), cap)) await PluginService.grant(scope, cap, true);
    }
  } finally {
    // On partial success a retry requests only the missing grants.
    await refreshPlugins();
  }
  const updated = current();
  if (capabilities.some((cap) => !hasAuthorization(updated, cap))) throw new Error('未能确认统一授权，请重试');
}
export function clearPluginTheme(notify: (message: string) => void) {
  const theme = contributions(state.snapshot, 'themes').find(
    ({ item, manifest }) => contributionKey(manifest, item) === state.snapshot?.selected['themes'],
  );
  if (!theme || !localPlugins()) return;
  void PluginService.select(theme.manifest.key, theme.manifest.hash, 'themes', '')
    .then(refreshPlugins)
    .catch((e) => notify(pluginError(e)));
}
// A plugins-changed event can overtake the refresh that follows StartWorker.
// Wait for the snapshot that actually reached the store before using a Worker.
let latestRefresh: Promise<PluginSnapshot | null> = Promise.resolve(null);
export function refreshPlugins() {
  if (!localPlugins()) return Promise.resolve(null);
  latestRefresh = loadPlugins(++generation);
  return latestRefresh;
}
async function loadPlugins(current: number): Promise<PluginSnapshot | null> {
  // List only reads local data. Catalog downloads run separately and can take
  // as long as needed without blocking the first view or the retry control.
  const request = new AbortController();
  const timeout = setTimeout(() => request.abort(), 15000);
  try {
    const snapshot = await PluginService.list.with({ signal: request.signal })();
    if (!Array.isArray(snapshot.installed) || !Array.isArray(snapshot.catalogs) || !Array.isArray(snapshot.bundles))
      throw new Error('插件服务不可用');
    if (current === generation) {
      const old = state.panel;
      const panel =
        old &&
        snapshot.epoch === state.snapshot?.epoch &&
        snapshot.project === state.snapshot.project &&
        snapshot.identity === state.snapshot.identity
          ? contributions(snapshot, 'panels').find(
              (p) => p.manifest.key === old.manifest.key && p.manifest.hash === old.manifest.hash && p.item.id === old.item.id,
            )
          : undefined;
      state = { snapshot, error: '', panel };
    }
    return current === generation ? snapshot : latestRefresh;
  } catch (cause) {
    if (current === generation) {
      const lastCatalog = state.snapshot ? readOnlyCatalog(state.snapshot) : state.lastCatalog;
      const error = request.signal.aborted ? '读取本机插件超时，请重试。' : pluginError(cause) || '插件服务暂时不可用';
      state = { snapshot: null, error, lastCatalog };
    }
    return current === generation ? null : latestRefresh;
  } finally {
    clearTimeout(timeout);
    if (current === generation) {
      desktopDraft.invalidate(state.snapshot);
      listeners.forEach((fn) => fn());
    }
  }
}
// A page and a side panel can share a Worker, but a new installation or workspace cannot.
type WorkerStart = { activation: Promise<boolean> };
const workerStarts = new Map<string, WorkerStart>();
// Loading indicators don't change the registry. Keep editor and history subscribers idle.
const workerStartListeners = new Set<() => void>();
function subscribeWorkerStarts(listener: () => void) {
  workerStartListeners.add(listener);
  return () => workerStartListeners.delete(listener);
}
function workerKey({ key, hash, project, identity, epoch }: PluginRef) {
  return JSON.stringify([key, hash, project, identity, epoch]);
}
export function useWorkerStarting(scope: PluginRef | null) {
  const key = scope && workerKey(scope);
  return useSyncExternalStore(subscribeWorkerStarts, () => !!key && workerStarts.has(key));
}
async function activateWorker(scope: PluginRef, token = '') {
  try {
    await PluginService.startWorker(scope, token);
  } finally {
    // Even a failed activation may have recorded trust or briefly appeared as running.
    await refreshPlugins();
  }
  const current = getPlugins();
  if (!current || current.project !== scope.project || current.identity !== scope.identity || current.epoch !== scope.epoch)
    return false;
  const live = current.installed.find((i) => i.current.manifest.key === scope.key && i.current.manifest.hash === scope.hash);
  if (!live?.enabled || live.current.manifest.problems.length) return false;
  if (!live.running) throw new Error('插件未启动，请重试');
  return true;
}
// Only the explicit confirmation in the plugin details can request a new
// one-use approval. Opening a panel or changing projects never restores trust.
export async function restoreWorkerTrust(scope: PluginRef) {
  const request = await PluginService.review(scope, { kind: 'worker' });
  return activateWorker(scope, request.id);
}
export async function ensureWorkerStarted(scope: PluginRef, install: PluginInstall) {
  if (!install.trusted) throw new Error('Worker 信任已撤销。请在插件详情中确认后重新启动。');
  const key = workerKey(scope);
  const activation = workerStarts.get(key)?.activation;
  if (activation) return activation;
  if (install.running) return true;

  const start: WorkerStart = { activation: activateWorker(scope) };
  workerStarts.set(key, start);
  workerStartListeners.forEach((fn) => fn());
  try {
    return await start.activation;
  } finally {
    if (workerStarts.get(key) === start) {
      workerStarts.delete(key);
      workerStartListeners.forEach((fn) => fn());
    }
  }
}

export type TaskIntent = {
  kind: 'task';
  text: string;
  message: boolean;
  groupId: string;
  project: string;
  destination?: TaskDestination;
  scope?: PluginRef;
} & ChatExtension;
export type DocumentIntent = { kind: 'open' | 'create'; path: string; anchor?: ActionPopoverAnchor } & Extension;
export type ActionIntent = ReturnType<typeof panelAutomation>;
export type BuildIntent = ReturnType<typeof panelBuild>;
export type PluginIntent =
  | ActionIntent
  | BuildIntent
  | TaskIntent
  | ({ kind: 'command' | 'panel' | 'page' } & Extension)
  | DocumentIntent
  | { kind: 'worker'; manifest: Manifest };
type HostIntent = PluginIntent | { kind: 'market'; search?: string };
let receiver: ((intent: HostIntent) => boolean) | null = null;
export function onPluginIntent(fn: (intent: HostIntent) => boolean) {
  receiver = fn;
  return () => {
    if (receiver === fn) receiver = null;
  };
}
export function requestPlugin(intent: HostIntent) {
  const accepted = localPlugins() && receiver?.(intent);
  if (
    !accepted &&
    (intent.kind === 'build' ||
      intent.kind === 'pluginAutomation' ||
      (intent.kind === 'task' && (intent.destination || intent.scope)))
  )
    throw new Error('请先关闭当前任务窗口再试');
}
const catalogs = new Map<string, SlashCatalog>();
export function rememberAgentCommands(agent: AgentId, path: string, catalog: SlashCatalog) {
  if (catalog.agent !== agent) return;
  if (catalogs.size > 32) catalogs.clear();
  catalogs.set(agent + '\0' + path, catalog);
}
function pluginSlash(
  agent: AgentId,
  path: string,
  snapshot: PluginSnapshot | null,
  live?: SlashCatalog | null,
  catalog?: SlashCatalog,
) {
  return slashExtensions(
    snapshot,
    sessionCommands(agent).flatMap((c) => [c.name, ...(c.aliases ?? [])]),
    catalog ?? catalogs.get(agent + '\0' + path),
    live?.agent === agent ? live : null,
  );
}
export function pluginSlashRows(
  agent: AgentId,
  path: string,
  snapshot: PluginSnapshot | null,
  trigger: SlashTrigger,
  live?: SlashCatalog | null,
  catalog?: SlashCatalog,
): SlashItem[] {
  if (!trigger.dispatchable || !snapshot || snapshot.project !== path) return [];
  const q = trigger.query.toLowerCase();
  return pluginSlash(agent, path, snapshot, live, catalog).flatMap(({ manifest, task, qualified, aliases }) => {
    const alias = aliases.find((name) => name.startsWith(q)) ?? aliases.find((name) => name.includes(q)) ?? aliases[0]!;
    const rank =
      alias === q
        ? 0
        : alias.startsWith(q)
          ? 1
          : alias.includes(q) || task.title.toLowerCase().includes(q) || qualified.includes(q)
            ? 2
            : Infinity;
    if (!Number.isFinite(rank)) return [];
    return [
      {
        kind: 'command' as const,
        id: qualified,
        name: qualified,
        token: '/' + alias,
        description: task.title,
        argumentHint: '[任务内容]',
        annotation: '插件 · ' + manifest.name,
        rank,
        aliases,
        host: true,
      },
    ];
  });
}
export function runPluginSlash(
  agent: AgentId,
  path: string,
  groupId: string,
  name: string,
  text: string,
  live: SlashCatalog | null,
) {
  if (!localPlugins() || !state.snapshot || state.snapshot.project !== path) return false;
  const match = pluginSlash(agent, path, state.snapshot, live).find((c) => c.qualified === name || c.aliases.includes(name));
  if (!match) return false;
  requestPlugin({ kind: 'task', manifest: match.manifest, task: match.task, text, message: false, groupId, project: path });
  return true;
}
