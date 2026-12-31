import { Channel, isMyGo } from 'mygo-runtime';
import { AppService, type WorkspaceFileEvent } from '@/mygo';

type WatchHandler = (events: WorkspaceFileEvent[]) => void;
type Subscription = { listeners: Set<WatchHandler>; stop: () => void };
const watches = new Map<string, Subscription>();

/** The editor and explorer share a native watch, including across splits. */
export function watchDirectory(root: string, dir: string, handler: WatchHandler) {
  if (!root || !isMyGo()) return () => {};
  const id = JSON.stringify([root, dir]);
  let subscription = watches.get(id);
  if (!subscription) {
    const controller = new AbortController();
    const listeners = new Set<WatchHandler>();
    let fallback: number | undefined;
    const deliver = (events: WorkspaceFileEvent[]) => {
      if (!controller.signal.aborted) listeners.forEach((fn) => fn(events));
    };
    const refresh = () => {if(!document.hidden)deliver([]);};
    const poll = () => {
      if (controller.signal.aborted) return;
      fallback = window.setInterval(refresh, 4000);
      document.addEventListener('visibilitychange',refresh);
    };
    void AppService.watchWorkspaceDirectory
      .with({ signal: controller.signal })(root, dir, new Channel<WorkspaceFileEvent[]>(deliver))
      .then(poll, poll);
    subscription = {
      listeners,
      stop: () => {
        controller.abort();
        document.removeEventListener('visibilitychange',refresh);
        window.clearInterval(fallback);
      },
    };
    watches.set(id, subscription);
  }
  subscription.listeners.add(handler);
  return () => {
    subscription.listeners.delete(handler);
    if (!subscription.listeners.size) {
      subscription.stop();
      watches.delete(id);
    }
  };
}
