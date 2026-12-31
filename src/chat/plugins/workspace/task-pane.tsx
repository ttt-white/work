import { useState } from 'react';
import type { PluginTaskBinding, PluginPane } from './plugin-panes';
import { useShellActions } from '../../store';
import { Button } from '../../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog';
import { usePlugins } from '../client';
import { resolvePluginPage } from '../model';
import { PluginPanel } from '../panel';
import { PageMemory } from '../panels/page-memory';
export default function PluginTaskPane({ pane }: { pane: PluginPane; groupId: string }) {
  const { snapshot } = usePlugins();
  const page = resolvePluginPage(snapshot, pane.task.page);
  const [memory] = useState(() => new PageMemory());
  if (!page) return <p className="text-muted-foreground m-auto p-4 text-sm">插件不可用，请在插件管理中恢复服务。</p>;
  return (
    <PluginPanel
      panel={page}
      page={{ state: memory.forPage(pane.task.page), visible: true, retain: () => {}, route: pane.task.page.route }}
    />
  );
}
export function ClosePluginTask({ task }: { task: PluginTaskBinding }) {
  const actions = useShellActions();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) actions.resolvePluginClose(task, false);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>隐藏任务窗格</DialogTitle>
          <DialogDescription>隐藏后任务继续运行。可从插件页面重新打开，或在任务窗格中停止任务。</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => actions.resolvePluginClose(task, false)}>
            返回任务
          </Button>
          <Button onClick={() => actions.resolvePluginClose(task, true)}>隐藏窗格</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
