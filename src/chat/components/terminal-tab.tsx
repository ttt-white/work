import { isMyGo } from 'mygo-runtime';
import { useMemo, useState } from 'react';
import { SplitHandle } from './split-handle';
import { TerminalPane } from '@/chat/components/terminal-pane';
import { terminalLayoutPlacements, type TerminalDivider } from '@/chat/lib/terminal-layout';
import { shortcutCovered, terminalOwnsShortcut, workbenchShortcut } from '@/chat/lib/workbench-shortcuts';
import { useShell, type TerminalTabState } from '@/chat/store';

export function TerminalTab({ groupId, tab }: { groupId: string; tab: TerminalTabState }) {
  const { actions, shell } = useShell();
  const { panes, dividers } = useMemo(() => terminalLayoutPlacements(tab.layout), [tab.layout]);
  const [expanded, setExpanded] = useState(false);
  if (expanded && panes.length < 2) setExpanded(false);
  const resize = (divider: TerminalDivider, ratio: number) => actions.resizeTerminalSplit(groupId, tab.id, divider.id, ratio);

  return (
    <div
      className="relative min-h-0 min-w-0 flex-1 overflow-hidden"
      data-terminal-tab={tab.id}
      onKeyDownCapture={(event) => {
        if (
          !(event.target instanceof Element) ||
          event.target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [data-terminal-search]') ||
          shell.settingsOpen ||
          shell.pinnedTabClose ||
          shell.runningTabClose ||
          shell.dirtyFileClose ||
          shell.bulkTabClose
        )
          return;
        const paneId = event.target.closest('[data-terminal-pane]')?.getAttribute('data-terminal-pane');
        const shortcut = workbenchShortcut(event.nativeEvent);
        if (!paneId || !shortcut || terminalOwnsShortcut(event.nativeEvent, shortcut) || shortcutCovered()) return;
        if (panes.length > 1 && (shortcut === 'previous-pane' || shortcut === 'next-pane' || shortcut === 'expand-pane')) {
          event.preventDefault();
          event.stopPropagation();
          if (shortcut === 'expand-pane') setExpanded(!expanded);
          else {
            const index = panes.findIndex((pane) => pane.id === paneId);
            const next = panes[(index + (shortcut === 'previous-pane' ? -1 : 1) + panes.length) % panes.length]!;
            actions.selectTerminalPane(groupId, tab.id, next.id);
          }
          return;
        }
        if (shortcut === 'close-tab' && isMyGo()) {
          event.preventDefault();
          event.stopPropagation();
          actions.closeTerminalPane(groupId, tab.id, paneId);
          return;
        }
        if (shortcut !== 'split-right' && shortcut !== 'split-down') return;
        event.preventDefault();
        event.stopPropagation();
        setExpanded(false);
        actions.splitTerminalPane(groupId, tab.id, paneId, shortcut === 'split-right' ? 'row' : 'column');
      }}
    >
      {panes.map(({ id, x, y, width, height }) => {
        const pane = tab.panes[id];
        return pane ? (
          <div
            key={id}
            className="absolute flex min-h-0 min-w-0 flex-col"
            hidden={expanded && id !== tab.activePaneId}
              style={expanded ? {inset: 0} : { left: `${x}%`, top: `${y}%`, width: `${width}%`, height: `${height}%` }}
          >
            <TerminalPane
              groupId={groupId}
              tabId={tab.id}
              pane={pane}
              active={shell.activeGroupId === groupId && tab.activePaneId === id}
            />
          </div>
        ) : null;
      })}
      {!expanded && dividers.map((divider) => (
        <SplitHandle
          key={divider.id}
          direction={divider.direction}
          ratio={divider.ratio}
          terminal={divider}
          onResize={(ratio) => resize(divider, ratio)}
        />
      ))}
    </div>
  );
}
