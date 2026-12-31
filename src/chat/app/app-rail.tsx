import { usePendingActivity } from '../features/sidebar/lib/use-pending-activity';
import { useSidebarPreferences } from '../shared/lib/use-sidebar-preferences';
import { activityMarks } from '../features/sidebar/lib/activity';
import { localPlugins, requestPlugin, usePlugins } from '../plugins/client';
import { PanelIcon, PluginsIcon } from '../plugins/appearance/icons';
import { preloadPluginPage } from '../plugins/panels/panel-loader';
import { useRailPanels } from '../plugins/panels/rail';
import { useNavigationLabels } from '../plugins/appearance/appearance';
import { preloadMarket, preloadMarketCards } from '../plugins/market/market-loader';
import { railTarget } from '../plugins/model';
import { Button } from '@/chat/ui/button';
import { openKeyboardContextMenu } from '@/chat/shared/lib/keyboard-context-menu';
import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import {
  Bell,
  Keyboard,
  PanelLeft,
  Sun,
  Moon,
  CalendarClock,
  Check,
  ChevronLeft,
  Ellipsis,
  Layers,
  PanelLeftDashed,
  Pin,
  Settings,
} from 'lucide-react';
import * as ContextMenu from '@/chat/ui/context-menu';
import { useComposedRefs } from 'radix-ui/internal';
import { isMyGo } from 'mygo-runtime';
import { useShell } from '@/chat/store';
import { useGitHub } from '@/chat/features/github/lib/use-github';
import { useRailPreferences } from '@/chat/features/sidebar/lib/use-rail-preferences';
import { useRailReorder } from '@/chat/features/sidebar/lib/use-rail-reorder';
import { useAppRailAutoHide } from '@/chat/features/sidebar/lib/use-app-rail-auto-hide';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/chat/ui/dropdown-menu';
import { cn } from '@/lib/class-names';

import {
  moveRail,
  railDestinations,
  partitionRail,
  type RailDestination,
  type SidebarBody,
} from '@/chat/features/sidebar/lib/rail-layout';
const icons = { automations: CalendarClock, plugins: PluginsIcon };
function pageIntent(row: RailDestination) {
  if ('panel' in row) return (event: { currentTarget: HTMLElement }) => preloadPluginPage(row.panel, event.currentTarget);
  return row.id === 'plugins' ? preloadMarket : undefined;
}
function DestinationIcon({ row, className }: { row: RailDestination; className?: string }) {
  if ('panel' in row) return <PanelIcon name={row.panel.item.icon} manifest={row.panel.manifest} className={className} />;
  const Icon = icons[row.id];
  return <Icon className={className} />;
}
function PluginBadge({ pluginKey }: { pluginKey: string }) {
  const { snapshot } = usePlugins();
  const count = snapshot?.installed.find((i) => i.enabled && i.current.manifest.key === pluginKey)?.badge ?? 0;
  return count > 0 ? (
    <span
      aria-label={count + ' 条未读'}
      className="bg-primary text-primary-foreground absolute -top-0.5 -right-0.5 min-w-3 rounded-full px-0.5 text-[0.625rem] leading-3"
    >
      {count > 99 ? '99+' : count}
    </span>
  ) : null;
}
function ActivityDot() {
  const { shell } = useShell();
  const github = useGitHub();
  const { items, now } = usePendingActivity();
  const [marks] = useSidebarPreferences('work:activity-receipts', activityMarks);
  const visible = (id: string, stamp: number) => {
    const m = marks.items[id];
    return m?.stamp !== stamp || m.until <= now;
  };
  const attention =
    Array.from(items).some(([id, item]) => {
      const m = marks.items[id];
      return m?.stamp !== item.when || (!m.read && m.until <= now);
    }) ||
    Array.from(shell.workspaceActivity.values()).some((row) =>
      row.agents.some((agent) => (agent.unread || agent.waiting) && visible('agent:' + agent.tabId, agent.latest || row.visited)),
    ) ||
    Array.from(github.projects.values()).some((project) =>
      project.pulls.some(
        (pull) =>
          pull.unread &&
          visible('github:' + JSON.stringify([project.path, project.repository, pull.number]), pull.activityAt || pull.updatedAt),
      ),
    );
  return attention ? (
    <span
      aria-label="新活动"
      className="ring-worktree-sidebar bg-foreground pointer-events-none absolute top-[5px] right-[5px] size-[7px] rounded-full ring-2"
    />
  ) : null;
}
export function useRailWidth() {
  return useRailPreferences()[0].autoHide ? 0 : 40;
}
function RailButton({
  item,
  label,
  tabStop,
  active,
  ref,
  ...props
}: ComponentProps<'button'> & { tooltip?: string; item: string; label: string; tabStop: string; active?: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  const combinedRef = useComposedRefs(button, ref);
  useLayoutEffect(() => {
    const node = button.current;
    return () => {
      if (item !== 'account' && item !== 'workspaces' && node && node === document.activeElement)
        node
          .closest('[role=toolbar]')
          ?.querySelector<HTMLElement>(item === 'workspaceBoard' ? '[data-app-rail-item=account]' : '[data-app-rail-menu]')
          ?.focus({ preventScroll: true });
    };
  }, [item]);
  return (
    <Button
      variant="plain"
      ref={combinedRef}
      type="button"
      tooltip
      tooltipSide="right"
      shortcut={
        item === 'account'
          ? 'open-settings'
          : item === 'plugins'
            ? 'open-plugins'
            : item === 'workspaceBoard'
              ? 'workspace-board'
              : undefined
      }
      {...props}
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'app-rail-button relative z-1 touch-none select-none',
        'data-dragging:bg-popover! data-dragging:text-foreground! data-dragging:ring-border data-dragging:z-10 data-dragging:cursor-grabbing! data-dragging:shadow-md data-dragging:ring-1',
        'motion-safe:data-shifting:transition-transform! motion-safe:data-shifting:duration-150! motion-safe:data-shifting:ease-out!',
      )}
      data-app-rail-item={item}
      tabIndex={tabStop === item ? 0 : -1}
      data-active={active || props['aria-pressed'] === true}
    />
  );
}
export function AppRail() {
  const navigation = useNavigationLabels();
  const { shell, actions } = useShell();
  const [preferences, changeRail] = useRailPreferences();
  const extensions = useRailPanels();
  const { autoHide, showActivity } = preferences;
  const rail = useRef<HTMLElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  // Radix returns focus after menu dismissal. A newly opened page owns focus instead.
  const navigating = useRef(false);
  const restoreMenuFocus = (event: Event) => {
    if (navigating.current || !rail.current?.isConnected) event.preventDefault();
    navigating.current = false;
  };
  const openSettingsFromMenu = (...args: Parameters<typeof actions.openSettings>) => {
    navigating.current = true;
    actions.openSettings(...args);
  };
  const [capacity, setCapacity] = useState(Infinity);
  const [anchorTop, setAnchorTop] = useState<number | null>(null);
  const [offset, setOffset] = useState(0);
  const { peeking, lipHandlers, navHandlers } = useAppRailAutoHide(autoHide, rail);
  const [lastFocus, setLastFocus] = useState('');
  const selectedPage = shell.pluginPage;
  const pluginMarket = shell.settingsOpen && shell.settingsSection === 'plugins' && shell.settingsTarget === railTarget;
  const current = pluginMarket
    ? 'plugins'
    : shell.settingsOpen
      ? 'account'
      : shell.automationPage
        ? 'automations'
        : selectedPage
          ? 'panel:' + selectedPage.scope.key + '/' + selectedPage.panel
          : showActivity
            ? shell.sidebarBody
            : 'workspaces';
  const activeList = current === 'workspaces' || current === 'activity';
  const listVisible = activeList && shell.sidebarOpen;
  const pageOpen = shell.settingsOpen || !!shell.automationPage || !!selectedPage;
  useLayoutEffect(() => {
    const el = toolbar.current;
    if (!el) return;
    // The narrow workspace hides this toolbar. Read its actual content box
    // when a page reveals it, before the first ResizeObserver notification.
    if (pageOpen && el.clientHeight) {
      const style = getComputedStyle(el);
      setCapacity(el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom));
    }
    const observer = new ResizeObserver(([entry]) => {
      // Each button occupies 28px plus the 14px gap.
      if (entry?.contentRect.height) setCapacity(entry.contentRect.height);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [pageOpen]);
  const { primary, folded, items } = partitionRail(preferences, capacity, false, isMyGo(), localPlugins(), extensions.visible);
  const sortable = useRailReorder((from, to) => changeRail((prev) => moveRail(prev, extensions.panels, from, to)));
  const more = folded.length > 0;
  const menuActive = folded.some((row) => row.id === current);
  const openPage = (row: RailDestination) => {
    const { id } = row;
    if (current === id) return;
    if ('panel' in row) return requestPlugin({ kind: 'page', ...row.panel });
    if (id === 'plugins') requestPlugin({ kind: 'market' });
    else actions.openAutomations();
  };
  const chooseBody = (id: SidebarBody) => {
    if (current === id) actions.toggleSidebar();
    else actions.returnToWorkspaces(id);
  };
  const menuLabel = more ? '更多' : '自定义';
  const rendered = items.join(',');
  useLayoutEffect(() => {
    setOffset(anchorTop !== null && trigger.current ? anchorTop - trigger.current.getBoundingClientRect().top : 0);
  }, [anchorTop, rendered]);
  const tabStop = items.includes(lastFocus) ? lastFocus : menuActive ? 'more' : items.includes(current) ? current : 'workspaces';
  const toggleHide = () => changeRail((prev) => ({ ...prev, autoHide: !prev.autoHide }));
  const hideLabel = autoHide ? '保持导航栏展开' : '隐藏导航栏';
  const customize = (
    <>
      {isMyGo() &&
        railDestinations
          .filter((row) => row.id === 'automations' || localPlugins())
          .map(({ id, setting, label }) => {
            const Icon = icons[id];
            return (
              <DropdownMenuItem
                key={id}
                role="menuitemcheckbox"
                aria-checked={preferences[setting]}
                onSelect={(e) => {
                  e.preventDefault();
                  changeRail((p) => ({ ...p, [setting]: !p[setting] }));
                }}
              >
                <Icon className="size-3.5" />
                <span className="min-w-0 flex-1 truncate">{label}</span>
                <Check className={cn('text-muted-foreground size-3.5', !preferences[setting] && 'invisible')} />
              </DropdownMenuItem>
            );
          })}
      {extensions.panels.map((row) => {
        const checked = !extensions.hidden.includes(row.id);
        return (
          <DropdownMenuItem
            key={row.id}
            role="menuitemcheckbox"
            aria-checked={checked}
            onSelect={(event) => {
              event.preventDefault();
              if (current === row.id) actions.closePluginPage(() => extensions.toggle(row.id));
              else extensions.toggle(row.id);
            }}
          >
            <DestinationIcon row={row} className="size-3.5" />
            <span className="min-w-0 flex-1 truncate">{row.label}</span>
            <Check className={cn('text-muted-foreground size-3.5', !checked && 'invisible')} />
          </DropdownMenuItem>
        );
      })}
      {isMyGo() && <DropdownMenuSeparator />}
      {preferences.order.length > 0 && (
        <DropdownMenuItem onSelect={() => changeRail((prev) => ({ ...prev, order: [] }))}>重置导航顺序</DropdownMenuItem>
      )}
      <DropdownMenuItem
        role="menuitemcheckbox"
        aria-checked={autoHide}
        onSelect={(event) => {
          event.preventDefault();
          toggleHide();
        }}
      >
        <PanelLeftDashed className="size-3.5" />
        <span className="min-w-0 flex-1 truncate">自动隐藏导航栏</span>
        <Check className={cn('text-muted-foreground size-3.5', !autoHide && 'invisible')} />
      </DropdownMenuItem>
    </>
  );
  // Keep the edge target and the floating rail together above sticky tables, below dialogs.
  return (
    <div
      data-app-rail-auto-hide={autoHide ? (peeking ? 'peeking' : 'hidden') : undefined}
      className={cn('relative flex min-h-0 flex-1 shrink-0 flex-col', autoHide ? 'z-40 w-0' : 'w-10')}
    >
      {autoHide ? (
        <div
          aria-hidden
          data-app-rail-edge-lip=""
          className={cn('absolute inset-y-0 left-0 w-2', peeking && 'pointer-events-none')}
          {...lipHandlers}
        />
      ) : null}
      <nav
        ref={rail}
        data-work-navigation={autoHide ? 'floating' : 'docked'}
        aria-label="应用导航"
        className={cn(
          'group/rail bg-worktree-sidebar flex flex-col',
          autoHide
            ? 'border-worktree-sidebar-border shadow-floating absolute top-1.5 bottom-1.5 left-1.5 w-12 rounded-xl border transition-transform duration-[420ms] ease-[cubic-bezier(0.32,0.72,0,1)] before:absolute before:-inset-y-1.5 before:-left-2 before:w-2 before:content-[""] motion-reduce:transition-none'
            : 'relative min-h-0 w-10 flex-1 shrink-0',
          autoHide && !peeking && '-translate-x-[calc(100%+16px)]',
          !autoHide &&
            (listVisible || (shell.settingsOpen && !pluginMarket)) &&
            'after:bg-worktree-sidebar-border after:pointer-events-none after:absolute after:top-2.5 after:right-0 after:bottom-2.5 after:w-px',
        )}
        {...navHandlers}
      >
        <div
          ref={toolbar}
          role="toolbar"
          aria-orientation="vertical"
          aria-label="应用工具"
          className="app-rail-toolbar"
          onFocus={(event) => {
            if (!event.currentTarget.contains(event.target)) return;
            const key = event.target.closest<HTMLElement>('[data-app-rail-item]')?.dataset['appRailItem'];
            if (key) setLastFocus(key);
          }}
          onKeyDownCapture={(event) => {
            if (
              event.defaultPrevented ||
              event.nativeEvent.isComposing ||
              event.keyCode === 229 ||
              event.altKey ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              !(event.target instanceof HTMLElement) ||
              !event.currentTarget.contains(event.target)
            )
              return;
            const index = items.indexOf(event.target.dataset['appRailItem'] ?? '');
            if (index < 0) return;
            const next =
              event.key === 'ArrowDown'
                ? (index + 1) % items.length
                : event.key === 'ArrowUp'
                  ? (index + items.length - 1) % items.length
                  : event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? items.length - 1
                      : null;
            if (next === null) return;
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget
              .querySelector<HTMLElement>('[data-app-rail-item="' + items[next] + '"]')
              ?.focus({ preventScroll: true });
          }}
        >
          <div className="app-rail-group">
            {primary.map((row, index) => {
              if (typeof row === 'string') {
                return (
                  <RailButton
                    key={row}
                    item={row}
                    label={row === 'workspaces' ? navigation.workspaces : navigation.activity}
                    active={current === row}
                    tabStop={tabStop}
                    aria-controls={activeList ? 'workspace-list-region' : undefined}
                    aria-expanded={current === row && listVisible}
                    {...sortable(row, index)}
                    onClick={() => chooseBody(row)}
                  >
                    {row === 'workspaces' ? (
                      <Layers />
                    ) : (
                      <>
                        <Bell />
                        <ActivityDot />
                      </>
                    )}
                  </RailButton>
                );
              }
              const { id, label } = row;
              return (
                <RailButton
                  item={id}
                  key={id}
                  label={label}
                  active={current === id}
                  tabStop={tabStop}
                  {...sortable(id, index)}
                  aria-controls={'panel' in row && current === id ? 'plugin-page' : undefined}
                  onClick={() => openPage(row)}
                  onPointerEnter={pageIntent(row)}
                  onFocus={pageIntent(row)}
                >
                  <DestinationIcon row={row} />
                  {'panel' in row && <PluginBadge pluginKey={row.panel.manifest.key} />}
                </RailButton>
              );
            })}
            <DropdownMenu
              modal={false}
              onOpenChange={(open) => {
                if (open && folded.some(({ id }) => id === 'plugins')) preloadMarketCards();
                setAnchorTop(open ? (trigger.current?.getBoundingClientRect().top ?? null) : null);
              }}
            >
              <DropdownMenuTrigger asChild>
                <RailButton
                  ref={trigger}
                  data-app-rail-menu=""
                  item={more ? 'more' : 'customize'}
                  label={menuLabel}
                  active={menuActive}
                  tabStop={tabStop}
                >
                  <Ellipsis />
                </RailButton>
              </DropdownMenuTrigger>

              <DropdownMenuContent
                side="right"
                align="start"
                sideOffset={8}
                alignOffset={offset}
                sticky="always"
                onCloseAutoFocus={restoreMenuFocus}
              >
                {more ? (
                  <>
                    {folded.map((row) => {
                      const { id, label } = row;
                      return (
                        <DropdownMenuItem
                          key={id}
                          onPointerEnter={pageIntent(row)}
                          onFocus={pageIntent(row)}
                          onSelect={() => {
                            navigating.current = !('panel' in row) && current !== id;
                            openPage(row);
                          }}
                          aria-current={current === id ? 'page' : undefined}
                        >
                          <DestinationIcon row={row} className="size-3.5" />
                          <span className="max-w-64 truncate">{label}</span>
                        </DropdownMenuItem>
                      );
                    })}
                    <DropdownMenuSeparator />
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger>自定义</DropdownMenuSubTrigger>
                      <DropdownMenuSubContent>{customize}</DropdownMenuSubContent>
                    </DropdownMenuSub>
                  </>
                ) : (
                  customize
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div className="app-rail-group">
            <ContextMenu.Root modal={false}>
              <ContextMenu.Trigger asChild>
                <RailButton
                  item="account"
                  label="设置"
                  active={current === 'account'}
                  tabStop={tabStop}
                  onClick={() => {
                    if (current !== 'account') actions.openSettings();
                  }}
                  onKeyDown={openKeyboardContextMenu}
                >
                  <Settings />
                </RailButton>
              </ContextMenu.Trigger>
              <ContextMenu.Portal>
                <ContextMenu.Content
                  aria-label="设置快捷操作"
                  className="tab-context-menu tab-context-positioned"
                  align="end"
                  sideOffset={28}
                  collisionPadding={8}
                  onCloseAutoFocus={restoreMenuFocus}
                >
                  <ContextMenu.Item className="tab-context-item" onSelect={() => openSettingsFromMenu('shortcuts')}>
                    <Keyboard />
                    键盘快捷键
                  </ContextMenu.Item>
                  <ContextMenu.Item
                    className="tab-context-item"
                    onSelect={() => openSettingsFromMenu('general', null, 'app-navigation')}
                  >
                    <PanelLeft />
                    应用导航
                  </ContextMenu.Item>
                  <ContextMenu.Separator className="tab-context-separator" />
                  <ContextMenu.Item className="tab-context-item" onSelect={actions.toggleTheme}>
                    {shell.theme === 'dark' ? <Sun /> : <Moon />}
                    {shell.theme === 'dark' ? '使用浅色外观' : '使用深色外观'}
                  </ContextMenu.Item>
                </ContextMenu.Content>
              </ContextMenu.Portal>
            </ContextMenu.Root>
          </div>
        </div>

        {/* Keep the edge handle behind the buttons even when a short window puts them at mid-height. */}
        <Button
          variant="plain"
          type="button"
          tabIndex={-1}
          aria-label={hideLabel}
          tooltip
          tooltipSide="right"
          data-app-rail-hide-handle=""
          onClick={toggleHide}
          className="group/grab pointer-events-none absolute top-1/2 right-0 z-0 flex h-24 w-[14px] -translate-y-1/2 items-center justify-center outline-none group-hover/rail:pointer-events-auto"
        >
          <span
            aria-hidden
            className="bg-muted-foreground/25 text-muted-foreground group-hover/grab:bg-worktree-sidebar group-hover/grab:text-foreground group-hover/grab:ring-worktree-sidebar-border pointer-events-none absolute left-full flex h-10 w-[5px] -translate-x-1/2 items-center justify-center overflow-hidden rounded-full opacity-0 transition-all duration-200 group-hover/grab:w-[18px] group-hover/grab:opacity-100 group-hover/grab:shadow-sm group-hover/grab:ring-1 group-hover/rail:opacity-100 motion-reduce:transition-none"
          >
            {autoHide ? (
              <Pin className="size-3 shrink-0 opacity-0 group-hover/grab:opacity-100" />
            ) : (
              <ChevronLeft className="size-3 shrink-0 opacity-0 group-hover/grab:opacity-100" />
            )}
          </span>
        </Button>
      </nav>
    </div>
  );
}
