import { FileText, GitCompare, GitGraph, MessageSquare, TerminalSquare } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cycleTab, orderedTabs, switcherReleased, tabNavigationIntent, type TabNavTarget } from '@/chat/features/workspace/lib/tab-navigation';
import { useShell, tabTitle, isDirtyFileTab, type ShellState, type WorkbenchTab } from '@/chat/store';
import { cn } from '@/lib/class-names';

import { visiblePanes } from '@/chat/shared/lib/pane-grid';
import { IS_MAC, shortcutAction } from '@/chat/shared/lib/keyboard-bindings';
import { shortcutCovered, terminalOwnsShortcut } from '@/chat/shared/lib/workbench-shortcuts';

function switchTargets(shell: ShellState, order = shell.tabOrder) {
  // Visible panes come first, followed by content displaced at capacity.
  const cells = visiblePanes(shell.grid);
  const keys = [...cells.map((cell) => cell.id), ...cells.flatMap((cell) => cell.background)];
  const groups = keys.map((id) => shell.paneGroups.get(id)!.group);
  const recent = new Map<string, number>();
  if (order === 'mru') {
    for (const activity of shell.workspaceActivity.values()) {
      for (const tab of activity.tabs) recent.set(tab.tabId, tab.recency);
    }
  }
  return orderedTabs(groups, shell.activeGroupId, order, recent);
}

function Icon({ tab }: { tab: WorkbenchTab }) {
  const Glyph =
    tab.kind === 'terminal'
      ? TerminalSquare
      : tab.kind === 'chat'
        ? MessageSquare
        : tab.gitView?.kind === 'graph'
          ? GitGraph
          : tab.gitView
            ? GitCompare
            : FileText;
  return <Glyph className="text-muted-foreground size-3.5 shrink-0" />;
}
export function focusTabContent(groupId: string, tabId: string) {
  requestAnimationFrame(() => {
    const pane = document.querySelector(`[data-tab-group-id="${CSS.escape(groupId)}"]`);
    if (!pane?.querySelector(`[data-tab-id="${CSS.escape(tabId)}"][data-active=true]`)) return;
    const target =
      pane.querySelector<HTMLElement>(
        '[data-native-chat-prompt-editor], [data-terminal-active] .xterm-helper-textarea, [data-file-pane] textarea, [data-git-view] [tabindex="0"], [data-markdown-preview]',
      ) ?? pane.querySelector<HTMLElement>('.workbench-title[data-active=true]');
    target?.focus({ preventScroll: true });
  });
}

export function RecentTabSwitcher() {
  const { shell, actions } = useShell();
  const [selected, setSelected] = useState<string | null>(null);
  const held = useRef<string | null>(null);
  const scope = JSON.stringify([shell.workspace.path, shell.workspace.branch, shell.workspace.detached]);
  const cancel = () => {
    held.current = null;
    setSelected(null);
  };
  useLayoutEffect(() => {
    cancel();
  }, [scope, shell.settingsOpen]);
  useLayoutEffect(() => {
    if (shell.settingsOpen || shell.workspaceView !== 'workspace' || shell.workspaceBusy) {
      cancel();
      return;
    }
    const select = (row: TabNavTarget<WorkbenchTab>) => {
      actions.activateTab(row.groupId, row.tab.id);
      focusTabContent(row.groupId, row.tab.id);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (held.current && e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancel();
        return;
      }
      const intent = tabNavigationIntent(e, IS_MAC);
      if (!intent) return;
      const action = shortcutAction(e, IS_MAC, true);
      if (!action || terminalOwnsShortcut(e, action)) return;
      if (
        e.target instanceof Element &&
        e.target.closest('input, textarea, [contenteditable=true], select, [role=textbox]') &&
        !e.target.closest('.xterm, .monaco-editor, [data-native-chat-prompt-editor], [data-markdown-editor]')
      )
        return;
      if (shortcutCovered()) {
        cancel();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (intent.kind !== 'recent' && e.repeat) return;
      const { items, active } = switchTargets(shell, intent.kind === 'recent' ? shell.tabOrder : 'sequential');
      if (intent.kind === 'recent') {
        if (items.length < 2) return;
        const next = cycleTab(items, held.current ?? active, intent);
        if (next) {
          held.current = next.tab.id;
          setSelected(held.current);
        }
      } else {
        cancel();
        const next = cycleTab(items, active, intent);
        if (next) select(next);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (!held.current || !switcherReleased(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const next = switchTargets(shell, 'sequential').items.find((row) => row.tab.id === held.current);
      cancel();
      if (next && !shortcutCovered()) select(next);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', cancel);
    window.addEventListener('pointerdown', cancel, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('pointerdown', cancel, true);
    };
  }, [actions, shell]);
  if (!selected) return null;
  const { items } = switchTargets(shell);
  if (!items.some((row) => row.tab.id === selected)) return null;
  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[100] flex items-start justify-center pt-[12vh]">
      <div
        className="work-dialog w-[min(22.5rem,calc(100vw-3rem))] overflow-hidden"
        role="listbox"
        aria-label="切换会话和文件"
        aria-activedescendant={`switch-tab-${selected}`}
      >
        <div className="text-muted-foreground border-b px-2 py-1 text-[11px] font-semibold">切换会话和文件</div>
        <div className="max-h-[min(18rem,60vh)] overflow-hidden py-0.5">
          {items.map(({ tab }) => (
            <div
              key={tab.id}
              id={`switch-tab-${tab.id}`}
              ref={(el) => {
                if (el && tab.id === selected) el.scrollIntoView({ block: 'nearest' });
              }}
              role="option"
              aria-selected={tab.id === selected}
              className={cn(
                'flex h-6 items-center gap-1.5 px-2 text-xs',
                selected === tab.id ? 'bg-accent text-accent-foreground' : 'text-foreground',
              )}
            >
              <Icon tab={tab} />
              <span className="min-w-0 flex-1 truncate">{tabTitle(tab)}</span>
              {isDirtyFileTab(tab) && <span aria-label="未保存" className="bg-muted-foreground size-1.5 shrink-0 rounded-full" />}
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
