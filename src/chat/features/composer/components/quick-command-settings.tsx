import type { QuickCommandEdit as Editor } from './quick-command-dialog';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { AGENT_NAMES } from '@/chat/data';
import { useShell } from '@/chat/store';
import { type WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';
import { Button } from '@/chat/ui/button';
import { SettingsRow } from '../../settings/components/settings-layout';

import { QuickCommandDialog, QuickCommandRowActions } from './quick-commands';

export function QuickCommandSettings({ catalog }: { catalog: WorktreeCatalog }) {
  const { shell } = useShell();
  const [editor, edit] = useState<Editor>();
  const project = catalog.byPath.get(shell.workspace.path)?.repository.path ?? shell.workspace.path;
  return (
    <>
      {!shell.quickCommands.length && (
        <p className="text-muted-foreground px-5 py-4 text-xs">还没有快捷命令。添加后可从窗格菜单运行。</p>
      )}
      {shell.quickCommands.map((item) => (
        <SettingsRow
          key={item.id}
          title={item.title}
          description={[
            item.scope === 'global' ? '全局' : item.workspacePath,
            item.action === 'agent-prompt'
              ? AGENT_NAMES[item.agent]
              : item.action === 'draft'
                ? '聊天草稿'
                : item.appendEnter
                  ? '运行'
                  : '插入',
            item.command.slice(0, 180),
          ]
            .filter(Boolean)
            .join(' · ')}
          control={<QuickCommandRowActions item={item} edit={edit} />}
        />
      ))}
      <div className="px-5 py-3">
        <Button id="add-quick-command" variant="outline" size="sm" onClick={() => edit({ action: 'add' })}>
          <Plus />
          添加快捷命令
        </Button>
      </div>
      {editor && <QuickCommandDialog current={editor} project={project} catalog={catalog} close={() => edit(undefined)} />}
    </>
  );
}
