import { useConfirm } from '../shared/confirm';
import {
  ArrowUp,
  ChevronDown,
  ChevronRight,
  History,
  Laptop,
  MessageSquare,
  Plus,
  RefreshCw,
  ShieldCheck,
  Square,
  X,
} from 'lucide-react';
import { memo, useCallback, useEffect, useEffectEvent, useImperativeHandle, useRef, useState } from 'react';
import type { CodexResume, Model, SessionMessagePreview as Previous, RemoteTask, TurnImage, TurnUsage } from '../../../mygo';
import { AGENT_ORDER, AGENT_PERMISSION_MODES } from '../../data';
import { Answer } from './answer';
import { chatContent, historyModel, recentMessages } from './chat-context';
import { UnknownOutcome, type Batch, type ChatRequest, type DesktopChat } from '../connection/client';
import { useAction } from '../shared/helpers';
import { ChatHistory, type HostChoice } from './history';
import { Attachments, ImageInputs } from './images';
import { CopyButton } from '../shared/patch';
import { useStream } from '../shared/stream';
import { TaskChanges } from '../tasks/task-changes';
import { useDesktopChats } from '../tasks/task-feed';
import { HideKeyboard, Notice, State } from '../shared/ui';
import type { PaneProps } from '../workbench';

type Approval = { id: string; title: string; detail: string };

type Output = {
  prompt?: string;
  prior?: Previous[];
  text: string;
  note: string;
  warning: string;
  failure: string;
  gap: boolean;
  resume: CodexResume | null;
  approval: Approval | null;
  usage?: TurnUsage;
};
const empty: Output = { text: '', note: '', warning: '', failure: '', gap: false, resume: null, approval: null };
const modelKey = (model: Model) => model.agent + ':' + model.value;

function merge(old: Output, batch: Batch) {
  const next = { ...old, gap: old.gap || batch.Gap };
  if (batch.Prompt) next.prompt = batch.Prompt;
  if (batch.History) next.prior = batch.History;
  for (const event of batch.Updates ?? []) {
    if (event.resume) next.resume = event.resume;
    if (event.approval) next.approval = event.approval;
    if (event.approvalResolved === next.approval?.id) next.approval = null;
    const value = event.delta;
    if (!value) continue;
    if (value.startsWith('\x1eTOOL:')) {
      try {
        const tool = JSON.parse(value.slice(6)) as { label?: unknown };
        if (typeof tool.label === 'string') next.note = tool.label;
      } catch {
        next.note = '正在调用工具';
      }
    } else if (value.startsWith('\x1eREASONING:')) next.note = '正在思考…';
    else if (value.startsWith('\x1eCODEX_WARNING:')) next.warning = value.slice(15);
    else {
      next.text += value;
      next.note = '正在回复…';
    }
  }
  if (batch.Done) {
    next.approval = null;
    next.usage = batch.Result.usage;
    next.failure = batch.Failure || batch.Result.rejection?.message || '';
    next.note = batch.Result.interrupted ? '已停止' : next.failure ? '未完成' : '已完成';
  }
  if (next.text.length > 1024 * 1024) {
    next.text = next.text.slice(-1024 * 1024);
    next.gap = true;
  }
  return next;
}

const sourceKey = (source: HostChoice) => 'host:' + (source.kind === 'desktop' ? source.row.conversation : source.row.id);

type PendingTurn = {
  id: string;
  host: string;
  path: string;
  origin: string;
  previous: RemoteTask | undefined;
  version: { text: string } | undefined;
  history: Previous[];
  status: 'sending' | 'unknown' | 'accepted';
};
export function Chat(props: PaneProps) {
  const { workspace, tasks, connected, catalog } = props;
  const confirmPending = useConfirm(props.call);
  const { models, error: catalogError } = catalog;
  const desktop = useDesktopChats(props);
  const [source, setSource] = useState<HostChoice>();
  const [following, setFollowing] = useState<{ conversation: string; turn: string }>();
  const [taken, setTaken] = useState(false);
  const desk = source?.kind === 'desktop' ? desktop.chats.find((row) => row.conversation === source.row.conversation) : undefined;
  const archive = source?.kind === 'session' ? source : undefined;
  const [picked, setPicked] = useState<string>();
  const [history, setHistory] = useState(false);
  const [selected, setSelected] = useState(props.targetTask || (props.draft('chat:new')[0] ? 'new' : ''));
  const [efforts, setEfforts] = useState<Record<string, string>>({});
  const [context, setContext] = useState<Previous[]>([]);
  const turns = tasks
    .filter((t) => t.workspace === workspace.path && t.kind === 'chat' && AGENT_ORDER.some((id) => id === t.agent))
    .reverse();
  const [pendingTurns, setPendingTurns] = useState<PendingTurn[]>([]);
  const [received, setReceived] = useState<PendingTurn>();
  const { reloadTasks, draft: readDraft } = props;
  const host = props.host.device.id;
  const task =
    source?.kind === 'desktop'
      ? (desk ?? source.row)
      : archive || selected === 'new'
        ? undefined
        : (turns.find((t) => t.id === selected) ??
          pendingTurns.find((t) => t.origin === selected)?.previous ??
          turns.find((t) => !t.done) ??
          turns[0]);
  const origin = source ? sourceKey(source) : following ? 'host:' + following.conversation : (task?.id ?? 'new');
  const [draft, setDraft, version, setImages] = readDraft('chat:' + origin);
  const pending = pendingTurns.find((t) => t.origin === origin);
  const matched = pendingTurns.find(
    (turn) => turn.path === workspace.path && turn.host === host && turns.some((t) => t.id === turn.id),
  );
  const openReply = (turn: PendingTurn) => {
    setReceived(undefined);
    setSource(undefined);
    setContext(turn.history);
    setSelected(turn.id);
  };
  const removePending = (id: string) => {
    setPendingTurns((current) => current.filter((turn) => turn.id !== id));
  };
  // Reconcile the same ID after a lost receipt or reconnect. A missing row
  // is inconclusive because the host keeps a bounded task history.
  useEffect(() => {
    if (!props.visible || !connected || !pendingTurns.some((turn) => turn.status !== 'sending')) return;
    const delays = props.feed.ready && !props.feed.legacy ? [1000, 3000, 8000] : [0, 1000, 3000, 8000];
    const timers = delays.map((ms) => window.setTimeout(() => void reloadTasks().catch(() => {}), ms));
    return () => timers.forEach((id) => window.clearTimeout(id));
  }, [pendingTurns, connected, props.visible, props.feed.ready, props.feed.legacy, reloadTasks]);
  const onReceipt = useEffectEvent((matched: PendingTurn) => {
    const [text, clear, current] = readDraft('chat:' + matched.origin);
    if (current === matched.version) clear('', text);
    if (selected === matched.origin && current === matched.version) openReply(matched);
    else setReceived(matched);
    removePending(matched.id);
  });
  useEffect(() => {
    if (!matched || matched.status === 'sending') return;
    // Keep the acknowledgement separate from the render that received a list
    // snapshot. Re-read the current draft before consuming an old receipt.
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) onReceipt(matched);
    });
    return () => {
      cancelled = true;
    };
  }, [matched]);
  const send = async (request: ChatRequest, history: Previous[]) => {
    if (pending) return;
    const turn: PendingTurn = {
      id: crypto.randomUUID(),
      origin,
      previous: task,
      path: workspace.path,
      host,
      version,
      history,
      status: 'sending',
    };
    setSelected(origin);
    setReceived(undefined);
    setPendingTurns((current) => [...current, turn]);
    const update = (status: PendingTurn['status']) =>
      setPendingTurns((current) => current.map((item) => (item === turn ? { ...turn, status } : item)));
    try {
      await props.call('startTurn', turn.id, {
        ...request,
        ...(desk ? { desktopTurn: desk.id } : {}),
        ...(!source && task ? { parentTurn: task.id } : {}),
        ...(archive ? { session: archive.row, sessionVersion: archive.transcript.version } : {}),
      });
      update('accepted');
    } catch (error) {
      if (error instanceof UnknownOutcome) {
        update('unknown');
        return;
      }
      removePending(turn.id);
      throw error;
    }
  };
  const original = desk ?? source?.row ?? task;
  const sourceModel = archive?.transcript.model || original?.model || '';
  const preferred = original && models ? historyModel(models, original.agent, sourceModel) : undefined;
  const current =
    models?.find((m) => modelKey(m) === picked) ??
    preferred ??
    (source ? undefined : (models?.find((m) => m.default) ?? models?.[0]));
  const savedEffort = archive?.transcript.effort || desk?.effort;
  const effort = current
    ? (efforts[modelKey(current)] ??
      (current === preferred && savedEffort && current.efforts.includes(savedEffort) ? savedEffort : current.defaultEffort))
    : '';
  const choose = useCallback((id: string) => {
    setHistory(false);
    setSource(undefined);
    setFollowing(undefined);
    setContext([]);
    setSelected(id);
    setPicked(undefined);
  }, []);
  const openHost = (choice: HostChoice) => {
    setHistory(false);
    setSource(choice);
    setFollowing(choice.kind === 'desktop' ? { conversation: choice.row.conversation, turn: choice.row.id } : undefined);
    setContext([]);
    setSelected(sourceKey(choice));
    setTaken(false);
    setPicked(undefined);
  };
  const receiveDesktop = useEffectEvent((next: DesktopChat) => {
    setFollowing({ conversation: next.conversation, turn: next.id });
    setSource({ kind: 'desktop', row: next });
    setContext([]);
    setSelected('host:' + next.conversation);
    setTaken(true);
    setPicked(undefined);
  });
  useEffect(() => {
    if (!following || source || pendingTurns.length) return;
    const next = desktop.chats.find((row) => row.conversation === following.conversation && row.id !== following.turn);
    if (!next) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) receiveDesktop(next);
    });
    return () => {
      cancelled = true;
    };
  }, [desktop.chats, following, source, pendingTurns.length]);
  const showHistory = () => {
    setHistory(true);
    if (connected) void props.reloadTasks().catch(() => {});
  };
  const live = desktop.chats.filter((chat) => !chat.done);
  const unavailable = source?.kind === 'desktop' && desktop.ready && !desk;
  const wrongBranch = !!desk && desk.branch !== workspace.branch;
  useImperativeHandle(props.openConversation, () => choose, [choose]);
  return (
    <>
      <div className="pane-toolbar chat-toolbar flex shrink-0 items-center gap-2 px-3 py-1">
        <label className="relative flex min-h-11 min-w-0 flex-1 items-center gap-1 rounded-xl px-1 py-2">
          <span className="truncate text-sm font-medium">
            {current ? current.label || current.value : catalogError ? '模型不可用' : models ? '选择续聊模型' : '正在载入模型…'}
          </span>
          <ChevronDown size={15} />
          <select
            aria-label="AI 模型"
            className="absolute inset-0 w-full opacity-0"
            disabled={!models?.length || !connected || (!!task && !task.done)}
            value={current ? modelKey(current) : ''}
            onChange={(e) => setPicked(e.target.value)}
          >
            {!current && (
              <option disabled value="">
                选择续聊模型
              </option>
            )}
            {models?.map((m) => (
              <option key={modelKey(m)} value={modelKey(m)}>
                {m.agent} · {m.label || m.value}
              </option>
            ))}
          </select>
        </label>
        {current && Array.isArray(current.efforts) && current.efforts.length > 1 && (
          <label className="text-sub relative flex min-h-11 max-w-[32%] min-w-11 items-center gap-1 text-sm">
            <span className="truncate">{effort || '默认'}</span>
            <ChevronDown size={14} />
            <select
              aria-label="推理强度"
              className="absolute inset-0 w-full opacity-0"
              disabled={!connected || (!!task && !task.done)}
              value={effort}
              onChange={(e) => setEfforts({ ...efforts, [modelKey(current)]: e.target.value })}
            >
              {!current.efforts.includes(effort) && <option value={effort}>{effort || '默认'}</option>}
              {current.efforts.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
        )}
        <button className="quiet text-ink" aria-label="对话任务" title="对话历史" onClick={showHistory}>
          <History size={18} />
          <span>历史</span>
        </button>
        <button className="icon" aria-label="新对话" onClick={() => choose('new')}>
          <Plus size={21} />
        </button>
      </div>
      {!source && live.length > 0 && (
        <button
          className="bg-panel mx-3 mb-2 flex min-h-11 shrink-0 items-center gap-2 rounded-xl px-3 text-left text-sm"
          onClick={() => (live.length === 1 ? openHost({ kind: 'desktop', row: live[0]! }) : showHistory())}
        >
          <Laptop size={17} className="text-accent" />
          <span className="min-w-0 flex-1 truncate">
            {live.length > 1 ? '电脑上有 ' + live.length + ' 个对话进行中' : live[0]?.prompt}
          </span>
          <span className="text-accent text-xs">
            {live.some((chat) => chat.state.status === 'pending') ? '电脑待确认' : '电脑对话中'}
          </span>
          <ChevronRight size={15} className="text-muted" />
        </button>
      )}
      {catalogError && (
        <div>
          <Notice text={catalogError} />
          <button className="quiet ml-4" disabled={!connected} onClick={catalog.reload}>
            重新读取模型
          </button>
        </div>
      )}
      {pending && pending.status !== 'sending' && pending !== matched && (
        <div className="bg-panel mx-3 mb-2 shrink-0 rounded-xl p-3 text-sm" role="status">
          <p>
            {pending.status === 'accepted' ? '主机已接收，正在接回输出。' : '发送结果未确认，正在按原任务核对。请勿重复发送。'}
          </p>
          <div className="flex flex-wrap gap-2">
            <button className="quiet" disabled={!connected} onClick={() => void reloadTasks().catch(() => {})}>
              核对原任务
            </button>
            <button
              className="quiet"
              onClick={async () => {
                if (
                  await confirmPending('停止核对不会取消主机任务。原请求可能已执行，再次发送可能重复执行。确定停止核对？', {
                    title: '停止核对任务',
                    confirmLabel: '停止核对',
                  })
                )
                  removePending(pending.id);
              }}
            >
              停止核对
            </button>
          </div>
        </div>
      )}
      {received && (
        <button className="quiet mx-3" onClick={() => openReply(received)}>
          上条消息已接收，查看回复
        </button>
      )}
      <Conversation
        key={desk ? desk.id + (desktop.grant ? ':control' : '') : origin}
        props={props}
        task={task}
        composer={{
          model: current,
          effort,
          draft,
          setDraft,
          images: version?.images ?? [],
          setImages,
          prior: archive?.transcript.messages ?? context,
          source,
          taken: taken || !source || !!draft || !!version?.images?.length,
          take: () => setTaken(true),
          desktopState: desk?.state,
          grant: desktop.ready ? desktop.grant : undefined,
          blocked: unavailable
            ? '电脑上的对话已更新，请打开最新记录。'
            : wrongBranch
              ? '电脑对话所在分支与当前分支不同，请切回原分支后续聊。'
              : source?.kind === 'desktop' && !desktop.ready
                ? '正在核对电脑对话…'
                : '',
          showHistory,
          pending: !!pending,
          send,
        }}
      />
      {history && (
        <ChatHistory
          pane={props}
          desktop={desktop}
          turns={turns}
          selected={desk?.id ?? source?.row.id ?? task?.id ?? ''}
          close={() => setHistory(false)}
          choose={choose}
          openHost={openHost}
        />
      )}
    </>
  );
}

type Composer = {
  source: HostChoice | undefined;
  taken: boolean;
  take: () => void;
  desktopState: DesktopChat['state'] | undefined;
  blocked: string;
  grant: string | undefined;
  showHistory: () => void;
  images: TurnImage[];
  setImages: (images: TurnImage[]) => void;
  model: Model | undefined;
  effort: string;
  draft: string;
  setDraft: (value: string) => void;
  prior: Previous[];
  pending: boolean;
  send: (request: ChatRequest, history: Previous[]) => Promise<void>;
};
export function TaskViewer({ props, task }: { props: PaneProps; task: RemoteTask }) {
  return <Conversation props={props} task={task} />;
}
function Conversation({ props, task, composer }: { props: PaneProps; task: RemoteTask | undefined; composer?: Composer }) {
  const { model, effort = '', draft = '', pending, images = [], source, grant, blocked } = composer ?? {};
  const desktop = source?.kind === 'desktop';
  const archive = source?.kind === 'session' ? source.transcript : undefined;
  const taken = composer?.taken;
  const canControl = !desktop || (!!grant && !!taken && !blocked);
  const [permission, setPermission] = useState('');
  const [plan, setPlan] = useState(false);
  const canAsk = AGENT_ORDER.some((agent) => agent === model?.agent && AGENT_PERMISSION_MODES[agent].includes('ask'));
  const ask = !!model && canAsk && !plan && permission === modelKey(model);
  const { connected, call, workspace, visible } = props;
  const confirmStop = useConfirm(JSON.stringify([workspace.path, props.host.generation, connected, task?.id, task?.done, grant]));
  const [output, setOutput] = useState(empty);
  const [localStop, setStopAccepted] = useState(false);
  const prior = output.prior ?? composer?.prior ?? [];
  const nativeThread = output.resume ?? task?.resume ?? archive?.resume;
  const taskState = desktop ? composer?.desktopState : task && props.feed.states?.get(task.id);
  const ready = desktop ? canControl : props.feed.ready;
  const stopAccepted = localStop || taskState?.status === 'stopping' || taskState?.status === 'stopped';
  const [answered, setAnswered] = useState('');
  const approval =
    canControl &&
    output.approval &&
    output.approval.id !== answered &&
    !stopAccepted &&
    !task?.done &&
    (props.feed.legacy || taskState?.approvalId === output.approval.id)
      ? output.approval
      : null;
  const { busy, run, notice } = useAction();
  const stream = useStream(
    { ...props, connected: !!task && connected && (!desktop || !!composer?.desktopState) },
    task?.id ?? '',
    desktop ? 'desktop' : 'chat',
    (batch) => setOutput((old) => merge(old, batch)),
  );
  const running = !!task && !stream.done;
  // Older hosts use the same message for a cancellation and a timeout. Treat
  // it as a user stop only after this task's stop request was acknowledged.
  const stopped = stopAccepted && stream.done && output.failure === '请求已取消或超时';
  const status =
    running && !connected
      ? '等待重连'
      : running && task.done
        ? '正在读取历史…'
        : stopped
          ? '已停止'
          : running && stopAccepted
            ? '正在停止…'
            : desktop && taskState?.status === 'pending' && !canControl
              ? '等待电脑确认'
              : approval
                ? '等待你的确认'
                : output.note || '正在响应…';
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    if (list.current && visible && follow.current) list.current.scrollTop = list.current.scrollHeight;
  }, [output, visible, taken]);
  const submit = () =>
    void run(async () => {
      if (
        !composer ||
        blocked ||
        !taken ||
        !connected ||
        running ||
        pending ||
        (!draft.trim() && !images.length) ||
        !model ||
        (images.length && model.textOnly)
      )
        return;
      const asked = draft.trim() || '请分析所附图片。';
      const messages = [...prior];
      // A desktop question is still part of the conversation if the phone
      // stopped the turn before the first answer token arrived.
      if (task && !output.failure && (output.text || desktop)) {
        messages.push({ role: 'user', text: output.prompt ?? task.prompt });
        if (output.text) messages.push({ role: 'assistant', text: output.text });
      }
      const history = recentMessages(messages);
      const request: ChatRequest = {
        path: workspace.path,
        branch: workspace.branch,
        agent: model.agent,
        model: model.value,
        effort,
        fast: false,
        allowEdits: false,
        plan,
        ...(ask ? { permissionMode: 'ask' } : {}),
        ...chatContent(model.agent, asked, history, nativeThread),
        displayPrompt: asked,
        images,
      };
      setPermission('');
      setPlan(false);
      await composer.send(request, history);
    });
  const approve = (allow: boolean) =>
    void run(async () => {
      if (!approval || !connected || !ready) return;
      const id = approval.id;
      setAnswered(id);
      try {
        if (desktop) {
          if (!grant || !task) return;
          await call('controlDesktopTurn', workspace.path, task.id, grant, allow ? 'allow' : 'deny', id);
        } else await call('resolveTurnApproval', id, allow);
      } catch (err) {
        if (err instanceof UnknownOutcome)
          throw new Error(
            desktop
              ? '审批回执丢失，请核对电脑对话状态。未自动重复提交。'
              : '审批回执丢失，请在任务中心核对最新状态。未自动重复提交。',
            { cause: err },
          );
        throw err;
      }
    });
  const stop = () =>
    void run(async () => {
      if (!task || !connected || stopAccepted || task.done) return;
      if (desktop) {
        if (
          !grant ||
          !canControl ||
          !(await confirmStop('停止电脑正在执行的这一轮对话？', { title: '停止对话', confirmLabel: '停止', destructive: true }))
        )
          return;
        await call('controlDesktopTurn', workspace.path, task.id, grant, 'stop', '');
      } else await call('stopTurn', task.id);
      setStopAccepted(true);
    });
  return (
    <>
      <div
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72;
        }}
        className="scroll flex flex-col gap-3 px-4 pb-3 text-base leading-relaxed"
      >
        {source && (
          <div className="text-sub flex shrink-0 flex-wrap items-center gap-1.5 text-xs">
            <Laptop size={15} />
            电脑对话 · {source.row.agent} {task?.branch && ' · ' + task.branch}
            {archive?.truncated && ' · 仅显示最近的对话文本'}
          </div>
        )}
        {prior.map((item, i) => (
          <PreviousMessage key={i} item={item} />
        ))}
        {task ? (
          <>
            <Prompt value={output.prompt ?? task.prompt} />
            {output.gap && <p className="hint">早期内容已超出主机缓存，仅显示保留部分。</p>}
            {output.text && (
              <div data-mobile-answer="" className="shrink-0">
                <Answer text={output.text} live={running} />
              </div>
            )}
            {!desktop && <TaskChanges pane={props} id={task.id} />}
            <div className="text-sub flex shrink-0 flex-wrap items-center gap-1.5 text-xs" role="status">
              {running && !task.done && <span className="size-1.5 animate-pulse rounded-full bg-amber-500" />}
              {task.agent} · {status} {task.plan && ' · 计划'}
              {!!output.usage?.tokens && (
                <span>
                  上下文 {output.usage.tokens.toLocaleString()}
                  {output.usage.window > 0 && ' / ' + output.usage.window.toLocaleString()}
                </span>
              )}
              {!running && output.text && <CopyButton text={output.text} label="复制回答" />}
            </div>
            {approval && (
              <div className="bg-panel shrink-0 space-y-2 rounded-xl p-3">
                <h3 className="text-sm font-medium">{approval.title}</h3>
                <p className="hint text-xs">
                  {task.workspace} · {task.agent}
                </p>
                <pre className="mono max-h-64 overflow-auto">{approval.detail}</pre>
                {composer && !desktop && (
                  <button className="quiet" onClick={() => props.showTask(task.id)}>
                    查看关联任务
                  </button>
                )}
                <div className="flex justify-end gap-2">
                  <button className="quiet text-bad" disabled={!connected || busy || !ready} onClick={() => approve(false)}>
                    <X size={15} />
                    拒绝
                  </button>
                  <button className="quiet" disabled={!connected || busy || !ready} onClick={() => approve(true)}>
                    <ShieldCheck size={15} />
                    允许一次
                  </button>
                </div>
              </div>
            )}
            {output.warning && <p className="hint">{output.warning}</p>}
            {output.failure && !stopped && <p className="text-bad text-sm wrap-anywhere">{output.failure}</p>}
          </>
        ) : archive ? null : (
          <State title="在电脑上开始对话" icon={MessageSquare}>
            使用主机上的模型和当前项目，离开页面后任务仍会继续。
            {composer && (
              <button className="quiet mt-2" onClick={composer.showHistory}>
                <History size={16} />
                查看电脑对话
              </button>
            )}
          </State>
        )}
      </div>
      {stream.error && connected && (
        <button className="quiet" onClick={stream.retry}>
          <RefreshCw size={16} />
          恢复输出 · {stream.error}
        </button>
      )}
      {notice}
      {!composer && running && !task.done && (
        <button className="quiet text-bad" disabled={!connected || busy || stopAccepted} onClick={stop}>
          <Square size={14} />
          停止任务
        </button>
      )}
      {composer && source && (
        <div className="bg-panel mx-3 mb-2 flex shrink-0 items-center gap-2 rounded-xl px-3 py-2">
          <span className="text-sub min-w-0 flex-1 text-xs leading-5 wrap-anywhere" role="status">
            {blocked ||
              (!taken && running && !task.done
                ? '正在同步电脑回复，接管不会中断本轮。'
                : running && !task.done && !grant
                  ? '连接状态正在恢复，可先写草稿，恢复后即可停止或审批。'
                  : running && !task.done
                    ? '可处理本轮审批或停止任务。结束后可继续发送。'
                    : !model
                      ? '请从顶部选择模型继续对话。'
                      : nativeThread && model.agent === 'codex'
                        ? '将在原 Codex 会话中继续。'
                        : '续聊时将携带最近的对话文本。')}
          </span>
          {blocked ? (
            <button className="quiet" onClick={composer.showHistory}>
              对话历史
            </button>
          ) : (
            !taken && (
              <button
                className="prominent min-h-11 shrink-0 rounded-xl px-4 text-sm font-medium"
                disabled={!connected}
                onClick={composer.take}
              >
                接管对话
              </button>
            )
          )}
        </div>
      )}
      {composer && taken && (
        <>
          {!running && (
            <div className="composer-options text-sub mx-3 flex shrink-0 flex-wrap items-center gap-1 text-xs">
              <label className="relative inline-flex min-h-11 items-center gap-1 px-1">
                <ShieldCheck size={15} />
                {ask ? '请求批准' : '默认权限'}
                <ChevronDown size={12} />
                <select
                  aria-label="本轮权限"
                  className="absolute inset-0 w-full opacity-0"
                  disabled={!canAsk || plan || busy || pending}
                  value={ask ? 'ask' : ''}
                  onChange={(e) => setPermission(e.target.value && model ? modelKey(model) : '')}
                >
                  <option value="">默认权限</option>
                  {canAsk && <option value="ask">请求批准</option>}
                </select>
              </label>
              <button
                className="aria-pressed:text-accent min-h-11 rounded-lg px-2 aria-pressed:bg-blue-500/10"
                aria-pressed={plan}
                disabled={busy || pending}
                onClick={() => {
                  setPlan(!plan);
                  setPermission('');
                }}
              >
                计划模式
              </button>
              <ImageInputs
                images={images}
                setImages={composer.setImages}
                run={run}
                disabled={busy || !!pending || !model || !!model.textOnly}
              />
            </div>
          )}
          <Attachments images={images} setImages={composer.setImages} disabled={busy || !!pending} />
          {images.length > 0 && model?.textOnly && <p className="hint px-3">此模型仅支持文字，请移除图片或更换模型。</p>}
          <div className="message-form bg-panel mx-3 mb-3 flex shrink-0 items-end gap-2 rounded-2xl border p-2">
            <HideKeyboard />
            <textarea
              className="min-h-11 flex-1 resize-none bg-transparent px-2 py-2 text-base outline-none!"
              aria-label="消息"
              placeholder={connected ? '向 AI 提问…' : '等待重新连接…'}
              rows={2}
              maxLength={64000}
              value={draft}
              disabled={busy}
              onChange={(e) => composer.setDraft(e.target.value)}
            />
            {running && canControl ? (
              <button
                aria-label="停止任务"
                onPointerDown={(event) => event.preventDefault()}
                className="icon prominent"
                disabled={busy || !connected || stopAccepted || task.done}
                onClick={stop}
              >
                <Square size={15} fill="currentColor" />
              </button>
            ) : (
              <button
                className="icon prominent"
                aria-label="发送消息"
                onPointerDown={(event) => event.preventDefault()}
                disabled={
                  (!draft.trim() && !images.length) ||
                  running ||
                  !!blocked ||
                  !connected ||
                  busy ||
                  pending ||
                  !model ||
                  (!!images.length && !!model.textOnly)
                }
                onClick={submit}
              >
                <ArrowUp size={20} />
              </button>
            )}
          </div>
        </>
      )}
    </>
  );
}
function Prompt({ value }: { value: string }) {
  return (
    <p className="bg-panel max-w-[90%] shrink-0 self-end rounded-2xl px-4 py-2.5 wrap-anywhere whitespace-pre-wrap">{value}</p>
  );
}

const PreviousMessage = memo(function PreviousMessage({ item }: { item: Previous }) {
  return item.role === 'user' ? (
    <Prompt value={item.text} />
  ) : (
    <div className="shrink-0 [contain-intrinsic-size:auto_160px] [content-visibility:auto]">
      <Answer text={item.text} />
    </div>
  );
});
