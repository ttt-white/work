import { useState } from 'react';
import { Archive, CircleX, Copy, EllipsisVertical, FileText, MessageSquare } from 'lucide-react';
import { sessionKey, visibleSessions, type SidebarSession } from '@/chat/features/sidebar/lib/sidebar-sessions';
import { useShellActions } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { DropdownMenuGroup, DropdownMenuItem } from '@/chat/ui/dropdown-menu';
import { cn } from '@/lib/class-names';
import { ChatActivityMark } from '../../chat/components/chat-activity-mark';
import { SidebarPopup } from './sidebar-project-menu';
import { isMenuKey, menuPoint, type MenuPoint } from './sidebar-workspace-card';

const previewCount = 5;
function compactAge(time: number) {
  if (!time) return '';
  const minutes = Math.floor((Date.now() - time) / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return minutes + 'm';
  if (minutes < 1440) return Math.floor(minutes / 60) + 'h';
  return Math.floor(minutes / 1440) + 'd';
}

export type SessionListActions = {
  open: (item: SidebarSession) => void;
  archive: (item: SidebarSession) => void;
  locked: boolean;
  showModels: boolean;
};

export function SidebarSessionList({
  rows,
  controls,
  showProject = false,
}: {
  rows: SidebarSession[];
  controls: SessionListActions;
  showProject?: boolean;
}) {
  const [limit, setLimit] = useState(previewCount);
  const [menu, setMenu] = useState<{ key: string; point: MenuPoint } | null>(null);
  const actions = useShellActions();
  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      actions.notifyToast('已复制' + label);
    } catch {
      actions.notifyToast('复制' + label + '失败');
    }
  };
  const remaining = rows.length - limit;
  return (
    <div className="flex min-w-0 flex-col gap-0.5" data-sidebar-sessions="">
      {visibleSessions(rows, limit).map((item) => {
        const { agent, title, record } = item;
        const key = sessionKey(item);
        const menuOpen = menu?.key === key;
        const project = item.path.split(/[\\/]/).filter(Boolean).at(-1);
        const model = controls.showModels && (agent?.model || record?.model);
        const openMenu = (event: React.MouseEvent<HTMLButtonElement> | React.KeyboardEvent<HTMLButtonElement>) =>
          setMenu({ key, point: menuPoint(event) });
        const archive = () => controls.archive(item);
        return (
          <div
            key={key}
            data-sidebar-session={item.id}
            data-menu-open={menuOpen || undefined}
            className={cn(
              'relative flex min-w-0 items-center rounded-lg pr-1 select-none',
              item.current
                ? 'text-foreground bg-(--work-active)'
                : menuOpen
                  ? 'bg-(--work-hover)'
                  : 'hover:bg-(--work-hover) has-focus-visible:bg-(--work-hover)',
            )}
          >
            <Button
              variant="plain"
              type="button"
              className={cn(
                'app-session-hit flex h-7.5 min-w-0 flex-1 items-center gap-1.5 rounded-lg pl-6 text-left text-[13px] font-medium select-none disabled:cursor-wait disabled:opacity-100',
                record ? 'pr-12' : 'pr-6',
              )}
              data-sidebar-agent-tab={agent?.tabId}
              aria-current={item.current || undefined}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label={title}
              title={title + '\n' + item.path}
              disabled={controls.locked}
              onClick={() => controls.open(item)}
              onContextMenu={openMenu}
              onKeyDown={(event) => {
                if (isMenuKey(event)) openMenu(event);
              }}
            >
              {agent?.unread && <span className="app-project-unread-dot" aria-label="未读" />}
              <span className="min-w-0 flex-1 truncate">{title}</span>
              {(showProject || model) && (
                <span className="text-muted-foreground max-w-1/3 truncate text-[11px]">{showProject ? project : model}</span>
              )}
              {agent?.working ? (
                <ChatActivityMark waiting={!!agent.waiting} />
              ) : agent?.failed ? (
                <CircleX size={13} className="text-destructive shrink-0" aria-label="失败" />
              ) : item.time > 0 ? (
                <span className="app-session-time text-muted-foreground/80 hidden shrink-0 text-[11px] font-normal tabular-nums">
                  {compactAge(item.time)}
                </span>
              ) : null}
            </Button>
            <div className="app-session-actions absolute right-1 flex">
              {record && (
                <Button
                  variant="plain"
                  type="button"
                  className="app-sidebar-icon-btn"
                  aria-label="归档会话"
                  tooltip
                  onClick={archive}
                  onContextMenu={openMenu}
                >
                  <Archive />
                </Button>
              )}
              <Button
                variant="plain"
                type="button"
                className="app-sidebar-icon-btn"
                aria-label="会话操作"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                tooltip
                onClick={openMenu}
                onContextMenu={openMenu}
              >
                <EllipsisVertical />
              </Button>
            </div>
            {menuOpen && (
              <SidebarPopup target={{ kind: 'session', point: menu.point }} label="会话操作" close={() => setMenu(null)}>
                <DropdownMenuGroup>
                  <DropdownMenuItem disabled={controls.locked} onSelect={() => controls.open(item)}>
                    <MessageSquare />
                    打开会话
                  </DropdownMenuItem>
                  {record?.filePath && (
                    <DropdownMenuItem onSelect={() => void actions.openSessionLog(record)}>
                      <FileText />
                      查看日志
                    </DropdownMenuItem>
                  )}
                  {agent?.hasTurn && (
                    <DropdownMenuItem onSelect={() => actions.markAgentRead(agent.tabId, !!agent.unread)}>
                      {agent.unread ? '标记为已读' : '标记为未读'}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onSelect={() => void copy(title, '会话标题')}>
                    <Copy />
                    复制会话标题
                  </DropdownMenuItem>
                  {agent && (
                    <DropdownMenuItem onSelect={() => void copy(agent.tabId, 'ID')}>
                      <Copy />
                      复制 ID
                    </DropdownMenuItem>
                  )}
                  {record && (
                    <DropdownMenuItem onSelect={archive}>
                      <Archive />
                      归档会话
                    </DropdownMenuItem>
                  )}
                </DropdownMenuGroup>
              </SidebarPopup>
            )}
          </div>
        );
      })}
      {rows.length > previewCount && (
        <div className="text-muted-foreground flex items-center gap-1 pl-4 text-xs">
          {remaining > 0 && (
            <Button variant="plain" className="h-7 rounded-md px-2 hover:bg-(--work-hover)" onClick={() => setLimit(limit + 20)}>
              + 还有 {remaining} 个
            </Button>
          )}
          {limit > previewCount && (
            <Button
              variant="plain"
              className="h-7 rounded-md px-2 hover:bg-(--work-hover)"
              onClick={() => setLimit(previewCount)}
            >
              收起
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
