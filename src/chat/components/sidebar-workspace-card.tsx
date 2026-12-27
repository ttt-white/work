import { Button } from '@/chat/ui/button';
import { Input } from '@/chat/ui/input';
import type { WorkspacePort } from '@/mygo';
import { SidebarPorts } from './sidebar-ports';
import { PullBadge } from './github-pulls';
import { pullForBranch } from '@/chat/lib/github-pulls';
import { useGitHub } from '@/chat/lib/use-github';
import type { SidebarView } from '@/chat/lib/sidebar-sections';
import { useRef, useState, type MouseEvent, type Ref } from 'react';
import { ChevronDown, Bell, ChevronRight, CircleX, Ellipsis, Folder, Home, Moon, Pin, Trash2 } from 'lucide-react';
import { ChatActivityMark } from './chat-activity-mark';
import type { SidebarRow } from '@/chat/lib/sidebar-projects';
import { useShell } from '@/chat/store';
import { cn } from '@/lib/class-names';
import { AgentIcon } from './AgentIcon';

export type MenuPoint = { clientX: number; clientY: number; align?: 'start' | 'end'; trigger?: HTMLElement; keyboard?: boolean };
export function menuPoint(event: MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>): MenuPoint {
  event.preventDefault();
  event.stopPropagation();
  const trigger = event.currentTarget;
  if ('clientX' in event && (event.clientX || event.clientY) && event.type === 'contextmenu')
    return { clientX: event.clientX, clientY: event.clientY, trigger };
  const rect = event.currentTarget.getBoundingClientRect();
  return event.type === 'click'
    ? { clientX: rect.right - 1, clientY: rect.bottom - 1, trigger, align: 'end', keyboard: event.detail === 0 }
    : { clientX: rect.left + 4, clientY: rect.bottom - 1, trigger, keyboard: true };
}
export function isMenuKey(event: React.KeyboardEvent) {
  return event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
}

type CardProps = {
  row: SidebarRow;
  ports: WorkspacePort[] | undefined;
  label: string;
  time: string;
  childCount: number;
  collapsed: boolean;
  toggleChildren: () => void;
  menuOpen: boolean;
  agentMenu: string | undefined;
  notes: string | undefined;
  active: boolean;
  selected: boolean;
  pinned: boolean;
  unread: boolean;
  sleeping: boolean;
  locked: boolean;
  activeRef: Ref<HTMLButtonElement> | undefined;
  view: SidebarView;
  projectLabel: string | undefined;
  projectIcon: React.ReactNode;
  draggable: boolean;
  onRename: (name: string) => void;
  onToggleRead: () => void;
  onSelect: (event: MouseEvent<HTMLButtonElement>) => void;
  onMenu: (point: MenuPoint, agent?: string) => void;
  onAgent: (groupId: string, tabId: string) => void;
  onRemove?: (() => void) | undefined;
};

export function SidebarWorkspaceCard({
  row,
  ports,
  label,
  time,
  childCount,
  collapsed,
  toggleChildren,
  menuOpen,
  agentMenu,
  notes,
  active,
  selected,
  pinned,
  unread,
  sleeping,
  locked,
  activeRef,
  view,
  projectLabel,
  projectIcon,
  draggable,
  onRename,
  onToggleRead,
  onSelect,
  onMenu,
  onAgent,
  onRemove,
}: CardProps) {
  const { shell } = useShell();
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const titleRef = useRef<HTMLSpanElement>(null);
  const closing = useRef(false);
  function finish(value: string, restoreFocus = false) {
    if (closing.current) return;
    closing.current = true;
    setEditing(false);
    if (value.trim() && value.trim() !== label) onRename(value.trim());
    if (restoreFocus) titleRef.current?.closest('button')?.focus({ preventScroll: true });
  }
  const openAgents = shell.workspaceActivity.get(row.path)?.agents ?? [];
  // Opening a workspace creates a blank chat. Its placeholder shouldn't grow the row and push other projects down.
  const agents = view.hideAgents || (openAgents.length === 1 && openAgents[0]?.untouchedStarter) ? [] : openAgents;
  const { tree } = row;
  const project = useGitHub().projects.get(row.project.path);
  const pull = pullForBranch(project, active ? shell.workspace.branch : row.branch, active ? shell.workspace.detached : tree?.detached);
  const primary = tree?.primary ?? !!row.branch;
  const identity = view.hideBranch
    ? ''
    : row.branch && label !== row.branch && !tree?.detached
      ? row.branch
      : !row.branch && !tree
        ? row.path
        : '';
  const secondary = !!agents.length || !!identity || !!projectLabel || !!ports?.length || !!notes || !!pull;
  const title = tree && !tree.primary ? tree.path : active ? `${row.project.name} · ${label}` : `打开 ${row.project.name}`;
  const working = openAgents.some((agent) => agent.working);
  const waiting = openAgents.some((agent) => agent.waiting);
  const failed = openAgents.some((agent) => agent.failed);
  return (
    <div
      className="group/card relative min-w-0"
      data-worktree-card-id={row.id}
      onContextMenu={(event) => {
        if (!event.defaultPrevented && !editing) onMenu(menuPoint(event));
      }}
    >
      <div className="relative">
        <Button variant="plain"
          type="button"
          ref={activeRef}
          className="app-worktree-row app-worktree-card"
          data-active={active}
          data-sidebar-worktree-id={tree?.id}
          data-sidebar-row-path={row.path}
          data-worktree-card-surface="true"
          data-worktree-card-menu-open={(menuOpen && !agentMenu) || undefined}
          data-worktree-card-active={active ? 'primary' : undefined}
          data-worktree-card-single-line={!secondary || undefined}
          data-worktree-card-v2=""
          data-worktree-card-selected={selected || undefined}
          data-sidebar-active-path={active ? row.path : undefined}
          aria-current={active ? 'page' : undefined}
          aria-disabled={locked && !active ? true : undefined}
          data-sleeping={sleeping || undefined}
          data-secondary={secondary || undefined}
          aria-description={notes ? title + '\n' + notes : title}
          draggable={draggable && !editing}
          onClick={(event) => {
            if (!locked || active || event.shiftKey || event.metaKey || event.ctrlKey) onSelect(event);
          }}
          onContextMenu={(event) => onMenu(menuPoint(event))}
          onKeyDown={(event) => {
            if (isMenuKey(event)) onMenu(menuPoint(event));
          }}
        >
          <span className="app-worktree-title-row">
            <span className="app-worktree-title-main">
              {unread ? <span className="app-project-unread-dot" aria-label="未读" /> : null}
              {projectIcon}
              <span
                ref={titleRef}
                data-worktree-title-inline-rename={editing ? 'editing' : ''}
                className={cn('truncate text-[13px] leading-5', unread && 'font-semibold', editing && 'invisible')}
                onDoubleClick={(event) => {
                  if (locked) return;
                  event.preventDefault();
                  event.stopPropagation();
                  closing.current = false;
                  setEditing(true);
                }}
              >
                {label}
              </span>
              {primary || !tree ? (
                <span className="app-worktree-primary-icon" aria-label={primary ? '主工作树' : '文件夹'}>
                  {primary ? <Home /> : <Folder />}
                </span>
              ) : null}
              {pinned ? <Pin className="text-muted-foreground size-3 shrink-0" aria-label="已固定" /> : null}
            </span>
            {childCount > 0 && collapsed ? (
              <span className="text-muted-foreground text-[10px] tabular-nums">{childCount}</span>
            ) : null}
            {failed ? (
              <span
                data-workspace-failure=""
                className="bg-destructive/10 text-destructive inline-flex shrink-0 items-center gap-1 rounded-sm px-1.5 py-0.5 text-[10px] leading-3 font-medium"
              >
                <CircleX className="size-2.5" />
                失败
              </span>
            ) : null}
            {sleeping ? <Moon className="text-muted-foreground size-3 shrink-0" aria-label="休眠" /> : null}
            {working ? (
              <ChatActivityMark waiting={waiting} className="size-3.5" />
            ) : time ? (
              <span className="app-worktree-time">{time}</span>
            ) : (
              <span aria-hidden className="w-4 shrink-0" />
            )}
          </span>
          {secondary ? <span aria-hidden="true" className="h-4" /> : null}
        </Button>
        {editing ? (
          <Input surface="plain"
            autoFocus
            aria-label="重命名工作区"
            defaultValue={label}
            maxLength={120}
            className="bg-background border-ring absolute inset-x-2 top-1 h-6 min-w-0 rounded border px-1 text-[13px] outline-none"
            onFocus={(event) => event.target.select()}
            onBlur={(event) => finish(event.currentTarget.value)}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === 'Enter' || event.key === 'Escape') {
                event.preventDefault();
                finish(event.key === 'Enter' ? event.currentTarget.value : '', true);
              }
            }}
          />
        ) : null}
        {secondary ? (
          <div className="text-muted-foreground pointer-events-none absolute right-3 bottom-[5px] left-4 flex h-4 items-center gap-1 text-[11px]">
            {agents.length ? (
              <Button variant="plain"
                type="button"
                className="hover:text-foreground focus-visible:ring-ring group/agents pointer-events-auto inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-sm opacity-80 hover:opacity-100 focus-visible:ring-1"
                data-worktree-agent-mark-stack=""
                tooltip
                aria-expanded={expanded}
                aria-description={agents.map((item) => item.title).join(' · ')}
                aria-label={`${label} · ${agents.length} 个会话`}
                onClick={() => setExpanded(!expanded)}
              >
                {agents.slice(0, 4).map((item) => (
                  <span key={item.tabId} className="relative inline-flex size-3.5 items-center justify-center">
                    <AgentIcon agent={item.agent} size={12} />
                    {item.working || item.failed ? (
                      <span
                        className={cn(
                          'absolute right-0 bottom-0 size-1.5 rounded-full',
                          item.failed ? 'bg-destructive' : item.waiting ? 'bg-orange-600 dark:bg-orange-500' : 'bg-amber-500',
                        )}
                      />
                    ) : null}
                  </span>
                ))}
                {agents.length > 4 ? <Ellipsis className="size-3.5" /> : null}
                <ChevronDown
                  aria-hidden
                  className={cn(
                    'size-2.5 shrink-0 transition-transform motion-reduce:transition-none',
                    !expanded && 'hidden -rotate-90 group-hover/agents:block group-focus-visible/agents:block',
                  )}
                />
              </Button>
            ) : null}
            {project && pull && <PullBadge project={project} pull={pull} />}
            {view.showModels && agents.length === 1 && agents[0]?.model ? (
              <span className="truncate text-[11px]">{agents[0].model}</span>
            ) : null}
            {notes ? (
              <span className="min-w-0 truncate" aria-label="笔记">
                {notes}
              </span>
            ) : null}
            {projectLabel || identity ? (
              <span className="min-w-0 truncate">{[projectLabel, identity].filter(Boolean).join(' · ')}</span>
            ) : null}
            {ports?.length ? <SidebarPorts ports={ports} /> : null}
          </div>
        ) : null}
        {editing ? null : childCount > 0 && !onRemove ? (
          <Button variant="plain"
            type="button"
            className="app-worktree-quick-read"
            tooltip
            aria-label={(collapsed ? '展开' : '折叠') + label + ' 的子工作树'}
            aria-expanded={!collapsed}
            onClick={toggleChildren}
          >
            {collapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
          </Button>
        ) : !onRemove && !working ? (
          <Button variant="plain"
            type="button"
            className="app-worktree-quick-read"
            tooltip
            aria-label={unread ? '标记为已读' : '标记为未读'}
            onClick={onToggleRead}
          >
            <Bell className={cn('size-3', unread && 'fill-current text-blue-500')} />
          </Button>
        ) : null}
        {onRemove && !editing ? (
          <Button variant="plain"
            type="button"
            className="text-muted-foreground bg-sidebar hover:text-destructive absolute top-1.5 right-2 hidden size-5 cursor-pointer items-center justify-center rounded-md group-focus-within/card:flex group-hover/card:flex"
            data-workspace-delete-quick-action=""
            tooltip
            aria-label={`移除 ${label}`}
            onClick={onRemove}
          >
            <Trash2 className="size-3.5" />
          </Button>
        ) : null}
      </div>
      {expanded
        ? agents.map((item) => (
            <Button variant="plain"
              type="button"
              key={item.tabId}
              data-sidebar-agent-tab={item.tabId}
              data-agent-row-menu-open={agentMenu === item.tabId || undefined}
              onContextMenu={(event) => onMenu(menuPoint(event), item.tabId)}
              onKeyDown={(event) => {
                if (isMenuKey(event)) onMenu(menuPoint(event), item.tabId);
              }}
              className="hover:bg-foreground/5 text-muted-foreground hover:text-foreground ml-3 flex h-7 w-[calc(100%-12px)] cursor-pointer items-center gap-2 rounded-md pr-2 pl-3 text-xs"
              onClick={() => onAgent(item.groupId, item.tabId)}
            >
              <AgentIcon agent={item.agent} size={12} />
              <span className={cn('truncate', item.unread && 'text-foreground font-semibold')}>{item.title}</span>
              {view.showModels && item.model ? (
                <span className="ml-auto max-w-1/2 truncate text-[11px]" aria-description={item.model}>
                  {item.model}
                </span>
              ) : null}
              {item.working ? <span className="ml-auto shrink-0">{item.waiting ? '等待批准' : '工作中'}</span> : null}
              {item.failed ? <span className="text-destructive ml-auto">失败</span> : null}
            </Button>
          ))
        : null}
    </div>
  );
}
