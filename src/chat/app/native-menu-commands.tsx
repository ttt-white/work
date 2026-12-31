import { useEffect, useEffectEvent, useState } from 'react';
import { isMyGo } from 'mygo-runtime';
import { events } from '@/mygo';
import { useShell } from '@/chat/store';
import { nativeMenuCommand } from '@/chat/shared/lib/command-menu';
import { requestExplorerFind } from '@/chat/features/files/lib/explorer-find';
import { focusPaneComposer } from '@/chat/features/composer/lib/focus-pane-composer';
import { visiblePanes } from '@/chat/shared/lib/pane-grid';
import { cycleWorkspace } from '@/chat/features/sidebar/lib/sidebar-projects';
import { shortcutCovered } from '@/chat/shared/lib/workbench-shortcuts';
import type { WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';
import { focusTabContent } from '../features/workspace/components/recent-tab-switcher';
import { requestMarkdown } from '../features/markdown/components/markdown-commands';
import { retryableDialog } from '../shared/components/retryable-lazy';

const QuickOpen = retryableDialog(
  '转到文件',
  () => import('../features/files/components/quick-open'),
  ({ close }) => close(),
);

// Only AppShell mounts this bridge. Standalone plugin/preview windows therefore
// ignore workbench menu entries, even though they retain native Edit commands.
export function NativeMenuCommands({ catalog }: { catalog: WorktreeCatalog }) {
  const { shell, actions } = useShell();
  const [quickOpen, setQuickOpen] = useState(false);
  const handle = useEffectEvent((value: string) => {
    const command = nativeMenuCommand(value);
    if (
      !command ||
      document.hidden ||
      shell.workspaceView === 'starting' ||
      shell.pinnedTabClose ||
      shell.runningTabClose ||
      shell.dirtyFileClose ||
      shell.bulkTabClose ||
      shell.pluginTaskClose ||
      shell.orchestration ||
      catalog.creation ||
      quickOpen ||
      shortcutCovered()
    )
      return;
    if (command === 'open-settings' || command === 'open-shortcuts') {
      actions.openSettings(command === 'open-shortcuts' ? 'shortcuts' : undefined);
      return;
    }
    const page = shell.settingsOpen || !!shell.automationPage || !!shell.pluginPage;
    if (command === 'show-workspaces' || (command === 'toggle-left' && page)) {
      // Uses guardSettingsLeave, including unsaved plugin settings.
      actions.returnToWorkspaces();
      return;
    }
    if (page || shell.workspaceBusy) return;
    if (command === 'toggle-left') return actions.toggleSidebar();
    if (command === 'create') {
      if (!catalog.locked) catalog.requestCreation();
      return;
    }
    if (command === 'previous' || command === 'next') {
      if (catalog.locked) return;
      const next = cycleWorkspace(catalog.cards, shell.workspace.path, command === 'next' ? 1 : -1);
      if (next) void catalog.activate(next);
      return;
    }
    if (command === 'workspace-board') {
      if (catalog.locked) return;
      actions.revealActiveWorkspace();
      catalog.toggle();
      return;
    }
    if (!shell.workspace.path) return;
    if (command === 'new-agent') {
      if (shell.workspaceView !== 'workspace') actions.startWorkspaceChat();
      else {
        const group = shell.paneGroups.get(shell.activeGroupId)?.group;
        actions.createTab(group?.pluginTask ? undefined : group?.id);
      }
      focusPaneComposer();
      return;
    }
    if (command === 'new-tab') {
      const group = shell.paneGroups.get(shell.activeGroupId)?.group;
      actions.openTerminalTab(group?.pluginTask ? {} : { groupId: group?.id ?? shell.activeGroupId });
      return;
    }
    if (shell.workspaceView !== 'workspace') return;
    if (command === 'toggle-right') return actions.toggleRightSidebar();
    if (command === 'show-files' || command === 'show-search') {
      if (command === 'show-search') requestExplorerFind(shell.workspace, document.activeElement);
      actions.showExplorer();
      return;
    }
    if (command === 'show-search-panel' || command === 'show-changes' || command === 'show-history') {
      actions.setRightSidebarTab(command === 'show-changes' ? 'changes' : command === 'show-history' ? 'ai-vault' : 'search');
      actions.setRightSidebarOpen(true);
      return;
    }
    if (command === 'quick-open') return setQuickOpen(true);
    const group = shell.paneGroups.get(shell.activeGroupId)?.group;
    if (!group) return;
    const tab = group.tabs.find((entry) => entry.id === group.activeTabId);
    if (command === 'new-markdown' || command === 'open-markdown') {
      requestMarkdown(command === 'new-markdown' ? 'new' : 'open', group.id);
    } else if (command === 'save') {
      if (tab?.kind === 'file') void actions.saveFile(tab.id);
    } else if (command === 'close-tab') {
      // The normal actions prompt for pinned/running tabs and unsaved files.
      if (tab) actions.closeTab(group.id, tab.id);
      else actions.closePane(group.id);
    } else if (command === 'close-editors') actions.closeEditorTabs(group.id);
    else if (command === 'expand-pane') {
      if (shell.paneCount > 1) actions.toggleExpandGroup(group.id);
    } else if (command === 'previous-pane' || command === 'next-pane') {
      const groups = visiblePanes(shell.grid).flatMap((cell) => {
        const pane = shell.paneGroups.get(cell.id)?.group;
        return pane ? [pane] : [];
      });
      if (groups.length < 2) return;
      const at = groups.findIndex((pane) => pane.id === group.id);
      const next = groups[(at + (command === 'next-pane' ? 1 : -1) + groups.length) % groups.length];
      if (!next) return;
      actions.setActiveGroup(next.id);
      if (next.activeTabId) focusTabContent(next.id, next.activeTabId);
      else focusPaneComposer(next.id);
    } else if (command === 'split-right' || command === 'split-down') {
      const direction = command === 'split-right' ? 'row' : 'column';
      if (tab?.kind === 'terminal') actions.splitTerminalPane(group.id, tab.id, direction);
      else if (tab?.kind === 'chat') actions.splitGroup(group.id, direction);
    }
  });
  useEffect(() => {
    if (!isMyGo()) return;
    return events.nativeMenuCommand.on(handle);
  }, []);
  return quickOpen ? <QuickOpen close={() => setQuickOpen(false)} onLoadErrorClose={() => setQuickOpen(false)} /> : null;
}
