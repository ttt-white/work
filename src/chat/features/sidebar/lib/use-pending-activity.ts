import { createContext, useContext, useEffect, useState } from 'react';
import { isMyGo } from 'mygo-runtime';
import { AcceptanceService, AppService, RemoteService, events } from '@/mygo';
import { useShellFields } from '../../../store';
import { usePlugins } from '../../../plugins/client';
import { isRemote, remoteID } from '../../../shared/lib/remote-window';
import { useScopedRead } from '../../../shared/lib/use-scoped-read';
import { pendingActivities, type Issue } from './activity';

const readWork = (signal: AbortSignal) => AcceptanceService.inbox.with({ signal })();
const readRuns = (signal: AbortSignal) => AppService.listAutomations.with({ signal })();
const readRemote = (signal: AbortSignal) => RemoteService.tasks.with({ signal })();
export const PendingContext = createContext<ReturnType<typeof usePendingSource> | null>(null);
export function usePendingActivity() {
  const value = useContext(PendingContext);
  if (!value) throw Error('缺少活动服务');
  return value;
}
export function usePendingSource() {
  const { shell, actions } = useShellFields('workspaceActivity');
  const { snapshot } = usePlugins();
  const [ready, enable] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => enable(true), 300);
    return () => clearTimeout(id);
  }, []);
  const [now,setNow]=useState(Date.now);
  const [tick, bump] = useState(0);
  const refresh = () => bump((n) => n + 1);
  const work = useScopedRead(ready && isMyGo() && !isRemote, readWork, tick, 'inbox:local');
  const runs = useScopedRead(ready && isMyGo(), readRuns, tick, 'inbox:runs');
  const remote = useScopedRead(ready && isMyGo() && isRemote, readRemote, tick, 'inbox:remote');
  useEffect(() => {
    if (!isMyGo()) return;
    let timer = 0;
    const signal = () => {
      if (!timer)
        timer = window.setTimeout(() => {
          timer = 0;
          setNow(Date.now());
          bump((n) => n + 1);
        }, 250);
    };
    const off = events.automationsChanged.on(signal),
      stop = events.orchestrationChanged.on(signal);
    const interval = window.setInterval(() => {
      if (!document.hidden) signal();
    }, 30000);
    window.addEventListener('focus', signal);
    return () => {
      off();
      stop();
      clearInterval(interval);
      clearTimeout(timer);
      window.removeEventListener('focus', signal);
    };
  }, []);
  const files: Issue[] = [];
  for (const [path, activity] of shell.workspaceActivity)
    for (const tab of activity.tabs)
      if (tab.conflict)
        files.push({
          kind: 'file',
          project: path,
          id: tab.tabId,
          title: tab.file || tab.title,
          detail: tab.conflict,
          when: activity.visited,
          failed: true,
        });
  const items = pendingActivities(
    remoteID,
    Array.isArray(work.value) ? work.value : [],
    runs.value?.runs ?? [],
    isRemote ? null : snapshot,
    Array.isArray(remote.value) ? remote.value : [],
    files,
  );
  const open = async (i: Issue) => {
    try {
      switch (i.kind) {
        case 'worker':
        case 'acceptance': {
          const latest = await AcceptanceService.inbox();
          if (!latest.some((w) => w.runId === i.runId && w.id === i.id && w.kind === i.kind && w.when === i.when)) break;
          actions.openOrchestration(i.runId, i.taskId, i.kind === 'acceptance');
          return true;
        }
        case 'automation': {
          const detail = await AppService.readAutomationRun(i.id);
          if (detail.run.id !== i.id || detail.run.automationId !== i.taskId) break;
          actions.openAutomations(i.taskId, i.id);
          return true;
        }
        case 'file': {
          const tab = shell.workspaceActivity.get(i.project)?.tabs.find((t) => t.tabId === i.id && t.conflict);
          if (!tab || !(await actions.openProject(i.project))) break;
          actions.activateTab(tab.groupId, i.id);
          return true;
        }
        case 'plugin':
          actions.openSettings(
            'plugins',
            null,
            snapshot?.installed.some((p) => p.current.manifest.key === i.id) ? 'plugin-log:' + i.id : undefined,
          );
          return true;
        case 'remote':
          if (!(await RemoteService.tasks()).some((t) => t.id === i.id && t.workspace === i.project && t.done && t.failure)) break;
          if (await actions.openRemoteTask(i.id, i.project)) return true;
          break;
      }
      actions.notifyToast('事项已变化，已刷新活动列表');
    } catch (e) {
      actions.notifyToast(e instanceof Error ? e.message : String(e));
    }
    refresh();
    return false;
  };
  return { items, now, open, refresh, ready, error: work.error || runs.error || remote.error };
}
