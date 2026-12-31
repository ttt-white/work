import { Input } from '@/chat/ui/input';
import { useState, type ReactNode } from 'react';
import { ListFilter, X } from 'lucide-react';
import { AGENT_NAMES, AGENT_ORDER } from '@/chat/data';
import { allTasks, runStates, type TaskFilter } from '@/chat/features/automations/lib/automations';
import { Button } from '@/chat/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/chat/ui/dropdown-menu';
import { AgentIcon } from '../../agents/components/agent-icon';
import { field, gutter, automationHost } from './shared';

const statuses = { all: '全部', enabled: '已启用', paused: '已暂停' };
const results = { all: '全部', failed: '失败', success: '成功', never: '从未运行' };
type Props = { value: TaskFilter; change: (next: TaskFilter) => void };
function filterPills(filter: TaskFilter) {
  const pills: { label: string; value: string; clear: Partial<TaskFilter> }[] = [];
  if (filter.hosts.length) pills.push({ label: '主机', value: automationHost.name, clear: { hosts: [] } });
  if (filter.enabled !== 'all') pills.push({ label: '状态', value: statuses[filter.enabled], clear: { enabled: 'all' } });
  if (filter.lastRun !== 'all') pills.push({ label: '上次运行', value: results[filter.lastRun], clear: { lastRun: 'all' } });
  if (filter.agents.length)
    pills.push({
      label: '智能体',
      value: AGENT_ORDER.filter((id) => filter.agents.includes(id))
        .map((id) => AGENT_NAMES[id])
        .join(', '),
      clear: { agents: [] },
    });
  return pills;
}
export function FilterPills({ value, change }: Props) {
  const pills = filterPills(value);
  if (!pills.length) return null;
  return (
    <div className={gutter + ' flex shrink-0 flex-wrap items-center gap-1.5 py-2'}>
      {pills.map((p) => (
        <span
          key={p.label}
          className="bg-(--work-field) text-foreground inline-flex h-6 items-center gap-1 rounded-md pr-1 pl-2 text-[11px]"
        >
          <span className="text-muted-foreground">{p.label}:</span>
          <span className="max-w-[140px] truncate font-medium">{p.value}</span>
          <Button
            variant="plain"
            type="button"
            tooltip
            aria-label={'移除 ' + p.label + ' 筛选器'}
            onClick={() => change({ ...value, ...p.clear })}
            className="text-muted-foreground hover:bg-muted hover:text-foreground rounded-full p-0.5 transition"
          >
            <X className="size-3" />
          </Button>
        </span>
      ))}
    </div>
  );
}
function Submenu({ label, children }: { label: string; children: ReactNode }) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>{label}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="scrollbar-sleek max-h-80 overflow-y-auto">{children}</DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
export function TaskFilters({ value, change }: Props) {
  const [search, query] = useState('');
  const count = filterPills(value).length;
  const agents = AGENT_ORDER.filter((id) => (id + ' ' + AGENT_NAMES[id]).toLowerCase().includes(search.trim().toLowerCase()));
  const toggle = (id: string) =>
    change({ ...value, agents: value.agents.includes(id) ? value.agents.filter((item) => item !== id) : [...value.agents, id] });
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (!open) query('');
      }}
    >
      <FilterTrigger count={count} />
      <DropdownMenuContent align="start" className="w-48">
        <Submenu label="主机">
          <DropdownMenuCheckboxItem
            checked={!value.hosts.length}
            onCheckedChange={() => change({ ...value, hosts: [] })}
            onSelect={(event) => event.preventDefault()}
          >
            所有主机
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem
            checked={value.hosts.includes(automationHost.id)}
            onCheckedChange={(yes) => change({ ...value, hosts: yes ? [automationHost.id] : [] })}
            onSelect={(event) => event.preventDefault()}
          >
            {automationHost.name}
          </DropdownMenuCheckboxItem>
        </Submenu>
        <DropdownMenuSeparator />
        <Submenu label="状态">
          <DropdownMenuRadioGroup
            value={value.enabled}
            onValueChange={(enabled) => change({ ...value, enabled: enabled as TaskFilter['enabled'] })}
          >
            {Object.entries(statuses).map(([k, label]) => (
              <DropdownMenuRadioItem key={k} value={k}>
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </Submenu>
        <DropdownMenuSeparator />
        <Submenu label="上次运行">
          <DropdownMenuRadioGroup
            value={value.lastRun}
            onValueChange={(lastRun) => change({ ...value, lastRun: lastRun as TaskFilter['lastRun'] })}
          >
            {Object.entries(results).map(([k, label]) => (
              <DropdownMenuRadioItem key={k} value={k}>
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </Submenu>
        <DropdownMenuSeparator />
        <Submenu label="智能体">
          <div className="p-1">
            <Input
              density="compact"
              className={field + ' h-7'}
              value={search}
              onChange={(e) => query(e.target.value)}
              onKeyDown={(e) => {
                if (!['Escape', 'Tab', 'ArrowDown', 'ArrowUp'].includes(e.key)) e.stopPropagation();
              }}
              onPointerDown={(e) => e.stopPropagation()}
              placeholder="搜索智能体..."
              aria-label="搜索智能体..."
            />
          </div>
          <DropdownMenuCheckboxItem
            checked={!value.agents.length}
            onCheckedChange={() => change({ ...value, agents: [] })}
            onSelect={(e) => e.preventDefault()}
          >
            全部
          </DropdownMenuCheckboxItem>
          {agents.map((id) => (
            <DropdownMenuCheckboxItem
              key={id}
              checked={value.agents.includes(id)}
              onCheckedChange={() => toggle(id)}
              onSelect={(e) => e.preventDefault()}
            >
              <AgentIcon agent={id} size={14} className="size-3.5" />
              {AGENT_NAMES[id]}
            </DropdownMenuCheckboxItem>
          ))}
          {!agents.length && <div className="text-muted-foreground px-2 py-1.5 text-xs">没有智能体符合你的搜索</div>}
        </Submenu>
        {!!count && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => change(allTasks)}>清除筛选器</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function FilterTrigger({ count }: { count: number }) {
  return (
    <DropdownMenuTrigger asChild>
      <Button
        size="xs"
        variant="outline"
        className="data-[state=open]:border-muted-foreground/35 data-[state=open]:bg-accent h-7 gap-1.5 px-2 has-[>svg]:px-2"
        aria-label={count ? '筛选条件 (' + count + ')' : '筛选条件'}
      >
        <ListFilter className="size-3.5" />
        <span className="@max-[40rem]:hidden">筛选条件</span>
        {count > 0 && (
          <span className="bg-muted text-foreground inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold tabular-nums">
            {count}
          </span>
        )}
      </Button>
    </DropdownMenuTrigger>
  );
}
export function RunFilters({ value, change }: { value: string; change: (v: string) => void }) {
  return (
    <DropdownMenu>
      <FilterTrigger count={value === 'all' ? 0 : 1} />
      <DropdownMenuContent align="start" className="w-48">
        <Submenu label="状态">
          <DropdownMenuRadioGroup value={value} onValueChange={change}>
            {Object.entries(runStates).map(([k, label]) => (
              <DropdownMenuRadioItem key={k} value={k}>
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </Submenu>
        {value !== 'all' && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => change('all')}>清除筛选器</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
