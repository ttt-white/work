import { useSyncExternalStore } from 'react';

// Only the WebView parsing this PTY gets its live frame. Never send a rendered
// screen to a model or persist it as a question in the worker journal.
export type WorkerTerminalPrompt = { id: string; screen: string; submitted: boolean };
const screens = new Map<string, WorkerTerminalPrompt>();
const subscribers = new Set<() => void>();
function subscribe(listener: () => void) {
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
}
export function setTerminalPrompt(dispatch: string, prompt?: WorkerTerminalPrompt) {
  if (prompt) screens.set(dispatch, prompt);
  else if (!screens.delete(dispatch)) return;
  subscribers.forEach((notify) => notify());
}
export function useWorkerTerminalPrompt(dispatch: string) {
  return useSyncExternalStore(subscribe, () => screens.get(dispatch));
}
