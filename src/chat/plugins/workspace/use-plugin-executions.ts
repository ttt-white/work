import { useEffect, useEffectEvent } from 'react';
import { PluginService, events } from '@/mygo';
import { useShell } from '../../store';
import { usePlugins } from '../client';
import { activePlugins, pluginRef } from '../model';
export function usePluginExecutions() {
  const { shell, actions } = useShell();
  const { snapshot } = usePlugins();
  const tracked = useEffectEvent(() =>
    [...shell.paneGroups.values()].flatMap(({ group }) => (group.pluginTask ? [group.pluginTask.task.ref.runId] : [])),
  );
  useEffect(() => {
    if (!snapshot) return;
    let active = true,
      pending = false;
    async function read() {
      if (pending || document.hidden) return;
      pending = true;
      try {
        for (const i of activePlugins(snapshot)) {
          if (!i.running || !i.current.manifest.service) continue;
          const m = i.current.manifest;
          const page = await PluginService.executionPanes(m.key, m.hash, tracked());
          if (!active) return;
          if (!page.panel) continue;
          const scope = pluginRef(snapshot!, m);
          actions.syncPluginPanes(
            page.tasks.map((task) => ({
              ...task,
              page: { scope, panel: page.panel, route: { topic: task.topicId, task: JSON.parse(JSON.stringify(task.ref)) } },
            })),
            page.allocate,
          );
        }
      } catch {
        /* A restarting service is retried without discarding existing panes. */
      } finally {
        pending = false;
      }
    }
    void read();
    const tick = setInterval(() => void read(), 2500);
    const off = events.orchestrationChanged.on(() => void read());
    return () => {
      active = false;
      clearInterval(tick);
      off();
    };
  }, [snapshot, actions]);
}
