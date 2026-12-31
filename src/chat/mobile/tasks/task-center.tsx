import { Runs } from './runs';
import { ChevronLeft, ChevronRight, ClipboardList, RefreshCw, X } from 'lucide-react';
import { useState } from 'react';
import type { RemoteTask } from '../../../mygo';
import { TaskViewer } from '../chat/chat';
import { basename, when } from '../shared/helpers';
import { statusLabels, type TaskFeed } from './task-feed';
import { Notice, Sheet } from '../shared/ui';
import type { PaneProps } from '../workbench';

export function TaskButton({ feed, disabled, open }: { feed: TaskFeed; disabled: boolean; open: () => void }) {
  const pending = [...(feed.states?.values() ?? [])].filter((s) => s.status === 'pending').length;
  return (
    <button className="icon relative" aria-label="任务中心" disabled={disabled} onClick={open}>
      <ClipboardList size={20} />
      {pending > 0 && (
        <span
          className="absolute top-0 right-0 min-w-4 rounded-full bg-amber-400 px-1 text-[0.6875rem] font-semibold text-black"
          aria-label={pending + ' 个待确认'}
        >
          {pending}
        </span>
      )}
    </button>
  );
}

export function TaskNotification({ feed, open }: { feed: TaskFeed; open: (id: string) => void }) {
  const { alert, tasks, states } = feed;
  const task = tasks.find((t) => t.id === alert?.id);
  if (!task || !alert || states?.get(alert.id)?.status !== alert.status) return null;
  return (
    <div aria-live="polite" className="task-notification bg-panel mx-3 flex shrink-0 items-center rounded-xl px-2 text-sm">
      <button
        className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left"
        aria-label="查看任务提醒"
        onClick={() => open(task.id)}
      >
        <span className="text-accent shrink-0 font-medium">{statusLabels[alert.status]}</span>
        <span className="truncate">
          {basename(task.workspace)} · {task.prompt}
        </span>
        <ChevronRight size={16} />
      </button>
      <button aria-label="关闭任务提示" className="icon" onClick={feed.clearAlert}>
        <X size={15} />
      </button>
    </div>
  );
}

type CenterProps = {
  pane: PaneProps;
  selected: string;
  choose: (id: string) => void;
  close: () => void;
  openProject: (task: RemoteTask) => void;
  busy: boolean;
  error: string;
};
export function TaskCenter({ pane, selected, choose, close, openProject, busy, error }: CenterProps) {
  const [filter, setFilter] = useState('');
  const { tasks, feed, connected, reloadTasks } = pane;
  const turns = tasks.filter((t) => t.kind === 'chat').reverse();
  const paths = [...new Set(turns.map((t) => t.workspace))];
  const project = paths.includes(filter) ? filter : '';
  const matching = turns.filter((t) => !project || project === t.workspace);
  const current = turns.find((t) => t.id === selected);
  const state = (t: RemoteTask) => feed.states?.get(t.id);
  const group = (t: RemoteTask) => (t.done ? '最近结束' : state(t)?.status === 'pending' ? '待确认' : '运行中');
  const back = () => choose('');
  return (
    <Sheet title={selected ? '任务详情' : '任务中心'} close={close} back={selected ? back : close}>
      <Notice text={feed.error || error} />
      {selected ? (
        <>
          <div className="flex items-center justify-between gap-2">
            <button className="quiet" onClick={back}>
              <ChevronLeft size={16} />
              全部任务
            </button>
            {current && (
              <button className="quiet" disabled={busy || !connected} onClick={() => openProject(current)}>
                {current.done ? '继续对话' : '返回对应项目'}
                <ChevronRight size={15} />
              </button>
            )}
          </div>
          {current ? (
            <>
              <h3 className="truncate font-medium">
                {basename(current.workspace)} · {current.agent} · {current.model}
              </h3>
              <p className="hint mb-2 text-xs">
                {current.workspace} {current.branch && ' · ' + current.branch} · {when(current.startedAt)}
              </p>
              <div
                className="flex min-h-48 flex-col border-t pt-3"
                style={{ height: 'min(36rem, calc(var(--view-height, 100dvh) - 15rem))' }}
              >
                <TaskViewer key={current.id} props={pane} task={current} />
              </div>
            </>
          ) : (
            <p className="hint">主机已不再保留这条任务，请返回任务列表。</p>
          )}
        </>
      ) : (
        <>
          <Runs key={JSON.stringify([pane.host.device.id, pane.workspace.path])} pane={pane} />
          <div className="flex items-center gap-2">
            <select
              aria-label="按项目筛选任务"
              className="field flex-1"
              value={project}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">全部项目</option>
              {paths.map((path) => (
                <option key={path} value={path}>
                  {basename(path)} · {path}
                </option>
              ))}
            </select>
            <button
              className="icon"
              aria-label="刷新任务"
              disabled={!connected}
              onClick={() => void reloadTasks().catch(() => {})}
            >
              <RefreshCw size={18} />
            </button>
          </div>
          {feed.legacy && <p className="hint mt-2">主机使用兼容模式，打开任务可查看输出和确认请求。</p>}
          {!matching.length && <p className="hint py-6 text-center">暂无任务</p>}
          {['待确认', '运行中', '最近结束'].map((label) => {
            const rows = matching.filter((t) => group(t) === label);
            return rows.length ? (
              <div key={label}>
                <h3 className="section">
                  {label} · {rows.length}
                </h3>
                <div className="grouped">
                  {rows.map((t) => {
                    const info = state(t);
                    return (
                      <button key={t.id} className="row" onClick={() => choose(t.id)}>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold">
                            {basename(t.workspace)} · {t.agent}
                          </span>
                          <span className="my-1 line-clamp-2 text-sm wrap-anywhere">{t.prompt}</span>
                          <span className="text-sub block text-xs">
                            {when(t.startedAt)} · {info ? statusLabels[info.status] : t.done ? '已结束' : '运行中'}
                            {info?.changeCount ? ' · ' + info.changeCount + ' 项文件变更' : ''}
                          </span>
                        </span>
                        <ChevronRight size={16} className="text-muted" />
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null;
          })}
          <p className="hint mt-4">仅显示这台主机为本浏览器保留的 AI 任务。查看任务不会切换项目。</p>
        </>
      )}
    </Sheet>
  );
}
