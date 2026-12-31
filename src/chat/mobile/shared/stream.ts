import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { message, type Batch } from '../connection/client';
import type { PaneProps } from '../workbench';

// Scope the component using this hook to one task ID. A remount replays the
// bounded host history. A transient disconnect resumes at the last cursor.
export function useStream(
  { client, host, connected, visible, reloadTasks, feed, tasks, workspace: { path } }: PaneProps,
  id: string,
  kind: 'chat' | 'terminal' | 'desktop',
  append: (batch: Batch) => void,
) {
  const cursor = useRef(0);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const receive = useEffectEvent(append);
  const finish = useEffectEvent(() => {
    // The current subscription supplies chat completion. Opening a retained
    // result must not refetch the entire task catalogue.
    if (kind === 'desktop' || (kind === 'chat' && feed.ready && !feed.legacy)) return;
    if (!tasks.some((task) => task.id === id && task.done)) void reloadTasks(true).catch(() => {});
  });
  const hostID = host.device.id;
  useEffect(() => {
    if (!connected || !visible || document.hidden || done) return;
    const controller = new AbortController();
    const { signal } = controller;
    let frame = 0;
    let pending: Batch | undefined;
    function flush() {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      if (pending) receive(pending);
      pending = undefined;
    }
    let retry = 0;
    let failures = 0;
    const call = client.call(hostID, host.generation, signal);
    async function read() {
      try {
        while (!signal.aborted && !document.hidden) {
          const batch =
            kind === 'desktop'
              ? await call('readDesktopTurn', path, id, cursor.current)
              : await call(kind === 'chat' ? 'readTurn' : 'terminalOutput', id, cursor.current);
          signal.throwIfAborted();
          if (kind !== 'terminal') {
            const updates = pending?.Updates ?? [];
            if (batch.Updates) updates.push(...batch.Updates);
            pending = {
              ...batch,
              ...(pending?.Prompt ? { Prompt: pending.Prompt } : {}),
              ...(pending?.History ? { History: pending.History } : {}),
              Gap: batch.Gap || !!pending?.Gap,
              Updates: updates,
            };
            if (batch.Done || updates.length >= 512) flush();
            else if (!frame) frame = requestAnimationFrame(flush);
          } else receive(batch);
          cursor.current = batch.Next;
          failures = 0;
          setError('');
          if (batch.Done) {
            setDone(true);
            finish();
            return;
          }
        }
      } catch (e) {
        if (signal.aborted) return;
        setError(message(e));
        void client.reconnect(hostID).catch(() => {});
        // Resume only the idempotent read, from the last consumed sequence.
        // Never retry a write or run a command from here.
        if (failures < 3) retry = window.setTimeout(() => void read(), 1000 * 2 ** failures++);
      }
    }
    void read();
    return () => {
      window.clearTimeout(retry);
      controller.abort();
      // The cursor includes the queued batch even when a visibility switch
      // suspends animation frames. Commit it once before the next read.
      flush();
    };
  }, [id, kind, client, hostID, host.generation, connected, visible, attempt, done, reloadTasks, path]);
  return { done, error, retry: () => setAttempt((n) => n + 1) };
}
