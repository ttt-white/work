import { retryableDialog, retryableLazy } from '../../../shared/components/retryable-lazy';
import type { ResourcePanelProps } from './resource-manager';
import { Activity, Ellipsis, RefreshCw, RotateCw, Sparkles, Terminal, Trash2 } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import * as Tabs from 'radix-ui/tabs';
import { AppService } from '@/mygo';
import { cn } from '@/lib/class-names';
import { useShellFields } from '@/chat/store';
import type { ResourceRow } from '@/chat/features/resources/lib/resource-manager';
import type { BoardCard } from '@/chat/features/workspace/lib/workspace-board';
import { Button } from '@/chat/ui/button';
import { PanelLoading } from '@/chat/ui/panel-loading';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/chat/ui/dropdown-menu';
import { SystemConfirmation } from '../../../app/system-confirmation';
const OrphanBanner = retryableLazy('孤立终端', async () => ({ default: (await import('./resource-overview')).OrphanBanner }));
const ResourceOverview = retryableLazy('资源概览', async () => ({
  default: (await import('./resource-overview')).ResourceOverview,
}));
const ResourceTerminals = retryableLazy('终端列表', async () => ({
  default: (await import('./resource-terminals')).ResourceTerminals,
}));
const CleanupCards = retryableLazy('资源清理', async () => ({ default: (await import('./resource-cleanup')).CleanupCards }));
const WorkspaceReview = retryableDialog(
  '工作区清理',
  async () => ({ default: (await import('./resource-cleanup')).WorkspaceReview }),
  ({ close }) => close(),
);

const tabStyle =
  'text-muted-foreground hover:text-foreground data-[state=active]:text-foreground data-[state=active]:border-foreground focus-visible:ring-ring -mb-px inline-flex h-[calc(100%+1px)] shrink-0 cursor-pointer items-center gap-1.5 border-b-2 border-transparent text-xs whitespace-nowrap outline-none focus-visible:ring-1 data-[state=active]:font-medium';

export function ResourcePanel({
  setOpen,
  tab,
  setTab,
  request,
  setRequest,
  review,
  setReview,
  space,
  view,
  data,
  error,
  loading,
  refresh,
  rows,
  ptys,
  orphans,
  catalog,
}: ResourcePanelProps) {
  const { actions } = useShellFields('resourceBindings');
  const local = rows.filter((row) => !row.otherWindow);
  const restartable = local.filter((row) => row.kind === 'pty' && row.binding?.canRestart);
  const disabled = !!error || !data;
  const focus = async (row: ResourceRow) => {
    if (!row.binding) return;
    if (await actions.focusResource(row.kind === 'chat' ? row.tabId : row.id)) setOpen(false);
    else actions.notifyToast('此窗格已关闭或工作区暂时不可用');
  };
  const requestEnd = (items: ResourceRow[], mode: 'end' | 'orphans' | 'restart' = 'end') => {
    if (disabled || !items.length || items.some((row) => row.otherWindow)) return;
    const restart = mode === 'restart';
    const orphanOnly = mode === 'orphans';
    const onlyChat = items.every((row) => row.kind === 'chat');
    const running = items.filter((row) => row.work === 'running' || row.agent).length;
    const unknown = items.filter((row) => row.work === 'unknown' && !row.agent).length;
    const title = restart ? '重启本地终端？' : items.length === 1 ? `终止 ${items[0]?.title}？` : `结束 ${items.length} 个会话？`;
    const warning = [
      running ? `${running} 个会话正在运行智能体或其他程序。` : '',
      unknown ? `无法检查 ${unknown} 个终端中是否有正在运行的任务。` : '',
      onlyChat
        ? '停止本轮对话并保留已收到的回复和排队消息。'
        : restart
          ? '结束这些终端并重新打开 Shell，未保存的工作可能丢失。智能体和自定义命令不会被重新运行。'
          : '结束这些会话会停止其进程，并可能导致未保存的工作丢失。',
    ].join('');
    setRequest({
      title,
      description: warning,
      confirm: restart ? '重新启动' : onlyChat ? '停止生成' : items.length > 1 ? '全部结束' : '终止会话',
      details: (
        <ul className="bg-muted max-h-[28vh] overflow-auto rounded-md px-3 py-2 text-xs wrap-anywhere">
          {items.map((row) => (
            <li key={row.id}>
              {row.title} · {row.workspace} · {row.id}
            </li>
          ))}
        </ul>
      ),
      run: async () => {
        try {
          const latest = await AppService.desktopResources(true);
          for (const row of items) {
            const current = latest.sessions.find(
              (next) => next.id === row.id && next.startedAt === row.startedAt && !next.otherWindow,
            );
            if (!current) throw new Error('会话已变化，请取消后重新选择');
            if (row.work === 'idle' && current.work !== 'idle') throw new Error('已有任务启动，请取消后重新确认');
            if (orphanOnly && (current.attached || current.agent || actions.isResourceBound(row.id)))
              throw new Error('终端已经重新连接，请刷新后重试');
          }
          await actions.endResourceSessions(
            items.map(({ id, startedAt }) => ({ id, startedAt, orphanOnly })),
            restart,
          );
        } finally {
          refresh();
        }
      },
    });
  };
  const remove = (cards: BoardCard[]) => {
    if (!cards.length) return;
    setRequest({
      title: `移除 ${cards.length} 个工作树？`,
      description: '将移除以下工作树的本地目录，保留 Git 分支。操作无法撤销。',
      confirm: '移除工作树',
      details: (
        <ul className="bg-muted max-h-[28vh] overflow-auto rounded-md px-3 py-2 text-xs wrap-anywhere">
          {cards.map((card) => (
            <li key={card.id}>
              {card.name} · {card.path}
            </li>
          ))}
        </ul>
      ),
      run: async () => {
        await catalog.remove(cards);
        actions.notifyToast(`已移除 ${cards.length} 个工作树`);
        refresh();
      },
    });
  };
  const reload = () => {
    refresh();
    if (tab === 'cleanup') catalog.refresh();
  };
  const showReview = (type: 'cleanup' | 'space') => {
    setReview(type);
    if (type === 'space') space.reviewed();
    else catalog.refresh();
  };
  const endOrphans = () => requestEnd(orphans, 'orphans');
  return (
    <>
      <Tabs.Root
        className="flex min-h-0 flex-1 flex-col"
        value={tab}
        onValueChange={(value) => {
          setTab(value);
          if (value === 'cleanup') space.reviewed();
        }}
      >
        <div className="flex h-9 shrink-0 items-stretch justify-between gap-2 border-b border-(--work-divider) px-3 max-[350px]:px-1.5">
          <Tabs.List aria-label="资源管理器" className="flex min-w-0 gap-4 max-[380px]:gap-2">
            <Tabs.Trigger data-slot="tabs-trigger" value="resources" className={tabStyle}>
              <Activity className="size-3" />
              资源
            </Tabs.Trigger>
            <Tabs.Trigger data-slot="tabs-trigger" value="ptys" className={tabStyle}>
              <Terminal className="size-3" />
              PTY
              {data && <span className="text-muted-foreground font-normal tabular-nums max-[350px]:hidden">{ptys.length}</span>}
            </Tabs.Trigger>
            <Tabs.Trigger data-slot="tabs-trigger" value="cleanup" className={tabStyle}>
              <Sparkles className="size-3" />
              清理
              {orphans.length ? (
                <span className="bg-status-warning-background text-status-warning-text rounded-full px-1.5 py-0.5 text-[10px] leading-none font-semibold">
                  {orphans.length}
                </span>
              ) : space.ready ? (
                <span className="bg-theme-accent size-1.5 rounded-full" />
              ) : null}
            </Tabs.Trigger>
          </Tabs.List>
          <div className="flex shrink-0 items-center gap-0.5">
            <Button variant="ghost-muted" size="icon-xs" aria-label="刷新" onClick={reload}>
              <RefreshCw className={cn('size-3', loading && 'animate-spin')} />
            </Button>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button className="-mr-[5px]" variant="ghost-muted" size="icon-xs" aria-label="更多操作">
                  <Ellipsis className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" sideOffset={4} className="w-max min-w-48">
                <DropdownMenuItem disabled={disabled || !restartable.length} onSelect={() => requestEnd(restartable, 'restart')}>
                  <RotateCw className="size-3.5" />
                  重启本地终端…
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="text-destructive"
                  disabled={disabled || !local.length}
                  onSelect={() => requestEnd(local)}
                >
                  <Trash2 className="size-3.5" />
                  终止所有会话…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        {(error || data?.warning || !isMyGo()) && (
          <p role="alert" className="text-destructive px-3 py-2 text-xs">
            {error ? `${error}${data ? '，正在显示上次结果' : ''}` : data?.warning || '需在桌面端查看资源'}
          </p>
        )}
        {data ? (
          <>
            <Tabs.Content value="resources" forceMount className="flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden">
              {orphans.length > 0 && (
                <OrphanBanner rows={orphans} cleanup={() => setTab('cleanup')} requestEnd={endOrphans} disabled={disabled} />
              )}
              <ResourceOverview
                loadingFallback={<PanelLoading label="资源概览" />}
                view={view}
                rows={rows}
                snapshot={data}
                focus={(row) => void focus(row)}
                requestEnd={requestEnd}
                remove={remove}
                catalog={catalog}
                disabled={disabled}
              />
            </Tabs.Content>
            <Tabs.Content value="ptys" forceMount className="flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden">
              <ResourceTerminals
                loadingFallback={<PanelLoading label="终端列表" />}
                rows={ptys}
                observedAt={data.observedAt}
                disabled={disabled}
                focus={(row) => void focus(row)}
                requestEnd={requestEnd}
              />
            </Tabs.Content>
          </>
        ) : loading && tab !== 'cleanup' ? (
          <PanelLoading label="进程资源" />
        ) : null}
        <Tabs.Content value="cleanup" className="flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden">
          <CleanupCards
            loadingFallback={<PanelLoading label="清理选项" />}
            space={space}
            count={orphans.length}
            review={showReview}
            endOrphans={endOrphans}
            disabled={disabled}
          />
        </Tabs.Content>
      </Tabs.Root>
      {review && (
        <WorkspaceReview view={review} space={space} catalog={catalog} close={() => setReview(undefined)} remove={remove} />
      )}
      {request && <SystemConfirmation request={request} close={() => setRequest(undefined)} />}
    </>
  );
}
