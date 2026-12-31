import { rememberAgentCommands } from '../../../plugins/client';
import { useEffect, useState } from 'react';
import { isMyGo } from 'mygo-runtime';
import { AppService, type SlashCatalog } from '@/mygo';
import type { AgentId } from '@/chat/types';

type ScanResult = { key: string; status: 'ready' | 'error'; catalog?: SlashCatalog };

/** One fresh catalog per open. Never render the previous agent/worktree's results. */
export function useSlashCatalog(agent: AgentId, path: string, open: boolean) {
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<ScanResult>();
  const key = agent + '\0' + path + '\0' + request;
  const desktop = isMyGo();
  if (result && (!open || result.key !== key)) setResult(undefined);
  useEffect(() => {
    if (!open || !desktop) return;
    const controller = new AbortController();
    const { signal } = controller;
    void AppService.slashCommands
      .with({ signal })(agent, path)
      .then((catalog) => {
        if (signal.aborted) return;
        if (catalog?.agent !== agent) {
          setResult({ key, status: 'error' });
          return;
        }
        rememberAgentCommands(agent, path, catalog);
          setResult({ key, catalog, status: 'ready' });
      })
      .catch(() => {
        if (!signal.aborted) setResult({ key, status: 'error' });
      });
    return () => controller.abort();
  }, [agent, path, open, desktop, key]);
  const current = open && result?.key === key ? result : undefined;
  return {
    catalog: current?.catalog,
    status: current?.status ?? (open && desktop ? ('loading' as const) : ('ready' as const)),
    retry: () => setRequest((value) => value + 1),
  };
}
