import { Copy, Download, LoaderCircle, X } from 'lucide-react';
import { Close as PopoverClose } from 'radix-ui/popover';
import { AGENT_NAMES, AGENT_ORDER } from '@/chat/data';
import { hostName, isRemote } from '@/chat/lib/remote-window';
import { installationBusy, useCLIInstallation } from '@/chat/lib/agent-install-run';
import { useShell } from '@/chat/store';
import type { AgentId } from '@/chat/types';
import { Button } from '@/chat/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import type { AgentCLI } from '@/mygo';
import { AgentIcon } from './AgentIcon';

export function CopyCommand({ command, label }: { command: string; label: string }) {
  const { actions } = useShell();
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      actions.notifyToast('已复制命令');
    } catch {
      actions.notifyToast('复制失败，请手动复制命令');
    }
  }
  return (
    <Button type="button" size="xs" variant="outline" title={command} onClick={() => void copy()}>
      <Copy />
      {label}
    </Button>
  );
}

export function CLIUpdateButton({ id, row }: { id: AgentId; row: AgentCLI }) {
  const { shell, actions } = useShell();
  const { status } = useCLIInstallation();
  if (!row.updateAvailable && !(row.path && row.manual && !row.latest && row.updateCommand)) return null;
  if (row.manual || isRemote)
    return row.updateCommand ? (
      <CopyCommand command={row.updateCommand} label="复制更新命令" />
    ) : (
      <span className="text-muted-foreground text-xs">请更新桌面应用</span>
    );
  const busy = shell.cliUpdating === id;
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      aria-label={'更新 ' + AGENT_NAMES[id]}
      disabled={!!shell.cliUpdating || shell.cliChecking || installationBusy(status)}
      title={row.version + ' → ' + row.latest + '\n' + row.updateCommand}
      onClick={() => void actions.updateCLI(id)}
    >
      {busy && <LoaderCircle className="animate-spin" />}
      {busy ? '更新中' : row.problem ? '重试' : '更新'}
    </Button>
  );
}

export function AgentCLIUpdates() {
  const { shell } = useShell();
  const updates = AGENT_ORDER.flatMap((id) => {
    const row = shell.cliRows.find((entry) => entry.agent === id);
    return row?.updateAvailable && shell.agentPrefs.overrides[id].enabled ? [{ id, row }] : [];
  });
  if (!updates.length) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="plain"
          tooltip
          aria-label={`CLI 更新，${updates.length} 个可用`}
          className="text-muted-foreground hover:bg-foreground/10 hover:text-foreground data-[state=open]:bg-foreground/8 data-[state=open]:text-foreground flex h-[18px] shrink-0 items-center gap-1 rounded-full px-1.5 text-xs tabular-nums"
        >
          {shell.cliUpdating ? <LoaderCircle className="size-3 animate-spin" /> : <Download className="size-3" />}
          {updates.length}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={6}
        collisionPadding={8}
        tone="panel"
        aria-label="CLI 更新"
        className="bg-popover w-[360px] max-w-[calc(100vw-1rem)] space-y-3 p-3.5 text-[13px]"
      >
        <div className="flex items-center gap-1.5">
          <strong className="font-semibold">CLI 更新</strong>
          <span className="text-muted-foreground min-w-0 truncate text-[11px]">{isRemote ? hostName : '此电脑'}</span>
          <PopoverClose asChild>
            <Button type="button" variant="ghost-muted" size="icon-xs" className="-mr-0.5 ml-auto" aria-label="关闭 CLI 更新">
              <X className="size-3.5" />
            </Button>
          </PopoverClose>
        </div>
        {updates.map(({ id, row }) => (
          <div key={id}>
            <div className="flex items-center gap-2">
              <AgentIcon agent={id} size={15} />
              <span className="min-w-0 flex-1 truncate">{id === 'claude' ? 'Claude Code' : AGENT_NAMES[id]}</span>
              <span className="text-muted-foreground text-[11px] tabular-nums" title={row.version + ' → ' + row.latest}>
                → {row.latest}
              </span>
              <CLIUpdateButton id={id} row={row} />
            </div>
            {row.problem && (
              <p role="alert" className="text-destructive mt-1 text-xs wrap-anywhere">
                {row.problem}
              </p>
            )}
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}
