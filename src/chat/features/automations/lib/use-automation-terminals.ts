import { isRemote } from '../../../shared/lib/remote-window';
import { useEffect } from 'react';
import { isMyGo } from 'mygo-runtime';
import { AppService, events } from '@/mygo';

export function useAutomationTerminals() {
  useEffect(() => {
    if (!isMyGo()) return;
    let live = true,
      reading = false,
      again = false;
    const active = new Map<string, () => void>();
    const check = async () => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      try {
        while (live) {
          const job = await AppService.claimAutomationTerminal();
          if (!job?.runId) break;
          const module = await import('./automation-terminal').catch(() => null);
          if (!live || !module) {
            void AppService.advanceAutomationTerminal(job.runId, job.deliveryId, 'disconnected', '').catch(() => {});
            break;
          }
          active.set(
            job.runId,
            module.watch(job, () => active.delete(job.runId)),
          );
        }
      } catch {
        /* The next service event retries a transient bridge failure. */
      } finally {
        reading = false;
        if (live && again) {
          again = false;
          void check();
        }
      }
    };
    const off = events.automationsChanged.on(() => void check());
    const offWorkers = events.orchestrationChanged.on(() => void check());
    const timer = window.setTimeout(() => void check(), 0);
    const poll = isRemote ? window.setInterval(() => void check(), 2000) : undefined;
    return () => {
      live = false;
      window.clearTimeout(timer);
      window.clearInterval(poll);
      off();
      offWorkers();
      for (const cancel of active.values()) cancel();
    };
  }, []);
}
