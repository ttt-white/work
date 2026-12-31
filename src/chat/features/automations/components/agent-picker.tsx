import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { AgentDefaultMenu } from '../../agents/components/agent-default-menu';
import { isMyGo } from 'mygo-runtime';
import { Textarea } from '@/chat/ui/textarea';
import { useCallback, useMemo, useRef, useState, type RefObject } from 'react';
import { Check, ChevronDown, MessageSquare, RefreshCw, SquareTerminal, Terminal, X, Zap } from 'lucide-react';
import { AGENT_NAMES, AGENT_ORDER, perAgent, selectModel } from '@/chat/data';
import { useShellFields } from '@/chat/store';
import type { AgentId } from '@/chat/types';
import { Button } from '@/chat/ui/button';
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '@/chat/ui/command';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '@/chat/ui/dropdown-menu';
import { Popover, PopoverTrigger, PopoverContent, PopoverAnchor } from '@/chat/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/chat/ui/tooltip';
import { ToggleGroup, ToggleGroupItem } from '@/chat/ui/toggle-group';
import { Switch } from '@/chat/ui/switch';
import { cn } from '@/lib/class-names';
import type { AutomationConfig, Model } from '@/mygo';
import { AgentIcon } from '../../agents/components/agent-icon';
import { AgentPickerModelRow, AgentPickerRail } from '../../agents/components/model-picker';
import { choiceLabel } from '../../agents/lib/option-copy';

export type LaunchOptions = Pick<
  AutomationConfig,
  'agent' | 'model' | 'effort' | 'fast' | 'surface' | 'allowEdits' | 'extraAgentArgs'
>;
type Props = {
  c: LaunchOptions;
  update: (patch: Partial<LaunchOptions>) => void;
  chatOnly?: boolean;
  inlineSurface?: boolean;
  hidePermissions?: boolean;
  hideFastMode?: boolean;
  allowedAgents?: readonly AgentId[];
  lockedAgent?: boolean;
  handoff?: boolean;
  disabled?: boolean;
  /** Host-owned picker opened from an iframe. Uses the same menu and keyboard handling. */
  external?: {
    anchor: RefObject<{ getBoundingClientRect(): DOMRect }>;
    close: () => void;
  };
  allowedModels?: readonly { agent: string; model: string }[];
};
const effortLabel = (value: string) => choiceLabel({ value, label: value }, 'effort');
function labelOf(m: Model) {
  const prefix = m.value.indexOf('/');
  if (m.agent !== 'pi' || prefix <= 0 || m.label?.includes(' · ')) return m.label || m.value;
  return (m.label || m.value.slice(prefix + 1)) + ' · ' + m.value.slice(0, prefix);
}
function defaults(models: Model[]) {
  return models.find((m) => m.default) ?? models[0];
}
function modelKey(agent: AgentId, m: Model) {
  return agent + '::' + m.value;
}

// Browsing a rail tab is reversible. A model or effort click commits without
// closing, whereas Enter and the two surface buttons also close the picker.
export function AgentLaunchPicker({
  c,
  update,
  chatOnly = false,
  inlineSurface = false,
  hidePermissions = false,
  hideFastMode = false,
  allowedAgents,
  lockedAgent = false,
  handoff = false,
  disabled = false,
  external,
  allowedModels,
}: Props) {
  const { shell, actions } = useShellFields('catalog', 'available', 'defaultAgent', 'workspace', 'catalogBusy');
  const catalog = useMemo(
    () =>
      allowedModels
        ? perAgent((id) =>
            shell.catalog[id].filter((m) => allowedModels.some((item) => item.agent === id && item.model === m.value)),
          )
        : shell.catalog,
    [allowedModels, shell.catalog],
  );
  const terminalUnavailable = handoff && (!isMyGo() || !shell.workspace.path);
  const agent = AGENT_ORDER.find((a) => a === c.agent) ?? shell.defaultAgent;
  const agents = useMemo(() => {
    const candidates = handoff
      ? shell.available.filter((a) => catalog[a].length > 0)
      : lockedAgent
        ? [agent]
        : shell.available.includes(agent)
          ? shell.available
          : [agent, ...shell.available];
    return (allowedAgents ? candidates.filter((id) => allowedAgents.includes(id)) : candidates).filter(
      (id) => !allowedModels || catalog[id].length > 0,
    );
  }, [handoff, lockedAgent, agent, shell.available, catalog, allowedAgents, allowedModels]);
  const [localOpen, setOpen] = useState(false),
    [pane, browse] = useState(agent),
    [query, search] = useState(''),
    [highlight, point] = useState('');
  const open = !!external || localOpen;
  const input = useRef<HTMLInputElement>(null),
    keyboard = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [placement, place] = useState<{ side: 'top' | 'bottom'; height: number }>();
  const [drafts, setDrafts] = useState<Partial<Record<AgentId, LaunchOptions>>>({});
  const models = catalog[pane],
    current = catalog[agent].find((m) => m.value === c.model);
  const paneDraft = pane === agent ? c : drafts[pane];
  const model = paneDraft?.model ? models.find((m) => m.value === paneDraft.model) : defaults(models);
  const explicit = !!paneDraft?.model;
  const effort = explicit ? paneDraft.effort || 'default' : model?.defaultEffort || 'default';
  const fast = explicit ? paneDraft.fast : !!model?.defaultFastMode;
  const detail =
    handoff && current ? [labelOf(current), c.effort && effortLabel(c.effort), c.fast && '快速'].filter(Boolean).join(' · ') : '';
  const surfaceLabel = c.surface === 'terminal' ? '终端' : '聊天';
  const showAgent = !handoff || !!c.agent;
  const preferences = handoff && !disabled ? { current: shell.defaultAgent, set: actions.setDefaultAgent } : undefined;
  const canEdit = (agent === 'pi' || agent === 'claude') && c.surface === 'chat';
  const permission =
    c.surface === 'terminal' || (!canEdit && agent !== 'codex')
      ? '使用 ' + AGENT_NAMES[agent] + ' 自己的设置'
      : c.allowEdits
        ? '允许编辑文件'
        : '只读';
  const show = useCallback(
    (next: boolean, seed = '') => {
      if (!next && external) {
        external.close();
        return;
      }
      const anchor = external?.anchor.current ?? trigger.current;
      if (next && anchor) {
        const r = anchor.getBoundingClientRect(),
          above = Math.floor(r.top - 12),
          below = Math.floor(window.innerHeight - r.bottom - 12);
        place(
          below >= 240 || below >= above
            ? { side: 'bottom', height: Math.max(0, below) }
            : { side: 'top', height: Math.max(0, above) },
        );
      }
      setOpen(next);
      browse(agent);
      search(seed);
      point('');
      keyboard.current = false;
    },
    [agent, external],
  );
  const switchPane = useCallback((id: AgentId) => {
    browse(id);
    search('');
    point('');
    input.current?.focus({ preventScroll: true });
  }, []);
  const choose = useCallback(
    (id: AgentId, picked: Model | undefined, patch: Partial<LaunchOptions> = {}, close = false) => {
      const same = id === agent;
      if (disabled || !agents.includes(id)) return;
      const saved = same ? c : drafts[id];
      if (!same) setDrafts((previous) => ({ ...previous, [agent]: c }));
      const selection = selectModel(catalog[id], {
        model: picked?.value ?? '',
        ...(saved?.model
          ? { effort: saved.effort || 'default', ...(saved.model === picked?.value ? { fastMode: saved.fast } : {}) }
          : {}),
      });
      update({
        agent: id,
        model: picked?.value ?? '',
        effort: picked && selection.effort !== 'default' ? (selection.effort ?? '') : '',
        fast: !!picked && !!selection.fastMode,
        allowEdits: same && c.allowEdits && (patch.surface ?? c.surface) === 'chat',
        extraAgentArgs: same ? c.extraAgentArgs : '',
        ...patch,
      });
      if (close) show(false);
      else switchPane(id);
    },
    [agent, agents, c, disabled, drafts, catalog, show, switchPane, update],
  );
  // Keep rows and resize observers intact while the pointer highlight moves.
  const modelRows = useMemo(
    () =>
      models.map((m) => (
        <AgentPickerModelRow
          key={m.value}
          value={modelKey(pane, m)}
          label={labelOf(m)}
          current={model === m}
          onSelect={() => choose(pane, m, {}, keyboard.current)}
        />
      )),
    [models, pane, model, choose],
  );
  const searching = !!query.trim();
  const { searchAgents, results } = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/);
    const match = (text: string) => words.every((word) => text.toLowerCase().includes(word));
    return {
      searchAgents: searching ? agents.filter((a) => match(AGENT_NAMES[a])) : [],
      results: searching
        ? agents.flatMap((a) =>
            catalog[a].filter((m) => match([AGENT_NAMES[a], labelOf(m), m.value].join(' '))).map((m) => ({ a, m })),
          )
        : [],
    };
  }, [query, searching, agents, catalog]);
  const focused =
    highlight ||
    (searching
      ? searchAgents[0]
        ? 'agent-' + searchAgents[0]
        : results[0]
          ? modelKey(results[0].a, results[0].m)
          : ''
      : model
        ? modelKey(pane, model)
        : '');
  const levels = model?.efforts.filter((level) => level !== 'default') ?? [];
  const argChips = [
    ...(c.model
      ? [
          {
            label: (agent === 'codex' ? '-m ' : '--model ') + c.model,
            remove: () => update({ model: '', effort: '', fast: false }),
          },
        ]
      : []),
    ...(c.effort && c.effort !== 'default'
      ? [{ label: (agent === 'pi' ? '--thinking ' : '') + c.effort, remove: () => update({ effort: '' }) }]
      : []),
    ...(c.fast ? [{ label: '快速模式', remove: () => update({ fast: false }) }] : []),
  ];
  return (
    <div className="min-w-0 space-y-2">
      <Popover open={open} onOpenChange={show} modal={!!external}>
        {external ? (
          <PopoverAnchor virtualRef={external.anchor} />
        ) : (
          <AgentDefaultMenu agent={agent} defaults={preferences}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                ref={trigger}
                disabled={disabled}
                variant="outline"
                data-agent-launch-picker-trigger="true"
                data-handoff-model-trigger={handoff ? '' : undefined}
                aria-label={showAgent ? '选择智能体，' + AGENT_NAMES[agent] + (handoff ? '，' + surfaceLabel : '') : '选择智能体'}
                className="w-full min-w-0 justify-start"
                onKeyDown={(e) => {
                  if (open || e.nativeEvent.isComposing || e.keyCode === 229 || e.metaKey || e.altKey || e.ctrlKey) return;
                  if (e.key === 'ArrowDown' || (e.key.length === 1 && e.key !== ' ')) {
                    e.preventDefault();
                    show(true, e.key === 'ArrowDown' ? '' : e.key);
                  }
                }}
              >
                {showAgent && <AgentIcon agent={agent} size={14} />}
                <span className="min-w-0 flex-1 truncate text-left">
                  {
                    <>
                      {showAgent ? AGENT_NAMES[agent] : '选择智能体'}
                      {detail && <span className="text-muted-foreground"> · {detail}</span>}
                    </>
                  }
                </span>
                {handoff && showAgent && (
                  <span className="text-muted-foreground flex shrink-0 items-center" aria-hidden="true">
                    {c.surface === 'terminal' ? <SquareTerminal className="size-3.5" /> : <MessageSquare className="size-3.5" />}
                  </span>
                )}
                <ChevronDown className="text-muted-foreground size-3.5" />
              </Button>
            </PopoverTrigger>
          </AgentDefaultMenu>
        )}
        <PopoverContent
          tone="menu"
          align="start"
          side={placement?.side ?? 'bottom'}
          style={
            placement
              ? { maxHeight: 'min(' + placement.height + 'px, var(--radix-popover-content-available-height))' }
              : undefined
          }
          collisionPadding={8}
          data-agent-launch-picker="true"
          aria-label="智能体和模型"
          className="scrollbar-sleek flex h-[411px] max-h-(--radix-popover-content-available-height) w-(--radix-popover-trigger-width) max-w-(--radix-popover-content-available-width) min-w-[min(34rem,var(--radix-popover-content-available-width))] flex-col overflow-y-auto p-0"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            input.current?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(event) => {
            if (external) event.preventDefault();
          }}
          onEscapeKeyDown={(e) => {
            if (e.isComposing || e.keyCode === 229) e.preventDefault();
          }}
        >
          <Command
            label="搜索所有智能体和模型"
            data-agent-launch-setup=""
            surface="inline"
            density="model"
            shouldFilter={false}
            className="min-h-32 flex-1"
            value={focused}
            onValueChange={point}
            onKeyDown={(e) => {
              // cmdk calls this handler and dispatches its selection in the same bubble
              // phase. WebKit can flush microtasks between capture and bubble.
              if (e.target !== input.current) return;
              if (e.nativeEvent.isComposing || e.keyCode === 229) {
                e.stopPropagation();
                return;
              }
              if (e.key === 'Enter') {
                keyboard.current = true;
                queueMicrotask(() => {
                  keyboard.current = false;
                });
              }
              if (e.key === 'ArrowLeft' && !query) {
                e.preventDefault();
                e.currentTarget.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
              }
            }}
          >
            <CommandInput
              ref={input}
              variant="pill"
              wrapperClassName="mx-2 mt-2 mb-1.5 shrink-0"
              aria-label="搜索所有智能体和模型"
              placeholder="搜索所有智能体和模型…"
              value={query}
              onValueChange={(q) => {
                search(q);
                point('');
              }}
            />
            <div className={cn('flex min-h-0 flex-1 pr-2 pb-1.5', searching && 'pl-2')}>
              {!searching && (
                <div className="relative w-[46px] shrink-0">
                  <AgentPickerRail available={agents} defaults={preferences} selected={pane} onSelect={switchPane} />
                </div>
              )}
              <CommandList className={cn('min-h-0 min-w-0 flex-1 scroll-py-0 rounded-lg', !searching && 'bg-muted/55')}>
                {searching ? (
                  <CommandGroup>
                    {searchAgents.map((id) => (
                      <CommandItem
                        selection="palette"
                        key={id}
                        value={'agent-' + id}
                        onMouseDown={(e) => e.preventDefault()}
                        onSelect={() => choose(id, id === agent ? current : undefined, {}, keyboard.current)}
                      >
                        <AgentIcon agent={id} size={14} />
                        {AGENT_NAMES[id]}
                        {id === agent && <Check className="text-muted-foreground ml-auto size-3.5" />}
                      </CommandItem>
                    ))}
                    {results.map(({ a, m }) => (
                      <CommandItem
                        selection="palette"
                        key={modelKey(a, m)}
                        value={modelKey(a, m)}
                        onMouseDown={(e) => e.preventDefault()}
                        onSelect={() => choose(a, m, {}, keyboard.current)}
                      >
                        <AgentIcon agent={a} size={14} />
                        <span className="min-w-0 truncate">{labelOf(m)}</span>
                        <span className="text-muted-foreground ml-auto text-xs">{AGENT_NAMES[a]}</span>
                        {a === agent && c.model === m.value && <Check className="text-muted-foreground size-3.5" />}
                      </CommandItem>
                    ))}
                    {!results.length && !searchAgents.length && (
                      <div role="status" className="text-muted-foreground px-3 py-6 text-center text-xs">
                        没有匹配的智能体或模型
                      </div>
                    )}
                  </CommandGroup>
                ) : (
                  <CommandGroup key={pane}>
                    {modelRows}
                    {!models.length && (
                      <div className="text-muted-foreground p-3 text-xs">
                        {shell.catalogBusy ? '正在加载模型…' : '模型不可用，请检查 CLI 和登录状态。'}
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={shell.catalogBusy}
                          onClick={() => void actions.refreshModels()}
                        >
                          <RefreshCw />
                          刷新
                        </Button>
                      </div>
                    )}
                  </CommandGroup>
                )}
              </CommandList>
              {!searching && model && (levels.length > 0 || (!hideFastMode && model.fast)) && (
                <div
                  className="bg-muted/55 scrollbar-sleek ml-1.5 flex w-[min(11rem,32vw)] shrink-0 flex-col gap-px overflow-y-auto rounded-lg p-1"
                  role="group"
                  aria-label="模型选项"
                  onKeyDown={(e) => {
                    if (e.key !== 'Escape') e.stopPropagation();
                  }}
                >
                  {levels.length > 0 && (
                    <>
                      <div className="text-muted-foreground px-2 py-1 text-xs font-medium">推理强度</div>
                      {['default', ...levels].map((value) => (
                        <Button
                          variant="plain"
                          type="button"
                          key={value}
                          aria-pressed={effort === value}
                          className="hover:bg-foreground/5 focus-visible:ring-ring/50 aria-pressed:bg-foreground/8 flex h-7 shrink-0 cursor-pointer items-center justify-between gap-1 rounded-md px-2 text-[13px] outline-none focus-visible:ring-2"
                          onClick={() => choose(pane, model, { effort: value === 'default' ? '' : value })}
                        >
                          <span className="truncate">{effortLabel(value)}</span>
                          {effort === value && <Check className="size-3.5 shrink-0" />}
                        </Button>
                      ))}
                    </>
                  )}
                  {!hideFastMode && model.fast && (
                    <label className="mt-1 flex h-7 items-center gap-1.5 px-2 text-xs">
                      <Zap className="size-3.5" />
                      <span className="min-w-0 flex-1 truncate">快速模式</span>
                      <Switch
                        checked={fast}
                        aria-label="快速模式"
                        onCheckedChange={(value) => choose(pane, model, { fast: value })}
                      />
                    </label>
                  )}
                </div>
              )}
            </div>
          </Command>
          {!chatOnly && !inlineSurface && (
            <div className="border-border flex shrink-0 items-center gap-2.5 border-t py-2 pr-2 pl-3">
              <span className="text-muted-foreground shrink-0 text-xs">打开方式</span>
              <ToggleGroup
                type="single"
                size="xs"
                variant="segmented-card"
                className="w-52 min-w-0"
                aria-label="打开方式"
                value={c.surface}
                disabled={!model}
                onValueChange={(surface) => choose(pane, explicit ? model : undefined, { surface: surface || c.surface }, true)}
              >
                <ToggleGroupItem value="chat">
                  <MessageSquare className="size-3.5" />
                  聊天
                </ToggleGroupItem>
                <Tooltip>
                  <ToggleGroupItem
                    value="terminal"
                    asChild
                    disabled={terminalUnavailable}
                    className="disabled:pointer-events-auto disabled:cursor-not-allowed"
                  >
                    <TooltipTrigger type="button" aria-description={terminalUnavailable ? '需要本地工作区和桌面终端' : undefined}>
                      <SquareTerminal className="size-3.5" />
                      终端
                    </TooltipTrigger>
                  </ToggleGroupItem>
                  {terminalUnavailable && <TooltipContent sideOffset={6}>需要本地工作区和桌面终端</TooltipContent>}
                </Tooltip>
              </ToggleGroup>
            </div>
          )}
        </PopoverContent>
      </Popover>
      {inlineSurface && !chatOnly && (
        <div className="h-14 space-y-1.5">
          <div className="text-muted-foreground text-[11px] font-semibold tracking-[0.05em]">打开方式</div>
          <ToggleGroup
            type="single"
            role="radiogroup"
            aria-label="打开方式"
            size="sm"
            spacing={1}
            variant="segmented-card"
            value={c.surface}
            disabled={disabled}
            onValueChange={(surface) => {
              if (surface === 'terminal' || surface === 'chat')
                update({ surface, allowEdits: surface === 'chat' && c.allowEdits });
            }}
          >
            <ToggleGroupItem value="terminal" role="radio" aria-checked={c.surface === 'terminal'}>
              终端
            </ToggleGroupItem>
            <ToggleGroupItem value="chat" role="radio" aria-checked={c.surface === 'chat'}>
              聊天
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      )}
      {!handoff && (
        <>
          {(!catalog[agent].length || (c.model && !current)) && (
            <div className="text-muted-foreground text-xs">
              {shell.catalogBusy ? '正在加载模型…' : (c.model || AGENT_NAMES[agent]) + ' 不可用'}
              <Button size="xs" variant="ghost" disabled={shell.catalogBusy} onClick={() => void actions.refreshModels()}>
                <RefreshCw />
                刷新
              </Button>
            </div>
          )}
          <div className="grid min-w-0 grid-cols-1 gap-2">
            {!hidePermissions && (!inlineSurface || c.surface === 'chat') && (
              <div className="flex min-h-7 min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span className="text-muted-foreground text-xs">权限</span>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={!canEdit}
                      className="max-w-full min-w-0 gap-1.5"
                      aria-label={AGENT_NAMES[agent] + ' 权限'}
                    >
                      <Terminal className="size-3.5" />
                      <span className="truncate">{permission}</span>
                      <ChevronDown className="size-3" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuRadioGroup
                      value={c.allowEdits ? 'edit' : 'read'}
                      onValueChange={(v) => update({ allowEdits: v === 'edit' })}
                    >
                      <DropdownMenuRadioItem value="read">只读</DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="edit">允许编辑文件</DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
            {!chatOnly && (!inlineSurface || c.surface === 'terminal') && (
              <div className="grid min-w-0 grid-cols-1 gap-1">
                <div className="text-muted-foreground flex min-h-7 flex-wrap items-center justify-between gap-x-1.5 gap-y-0.5 text-xs">
                  <span>参数</span>
                  <span className="text-muted-foreground/70">仅适用于终端（CLI）启动</span>
                </div>
                <div className="work-compound-field border-input dark:bg-input/30 flex max-h-42 min-h-7 min-w-0 flex-wrap items-center gap-1 overflow-y-auto rounded-md border px-3 py-0.75 shadow-xs outline-none">
                  {argChips.map((chip) => (
                    <span
                      key={chip.label}
                      className="bg-muted text-foreground/80 flex h-5 max-w-full min-w-0 items-center gap-1 rounded px-1.5 font-mono text-xs"
                    >
                      <span className="truncate" ref={titleOnOverflow(chip.label)}>
                        {chip.label}
                      </span>
                      <Button
                        variant="plain"
                        type="button"
                        tooltip
                        aria-label={'移除 ' + chip.label}
                        onClick={chip.remove}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <X className="size-3" />
                      </Button>
                    </span>
                  ))}
                  <Textarea
                    variant="composite"
                    rows={1}
                    spellCheck={false}
                    aria-label="参数"
                    value={c.extraAgentArgs}
                    onChange={(e) => update({ extraAgentArgs: e.target.value.replace(/[\r\n]/g, '') })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        e.currentTarget.blur();
                      }
                    }}
                    placeholder={argChips.length ? '' : '无默认参数'}
                    className="placeholder:text-muted-foreground block [field-sizing:content] min-h-5 max-w-full min-w-4 flex-1 resize-none bg-transparent font-sans text-xs leading-5 wrap-anywhere outline-none"
                  />
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
