import { AppService, events, type ChatChangeScope } from '@/mygo';
import { createContext, useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import { isRemote } from '@/chat/shared/lib/remote-window';
import { isMyGo } from 'mygo-runtime';

export type ChangePanelTarget = {
  scope: ChatChangeScope;
  groupId: string;
  tabId: string;
  trigger: HTMLElement;
};
export const ChangePanelContext = createContext<
  [ChangePanelTarget | null, Dispatch<SetStateAction<ChangePanelTarget | null>>] | null
>(null);

export function useChatChanges(path: string, conversationId: string, list: boolean) {
  const scope = useMemo(() => ({ path, conversationId }), [path, conversationId]);
  const key = JSON.stringify([path, conversationId]);
  const [version, refresh] = useState(0);
  const enabled = isMyGo() && !isRemote && !!path && !!conversationId;
  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    const off = events.chatChangesChanged.on((changed) => {
      if (changed.path !== path || changed.conversationId !== conversationId || timer !== undefined) return;
      // Multi-file calls publish a short burst of notifications.
      timer = window.setTimeout(() => {
        timer = undefined;
        refresh((v) => v + 1);
      }, 32);
    });
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, [enabled, path, conversationId]);
  const readSummary = useCallback((signal: AbortSignal) => AppService.chatChangeSummary.with({ signal })(scope), [scope]);
  const readList = useCallback((signal: AbortSignal) => AppService.chatChanges.with({ signal })(scope), [scope]);
  const summary = useScopedRead(enabled, readSummary, version, key);
  const records = useScopedRead(enabled && list, readList, version, key);
  return { scope, summary, records, retry: () => refresh((v) => v + 1) };
}
