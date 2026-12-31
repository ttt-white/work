import { lazy, Suspense, useEffect } from 'react';
import { Check, Download, LoaderCircle } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { AGENT_NAMES } from '@/chat/data';
import { defaultInstallMethod, installationFor, INSTALL_METHOD_LABELS } from '@/chat/features/agents/lib/agent-installations';
import {
  cancelCLIInstallation,
  installationBusy,
  restoreCLIInstallation,
  showCLIInstallation,
  startCLIInstallation,
  useCLIInstallation,
} from '@/chat/features/agents/lib/agent-install-run';
import { isRemote } from '@/chat/shared/lib/remote-window';
import { useShell } from '@/chat/store';
import type { AgentId } from '@/chat/types';
import { Button } from '@/chat/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/chat/ui/dialog';
import { AgentIcon } from './agent-icon';

const InstallationTerminal = lazy(() => import('./agent-install-terminal'));
const phases: Record<string, string> = {
  starting: '正在准备安装',
  installing: '正在执行安装命令',
  checking: '正在检测 CLI',
  cancelling: '正在停止安装',
  cancelled: '安装已停止',
  succeeded: '安装成功',
  failed: '安装未完成',
};

export function AgentInstallButton({
  id,
  method,
  details,
  disabled = false,
}: {
  id: AgentId;
  method?: string;
  details?: () => void;
  disabled?: boolean;
}) {
  const { shell, actions } = useShell();
  const { status } = useCLIInstallation();
  const busy = installationBusy(status);
  const current = busy && status?.agent === id;
  const selected = method || defaultInstallMethod(id)?.id;
  const executable = !!selected && !isRemote;
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      disabled={disabled || (busy && !current) || !!shell.cliUpdating || (executable && !isMyGo())}
      aria-label={(current ? '查看安装进度 ' : executable ? '安装 ' : '安装说明 ') + AGENT_NAMES[id]}
      title={busy && !current ? '请等待当前智能体安装完成' : undefined}
      onClick={() => {
        if (current) {
          showCLIInstallation();
          return;
        }
        details?.();
        const channel = method || defaultInstallMethod(id)?.id;
        if (executable && channel) void startCLIInstallation(id, channel, actions.refreshAgents);
      }}
    >
      {current ? <LoaderCircle className="animate-spin" /> : executable ? <Download /> : null}
      {current ? '安装中 · 查看进度' : executable ? '安装' : '安装说明'}
    </Button>
  );
}

export function AgentInstallProgress() {
  const { actions } = useShell();
  const { status, open, connectionError } = useCLIInstallation();
  useEffect(() => {
    void restoreCLIInstallation(actions.refreshAgents);
  }, [actions]);
  if (!status) return null;
  const id = status.agent as AgentId;
  const busy = installationBusy(status);
  const method = installationFor(id)?.methods.find((m) => m.id === status.method);
  const stage = phases[status.phase] || status.phase;
  return (
    <>
      <div className="bg-muted/40 flex flex-wrap items-center gap-2 rounded-lg border p-3 text-xs" role="status">
        {busy ? <LoaderCircle className="size-3.5 animate-spin" /> : <AgentIcon agent={id} size={14} />}
        <span>
          {AGENT_NAMES[id]} · {stage}
        </span>
        <Button type="button" variant="outline" size="xs" className="ml-auto" onClick={() => showCLIInstallation()}>
          {busy ? '查看安装进度' : '查看安装日志'}
        </Button>
      </div>
      <Dialog open={open} onOpenChange={showCLIInstallation}>
        <DialogContent className="max-w-3xl">
          <DialogTitle className="flex items-center gap-2 pr-6 text-sm font-semibold">
            <AgentIcon agent={id} size={18} />
            {AGENT_NAMES[id]} 安装
          </DialogTitle>
          <DialogDescription className="text-muted-foreground text-xs">
            {method?.label || INSTALL_METHOD_LABELS[status.method] || status.method} · 此电脑
          </DialogDescription>
          <div
            role={busy ? 'progressbar' : 'status'}
            aria-label={AGENT_NAMES[id] + ' 安装进度'}
            aria-valuetext={stage}
            aria-live="polite"
            className="flex items-center gap-2 text-sm"
          >
            {busy ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : status.phase === 'succeeded' ? (
              <Check className="size-4" />
            ) : null}
            <span>{stage}</span>
            {status.cli?.version && <span className="text-muted-foreground text-xs">{status.cli.version}</span>}
          </div>
          {busy && (
            <p className="text-muted-foreground text-xs">
              准备安装 → 执行安装 → 检测 CLI。下载和安装进度见下方日志；需要确认或密码时可直接输入。
            </p>
          )}
          {(status.command || method?.command) && (
            <code className="text-muted-foreground text-xs wrap-anywhere select-text">{status.command || method?.command}</code>
          )}
          {status.id && (
            <Suspense fallback={<p className="text-muted-foreground text-xs">正在连接安装日志…</p>}>
              <InstallationTerminal key={status.id} id={status.id} />
            </Suspense>
          )}
          {status.problem && (
            <p role="alert" className="text-destructive text-xs wrap-anywhere">
              {status.problem}
            </p>
          )}
          {connectionError && (
            <p role="alert" className="text-destructive text-xs wrap-anywhere">
              {connectionError}
            </p>
          )}
          <DialogFooter>
            {status.phase === 'installing' && (
              <Button type="button" size="sm" variant="outline" onClick={() => void cancelCLIInstallation()}>
                停止安装
              </Button>
            )}
            {!busy && status.phase !== 'succeeded' && method && (
              <Button type="button" size="sm" onClick={() => void startCLIInstallation(id, method.id, actions.refreshAgents)}>
                重试安装
              </Button>
            )}
            <Button type="button" size="sm" variant="outline" onClick={() => showCLIInstallation(false)}>
              {busy ? '收起进度' : '完成'}
            </Button>
          </DialogFooter>
          {busy && <p className="text-muted-foreground text-xs">收起后继续安装；其他智能体需等待本次安装完成。</p>}
        </DialogContent>
      </Dialog>
    </>
  );
}
