import { useState } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { AGENT_NAMES } from '@/chat/data';
import {
  installationFor,
  preferredInstallMethod,
  installMethods,
  INSTALL_METHOD_LABELS,
  savedInstallMethods,
  saveInstallMethod,
  type InstallPlatform,
} from '@/chat/features/agents/lib/agent-installations';
import { hostOS, isRemote, platformLabel } from '@/chat/shared/lib/remote-window';
import { useShell } from '@/chat/store';
import type { AgentId } from '@/chat/types';
import { Button } from '@/chat/ui/button';
import { SelectField } from '@/chat/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/chat/ui/toggle-group';
import type { AgentCLI } from '@/mygo';
import { CopyCommand } from './agent-cli-updates';
import { AgentInstallButton } from './agent-install-progress';

export function AgentInstallation({ id, row }: { id: AgentId; row: AgentCLI | undefined }) {
  const { shell, actions } = useShell();
  const [platform, setPlatform] = useState<InstallPlatform>(hostOS);
  const [saved, setSaved] = useState(savedInstallMethods);
  const setup = installationFor(id);
  const methods = installMethods(id, platform);
  const selected = preferredInstallMethod(id, platform, saved[id + ':' + platform], row?.installMethod);
  const installed = !!row?.path;
  function select(value: string) {
    const method = value || selected?.id;
    if (!method) return;
    setSaved(saveInstallMethod(id, platform, method));
  }
  return (
    <section
      aria-label={AGENT_NAMES[id] + ' 安装与更新'}
      className="bg-muted/40 flex min-w-0 flex-col gap-3 rounded-lg border p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h4 className="text-[13px] font-medium">{installed ? '安装与更新' : '安装 CLI'}</h4>
          <p className="text-muted-foreground text-xs">
            {installed
              ? '已安装 · ' + (INSTALL_METHOD_LABELS[row?.installMethod || 'unknown'] || '自定义安装')
              : '任选一种方式安装即可，无需重复安装。'}
          </p>
        </div>
        <SelectField
          label={AGENT_NAMES[id] + ' 安装系统'}
          value={platform}
          size="xs"
          className="h-7 w-28"
          options={{ darwin: 'macOS', windows: 'Windows', linux: 'Linux' }}
          change={(v) => setPlatform(v as InstallPlatform)}
        />
      </div>
      {methods.length > 1 && (
        <ToggleGroup
          type="single"
          variant="chip"
          size="xs"
          spacing={1}
          value={selected?.id || ''}
          onValueChange={select}
          aria-label={AGENT_NAMES[id] + ' 安装方式'}
          className="max-w-full flex-wrap gap-y-1"
        >
          {methods.map((method, index) => (
            <ToggleGroupItem key={method.id} value={method.id}>
              {method.label}
              {platform === 'darwin' && index === 0 && method.id === 'brew' ? ' · 推荐' : ''}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      )}
      {selected ? (
        <>
          <div className="flex min-w-0 flex-col gap-2">
            <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-2 text-xs">
              <span>
                {platformLabel(platform)} · {selected.shell}
                {methods.length === 1 ? ' · ' + selected.label : ''}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {!installed && !isRemote && <AgentInstallButton id={id} method={selected.id} disabled={platform !== hostOS} />}
                <CopyCommand command={selected.command} label="复制安装命令" />
              </div>
            </div>
            <pre
              className="bg-background m-0 rounded-md border p-2.5 font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap select-text"
              data-install-command
            >
              {selected.command}
            </pre>
            <p className="text-muted-foreground text-xs leading-relaxed">{selected.note}</p>
          </div>
          {installed && (
            <p className="text-muted-foreground text-xs leading-relaxed">
              更新沿用检测到的 {INSTALL_METHOD_LABELS[row?.installMethod || 'unknown'] || '原'} 渠道；切换上方选项仅查看安装命令。
            </p>
          )}
        </>
      ) : (
        <p className="text-muted-foreground text-xs leading-relaxed">
          {setup?.note || '官方暂未提供此系统的独立 CLI 安装脚本，请查看安装文档。'}
        </p>
      )}
      {!!methods.length && setup?.note && <p className="text-muted-foreground text-xs leading-relaxed">{setup.note}</p>}
      {installed && row.updateCommand && (
        <div className="flex min-w-0 flex-col gap-2 border-t pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>当前安装的更新命令</span>
            <CopyCommand command={row.updateCommand} label="复制此渠道更新命令" />
          </div>
          <code className="font-mono text-xs wrap-anywhere select-text" data-update-command>
            {row.updateCommand}
          </code>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {setup?.docs && (
          <a
            className="text-action-text inline-flex items-center gap-1 text-xs underline underline-offset-2"
            href={setup.docs}
            target="_blank"
            rel="noreferrer"
          >
            官方安装文档
            <ExternalLink className="size-3" />
          </a>
        )}
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={!isMyGo() || shell.cliChecking || shell.catalogBusy || !!shell.cliUpdating}
          onClick={actions.refreshAgents}
          aria-label={'重新检测 ' + AGENT_NAMES[id]}
        >
          <RefreshCw data-icon="inline-start" />
          {shell.cliChecking ? '正在检测…' : '重新检测'}
        </Button>
      </div>
      {!installed && selected && (
        <p className="text-muted-foreground text-xs">
          {isRemote
            ? '请在目标电脑的本地窗口安装，或复制命令在远程终端执行。'
            : platform !== hostOS
              ? '当前展示其他系统的命令。切回本机系统后可直接安装。'
              : '点击安装可直接执行，安装结束后自动检测。若仍未找到，请重启 Work 以加载新的 PATH。'}
        </p>
      )}
    </section>
  );
}
