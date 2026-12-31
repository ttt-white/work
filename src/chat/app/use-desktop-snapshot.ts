import { useCallback, useEffect, useRef, useState } from 'react';
import { isMyGo } from 'mygo-runtime';

// Schedule the next read after the current one completes. A manual refresh
// during a read requests exactly one follow-up. Keep the last good snapshot.
export function useDesktopSnapshot<T>(read: (signal: AbortSignal) => Promise<T>, interval: number, key = '') {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const request = useRef<() => void>(() => {});
  const refresh = useCallback(() => request.current(), []);
  useEffect(() => {
    if (!isMyGo() || interval <= 0) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    let busy = false,
      again = false;
    const run = async (manual = false) => {
      window.clearTimeout(timer);
      if (signal.aborted || (!manual && document.hidden)) return;
      if (busy) {
        again ||= manual;
        return;
      }
      busy = true;
      if (manual) setLoading(true);
      try {
        const next = await read(signal);
        if (!signal.aborted) {
          setData(next);
          setError('');
        }
      } catch (cause) {
        if (!signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        busy = false;
        if (!signal.aborted) {
          setLoading(false);
          const queued = again;
          again = false;
          timer = window.setTimeout(() => void run(queued), queued ? 0 : interval);
        }
      }
    };
    const resume = () => void run();
    request.current = () => void run(true);
    void run(true);
    document.addEventListener('visibilitychange', resume);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
      request.current = () => {};
    };
  }, [read, interval, key]);
  return { data, error, loading, refresh };
}
