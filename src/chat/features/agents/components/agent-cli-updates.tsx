import { Copy, LoaderCircle, X } from 'lucide-react';
import { Close as PopoverClose } from 'radix-ui/popover';
import { AGENT_NAMES } from '@/chat/data';
import { hostName, isRemote } from '@/chat/shared/lib/remote-window';
import { installationBusy, useCLIInstallation } from '@/chat/features/agents/lib/agent-install-run';
import { useShell } from '@/chat/store';
import type { AgentId } from '@/chat/types';
import { Button } from '@/chat/ui/button';
import type { AgentCLI } from '@/mygo';
import { AgentIcon } from './agent-icon';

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

export default function UpdateDetails({ updates }: { updates: { id: AgentId; row: AgentCLI }[] }) {
  return (
    <>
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
    </>
  );
}
