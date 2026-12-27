import { useState, type ReactNode } from 'react';
import { CheckCheck, ChevronDown, Filter, Mail, MailOpen, MessageSquareDot, Search, X } from 'lucide-react';
import { ChatActivityMark } from './chat-activity-mark';
import { PullIcon } from './github-pulls';
import { isOpenPull, pullBranch, pullStatus, pullTarget, repositoryName } from '@/chat/lib/github-pulls';
import { useGitHub } from '@/chat/lib/use-github';
import type { GitHubReadTarget } from '@/mygo';
import { useShell } from '@/chat/store';
import { useSidebarPreferences } from '@/chat/lib/use-sidebar-preferences';
import { formatCompactTime, projectNameFor } from '@/chat/lib/sidebar-projects';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';
import { Input } from '@/chat/ui/input';
import { Toggle } from '@/chat/ui/toggle';
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '@/chat/ui/dropdown-menu';
import { cn } from '@/lib/class-names';
import { AgentIcon } from './AgentIcon';
const baseFilters = { all: '全部', attention: '需要处理', done: '已完成', failed: '失败' };
const filters = { ...baseFilters, agent: '智能体', github: 'GitHub PR' };
function parse(raw: unknown) {
  const value = raw as { unreads?: boolean; status?: string } | null;
  return { unreads: !!value?.unreads, status: Object.keys(filters).find((id) => value?.status === id) ?? 'all' };
}
type Row = {
  id: string;
  label: string;
  source: string;
  preview: string;
  avatar: ReactNode;
  when: number;
  busy: boolean;
  waiting: boolean;
  failed: boolean;
  unread: boolean;
  current: boolean;
  open: () => void | Promise<void>;
  mark: ((read: boolean) => void) | GitHubReadTarget;
  activePull?: boolean;
};
export default function ActivityInbox() {
  const { shell, actions } = useShell();
  const github = useGitHub();
  const [{ unreads, status: savedStatus }, setFilter] = useSidebarPreferences('work:activity-inbox', parse);
  const availableFilters = github.projects.size ? filters : baseFilters;
  const status = Object.hasOwn(availableFilters, savedStatus) ? savedStatus : 'all';
  const [query, search] = useState<string | null>(null),
    [picked, pick] = useState<string[]>([]),
    [opened, remember] = useState('');
  const all: Row[] = [];
  for (const [path, activity] of shell.workspaceActivity) {
    for (const agent of activity.agents) {
      if (!agent.hasTurn && !agent.unread && !agent.failed && !agent.working) continue;
      const { tabId, groupId } = agent;
      all.push({
        id: 'agent:' + tabId,
        label: agent.title,
        source: projectNameFor(path, shell.workspace.recent),
        preview: agent.preview ?? '',
        when: agent.latest || activity.visited,
        current: activity.tabs.some((t) => t.tabId === tabId && t.current),
        avatar: <AgentIcon agent={agent.agent} size={17} />,
        busy: agent.working,
        waiting: !!agent.waiting,
        failed: !!agent.failed,
        unread: !!agent.unread,
        mark: (read) => actions.markAgentRead(tabId, read),
        open: async () => {
          if (shell.workspace.path !== path && !(await actions.openProject(path))) return;
          actions.activateTab(groupId, tabId);
        },
      });
    }
  }
  for (const project of github.projects.values()) {
    const name = projectNameFor(project.path, shell.workspace.recent);
    for (const pull of project.pulls) {
      // The initial snapshot stays available under GitHub PR without flooding chat activity.
      if (status !== 'github' && !pull.activityAt && !pull.unread) continue;
      all.push({
        id: 'github:' + JSON.stringify([project.path, project.repository, pull.number]),
        label: '#' + pull.number + ' ' + pull.title,
        source: name + ' · ' + repositoryName(project.repository),
        preview: [pullStatus(pull), pull.author && '@' + pull.author, pullBranch(pull, project.repository)].filter(Boolean).join(' · '),
        avatar: <PullIcon pull={pull} className="size-4" />,
        when: pull.activityAt || pull.updatedAt,
        busy: false,
        activePull: isOpenPull(pull),
        waiting: isOpenPull(pull) && (pull.requested || pull.review === 'CHANGES_REQUESTED'),
        failed: isOpenPull(pull) && (pull.checks === 'ERROR' || pull.checks === 'FAILURE'),
        unread: pull.unread,
        current: false,
        open: () => github.visit(project, pull),
        mark: pullTarget(project, pull),
      });
    }
  }
  const matched = all.filter((row) => {
    if (
      (status === 'agent' && row.activePull !== undefined) ||
      (status === 'github' && row.activePull === undefined) ||
      (status === 'failed' && !row.failed) ||
      (status === 'done' && (row.busy || row.failed || row.activePull)) ||
      (status === 'attention' && !row.failed && !row.unread && !row.waiting)
    )
      return false;
    return [row.label, row.source, row.preview]
      .join(' ')
      .toLocaleLowerCase()
      .includes(query?.trim().toLocaleLowerCase() ?? '');
  });
  const rows = matched.filter((row) => !unreads || row.unread || opened === row.id).sort((a, b) => b.when - a.when);
  const selected = rows.filter((r) => picked.includes(r.id));
  const toggle = (id: string) => pick((prev) => (prev.includes(id) ? prev.filter((k) => k !== id) : [...prev, id]));
  const markRows = (rows: Row[], read: boolean) => {
    const pulls: GitHubReadTarget[] = [];
    for (const row of rows) {
      if (typeof row.mark === 'function') row.mark(read);
      else pulls.push(row.mark);
    }
    github.mark(pulls, read);
  };
  const mark = (rows: Row[], read: boolean) => {
    markRows(rows, read);
    pick([]);
    remember('');
  };
  const unread = matched.filter((r) => r.unread);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-activity-inbox="">
      <div className="app-sidebar-header">
        <span className="app-sidebar-header-title">活动</span>
        <span role="status" className="text-muted-foreground/70 mr-auto ml-1 text-xs">
          {unreads ? rows.filter((r) => r.unread).length : rows.length}
        </span>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label="全部标为已读"
          disabled={!unread.length}
          onClick={() => mark(unread, true)}
        >
          <CheckCheck />
        </Button>
      </div>
      <div className="@container shrink-0 px-2 pt-0.5 pb-1.5">
        <div className="flex h-6 min-w-0 items-center gap-1">
          <Checkbox
            className="ml-1 size-3.5"
            aria-label="全选活动"
            checked={selected.length ? selected.length === rows.length || 'indeterminate' : false}
            disabled={!rows.length}
            onCheckedChange={(on) => pick(on ? rows.map((r) => r.id) : [])}
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost-muted" size="icon-xs" aria-label="选择活动" className="w-4">
                <ChevronDown className="size-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {['全部', '未读', '已读', '取消选择'].map((label, i) => (
                <DropdownMenuItem
                  key={label}
                  onSelect={() =>
                    pick(rows.filter((r) => i === 0 || (i === 1 && r.unread) || (i === 2 && !r.unread)).map((r) => r.id))
                  }
                >
                  {label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          {selected.length ? (
            <>
              <span className="mr-auto text-xs">已选 {selected.length}</span>
              <Button variant="ghost-muted" size="icon-xs" aria-label="标为已读" onClick={() => mark(selected, true)}>
                <MailOpen />
              </Button>
              <Button variant="ghost-muted" size="icon-xs" aria-label="标为未读" onClick={() => mark(selected, false)}>
                <Mail />
              </Button>
              <Button variant="ghost-muted" size="icon-xs" aria-label="取消选择" onClick={() => pick([])}>
                <X />
              </Button>
            </>
          ) : (
            <>
              <Toggle
                variant="chip"
                size="xs"
                pressed={unreads}
                onPressedChange={(unreads) => {
                  remember('');
                  setFilter({ status, unreads });
                }}
                className="gap-1 rounded-md px-2"
              >
                <MessageSquareDot className="size-3" />
                <span className="@max-[232px]:sr-only">未读</span>
              </Toggle>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost-muted"
                    size="xs"
                    tooltip aria-label="按状态筛选活动"
                    className={cn('gap-1 rounded-md', status !== 'all' && 'bg-sidebar-accent text-foreground')}
                  >
                    <Filter className="size-3" />
                    <span className="@max-[220px]:sr-only">{filters[status as keyof typeof filters]}</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuRadioGroup value={status} onValueChange={(status) => setFilter({ unreads, status })}>
                    {Object.entries(availableFilters).map(([id, label]) => (
                      <DropdownMenuRadioItem key={id} value={id}>
                        {label}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                variant="ghost-muted"
                size="icon-xs"
                className="ml-auto"
                aria-label="搜索活动"
                aria-expanded={query !== null}
                onClick={() => search(query === null ? '' : null)}
              >
                <Search className="size-3" />
              </Button>
            </>
          )}
        </div>
        {query !== null && (
          <div className="relative mt-1">
            <Input
              autoFocus
              density="compact"
              aria-label="搜索活动"
              placeholder="搜索活动…"
              value={query}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (!e.nativeEvent.isComposing && e.key === 'Escape') {
                  e.preventDefault();
                  search(query ? '' : null);
                }
              }}
            />
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label="关闭搜索"
              className="absolute top-1/2 right-1 -translate-y-1/2"
              onClick={() => search(null)}
            >
              <X />
            </Button>
          </div>
        )}
      </div>
      <div
        className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1 pt-1 pb-2"
        data-activity-inbox-scroll={unreads ? 'unread' : 'all'}
        onKeyDown={(e) => {
          if (e.defaultPrevented || e.nativeEvent.isComposing) return;
          if (e.key === 'Escape' && selected.length) {
            e.preventDefault();
            pick([]);
            return;
          }
          const list = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-activity-inbox-key]'));
          const i = list.indexOf(e.target as HTMLButtonElement);
          if (i === -1) return;
          if (e.key === ' ') {
            e.preventDefault();
            toggle(rows[i]!.id);
            return;
          }
          const next =
            e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? list.length - 1
                : e.key === 'ArrowDown'
                  ? i + 1
                  : e.key === 'ArrowUp'
                    ? i - 1
                    : null;
          if (next !== null) {
            e.preventDefault();
            list[(next + list.length) % list.length]?.focus();
          }
        }}
      >
        {rows.map((row) => (
          <div
            key={row.id}
            className={cn(
              'group hover:bg-(--work-hover) relative flex shrink-0 items-start gap-2 rounded-md px-2 py-1.5',
              row.current && 'bg-(--work-active)',
              picked.includes(row.id) && 'bg-primary/10',
            )}
          >
            <div className="relative flex size-5 shrink-0 items-center justify-center">
              {row.avatar}
              {row.unread && (
                <span
                  aria-label="未读"
                  className="ring-sidebar absolute -right-0.5 bottom-0 size-2 rounded-full bg-blue-500 ring-2"
                />
              )}
            </div>
            <Button
              variant="plain"
              data-activity-inbox-key={row.id}
              aria-current={row.current ? 'true' : undefined}
              onClick={(e) => {
                if (e.shiftKey || e.metaKey || e.ctrlKey || selected.length) {
                  toggle(row.id);
                  return;
                }
                remember(row.id);
                void row.open();
              }}
              className="focus-visible:before:ring-sidebar-ring flex min-w-0 flex-1 flex-col text-left before:absolute before:inset-0 before:rounded-md focus-visible:before:ring-2"
            >
              <span className="flex w-full items-center gap-1">
                <span className={cn('min-w-0 truncate text-[13px]', row.unread ? 'font-semibold' : 'font-medium')}>
                  {row.label}
                </span>
                <span className="text-muted-foreground ml-auto text-[11px] whitespace-nowrap group-focus-within:invisible group-hover:invisible">
                  {formatCompactTime(row.when)}
                </span>
              </span>
              <span className="text-muted-foreground w-full truncate text-xs">{row.preview}</span>
              <span className="text-muted-foreground mt-0.5 flex w-full items-center gap-1 text-[11px]">
                {row.busy ? (
                  <ChatActivityMark waiting={row.waiting} />
                ) : row.failed ? (
                  <span className="text-destructive">失败 ·</span>
                ) : null}
                <span className="truncate">{row.source}</span>
              </span>
            </Button>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={row.unread ? '标记为已读' : '标记为未读'}
              onClick={() => markRows([row], row.unread)}
              className="absolute top-1 right-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
            >
              {row.unread ? <MailOpen /> : <Mail />}
            </Button>
          </div>
        ))}
        {!rows.length && (
          <div className="flex flex-col items-center gap-1.5 px-6 py-10 text-center">
            <CheckCheck className="text-muted-foreground size-5" />
            <span className="text-[13px] font-medium">{query || status !== 'all' ? '没有匹配的活动' : '已全部处理完毕'}</span>
            {query || status !== 'all' ? (
              <Button
                variant="link"
                size="xs"
                onClick={() => {
                  search(null);
                  setFilter({ unreads: false, status: 'all' });
                }}
              >
                清除筛选
              </Button>
            ) : unreads && matched.length ? (
              <Button variant="link" size="xs" onClick={() => setFilter({ unreads: false, status })}>
                显示已读活动
              </Button>
            ) : (
              <span className="text-muted-foreground text-xs">
                {github.projects.size ? '智能体通知和 GitHub PR 会显示在这里。' : '智能体通知会显示在这里。'}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
