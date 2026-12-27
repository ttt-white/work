import { AGENT_ORDER, AGENT_PERMISSION_MODES } from '../data';
import { ArrowUp, Check, ChevronDown, History, MessageSquare, Plus, RefreshCw, ShieldCheck, Square, X } from 'lucide-react';
import { memo, useCallback, useEffect, useEffectEvent, useImperativeHandle, useRef, useState } from 'react';
import type { CodexResume, Model, RemoteTask, TurnRequest, TurnImage, TurnUsage } from '../../mygo';
import { antigravityContext, startsWithCommand } from '../lib/turn-content';
import { Answer } from './answer';
import { UnknownOutcome, type Batch } from './client';
import { useStream } from './stream';
import { Attachments, ImageInputs } from './images';
import { TaskChanges } from './task-changes';
import { CopyButton } from './patch';
import { HideKeyboard, Notice, Sheet, State } from './ui';
import { useAction, when } from './helpers';
import type { PaneProps } from './workbench';

type Approval = { id: string; title: string; detail: string };

type Output = {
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

type Previous = { prompt: string; answer: string };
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
  const { models, error: catalogError } = catalog;
  const [picked, setPicked] = useState<string>();
  const [history, setHistory] = useState(false);
  const [selected, setSelected] = useState(props.targetTask);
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
    selected === 'new'
      ? undefined
      : (turns.find((t) => t.id === selected) ??
        pendingTurns.find((t) => t.origin === selected)?.previous ??
        turns.find((t) => !t.done) ??
        turns[0]);
  const origin = task?.id ?? 'new';
  const [draft, setDraft, version, setImages] = readDraft('chat:' + origin);
  const pending = pendingTurns.find((t) => t.origin === origin);
  const matched = pendingTurns.find(
    (turn) => turn.path === workspace.path && turn.host === host && turns.some((t) => t.id === turn.id),
  );
  const openReply = useCallback((turn: PendingTurn) => {
    setReceived(undefined);
    setContext(turn.history);
    setSelected(turn.id);
  }, []);
  const removePending = useCallback((id: string) => {
    setPendingTurns((current) => current.filter((turn) => turn.id !== id));
  }, []);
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
  const send = async (request: TurnRequest, history: Previous[]) => {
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
      await props.call('startTurn', turn.id, request);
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
  const current =
    models?.find((m) => modelKey(m) === picked) ??
    models?.find((m) => m.value === task?.model && m.agent === task.agent) ??
    models?.find((m) => m.default) ??
    models?.[0];
  const effort = current ? (efforts[modelKey(current)] ?? current.defaultEffort) : '';
  const choose = useCallback((id: string) => {
    setHistory(false);
    setContext([]);
    setSelected(id);
    setPicked(undefined);
  }, []);
  useImperativeHandle(props.openConversation, () => choose, [choose]);
  return (
    <>
      <div className="pane-toolbar flex shrink-0 items-center gap-2 px-3 py-1">
        <div className="relative flex min-w-0 flex-1 items-center gap-1 rounded-xl px-1 py-2">
          <span className="truncate text-sm font-medium">
            {current ? current.label || current.value : catalogError ? '模型不可用' : '正在载入模型…'}
          </span>
          <ChevronDown size={15} />
          <select
            aria-label="AI 模型"
            className="absolute inset-0 w-full opacity-0"
            disabled={!models?.length || !connected || (!!task && !task.done)}
            value={current ? modelKey(current) : ''}
            onChange={(e) => setPicked(e.target.value)}
          >
            {models?.map((m) => (
              <option key={modelKey(m)} value={modelKey(m)}>
                {m.agent} · {m.label || m.value}
              </option>
            ))}
          </select>
        </div>
        {current && Array.isArray(current.efforts) && current.efforts.length > 1 && (
          <label className="text-sub relative flex max-w-[32%] items-center gap-1 text-sm">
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
        <button
          className="icon"
          aria-label="对话任务"
          onClick={() => {
            setHistory(true);
            if (connected) void props.reloadTasks().catch(() => {});
          }}
        >
          <History size={20} />
        </button>
        <button className="icon" aria-label="新对话" onClick={() => choose('new')}>
          <Plus size={21} />
        </button>
      </div>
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
              onClick={() => {
                if (confirm('停止核对不会取消主机任务。原请求可能已执行，再次发送可能重复执行。确定停止核对？'))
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
        key={task?.id ?? 'new'}
        props={props}
        task={task}
        composer={{
          model: current,
          effort,
          draft,
          setDraft,
          images: version?.images ?? [],
          setImages,
          prior: context,
          pending: !!pending,
          send,
        }}
      />
      {history && (
        <Sheet title="对话任务" close={() => setHistory(false)}>
          {turns.length ? (
            <div className="grouped">
              {turns.map((t) => (
                <button key={t.id} className="row" onClick={() => choose(t.id)}>
                  <MessageSquare size={18} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{t.prompt}</span>
                    <span className="text-sub mt-1 block truncate text-xs">
                      {when(t.startedAt)} · {t.done ? '已结束' : '运行中'} · {t.agent}
                    </span>
                  </span>
                  {t.id === task?.id && <Check size={15} />}
                </button>
              ))}
            </div>
          ) : (
            <p className="hint">此项目还没有手机端发起的任务。</p>
          )}
          <p className="hint mt-4">只显示主机为本浏览器保留的任务。关闭页面不会停止运行中的任务。</p>
        </Sheet>
      )}
    </>
  );
}

type Composer = {
  images: TurnImage[];
  setImages: (images: TurnImage[]) => void;
  model: Model | undefined;
  effort: string;
  draft: string;
  setDraft: (value: string) => void;
  prior: Previous[];
  pending: boolean;
  send: (request: TurnRequest, history: Previous[]) => Promise<void>;
};
export function TaskViewer({ props, task }: { props: PaneProps; task: RemoteTask }) {
  return <Conversation props={props} task={task} />;
}
function Conversation({ props, task, composer }: { props: PaneProps; task: RemoteTask | undefined; composer?: Composer }) {
  const { model, effort = '', draft = '', prior = [], pending, images = [] } = composer ?? {};
  const [permission, setPermission] = useState('');
  const [plan, setPlan] = useState(false);
  const canAsk = AGENT_ORDER.some((agent) => agent === model?.agent && AGENT_PERMISSION_MODES[agent].includes('ask'));
  const ask = !!model && canAsk && !plan && permission === modelKey(model);
  const { connected, call, workspace, visible } = props;
  const [output, setOutput] = useState(empty);
  const [localStop, setStopAccepted] = useState(false);
  const taskState = task && props.feed.states?.get(task.id);
  const stopAccepted = localStop || taskState?.status === 'stopping' || taskState?.status === 'stopped';
  const [answered, setAnswered] = useState('');
  const approval =
    output.approval &&
    output.approval.id !== answered &&
    !stopAccepted &&
    !task?.done &&
    (props.feed.legacy || taskState?.approvalId === output.approval.id)
      ? output.approval
      : null;
  const { busy, run, notice } = useAction();
  const stream = useStream({ ...props, connected: !!task && connected }, task?.id ?? '', 'chat', (batch) =>
    setOutput((old) => merge(old, batch)),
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
            : approval
              ? '等待你的确认'
              : output.note || '正在响应…';
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    if (list.current && visible && follow.current) list.current.scrollTop = list.current.scrollHeight;
  }, [output, visible]);
  const submit = () =>
    void run(async () => {
      if (
        !composer ||
        !connected ||
        running ||
        pending ||
        (!draft.trim() && !images.length) ||
        !model ||
        (images.length && model.textOnly)
      )
        return;
      const asked = draft.trim() || '请分析所附图片。';
      const history =
        task && output.text && !output.failure
          ? [...prior, { prompt: task.prompt, answer: output.text.slice(-48000) }].slice(-12)
          : prior;
      const resume = model.agent === 'codex' && task?.agent === 'codex' && (output.resume ?? task.resume);
      const messages = history.flatMap((item) => [
        { role: 'user', text: item.prompt },
        { role: 'assistant', text: item.answer },
      ]);
      const text = messages
        .map((m) => (m.role === 'user' ? '用户：' : '助手：') + m.text)
        .join('\n\n')
        .slice(-48000);
      const prompt =
        model.agent !== 'codex' && text && !startsWithCommand(asked)
          ? '以下为之前的对话记录，仅作上下文：\n' +
            (model.agent === 'antigravity' ? antigravityContext(text) : text) +
            '\n\n当前请求：' +
            asked
          : asked;
      const request: TurnRequest = {
        path: workspace.path,
        branch: workspace.branch,
        agent: model.agent,
        model: model.value,
        effort,
        fast: false,
        allowEdits: false,
        plan,
        ...(ask ? { permissionMode: 'ask' } : {}),
        prompt,
        displayPrompt: asked,
        images,
        ...(resume
          ? { resume }
          : model.agent === 'codex'
            ? { history: messages.map((item) => ({ ...item, text: item.text.slice(-2000) })) }
            : {}),
      };
      setPermission('');
      setPlan(false);
      await composer.send(request, history);
    });
  const approve = (allow: boolean) =>
    void run(async () => {
      if (!approval || !connected || !props.feed.ready) return;
      const id = approval.id;
      setAnswered(id);
      try {
        await call('resolveTurnApproval', id, allow);
      } catch (err) {
        if (err instanceof UnknownOutcome) throw new Error('审批回执丢失，请在任务中心核对最新状态。未自动重复提交。');
        throw err;
      }
    });
  const stop = () =>
    void run(async () => {
      if (!task || !connected || stopAccepted || task.done) return;
      await call('stopTurn', task.id);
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
        className="scroll flex flex-col gap-3 px-4 pb-3 text-[15px] leading-6"
      >
        {prior.map((item, i) => (
          <PreviousTurn key={i} item={item} />
        ))}
        {task ? (
          <>
            <Prompt value={task.prompt} />
            {output.gap && <p className="hint">早期内容已超出主机缓存，仅显示保留部分。</p>}
            {output.text && (
              <div data-mobile-answer="" className="shrink-0">
                <Answer text={output.text} live={running} />
              </div>
            )}
            <TaskChanges pane={props} id={task.id} />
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
                {composer && (
                  <button className="quiet" onClick={() => props.showTask(task.id)}>
                    查看关联任务
                  </button>
                )}
                <div className="flex justify-end gap-2">
                  <button
                    className="quiet text-bad"
                    disabled={!connected || busy || !props.feed.ready}
                    onClick={() => approve(false)}
                  >
                    <X size={15} />
                    拒绝
                  </button>
                  <button className="quiet" disabled={!connected || busy || !props.feed.ready} onClick={() => approve(true)}>
                    <ShieldCheck size={15} />
                    允许一次
                  </button>
                </div>
              </div>
            )}
            {output.warning && <p className="hint">{output.warning}</p>}
            {output.failure && !stopped && <p className="text-bad text-sm wrap-anywhere">{output.failure}</p>}
          </>
        ) : (
          <State title="在电脑上开始对话" icon={MessageSquare}>
            使用主机上的模型和当前项目，离开页面后任务仍会继续。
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
        <button className="quiet text-bad" disabled={!connected || busy || task?.done || stopAccepted} onClick={stop}>
          <Square size={14} />
          停止任务
        </button>
      )}
      {composer && (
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
            {running ? (
              <button
                aria-label="停止任务"
                onPointerDown={(event) => event.preventDefault()}
                className="icon bg-ink text-surface"
                disabled={busy || !connected || stopAccepted || !!task?.done}
                onClick={stop}
              >
                <Square size={15} fill="currentColor" />
              </button>
            ) : (
              <button
                className="icon bg-ink text-surface"
                aria-label="发送消息"
                onPointerDown={(event) => event.preventDefault()}
                disabled={
                  (!draft.trim() && !images.length) ||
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

const PreviousTurn = memo(function PreviousTurn({ item }: { item: Previous }) {
  return (
    <div className="flex flex-col gap-3 [contain-intrinsic-size:auto_160px] [content-visibility:auto]">
      <Prompt value={item.prompt} />
      <Answer text={item.answer} />
    </div>
  );
});
