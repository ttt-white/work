import { useEffect, useEffectEvent, useState } from 'react';

// A link must disappear at its own deadline even when a status read fails
// or a suspended window resumes with an unchanged status snapshot.
export function usePairingExpiry(expires: number | undefined, onExpire: () => void) {
  const notify = useEffectEvent((scheduled: number) => {
    if (expires === scheduled) onExpire();
  });
  useEffect(() => {
    if (!expires) return;
    let timer: number;
    const stop = () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pageshow', check);
    };
    const check = () => {
      window.clearTimeout(timer);
      const remaining = expires * 1000 - Date.now();
      if (remaining > 0) {
        timer = window.setTimeout(check, remaining);
        return;
      }
      stop();
      notify(expires);
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pageshow', check);
    timer = window.setTimeout(check, expires * 1000 - Date.now());
    return stop;
  }, [expires]);
}

export function usePairingDeadline(expires: number | undefined, refresh: () => Promise<void>) {
  const [elapsed, setElapsed] = useState<number>();
  usePairingExpiry(expires, () => {
    setElapsed(expires);
    if (!document.hidden) void refresh();
  });
  return !!expires && elapsed === expires;
}
