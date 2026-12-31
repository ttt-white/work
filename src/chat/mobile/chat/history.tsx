import { Check, ChevronRight, Laptop, LoaderCircle, RefreshCw, Search, Smartphone, X } from 'lucide-react';
import { useEffect, useEffectEvent, useState } from 'react';
import type { RemoteTask } from '../../../mygo';
import { message, unsupported, type DesktopChat, type HostSession, type HostTranscript } from '../connection/client';
import { when } from '../shared/helpers';
import { statusLabels, type useDesktopChats } from '../tasks/task-feed';
import { Notice, Sheet } from '../shared/ui';
import type { PaneProps } from '../workbench';

export type HostChoice =
  { kind: 'desktop'; row: DesktopChat } | { kind: 'session'; row: HostSession; transcript: HostTranscript };

type HistoryProps = {
  pane: PaneProps;
  desktop: ReturnType<typeof useDesktopChats>;
  turns: RemoteTask[];
  selected: string;
  close: () => void;
  choose: (id: string) => void;
  openHost: (choice: HostChoice) => void;
};

type Entry = { id: string; title: string; agent: string; timestamp: number; status: string; phone: boolean; open: () => void };

export function ChatHistory({ pane, desktop, turns, selected, close, choose, openHost }: HistoryProps) {
  const {
    host,
    client,
    visible,
    connected,
    workspace: { path },
  } = pane;
  const device = host.device.id;
  const [filter, setFilter] = useState('');
  const [depth, setDepth] = useState(250);
  const [limit, setLimit] = useState(30);
  const [records, setRecords] = useState<HostSession[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState<HostSession>();
  const [error, setError] = useState('');
  const [attempt, refresh] = useState(0);
  const active = visible && connected && pane.feed.ready && !desktop.legacy;
  const loaded = useEffectEvent((row: HostSession, transcript: HostTranscript) => openHost({ kind: 'session', row, transcript }));
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    const read = client.call(device, host.generation, signal);
    async function load() {
      try {
        if (opening) {
          const transcript = await read('mobileSessionDetail', path, opening);
          if (!signal.aborted) loaded(opening, transcript);
          return;
        }
        const list = await read('mobileSessionHistory', path, depth);
        if (signal.aborted) return;
        setRecords(list.records);
        setMore(list.more);
        setError('');
      } catch (e) {
        if (signal.aborted) return;
        setError(unsupported(e) ? '更新电脑端 Work 后可读取电脑历史。' : message(e));
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [active, client, host.generation, device, path, depth, attempt, opening]);
  const reload = () => {
    setError('');
    setOpening(undefined);
    setLoading(true);
    refresh((n) => n + 1);
    desktop.reload();
    void pane.reloadTasks().catch(() => {});
  };
  const running: Entry[] = [];
  const recent: Entry[] = [];
  const threads = new Set<string>();
  const addTurn = (task: RemoteTask, local?: DesktopChat) => {
    if (task.resume) threads.add('codex:' + task.resume.threadId);
    const state = local?.state ?? pane.feed.states?.get(task.id);
    (task.done ? recent : running).push({
      id: task.id,
      title: task.prompt,
      agent: task.agent,
      timestamp: task.startedAt,
      status: state ? statusLabels[state.status] : task.done ? '已结束' : '运行中',
      phone: !local,
      open: () => (local ? openHost({ kind: 'desktop', row: local }) : choose(task.id)),
    });
  };
  desktop.chats.forEach((t) => addTurn(t, t));
  turns.forEach((t) => addTurn(t));
  for (const row of records) {
    if (threads.has(row.id)) continue;
    recent.push({
      id: row.id,
      title: row.title,
      agent: row.agent,
      timestamp: row.updatedAt,
      status: '',
      phone: false,
      open: () => {
        setLoading(true);
        setError('');
        setOpening(row);
        refresh((n) => n + 1);
      },
    });
  }
  const needle = filter.trim().toLocaleLowerCase();
  const matches = (item: Entry) => (item.title + ' ' + item.agent).toLocaleLowerCase().includes(needle);
  const newest = (a: Entry, b: Entry) => b.timestamp - a.timestamp;
  const live = running.filter(matches).sort(newest);
  const history = recent.filter(matches).sort(newest);
  const section = (title: string, rows: Entry[]) =>
    rows.length > 0 && (
      <>
        <h3 className="section">{title}</h3>
        <div className="grouped">
          {rows.map((item) => {
            const Icon = item.phone ? Smartphone : Laptop;
            return (
              <button key={item.id} className="row" disabled={!item.phone && !connected} onClick={item.open}>
                <Icon size={18} className="text-sub" />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 text-sm font-medium wrap-anywhere">{item.title}</span>
                  <span className="text-sub mt-1 block text-xs">
                    {item.phone ? '手机' : '电脑'} · {item.agent} · {when(item.timestamp)}
                    {item.status && <span className={item.status === '待确认' ? 'text-accent' : ''}> · {item.status}</span>}
                  </span>
                </span>
                {opening?.id === item.id && loading ? (
                  <LoaderCircle className="animate-spin" size={16} />
                ) : item.id === selected ? (
                  <Check size={16} />
                ) : (
                  <ChevronRight size={16} className="text-muted" />
                )}
              </button>
            );
          })}
        </div>
      </>
    );
  return (
    <Sheet title="对话历史" close={close}>
      <div className="flex items-center gap-2">
        <label className="mobile-search bg-panel flex min-w-0 flex-1 items-center gap-2 rounded-xl px-3">
          <Search className="text-muted" size={17} />
          <input
            type="search"
            className="min-h-11 flex-1 bg-transparent text-base [&::-webkit-search-cancel-button]:hidden"
            placeholder="搜索对话或智能体"
            aria-label="搜索对话历史"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setLimit(30);
            }}
          />
          {filter && (
            <button className="icon text-sub -mr-3" aria-label="清空对话搜索" onClick={() => setFilter('')}>
              <X size={17} />
            </button>
          )}
        </label>
        <button className="icon" aria-label="刷新对话历史" disabled={!connected} onClick={reload}>
          <RefreshCw size={18} />
        </button>
      </div>
      <div className="max-h-[60dvh] overflow-y-auto overscroll-contain" key={filter}>
        <Notice text={desktop.error || error} />
        {section('进行中', live)}
        {section('最近对话', history.slice(0, limit))}
        {active && loading && !opening && <p className="hint py-3 text-center">正在同步电脑历史…</p>}
        {!live.length && !history.length && (!loading || !connected || desktop.legacy) && !error && (
          <p className="hint py-5 text-center">{needle ? '没有匹配的对话' : '当前项目还没有对话'}</p>
        )}
        {limit < history.length ? (
          <button className="quiet w-full" onClick={() => setLimit(limit + 30)}>
            显示更多对话
          </button>
        ) : (
          more && (
            <button
              className="quiet w-full"
              disabled={!active || loading}
              onClick={() => {
                setLoading(true);
                setOpening(undefined);
                setDepth(depth + 250);
              }}
            >
              读取更早的电脑历史
            </button>
          )
        )}
      </div>
      <p className="hint mt-3 text-xs">
        {!connected
          ? '等待主机重新连接'
          : desktop.legacy
            ? '当前仅显示手机任务。更新电脑端 Work 后可同步电脑对话。'
            : '仅显示当前项目的电脑对话和本浏览器的任务。打开记录可查看或接管对话。'}
      </p>
    </Sheet>
  );
}
