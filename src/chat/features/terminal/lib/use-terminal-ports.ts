import { createContext, useContext, useMemo } from 'react';
import { AppService, type WorkspacePort } from '@/mygo';
import { useShellFields } from '@/chat/store';
import { useDesktopSnapshot } from '../../../app/use-desktop-snapshot';

const empty = new Map<string, WorkspacePort[]>();
const readPorts = (signal: AbortSignal) => AppService.workspacePorts.with({ signal })();

export function useWorkspacePortMonitor() {
  const { shell } = useShellFields('workspace','workspaceActivity','workspaceView');
  const key = JSON.stringify([
    shell.workspace.recent.map((row) => row.path),
    [...shell.workspaceActivity.values()].flatMap((entry) => entry.ptyIds).sort(),
  ]);
  const { data, error, loading, refresh } = useDesktopSnapshot(readPorts, shell.workspaceView === 'starting' ? 0 : 15000, key);
  return useMemo(() => {
    const groups = new Map<string, WorkspacePort[]>();
    const external: WorkspacePort[] = [];
    for (const row of data ?? []) {
      if (!row.workspace) {
        external.push(row);
        continue;
      }
      const group = groups.get(row.workspace) ?? [];
      group.push(row);
      groups.set(row.workspace, group);
    }
    return { groups, external, count: (data?.length ?? 0) - external.length, error, loading, refresh };
  }, [data, error, loading, refresh]);
}
export const WorkspacePortsContext = createContext<ReturnType<typeof useWorkspacePortMonitor> | null>(null);
export function useWorkspacePorts() {
  const store = useContext(WorkspacePortsContext);
  if (!store) throw new Error('工作区端口服务不可用');
  return store;
}
export function useTerminalPorts(enabled: boolean) {
  const { groups } = useWorkspacePorts();
  return enabled ? groups : empty;
}
