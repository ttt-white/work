import { useState } from 'react';
import { Activity, AlertTriangle, LoaderCircle } from 'lucide-react';
import { AppService } from '@/mygo';
import { useShellFields } from '@/chat/store';
import { projectResources, toggleResourceKey, type ResourceSort } from '@/chat/features/resources/lib/resource-inventory';
import { useDesktopSnapshot } from '@/chat/app/use-desktop-snapshot';
import { useWorkspaceSpace } from '@/chat/features/workspace/lib/use-workspace-space';
import type { WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';
import { Button } from '@/chat/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { retryableLazy } from '../../../shared/components/retryable-lazy';
import type { SystemConfirmationRequest } from '../../../app/system-confirmation';

const ResourcePanel = retryableLazy('进程资源', async () => ({ default: (await import('./resource-panel')).ResourcePanel }));
const readInventory = (signal: AbortSignal) => AppService.desktopResources.with({ signal })(false);
const readDetails = (signal: AbortSignal) => AppService.desktopResources.with({ signal })(true);
function useResourceView() {
  const [sort, setSort] = useState<ResourceSort>('memory');
  const [collapsed, setCollapsed] = useState(() => new Set<string>(['app']));
  const toggle = (id: string) => setCollapsed((old) => toggleResourceKey(old, id));
  return { sort, setSort, collapsed, toggle };
}

// Keep the lightweight counter, scan progress and tab state between opens.
function useResourcePanel(catalog: WorktreeCatalog) {
  const { shell } = useShellFields('resourceBindings');
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState('resources');
  const [request, setRequest] = useState<SystemConfirmationRequest>();
  const [review, setReview] = useState<'cleanup' | 'space'>();
  const space = useWorkspaceSpace(catalog);
  const view = useResourceView();
  const watch = [...shell.resourceBindings.keys()].sort().join(',');
  const { data, error, loading, refresh } = useDesktopSnapshot(open ? readDetails : readInventory, open ? 3000 : 15000, watch);
  const rows = projectResources(data, shell.resourceBindings);
  const ptys = rows.filter((row) => row.kind === 'pty');
  const orphans = ptys.filter((row) => row.orphan);
  const count = data ? rows.length : shell.resourceBindings.size;
  return {
    open,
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
    count,
  };
}
export type ResourcePanelProps = ReturnType<typeof useResourcePanel>;

export function ResourceManager({ catalog }: { catalog: WorktreeCatalog }) {
  const panel = useResourcePanel(catalog);
  const { open, setOpen, tab, request, review, space, rows, ptys, orphans, error, count } = panel;
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        if (request || review) return;
        setOpen(value);
        if (value && tab === 'cleanup') space.reviewed();
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="plain"
          type="button"
          tooltip={`资源管理器 · ${ptys.length} 个终端 · ${rows.length - ptys.length} 个智能体对话${space.ready ? ' · 空间扫描已完成' : ''}`}
          data-resource-manager-trigger=""
          aria-label={`资源管理器，${count} 个会话`}
          className="hover:bg-accent/70 relative inline-flex min-h-5 min-w-7 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5"
        >
          {space.ready && <span aria-hidden className="bg-primary absolute -top-0.5 -right-0.5 size-1.5 rounded-full" />}
          <Activity className="text-muted-foreground size-3" />
          <span className="text-muted-foreground text-[11px] tabular-nums">
            {count}
            {orphans.length > 0 && <span className="text-status-warning-text ml-0.5">({orphans.length})</span>}
          </span>
          {!!error && <AlertTriangle aria-label="资源读取异常" className="text-status-warning-text size-3" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        data-resource-panel=""
        aria-label="资源管理器"
        side="top"
        align="end"
        sideOffset={8}
        collisionPadding={8}
        className="bg-popover flex h-[min(40rem,var(--radix-popover-content-available-height))] w-[26rem] max-w-[calc(100vw-2rem)] flex-col p-0"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onFocusOutside={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          if (request || review) event.preventDefault();
        }}
      >
        <ResourcePanel
          {...panel}
          loadingFallback={<LoaderCircle aria-label="正在加载进程资源" className="m-auto size-4 animate-spin" />}
        />
      </PopoverContent>
    </Popover>
  );
}
