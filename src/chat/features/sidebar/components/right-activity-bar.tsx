import { Check, Ellipsis, GitBranch, Search } from 'lucide-react';
import * as ContextMenu from '@/chat/ui/context-menu';
import { useLayoutEffect, useRef, useState } from 'react';
import {
  activityPreferences,
  arrangeActivity,
  defaultActivityOrder,
  moveActivity,
  partitionActivity,
  type ActivityId,
} from '@/chat/features/sidebar/lib/activity-bar';
import { openKeyboardContextMenu } from '@/chat/shared/lib/keyboard-context-menu';
import { useKeyboardBindings } from '@/chat/shared/lib/use-keyboard-bindings';
import { useRailReorder } from '@/chat/features/sidebar/lib/use-rail-reorder';
import { useSidebarPreferences } from '@/chat/shared/lib/use-sidebar-preferences';
import { requestPlugin, selectPanel } from '@/chat/plugins/client';
import { PanelIcon } from '@/chat/plugins/appearance/icons';
import { useNavigationLabels } from '@/chat/plugins/appearance/appearance';
import { contributionKey, type Extension, type RailPanel } from '@/chat/plugins/model';
import { useRailPanels } from '@/chat/plugins/panels/rail';
import { useShellFields, type RightSidebarTab } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/chat/ui/dropdown-menu';
import { cn } from '@/lib/class-names';
import { AgentSessionHistoryIcon } from '../../agents/components/agent-session-history-icon';

const panels = {
  'ai-vault': { id: 'ai-vault', label: 'history', icon: AgentSessionHistoryIcon, shortcut: 'show-history' },
  changes: { id: 'changes', label: 'changes', icon: GitBranch, shortcut: 'show-changes' },
  search: { id: 'search', label: 'search', icon: Search, shortcut: 'show-search-panel' },
} as const;
const builtIn = (id: ActivityId): id is RightSidebarTab => Object.hasOwn(panels, id);
const activityButton = (tab: ActivityId) => document.getElementById('activity-' + tab);

function useActivityCapacity(side: boolean) {
  const strip = useRef<HTMLDivElement>(null);
  const [slots, setSlots] = useState(Infinity);
  useLayoutEffect(() => {
    const element = strip.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      // Top buttons are 36px plus a 2px gap. Side buttons are 40px squares.
      if (width && height) setSlots(Math.floor(side ? height / 40 : (width + 2) / 38));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [side]);
  return { strip, slots };
}

export function useActivityBar(panel?: Extension) {
  const navigation = useNavigationLabels();
  const [preferences, update] = useSidebarPreferences('work:activity-bar', activityPreferences);
  const { side } = preferences;
  const { shell, actions } = useShellFields('rightSidebarTab');
  const { labels } = useKeyboardBindings();
  const extensions = useRailPanels('right');
  const active: ActivityId = panel ? `panel:${contributionKey(panel.manifest, panel.item)}` : shell.rightSidebarTab;
  const { strip, slots } = useActivityCapacity(side);
  const [menu, setMenu] = useState<ActivityId>();
  const [moreOpen, setMoreOpen] = useState(false);
  const keyboard = useRef(false);
  const plugins = new Map<ActivityId, RailPanel>(extensions.panels.map((row) => [row.id, row]));
  // A panel opened from a plugin command remains discoverable even if its shortcut is hidden.
  const available = [
    ...defaultActivityOrder,
    ...extensions.panels.filter(({ id }) => id === active || !extensions.hidden.includes(id)).map(({ id }) => id),
  ];
  const order = arrangeActivity(preferences, available);
  const { visible, overflow } = partitionActivity(order, active, slots);
  if (menu && !visible.includes(menu)) setMenu(undefined);
  if (moreOpen && !overflow.length) setMoreOpen(false);
  const all = [...defaultActivityOrder, ...plugins.keys()];
  const reset = arrangeActivity(preferences, all).every((id, index) => all[index] === id);
  const move = (from: ActivityId, to: ActivityId | undefined) =>
    update((current) => moveActivity(current, from, to, visible, overflow));
  const sortable = useRailReorder<ActivityId>(move, !side);

  function describe(tab: ActivityId) {
    if (builtIn(tab)) {
      const item = panels[tab];
      return { ...item, name: navigation[item.label], icon: <item.icon /> };
    }
    const {
      panel: { manifest, item },
      label,
    } = plugins.get(tab)!;
    const prefix = manifest.name.trim() || manifest.key;
    const named = label === prefix || (label.startsWith(prefix) && /^[\s:：·–—-]/.test(label.slice(prefix.length)));
    const reserved = Object.values(panels).some((entry) => navigation[entry.label] === label);
    const name = named && !reserved ? label : prefix + ' · ' + label;
    return { id: tab, label, name, icon: <PanelIcon name={item.icon} manifest={manifest} />, shortcut: undefined };
  }
  function choose(tab: ActivityId, fromKeyboard: boolean) {
    if (!builtIn(tab)) {
      const ext = plugins.get(tab)?.panel;
      if (ext && tab !== active) requestPlugin({ kind: 'panel', ...ext });
      return;
    }
    actions.setRightSidebarTab(tab);
    if (fromKeyboard && tab === 'ai-vault')
      requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.orca-vault-panel input[type="search"]')?.focus());
  }
  function afterMenu(target: ActivityId) {
    if (!keyboard.current) return;
    requestAnimationFrame(() => {
      const focused = document.activeElement;
      if (!focused || focused === document.body || focused.closest('[data-radix-focus-guard], [data-activity-bar-menu]'))
        (activityButton(target) ?? strip.current?.querySelector<HTMLElement>('[aria-selected=true]'))?.focus({
          preventScroll: true,
        });
    });
  }
  function hide(tab: ActivityId) {
    if (builtIn(tab)) return;
    if (active === tab) selectPanel('');
    if (!extensions.hidden.includes(tab)) extensions.toggle(tab);
    setMenu(undefined);
    // Removing the trigger can unmount its context menu before Radix restores focus.
    afterMenu(active === tab ? shell.rightSidebarTab : active);
  }

  const bar = (
    <div
      ref={strip}
      data-activity-bar={side ? 'side' : 'top'}
      className={
        side ? 'bg-sidebar flex min-h-0 w-10 shrink-0 flex-col items-center overflow-hidden' : 'app-right-activity-strip'
      }
    >
      <div
        role="tablist"
        aria-label="右侧面板"
        aria-orientation={side ? 'vertical' : 'horizontal'}
        className={cn('flex shrink-0 items-center', side ? 'flex-col' : 'gap-0.5')}
      >
        {visible.map((tab, index) => {
          const { id, name, icon, shortcut } = describe(tab);
          const selected = tab === active;
          return (
            <ContextMenu.Root key={tab} modal={false} onOpenChange={(open) => setMenu(open ? tab : undefined)}>
              <ContextMenu.Trigger asChild>
                <Button
                  {...sortable(tab, index)}
                  variant="plain"
                  type="button"
                  role="tab"
                  id={'activity-' + tab}
                  aria-controls="right-sidebar-content"
                  aria-label={name}
                  shortcut={shortcut}
                  tooltip={!menu && !moreOpen}
                  tooltipSide={side ? 'left' : 'bottom'}
                  aria-current={selected ? 'page' : undefined}
                  aria-selected={selected}
                  data-activity-item-id={id}
                  data-activity-plugin-key={plugins.get(tab)?.panel.manifest.key}
                  data-active={selected}
                  tabIndex={selected ? 0 : -1}
                  className={cn(
                    'app-right-activity-btn group touch-none select-none focus-visible:outline-none',
                    side ? 'size-10!' : 'w-9!',
                    'data-dragging:z-10 data-dragging:cursor-grabbing! motion-safe:data-shifting:transition-transform! motion-safe:data-shifting:duration-150! motion-safe:data-shifting:ease-out!',
                  )}
                  onMouseDown={(event) => {
                    if (event.button === 0) event.preventDefault();
                  }}
                  onPointerDownCapture={() => {
                    keyboard.current = false;
                  }}
                  onClick={(event) => choose(tab, !event.detail)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    keyboard.current = true;
                    if (openKeyboardContextMenu(event)) return;
                    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
                    const next =
                      event.key === 'Home'
                        ? 0
                        : event.key === 'End'
                          ? visible.length - 1
                          : event.key === (side ? 'ArrowUp' : 'ArrowLeft')
                            ? (index + visible.length - 1) % visible.length
                            : event.key === (side ? 'ArrowDown' : 'ArrowRight')
                              ? (index + 1) % visible.length
                              : -1;
                    const target = visible[next];
                    if (!target) return;
                    event.preventDefault();
                    activityButton(target)?.focus({ preventScroll: true });
                  }}
                >
                  <span
                    className={cn(
                      'app-right-activity-icon group-focus-visible:ring-ring group-data-dragging:bg-popover! group-data-dragging:ring-border size-7! group-focus-visible:ring-1 group-data-dragging:shadow-sm group-data-dragging:ring-1 forced-colors:group-aria-selected:border-[Highlight]!',
                      side && '[&>svg]:size-[18px]!',
                    )}
                  >
                    {icon}
                  </span>
                </Button>
              </ContextMenu.Trigger>
              <ContextMenu.Portal>
                <ContextMenu.Content
                  data-activity-bar-menu=""
                  aria-label="右侧面板选项"
                  className="tab-context-menu tab-context-positioned"
                  onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    afterMenu(tab);
                  }}
                >
                  <ContextMenu.Item className="tab-context-item" disabled={!index} onSelect={() => move(tab, visible[index - 1])}>
                    {side ? '上移' : '左移'}
                  </ContextMenu.Item>
                  <ContextMenu.Item
                    className="tab-context-item"
                    disabled={index === visible.length - 1}
                    onSelect={() => move(tab, visible[index + 1])}
                  >
                    {side ? '下移' : '右移'}
                  </ContextMenu.Item>
                  {!builtIn(tab) && (
                    <ContextMenu.Item className="tab-context-item" onSelect={() => hide(tab)}>
                      隐藏此面板
                    </ContextMenu.Item>
                  )}
                  <ContextMenu.Separator className="tab-context-separator" />
                  <ContextMenu.Item
                    className="tab-context-item"
                    disabled={reset}
                    onSelect={() => update((current) => ({ ...current, order: [...defaultActivityOrder] }))}
                  >
                    重置标签页顺序
                  </ContextMenu.Item>
                  <ContextMenu.Separator className="tab-context-separator" />
                  <ContextMenu.Label className="text-muted-foreground px-2 py-1 text-xs">活动栏位置</ContextMenu.Label>
                  <ContextMenu.RadioGroup
                    value={side ? 'side' : 'top'}
                    onValueChange={(value) => update((current) => ({ ...current, side: value === 'side' }))}
                  >
                    {(['top', 'side'] as const).map((value) => (
                      <ContextMenu.RadioItem className="tab-context-item" key={value} value={value}>
                        <span className="w-4">
                          <ContextMenu.ItemIndicator>
                            <Check />
                          </ContextMenu.ItemIndicator>
                        </span>
                        {value === 'top' ? '顶部' : '侧边'}
                      </ContextMenu.RadioItem>
                    ))}
                  </ContextMenu.RadioGroup>
                </ContextMenu.Content>
              </ContextMenu.Portal>
            </ContextMenu.Root>
          );
        })}
      </div>
      {!!overflow.length && (
        <DropdownMenu open={moreOpen} onOpenChange={setMoreOpen} modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-toolbar"
              aria-label="更多右侧面板"
              tooltipSide={side ? 'left' : 'bottom'}
            >
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            data-activity-bar-menu=""
            side={side ? 'left' : 'bottom'}
            align="end"
            className="max-w-[min(22rem,90vw)]"
          >
            {overflow.map((id) => {
              const { name, icon, shortcut } = describe(id);
              return (
                <DropdownMenuItem key={id} onSelect={() => choose(id, false)}>
                  {icon}
                  <span className="min-w-0 truncate">{name}</span>
                  {shortcut && labels[shortcut] && <DropdownMenuShortcut>{labels[shortcut]}</DropdownMenuShortcut>}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
  return {
    side,
    bar,
    title: panel?.item.title ?? navigation[panels[shell.rightSidebarTab].label],
    labelId: 'activity-' + active,
    extensions,
  };
}
