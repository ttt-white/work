import { useSyncExternalStore } from 'react';
import { isMyGo } from 'mygo-runtime';
import { AppService, type AgentCLIInstallation } from '@/mygo';
import type { AgentId } from '../../../types';
import { isRemote } from '../../../shared/lib/remote-window';

let view: { status: AgentCLIInstallation | null; open: boolean; connectionError: string } = {
  status: null,
  open: false,
  connectionError: '',
};
const listeners = new Set<() => void>();
function publish(change: Partial<typeof view>) {
  view = { ...view, ...change };
  listeners.forEach((listener) => listener());
}
export function installationBusy(status = view.status) {
  return !!status && ['starting', 'installing', 'checking', 'cancelling'].includes(status.phase);
}
export function useCLIInstallation() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => view,
  );
}
export function showCLIInstallation(open = true) {
  publish({ open });
}
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
let pollTimer: ReturnType<typeof setTimeout> | undefined;
function monitor(id: string, refresh: () => void) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    try {
      const status = await AppService.getAgentCLIInstallation(id);
      if (view.status?.id !== id) return;
      publish({ status, connectionError: '' });
      if (!installationBusy(status)) {
        refresh();
        return;
      }
    } catch (error) {
      if (view.status?.id !== id) return;
      // Losing a status response cannot mean the installer has finished.
      publish({ connectionError: '暂时无法读取进度，正在重连。' + message(error) });
    }
    monitor(id, refresh);
  }, 700);
}
export async function startCLIInstallation(agent: AgentId, method: string, refresh: () => void) {
  if (!isMyGo() || isRemote) return;
  if (installationBusy()) {
    if (view.status?.agent === agent) showCLIInstallation();
    return;
  }
  publish({ status: { id: '', agent, method, command: '', phase: 'starting', problem: '' }, open: true, connectionError: '' });
  try {
    const status = await AppService.installAgentCLI(agent, method);
    publish({ status });
    monitor(status.id, refresh);
  } catch (error) {
    // A lost start response may still have launched the process. Recover it
    // before allowing a second installation.
    try {
      const status = await AppService.getAgentCLIInstallation('');
      if (status.id && installationBusy(status)) {
        publish({ status });
        monitor(status.id, refresh);
        return;
      }
    } catch {
      /* Show the original start error. */
    }
    publish({ status: { ...view.status!, phase: 'failed', problem: message(error) } });
  }
}
let restored = false;
export async function restoreCLIInstallation(refresh: () => void) {
  if (restored || !isMyGo() || isRemote || view.status) return;
  restored = true;
  try {
    const status = await AppService.getAgentCLIInstallation('');
    if (!view.status && status.id) {
      publish({ status });
      if (installationBusy(status)) monitor(status.id, refresh);
    }
  } catch {
    /* No installation owned by this window. */
  }
}
export async function cancelCLIInstallation() {
  if (!view.status?.id || view.status.phase !== 'installing') return;
  const id = view.status.id;
  publish({ status: { ...view.status, phase: 'cancelling' } });
  try {
    await AppService.cancelAgentCLIInstallation(id);
  } catch (error) {
    publish({ connectionError: message(error) });
  }
}
