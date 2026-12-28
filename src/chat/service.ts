import {
  AppService as local,
  RemoteService,
  type ProjectAdmission,
  type TurnRequest,
  type TurnUpdate,
  type TurnResult,
} from '../mygo';
import type { CallOptions, Channel } from 'mygo-runtime';
import { isRemote, hostStorageKey } from './lib/remote-window';

export * from '../mygo';

// Desktop-only operations intentionally stay in the current WebView. All
// other calls go to the pinned host or fail. Never retry a rejected remote
// operation against the client machine.
const clientOnly = new Set<keyof typeof local>([
  'info',
  'exportMetrics',
  'appUpdateStatus',
  'checkForAppUpdates',
  'setAppUpdateChecks',
  'setAppUpdateDownloads',
  'setWindowCloseState',
  'resolveEditorClose',
  'copyPreviewImage',
  'savePreviewImage',
  'dictationCapability',
  'startDictation',
  'nextDictationEvent',
  'finishDictation',
  'cancelDictation',
]);

const turns = new WeakMap<AbortSignal, string>();
// Persist only completed task IDs. If the client disappears before the
// final packet, the next window must still discover and replay that turn.
const receiptsKey = hostStorageKey('turn-receipts');
const subscribed = new Set<string>();
function receipts(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(receiptsKey) ?? '[]');
    if (Array.isArray(value)) return value.filter((id): id is string => typeof id === 'string').slice(-64);
  } catch {
    /* Storage can be locked. Replaying a result is read-only. */
  }
  return [];
}
export function needsSubscription(id: string, done: boolean) {
  return !subscribed.has(id) && (!done || !receipts().includes(id));
}
function acknowledge(id: string) {
  try {
    localStorage.setItem(receiptsKey, JSON.stringify([...receipts().filter((r) => r !== id), id].slice(-64)));
  } catch {
    /* optional */
  }
}
async function watchTurn(signal: AbortSignal | undefined, id: string, listen: () => Promise<TurnResult>) {
  if (signal) turns.set(signal, id);
  subscribed.add(id);
  try {
    const result = await listen();
    if (!signal?.aborted) acknowledge(id);
    if (result.remoteFailure) throw new Error(result.remoteFailure);
    return result;
  } finally {
    subscribed.delete(id);
    if (signal) turns.delete(signal);
  }
}
export function resumeRemoteTurn(signal: AbortSignal, id: string, out: Channel<TurnUpdate>) {
  return watchTurn(signal, id, () => RemoteService.resumeTurn.with({ signal })(id, out));
}
export function stopRemoteTurn(signal: AbortSignal) {
  const task = turns.get(signal);
  if (task) return RemoteService.stopTurn(task).then(() => acknowledge(task));
  return Promise.resolve();
}
function route(method: keyof typeof local) {
  if (clientOnly.has(method)) return local[method];
  if (method === 'watchWorkspaceDirectory') return RemoteService.watchWorkspaceDirectory;
  const call =
    (options: CallOptions = {}) =>
    async (...args: unknown[]) => {
      if (
        /Orchestration|^(answerWorker|setWorkerDisposition|installWorkerGuide)$/.test(method) &&
        !['listOrchestrations', 'readOrchestration', 'readOrchestrationSetup'].includes(method)
      ) {
        throw new Error('编排仅支持本机。请返回本地主机后再操作。');
      }
      if (method === 'terminalAttach') {
        const id = args[0] as string;
        await RemoteService.terminalAttach.with(options)(id, args[1] as Channel<string>);
        if (!options.signal?.aborted) acknowledge(id);
        return;
      }
      if (method === 'chat') {
        const task = crypto.randomUUID();
        return watchTurn(options.signal, task, () =>
          RemoteService.chat.with(options)(task, args[0] as TurnRequest, args[1] as Channel<TurnUpdate>),
        );
      }
      if (method === 'claimAutomationTerminal') return { runId: '' };
      if (method === 'admitWorkspaceProjects') {
        const req = args[0] as ProjectAdmission;
        if (req.kind !== 'browse' || req.paths.length !== 1 || !req.paths[0]) throw new Error('请指定一个远程项目目录');
        const workspace = await RemoteService.addProject.with(options)(req.paths[0]);
        return { workspace, conflict: '', suggestedName: '', otherRepository: false };
      }
      if (method === 'watchAutomationTerminal') throw new Error('请在远程主机上进行此操作');
      const value = await RemoteService.call.with(options)(method, JSON.stringify(args));
      if (method === 'terminalClose') acknowledge(args[0] as string);
      return JSON.parse(value) as unknown;
    };
  return Object.assign(call(), { with: call });
}

// The public interface always comes from the generated MyGo client. Build a
// separate object per remote WebView without mutating the generated bindings.
export const AppService: typeof local = isRemote
  ? (Object.fromEntries((Object.keys(local) as (keyof typeof local)[]).map((method) => [method, route(method)])) as typeof local)
  : local;
