import { isMyGo } from 'mygo-runtime';
import type {
  AcceptanceFile,
  AppService,
  CodexResume,
  Device,
  OrchestrationSummary,
  PairingLink,
  RemoteTask,
  SessionMessagePreview,
  SessionRecord,
  Status,
  TurnRequest,
  TurnResult,
  TurnUpdate,
  WorkerExchange,
  Workspace,
} from '../../../mygo';
export type MobileWorker = {
  id: string;
  index: number;
  dispatch: string;
  agent: string;
  status: string;
  held?: boolean;
  done: boolean;
  dependencies?: number[];
  files?: AcceptanceFile[];
  pending?: WorkerExchange;
  output: string;
  error: string;
};
export type MobileRuns = {
  grant: string;
  revision: number;
  runs?: OrchestrationSummary[];
  workers?: MobileWorker[];
  summary?: string;
  received?: boolean;
  failure?: string;
};

type BuiltIn = Pick<
  typeof AppService,
  | 'workspace'
  | 'selectWorkspace'
  | 'workspaceDetails'
  | 'gitHistory'
  | 'readCommitDiff'
  | 'readBranchDiff'
  | 'listWorkspaceDirectory'
  | 'readEditorDocument'
  | 'saveEditorText'
  | 'readWorkspaceDiff'
  | 'stageChange'
  | 'stageSelectedChanges'
  | 'reviewGitChanges'
  | 'applyGitChanges'
  | 'generateCommitMessage'
  | 'commitChanges'
  | 'catalog'
  | 'searchWorkspaceContent'
  | 'terminalStart'
  | 'terminalWrite'
  | 'terminalResize'
  | 'terminalClose'
>;
export type Batch = {
  Prompt?: string;
  History?: SessionMessagePreview[];
  Next: number;
  Gap: boolean;
  Data: string;
  Updates: TurnUpdate[] | null;
  Done: boolean;
  Result: TurnResult;
  Failure: string;
};
export type TaskState = {
  id: string;
  status: 'running' | 'pending' | 'completed' | 'stopped' | 'stopping' | 'failed';
  approvalId?: string;
  changeCount: number;
  changeRevision: number;
};
export type TaskChange = {
  id: string;
  path: string;
  kind: 'added' | 'deleted' | 'modified';
  added: number;
  removed: number;
  hasPatch: boolean;
  truncated?: boolean;
  patch?: string;
};
export type TaskChanges = { changes: TaskChange[]; truncated: boolean };
export type DesktopChat = RemoteTask & { conversation: string; state: TaskState; effort?: string };
export type DesktopChats = { revision: number; chats?: DesktopChat[]; grant?: string };
export type StateUpdate = {
  revision: number;
  states?: TaskState[];
  desktopRevision?: number;
  desktop?: Record<string, { running: number; pending: number }>;
};
export type SessionRef = Pick<SessionRecord, 'id' | 'agent' | 'filePath' | 'updatedAt'>;
export type HostSession = SessionRef & Pick<SessionRecord, 'title' | 'model'>;
export type HostTranscript = {
  version: string;
  messages: SessionMessagePreview[];
  truncated: boolean;
  model: string;
  effort: string;
  resume?: CodexResume;
};
export type ChatRequest = TurnRequest & {
  desktopTurn?: string;
  parentTurn?: string;
  session?: SessionRef;
  sessionVersion?: string;
};
export const unsupported = (error: unknown) => /远程窗口不支持此操作|手机端不支持此操作/.test(message(error));
type Methods = BuiltIn & {
  desktopChats(path: string): Promise<DesktopChats>;
  readDesktopTurn(path: string, id: string, after: number): Promise<Batch>;
  controlDesktopTurn(path: string, id: string, grant: string, action: 'allow' | 'deny' | 'stop', approval: string): Promise<void>;
  mobileSessionHistory(path: string, depth: number): Promise<{ records: HostSession[]; more: boolean }>;
  mobileSessionDetail(path: string, ref: SessionRef): Promise<HostTranscript>;
  mobileRuns(project: string, id: string, receipt: string): Promise<MobileRuns>;
  mobileAction(op: {
    project: string;
    id: string;
    run: string;
    revision: number;
    grant: string;
    worker: string;
    dispatch: string;
    exchange: string;
    action: string;
    answer: string;
  }): Promise<void>;
  watchTaskStates(revision: number): Promise<StateUpdate>;
  readTaskChanges(id: string, changeId: string): Promise<TaskChanges>;
  resolveTurnApproval(id: string, allow: boolean): Promise<void>;
  addProject(path: string): Promise<Workspace>;
  tasks(): Promise<RemoteTask[]>;
  startTurn(id: string, request: ChatRequest): Promise<void>;
  stopTurn(id: string): Promise<void>;
  readTurn(id: string, after: number): Promise<Batch>;
  terminalOutput(id: string, after: number): Promise<Batch>;
};
export type Preview = { device: Device; relay: string; kind: 'invite' | 'grant'; expires: number };
export type Call = <K extends keyof Methods>(
  method: K,
  ...args: Parameters<Methods[K]>
) => Promise<Awaited<ReturnType<Methods[K]>>>;
type Request = {
  action: string;
  host?: string;
  generation?: number;
  revision?: number;
  link?: string;
  name?: string;
  method?: string;
  args?: unknown[];
};
export class UnknownOutcome extends Error {}
type Listener = (result: { value?: unknown; error?: string; unknownOutcome?: boolean }) => void;

export function connect(progress: (percent: number) => void, changed?: () => void) {
  // A WKWebView can ask the host for its WebCrypto master key even with an
  // ephemeral session. Check before creating the worker, including on retry.
  if (
    isMyGo() ||
    window !== window.top ||
    (window as Window & { webkit?: { messageHandlers?: unknown } }).webkit?.messageHandlers
  ) {
    throw new Error('请用独立的 Safari 或 Chrome 浏览器打开手机页面。应用内窗口不会读取或保存配对身份。');
  }
  if (!window.isSecureContext || location.protocol !== 'https:' || !('subtle' in crypto) || !('WebAssembly' in window)) {
    throw new Error('请使用最新版 Safari 或 Chrome，通过受信任的 HTTPS 地址打开。');
  }
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'Work 远程连接' });
  const pending = new Map<number, Listener>();
  let serial = 0;
  let failure = '';
  const timeout = window.setTimeout(() => fail('加载加密连接超时，请检查网络后重试。'), 120000);
  const ready = new Promise<void>((resolve, reject) => {
    pending.set(0, ({ error }) => (error ? reject(new Error(error)) : resolve()));
  });
  // Early bootstrap can fail while React is still loading. The first API
  // call still receives the original rejection and offers a retry.
  void ready.catch(() => {});
  const fail = (error: string) => {
    window.clearTimeout(timeout);
    failure = error;
    for (const listener of pending.values()) listener({ error, unknownOutcome: true });
    pending.clear();
    worker.terminate();
  };
  worker.onerror = (e) => {
    e.preventDefault();
    fail('连接模块加载失败，请检查网络后刷新。');
  };
  worker.onmessage = ({ data }) => {
    if (data.changed) return changed?.();
    if (typeof data.progress === 'number') {
      progress(data.progress);
      return;
    }
    if (data.id === 0) window.clearTimeout(timeout);
    if (data.id === 0 && data.error) {
      fail(data.error);
      return;
    }
    pending.get(data.id)?.(data);
    pending.delete(data.id);
  };
  async function send<T>(request: Request, signal?: AbortSignal): Promise<T> {
    await ready;
    if (failure) throw new Error(failure);
    signal?.throwIfAborted();
    if (request.action === 'call' && !navigator.onLine) throw new Error('网络已断开，操作未发送');
    const id = ++serial;
    return new Promise<T>((resolve, reject) => {
      const abort = () => {
        pending.delete(id);
        worker.postMessage({ id, cancel: true });
        reject(new DOMException('已取消', 'AbortError'));
      };
      signal?.addEventListener('abort', abort, { once: true });
      pending.set(id, ({ value, error, unknownOutcome }) => {
        signal?.removeEventListener('abort', abort);
        if (error) reject(unknownOutcome ? new UnknownOutcome(error) : new Error(error));
        else resolve(value as T);
      });
      worker.postMessage({ id, request });
    });
  }
  return {
    status: () => send<Status>({ action: 'status' }),
    preview: (link: string) => send<Preview>({ action: 'preview', link }),
    pair: (link: string, name: string, signal: AbortSignal) => send<string>({ action: 'pair', link, name }, signal),
    request: () => send<PairingLink>({ action: 'request' }),
    cancelRequest: (revision: number) => send<void>({ action: 'cancelRequest', revision }),
    reconnect: (host: string) => send<void>({ action: 'reconnect', host }),
    forget: (host: string) => send<void>({ action: 'forget', host }),
    call:
      (host: string, generation: number, signal?: AbortSignal): Call =>
      (method, ...args) =>
        send({ action: 'call', host, generation, method, args }, signal),
    close: () => fail('连接已关闭'),
  };
}
export type Client = ReturnType<typeof connect>;
export function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
export const fingerprint = (device: Device) => device.id.slice(0, 20).match(/.{4}/g)?.join(' ').toUpperCase();
