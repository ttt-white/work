import { Button } from '@/chat/ui/button';
import { ArchiveRestore, FolderOpen, ListFilter, PanelsTopLeft } from 'lucide-react';
import { AgentIcon } from '@/chat/features/agents/components/agent-icon';
import { AGENT_NAMES } from '@/chat/data';
import {
  VAULT_AGENTS,
  VAULT_DEPTHS,
  VAULT_SCOPES,
  type VaultAgent,
  type VaultDepth,
  type VaultGroup,
  type VaultScope,
  type VaultView,
} from '@/chat/features/sidebar/lib/vault-view';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/chat/ui/dropdown-menu';

export function VaultViewMenu({
  view,
  sourceCounts,
  scope,
  onScopeChange,
  searching,
  adjustmentCount,
  onAgentChange,
  onAllAgentsChange,
  onGroupChange,
  onHideEmptyChange,
  onDepthChange,
  onReset,
}: {
  view: VaultView;
  sourceCounts: Record<VaultAgent, number>;
  scope: VaultScope | undefined;
  onScopeChange: (scope: VaultScope) => void;
  searching: boolean;
  adjustmentCount: number;
  onAgentChange: (agent: VaultAgent, enabled: boolean) => void;
  onAllAgentsChange: (enabled: boolean) => void;
  onGroupChange: (group: VaultGroup) => void;
  onHideEmptyChange: (hidden: boolean) => void;
  onDepthChange: (depth: VaultDepth) => void;
  onReset: () => void;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="plain" type="button" className="app-right-toolbar-btn relative" tooltip aria-label="筛选会话">
          <ListFilter />
          {adjustmentCount > 0 ? (
            <span
              data-vault-adjustment-count=""
              className="bg-primary text-primary-foreground pointer-events-none absolute -top-1 -right-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 text-[0.625rem] font-medium"
              aria-label={`${adjustmentCount} 项视图调整`}
            >
              {adjustmentCount}
            </span>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="z-[90] w-56" aria-label="会话视图选项">
        {scope && (
          <>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>范围 · {VAULT_SCOPES[scope]}</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="z-[91]" aria-label="工作区范围">
                <DropdownMenuRadioGroup
                  value={scope}
                  onValueChange={(value) => {
                    if (Object.hasOwn(VAULT_SCOPES, value)) onScopeChange(value as VaultScope);
                  }}
                >
                  {Object.entries(VAULT_SCOPES).map(([value, label]) => (
                    <DropdownMenuRadioItem key={value} value={value}>
                      {label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
          </>
        )}
        <div className="flex items-center justify-between">
          <DropdownMenuLabel>智能体</DropdownMenuLabel>
          <div className="text-muted-foreground flex items-center gap-1">
            <DropdownMenuItem
              className="px-1.5 text-[11px]"
              disabled={view.agents.length === VAULT_AGENTS.length}
              onSelect={(event) => {
                event.preventDefault();
                onAllAgentsChange(true);
              }}
            >
              选择全部
            </DropdownMenuItem>
            <DropdownMenuItem
              className="px-1.5 text-[11px]"
              disabled={!view.agents.length}
              onSelect={(event) => {
                event.preventDefault();
                onAllAgentsChange(false);
              }}
            >
              清除
            </DropdownMenuItem>
          </div>
        </div>
        {VAULT_AGENTS.map((agent) => (
          <DropdownMenuCheckboxItem
            key={agent}
            aria-label={AGENT_NAMES[agent]}
            aria-description={sourceCounts[agent] + ' 个会话'}
            checked={view.agents.includes(agent)}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={(checked) => onAgentChange(agent, checked === true)}
          >
            <AgentIcon agent={agent} size={14} /> {AGENT_NAMES[agent]}
            <span className="text-muted-foreground ml-auto text-xs tabular-nums">{sourceCounts[agent]}</span>
          </DropdownMenuCheckboxItem>
        ))}
        {!searching ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>分组</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={view.group}
              onValueChange={(value) => {
                if (value === 'project' || value === 'folder' || value === 'agent') onGroupChange(value);
              }}
            >
              <DropdownMenuRadioItem value="project">
                <PanelsTopLeft className="size-3.5" /> 项目
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="folder">
                <FolderOpen className="size-3.5" /> 文件夹
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="agent">
                <ArchiveRestore className="size-3.5" /> 智能体
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={view.hideEmpty}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(checked) => onHideEmptyChange(checked === true)}
            >
              隐藏空会话
            </DropdownMenuCheckboxItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>历史记录数量：{view.depth}</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="z-[91]" aria-label="历史记录数量">
                <DropdownMenuRadioGroup
                  value={String(view.depth)}
                  onValueChange={(value) => {
                    const depth = VAULT_DEPTHS.find((candidate) => String(candidate) === value);
                    if (depth) onDepthChange(depth);
                  }}
                >
                  {VAULT_DEPTHS.map((depth) => (
                    <DropdownMenuRadioItem key={depth} value={String(depth)}>
                      {depth}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </>
        ) : null}
        {adjustmentCount > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onReset}>重置视图</DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
