import { AGENT_NAMES, AGENT_ORDER, AGENT_PERMISSION_MODES, PERMISSION_LABELS } from '@/chat/data';
import {
  agentCommandPreview,
  agentPermission,
  agentSurface,
  readAgentPreferences,
  type AgentOverride,
  type AgentSurface,
} from '@/chat/lib/agent-preferences';
import { windowsHost } from '@/chat/lib/remote-window';
import { useShell } from '@/chat/store';
import type { AgentId, PermissionMode } from '@/chat/types';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/chat/ui/tooltip';
import { Button } from '@/chat/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/chat/ui/dropdown-menu';
import { Input } from '@/chat/ui/input';
import { SelectField } from '@/chat/ui/select';
import { cn } from '@/lib/class-names';
import { ChevronRight, Ellipsis, RefreshCw, RotateCcw, ShieldAlert, Star } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { useRef, useState } from 'react';
import { AgentIcon } from './AgentIcon';
import { CLIUpdateButton, CopyCommand } from './agent-cli-updates';
import { AgentSurfaceSettings } from './agent-surface';
import { pageCard } from './page-layout';
import { SettingsToggle } from './settings-layout';

const installs: Partial<Record<AgentId, string>> = {
  pi: 'npm install -g @earendil-works/pi-coding-agent',
  claude: windowsHost ? 'irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash',
  codex: 'npm install -g @openai/codex',
  antigravity: windowsHost
    ? 'irm https://antigravity.google/cli/install.ps1 | iex'
    : 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
};
const detailRow = 'flex flex-wrap items-center justify-between gap-2 text-[13px]';
const help = 'text-muted-foreground text-xs leading-relaxed';
const permissionOption = (value: PermissionMode) => ({
  value,
  label: PERMISSION_LABELS[value],
  ...(value === 'full-access' ? { icon: <ShieldAlert className="text-status-warning-text size-3.5" /> } : {}),
});

export function DefaultAgentSelect({ compact = false }: { compact?: boolean }) {
  const { shell, actions } = useShell();
  return (
    <SelectField
      label="默认智能体"
      value={shell.defaultAgent}
      size="xs"
      className={compact ? 'w-auto' : 'h-7 w-52'}
      options={AGENT_ORDER.filter((id) => shell.agentPrefs.overrides[id].enabled).map((value) => ({
        value,
        label: AGENT_NAMES[value],
        icon: <AgentIcon agent={value} size={14} />,
      }))}
      change={(value) => actions.setDefaultAgent(value as AgentId)}
    />
  );
}

function AgentDefaults() {
  const {
    shell: { agentPrefs },
    actions,
  } = useShell();
  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-[15px] font-semibold">新智能体</h3>
        <p className={cn(help, 'mt-1')}>适用于新建的标签页和分栏</p>
      </div>
      <div className={cn(pageCard, 'divide-(--work-divider) divide-y px-3')}>
        <div className={cn(detailRow, 'py-2.5')}>
          <span className="font-medium">默认智能体</span>
          <DefaultAgentSelect />
        </div>
        <div className="py-2.5">
          <div className="flex flex-wrap items-center gap-3 text-[13px] font-medium">
            权限
            <SelectField
              label="新智能体权限"
              value={agentPrefs.permission}
              size="xs"
              className={cn('h-7 w-48', agentPrefs.permission === 'full-access' && 'text-status-warning-text')}
              options={(Object.keys(PERMISSION_LABELS) as PermissionMode[]).map(permissionOption)}
              change={(permission) => actions.setAgentPreferences({ ...agentPrefs, permission: permission as PermissionMode })}
            />
          </div>
          <p className={cn(help, 'mt-1')}>
            {agentPrefs.permission === 'full-access'
              ? '完全访问允许智能体直接编辑文件和运行命令。'
              : '设置智能体无需询问即可执行的操作。'}
            可在下方为单个智能体设置权限。
          </p>
        </div>
      </div>
    </section>
  );
}

function AgentRow({ id }: { id: AgentId }) {
  const { shell, actions } = useShell();
  const prefs = shell.agentPrefs;
  const choice = prefs.overrides[id];
  const row = shell.cliRows.find((entry) => entry.agent === id);
  const missing = row && !row.path;
  const label = AGENT_NAMES[id];
  const models = shell.catalog[id];
  const surface = agentSurface(prefs, id);
  const command = agentCommandPreview(prefs, id);
  const [expanded, expand] = useState(false);
  const patch = (change: Partial<AgentOverride>) =>
    actions.setAgentPreferences({ ...prefs, overrides: { ...prefs.overrides, [id]: { ...choice, ...change } } });
  const last = choice.enabled && AGENT_ORDER.filter((key) => prefs.overrides[key].enabled).length === 1;
  const toggle = (
    <SettingsToggle
      label={'启用 ' + label}
      checked={choice.enabled}
      disabled={last}
      onChange={(enabled) => patch({ enabled })}
    />
  );
  const defaultPermission = agentPermission(prefs, id);
  const version = row?.version && row.version + (row.updateAvailable ? ' → ' + row.latest : '');
  const install = installs[id];
  const details = 'agent-details-' + id;
  const description = missing ? '未安装' : row?.problem || (!row ? '' : row.latest && !row.updateAvailable ? '已是最新版本' : '');
  return (
    <div data-agent-settings={id} className="py-2">
      <div className="hover:bg-accent -mx-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md px-2 py-1">
        <Button
          type="button"
          variant="plain"
          aria-expanded={expanded}
          aria-controls={details}
          aria-label={label + ' 详情'}
          onClick={() => expand(!expanded)}
          className={cn('flex min-w-40 flex-1 items-center gap-3 rounded-md text-left', !choice.enabled && 'opacity-55')}
        >
          <span className="border-border/60 flex size-7 shrink-0 items-center justify-center rounded-lg border">
            <AgentIcon agent={id} size={16} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-baseline gap-x-2 text-[14px] font-medium">
              <span>{label}</span>
              {version && (
                <span title={description || undefined} className="text-muted-foreground text-[11px] font-normal tabular-nums">
                  {version}
                </span>
              )}
            </span>
            <span className="text-muted-foreground mt-0.5 block truncate font-mono text-[11px]" title={command}>
              {command}
            </span>
          </span>
        </Button>
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2.5">
          {missing ? (
            <Button size="xs" variant="outline" type="button" onClick={() => expand(!expanded)} aria-label={'安装 ' + label}>
              安装
            </Button>
          ) : (
            <div role="group" aria-label={label + ' 打开方式'} className="flex rounded-lg border p-0.5">
              {(['chat', 'terminal'] as const).map((value) => (
                <Button
                  type="button"
                  key={value}
                  variant="plain"
                  aria-pressed={surface === value}
                  disabled={!choice.enabled}
                  className="text-muted-foreground hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground rounded-md px-2.5 py-0.5 text-xs aria-pressed:font-medium"
                  onClick={() => patch({ surface: value })}
                >
                  {value === 'chat' ? '聊天' : 'CLI'}
                </Button>
              ))}
            </div>
          )}
          {row && <CLIUpdateButton row={row} id={id} />}
          {last ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex" tabIndex={0} aria-disabled="true" aria-label={'启用 ' + label}>
                  {toggle}
                </span>
              </TooltipTrigger>
              <TooltipContent sideOffset={6}>至少保留一个启用的智能体</TooltipContent>
            </Tooltip>
          ) : toggle}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="icon-xs" variant="ghost-muted" aria-label={label + ' 更多操作'}>
                <Ellipsis className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                disabled={!choice.enabled || shell.defaultAgent === id}
                onSelect={() => actions.setDefaultAgent(id)}
              >
                <Star />
                {shell.defaultAgent === id ? '当前默认智能体' : '设为默认智能体'}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => patch(readAgentPreferences(null).overrides[id])}>
                <RotateCcw />
                恢复默认设置
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            type="button"
            aria-label={(expanded ? '收起 ' : '展开 ') + label}
            aria-controls={details}
            aria-expanded={expanded}
            onClick={() => expand(!expanded)}
          >
            <ChevronRight className={cn('size-3.5 transition-transform', expanded && 'rotate-90')} />
          </Button>
        </div>
      </div>
      {row?.problem && <p className="text-status-warning-text pt-1 pl-10 text-xs wrap-anywhere">{row.problem}</p>}
      {expanded && (
        <div id={details} className="mt-3 space-y-3 pb-2 @sm:pl-10">
          {missing && install && (
            <div className="bg-muted/60 space-y-2 rounded-lg p-3">
              <div className={detailRow}>
                在终端安装后，点击刷新重新检测。
                <CopyCommand command={install} label="复制安装命令" />
              </div>
              <code className="block text-xs wrap-anywhere select-text">{install}</code>
            </div>
          )}
          {row?.path && (
            <div className="space-y-1">
              <p className={help}>
                {version || '版本未知'}
                {description && !row.problem ? ' · ' + description : ''} ·{' '}
                {models.length
                  ? models.length + ' 个聊天模型'
                  : shell.catalogBusy
                    ? '正在读取模型…'
                    : '未读取到聊天模型，请检查登录状态'}
              </p>
              <code className="block text-xs wrap-anywhere select-text">{row.path}</code>
              {row.updateAvailable && row.updateCommand && (
                <code className="block text-xs wrap-anywhere select-text">{row.updateCommand}</code>
              )}
            </div>
          )}
          <div className={detailRow}>
            打开方式
            <SelectField
              label={label + ' 默认打开方式'}
              size="xs"
              value={choice.surface}
              className="h-7 w-52"
              options={{ '': '跟随默认（' + (prefs.surface === 'chat' ? '聊天' : '终端') + '）', chat: '聊天', terminal: '终端' }}
              change={(v) => patch({ surface: v as AgentSurface | '' })}
            />
          </div>
          {AGENT_PERMISSION_MODES[id].length > 1 ? (
            <div className={detailRow}>
              权限
              <SelectField
                label={label + ' 权限'}
                size="xs"
                className={cn('h-7 w-52', defaultPermission === 'full-access' && 'text-status-warning-text')}
                value={choice.permission}
                options={[
                  {
                    value: '',
                    label:
                      '跟随默认（' +
                      PERMISSION_LABELS[AGENT_PERMISSION_MODES[id].includes(prefs.permission) ? prefs.permission : 'ask'] +
                      '）',
                  },
                  ...AGENT_PERMISSION_MODES[id].map(permissionOption),
                ]}
                change={(v) => patch({ permission: v as PermissionMode | '' })}
              />
            </div>
          ) : (
            <p className={help}>
              Pi 不支持逐项审批。
              {defaultPermission === 'full-access' ? '新聊天可直接编辑文件和运行命令。' : '新聊天仅可读取文件。'}
              终端使用 Pi 自身设置。
            </p>
          )}
          {id === 'antigravity' && (defaultPermission === 'accept-edits' || defaultPermission === 'ask') && (
            <p className={help}>该权限仅用于聊天，终端使用 Antigravity 自己的设置。</p>
          )}
          {models.length > 0 && (
            <div className={detailRow}>
              默认聊天模型
              <SelectField
                label={label + ' 默认聊天模型'}
                size="xs"
                className="h-7 w-52"
                value={choice.model}
                options={[
                  { value: '', label: '自动选择' },
                  ...models.map((m) => ({ value: m.value, label: m.label || m.value })),
                ]}
                change={(model) => patch({ model })}
              />
            </div>
          )}
          <label className="block space-y-1.5 text-[13px]">
            终端启动参数
            <Input
              variant="code"
              density="compact"
              aria-label={label + ' 终端启动参数'}
              placeholder="无额外参数"
              spellCheck={false}
              maxLength={2048}
              value={choice.args}
              onChange={(event) => patch({ args: event.target.value })}
            />
          </label>
          <p className={help}>参数仅用于新建 CLI 标签页和分栏。请避免重复指定权限，聊天模型设置不影响终端。</p>
        </div>
      )}
    </div>
  );
}

export function AgentSettings() {
  const { shell, actions } = useShell();
  const list = useRef<HTMLDivElement>(null);
  const installed = AGENT_ORDER.filter((id) => shell.cliRows.some((row) => row.agent === id && row.path));
  const missing = AGENT_ORDER.filter((id) => shell.cliRows.some((row) => row.agent === id && !row.path));
  const detected = installed.length + missing.length === AGENT_ORDER.length;
  const busy = shell.cliChecking || shell.catalogBusy;
  return (
    <>
      <AgentSurfaceSettings
        showAgents={() => {
          list.current?.scrollIntoView({ block: 'start' });
          list.current?.focus({ preventScroll: true });
        }}
      />
      <AgentDefaults />
      <div ref={list} tabIndex={-1} className="@container scroll-mt-5 space-y-3 outline-none">
        <div className="flex items-center gap-2">
          <h3 className="text-[15px] font-semibold">{detected ? '已安装' : '智能体列表'}</h3>
          {detected && (
            <span className="bg-muted text-foreground rounded-full border px-2 py-0.5 text-[10px] font-medium tabular-nums">
              {installed.length} 已检测
            </span>
          )}
          <Button
            type="button"
            variant="ghost-muted"
            size="xs"
            className="ml-auto"
            disabled={!isMyGo() || busy || !!shell.cliUpdating}
            onClick={actions.refreshAgents}
            tooltip
            aria-label="刷新安装状态、版本和模型"
          >
            <RefreshCw className={cn('size-3', busy && 'animate-spin')} />
            {busy ? '正在检查…' : '刷新'}
          </Button>
        </div>
        {!detected && (
          <p className={help}>
            {!isMyGo()
              ? '请在桌面应用中检查安装状态和 CLI 版本。'
              : shell.cliChecking
                ? '正在检查安装状态…'
                : shell.cliError || '暂时无法检查 CLI 安装状态。'}
          </p>
        )}
        {detected && shell.cliError && (
          <p className="text-status-warning-text text-xs">刷新失败，以下为上次检测结果。{shell.cliError}</p>
        )}
        <div className={cn(pageCard, 'divide-(--work-divider) divide-y px-3 py-1')}>
          {(detected ? installed : AGENT_ORDER).map((id) => (
            <AgentRow key={id} id={id} />
          ))}
          {detected && !installed.length && <p className={cn(help, 'py-3')}>未检测到已安装的智能体。</p>}
        </div>
      </div>
      {detected && missing.length > 0 && (
        <section className="@container space-y-3">
          <h3 className="text-[15px] font-semibold">未安装</h3>
          <div className={cn(pageCard, 'divide-(--work-divider) divide-y px-3 py-1')}>
            {missing.map((id) => (
              <AgentRow key={id} id={id} />
            ))}
          </div>
        </section>
      )}
    </>
  );
}
