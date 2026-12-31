import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { useEffect, useState, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, ExternalLink, FolderOpen, Plug, RefreshCw, Trash2 } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { AppService, type WorkspacePort } from '@/mygo';
import { useShell } from '@/chat/store';
import { projectNameFor } from '@/chat/features/sidebar/lib/sidebar-projects';
import { isRemote } from '@/chat/shared/lib/remote-window';
import { useWorkspacePorts } from '@/chat/features/terminal/lib/use-terminal-ports';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';
import { SystemConfirmation, type SystemConfirmationRequest } from '../../../app/system-confirmation';

function PortAction({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost-muted"
      size="icon-xs"
      aria-label={label}
      tooltip
      disabled={disabled}
      className="disabled:text-muted-foreground/35 size-5"
      onClick={(event) => {
        event.stopPropagation();
        onClick();
        if (event.detail > 0) event.currentTarget.blur();
      }}
    >
      {children}
    </Button>
  );
}

function PortRow({ port, stop }: { port: WorkspacePort; stop: (port: WorkspacePort) => void }) {
  const { actions } = useShell();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(port.address);
      setCopied(true);
    } catch {
      actions.notifyToast('复制失败，请检查剪贴板权限');
    }
  };
  const open = async () => {
    try {
      await AppService.openWorkspacePort(port);
    } catch (error) {
      actions.notifyToast(error instanceof Error ? error.message : '无法打开浏览器');
    }
  };
  const label = port.process || (port.pid ? `PID ${port.pid}` : '未知进程');
  return (
    <div
      data-workspace-port={port.port}
      className="group/port focus-within:bg-(--work-hover) hover:bg-(--work-hover) grid min-w-0 grid-cols-[4.5rem_minmax(0,1fr)] items-start gap-2 rounded-md px-2 py-1.5"
    >
      <span className="text-foreground font-mono text-[12px] font-semibold tabular-nums select-text">{port.port}</span>
      <div className="min-w-0 space-y-0.5">
        <div className="relative flex h-5 min-w-0 items-center">
          <span
            tabIndex={0}
            title={port.process && port.pid ? label + ' · PID ' + port.pid : undefined}
            ref={titleOnOverflow(port.process && port.pid ? undefined : label)}
            className="text-muted-foreground text-2xs focus-visible:ring-ring block min-w-0 truncate select-text focus-visible:ring-2 focus-visible:outline-none"
          >
            {label}
          </span>
          <div
            className={cn(
              'bg-popover absolute inset-y-0 right-0 flex items-center gap-0.5 rounded-md px-0.5 transition-opacity group-focus-within/port:opacity-100 group-hover/port:opacity-100',
              !copied && 'can-hover:opacity-0',
            )}
          >
            <PortAction label="在浏览器中打开" disabled={isRemote} onClick={() => void open()}>
              <ExternalLink className="size-3" />
            </PortAction>
            <PortAction label={`复制 ${port.address}`} onClick={() => void copy()}>
              {copied ? <Check className="text-status-success size-3" /> : <Copy className="size-3" />}
            </PortAction>
            <span role="status" className="sr-only">
              {copied && `已复制 ${port.address}`}
            </span>
            <PortAction label="停止进程" disabled={isRemote || !port.canStop || !port.workspace} onClick={() => stop(port)}>
              <Trash2 className="size-3" />
            </PortAction>
          </div>
        </div>
        <div className="text-muted-foreground text-3xs truncate select-text">
          {port.address}
          {isRemote ? ' · 远程服务 · 只读' : !port.workspace ? ' · 外部服务 · 只读' : !port.canStop ? ' · 只读' : ''}
        </div>
      </div>
    </div>
  );
}

export function PortRows({ ports }: { ports: WorkspacePort[] }) {
  const { actions } = useShell();
  const { refresh } = useWorkspacePorts();
  const [request, setRequest] = useState<SystemConfirmationRequest>();
  const stop = (row: WorkspacePort) => {
    if (isRemote || !row.canStop || !row.workspace) return;
    setRequest({
      title: `停止占用端口 ${row.port} 的进程？`,
      description: `即将停止 ${row.process}（PID ${row.pid}）。该进程提供的其他服务也会停止，未保存的工作可能丢失。`,
      confirm: '停止进程',
      run: async () => {
        try {
          await AppService.stopWorkspacePort(row);
          actions.notifyToast(`已停止 ${row.port} 上的进程`);
        } finally {
          refresh();
        }
      },
    });
  };
  return (
    <div className="px-1 pb-1">
      {ports.map((row) => (
        <PortRow key={`${row.pid}:${row.identity}:${row.port}`} port={row} stop={stop} />
      ))}
      {request && <SystemConfirmation request={request} close={() => setRequest(undefined)} />}
    </div>
  );
}

export function PortsPanel({ close, expanded, toggle }: { close: () => void; expanded: boolean; toggle: () => void }) {
  const { shell, actions } = useShell();
  const { count, external, groups, loading, error, refresh } = useWorkspacePorts();
  const goTo = async (port: WorkspacePort) => {
    const moved =
      port.workspace === shell.workspace.path ||
      (port.worktreeId
        ? await actions.openWorktree(port.repository, port.worktreeId)
        : await actions.openProject(port.workspace));
    if (moved) {
      actions.closeSettings();
      actions.revealActiveWorkspace();
      close();
    }
  };
  const notice = error || (!isMyGo() ? '需在桌面端查看本机端口' : '');
  return (
    <>
      <div className="work-pane-tools justify-between gap-2 px-3">
        <div className="text-foreground flex min-w-0 items-center gap-1.5 text-[11px] font-medium">
          <Plug className="text-muted-foreground size-3 shrink-0" />
          <span className="truncate">端口</span>
        </div>
        <span className="text-muted-foreground text-[11px] tabular-nums">
          {count} 个工作区 · {external.length} 个外部
        </span>
      </div>
      <div className="scrollbar-sleek max-h-[28rem] min-h-0 overflow-y-auto">
        {notice && (
          <div role="alert" className="text-muted-foreground flex items-center justify-between gap-2 px-3 py-2 text-[11px]">
            {notice}
            {isMyGo() && (
              <PortAction label="刷新端口" disabled={loading} onClick={refresh}>
                <RefreshCw className="size-3" />
              </PortAction>
            )}
          </div>
        )}
        {[...groups].map(([workspace, ports]) => (
          <section key={workspace} className="border-border/40 border-t first:border-t-0">
            <div className="bg-popover sticky top-0 z-10 flex items-center justify-between gap-2 px-3 py-1.5">
              <span className="text-foreground min-w-0 truncate text-[12px] font-medium" title={workspace}>
                {projectNameFor(workspace, shell.workspace.recent)}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <PortAction
                  label="前往工作树"
                  onClick={() => {
                    if (ports[0]) void goTo(ports[0]);
                  }}
                >
                  <FolderOpen className="size-3" />
                </PortAction>
                <span className="text-muted-foreground/70 font-mono text-[11px]">{ports.length}</span>
              </div>
            </div>
            <PortRows ports={ports} />
          </section>
        ))}
        {!count && !notice && (
          <div className="text-muted-foreground px-3 py-4 text-center text-xs">
            {loading ? '正在扫描工作区端口...' : '未检测到工作区端口'}
          </div>
        )}
        {(!notice || count + external.length > 0) && (
          <section className="border-border/60 border-t">
            <Button
              variant="plain"
              type="button"
              data-external-ports=""
              className="bg-popover border-border/40 text-muted-foreground hover:text-foreground sticky top-0 z-10 flex w-full cursor-pointer items-center gap-1.5 border-b px-3 py-2 text-left text-[11px] font-medium tracking-[0.05em] hover:bg-[color-mix(in_srgb,var(--accent)_50%,var(--popover))]"
              aria-expanded={expanded}
              onClick={toggle}
            >
              <span className="min-w-0 truncate">外部端口</span>
              <span className="ml-auto shrink-0 font-mono text-[11px]">{external.length}</span>
              {expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
            </Button>
            {expanded &&
              (external.length ? (
                <PortRows ports={external} />
              ) : (
                <div className="text-muted-foreground px-3 py-2 text-xs">未检测到外部端口</div>
              ))}
          </section>
        )}
      </div>
    </>
  );
}
