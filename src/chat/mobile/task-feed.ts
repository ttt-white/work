import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Host, RemoteTask } from '../../mygo';
import { message, unsupported, type Call, type Client, type TaskState } from './client';

function subscribe(listener: () => void) {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
}
const isVisible = () => !document.hidden;
export const useForeground = () => useSyncExternalStore(subscribe, isVisible);

export type TaskStates = Map<string, TaskState>;
export const ended = (status: TaskState['status']) => ['stopped', 'completed', 'failed'].includes(status);
export const statusLabels = {
  running: '运行中',
  pending: '待确认',
  stopping: '正在停止',
  stopped: '已停止',
  completed: '已完成',
  failed: '执行失败',
};
export type TaskFeed = ReturnType<typeof useTaskFeed>;

// One long poll per visible device. Keep the original task catalogue so a
// host without the subscription can still resume chat and terminal sessions.
export function useTaskFeed(client: Client, host: Host, call: Call, active: boolean) {
  const id = host.device.id;
  const [list, setList] = useState<RemoteTask[]>([]);
  const catalogue = useRef<RemoteTask[]>([]);
  const [error, setError] = useState('');
  const [alert, setAlert] = useState<TaskState>();
  const epoch = useMemo(() => ({ active, call }), [active, call]);
  const [snapshot, setSnapshot] = useState<{ epoch: typeof epoch; states: TaskStates; legacy: boolean }>();
  const current = useRef(epoch);
  const previous = useRef<TaskStates | null>(null);
  useLayoutEffect(() => {
    current.current = epoch;
    return () => {
      current.current = { ...epoch, active: false };
    };
  }, [epoch]);
  const inFlight = useRef<{ epoch: typeof epoch; promise: Promise<void> } | null>(null);
  const reloadTasks = useCallback(
    function reload(afterWrite = false): Promise<void> {
      if (!epoch.active || epoch !== current.current || document.hidden) return Promise.resolve();
      if (inFlight.current?.epoch === epoch) {
        // A read started before a terminal write can legitimately miss it.
        const pending = inFlight.current.promise;
        return afterWrite
          ? pending.then(
              () => reload(),
              () => reload(),
            )
          : pending;
      }
      const promise = call('tasks')
        .then((tasks) => {
          if (current.current !== epoch) return;
          catalogue.current = tasks;
          setList(tasks);
          setError('');
        })
        .catch((e) => {
          if (current.current === epoch) setError(message(e));
          throw e;
        })
        .finally(() => {
          if (inFlight.current?.promise === promise) inFlight.current = null;
        });
      inFlight.current = { epoch, promise };
      return promise;
    },
    [call, epoch],
  );
  const receive = useEffectEvent((states: TaskStates) => {
    const before = previous.current;
    if (before) {
      const changed = [...states.values()].filter((s) => {
        const last = before.get(s.id);
        return (
          (s.status === 'pending' && s.approvalId !== last?.approvalId) || (ended(s.status) && (!last || !ended(last.status)))
        );
      });
      if (changed.length) setAlert(changed.find((s) => s.status === 'pending') ?? changed[0]);
    }
    previous.current = states;
    setSnapshot({ epoch, states, legacy: false });
    // The light feed deliberately omits prompts. Only refetch the catalogue
    // when IDs change, not on every tool call, heartbeat or approval.
    const differs = () =>
      [...states.keys()].some((key) => !catalogue.current.some((t) => t.id === key)) ||
      catalogue.current.some((t) => t.kind === 'chat' && !states.has(t.id));
    if (!differs()) return;
    const request = inFlight.current;
    if (request?.epoch === epoch) {
      // A new turn can start while the previous catalogue is in flight.
      // Recheck its response once against the latest subscription revision.
      void request.promise
        .then(() => {
          if (previous.current === states && differs()) void reloadTasks().catch(() => {});
        })
        .catch(() => {});
    } else void reloadTasks().catch(() => {});
  });
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    const watch = client.call(id, host.generation, signal);
    let revision = 0;
    let timer = 0;
    let failures = 0;
    async function listen() {
      try {
        while (!signal.aborted && !document.hidden) {
          const next = await watch('watchTaskStates', revision);
          if (signal.aborted || current.current !== epoch) return;
          if (next.revision !== revision) receive(new Map((next.states ?? []).map((s) => [s.id, s])));
          revision = next.revision;
          failures = 0;
        }
      } catch (e) {
        if (signal.aborted || current.current !== epoch) return;
        if (unsupported(e)) {
          setSnapshot({ epoch, states: new Map(), legacy: true });
          return;
        }
        revision = 0;
        setSnapshot(undefined);
        timer = window.setTimeout(() => void listen(), Math.min(15000, 1000 * 2 ** failures++));
      }
    }
    void reloadTasks().catch(() => {});
    void listen();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [id, host.generation, client, active, epoch, reloadTasks]);
  useEffect(() => {
    if (!alert) return;
    const timer = window.setTimeout(() => setAlert(undefined), 6000);
    return () => window.clearTimeout(timer);
  }, [alert]);
  const states = snapshot?.states;
  const tasks = useMemo(
    () =>
      list.map((task) => {
        const state = states?.get(task.id);
        return state && ended(state.status) && !task.done ? { ...task, done: true } : task;
      }),
    [list, states],
  );
  return {
    tasks,
    states,
    ready: active && snapshot?.epoch === epoch,
    legacy: snapshot?.legacy ?? false,
    alert,
    clearAlert: () => setAlert(undefined),
    error,
    reloadTasks,
  };
}
