import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { AgentDefaultMenu, type AgentDefaults } from './agent-default-menu';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, MessageSquare, RefreshCw, X, Zap } from 'lucide-react';

import { AgentIcon } from '@/chat/features/agents/components/agent-icon';
import {
  EffortSlider,
  effortLevelUnderUltracode,
  effortSliderLevels,
  KNOWN_EFFORT_LEVELS,
  ULTRACODE_EFFORT,
} from '@/chat/features/agents/components/effort-slider';
import {
  agentLabel,
  buildSnapshot,
  choiceLabel,
  choiceShortLabel,
  modelLabelOf,
  optionsLabelOf,
} from '@/chat/features/agents/lib/option-copy';
import { agentDefinition, perAgent, selectModel } from '@/chat/data';
import { isMyGo } from 'mygo-runtime';
import { type ChatActions, type ChatState } from '@/chat/store';
import type { Model } from '@/mygo';
import type { AgentId, AgentSelection, SessionOptionDescriptor, SessionOptionSelectChoice } from '@/chat/types';
import { Button } from '@/chat/ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/chat/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { Toggle } from '@/chat/ui/toggle';
import { cn } from '@/lib/class-names';

/** Switcher geometry matching the approved mock: 38px search + 6x36px list + 38px footer = 292px. */
export const SWITCHER_GEOMETRY = { body: 292, search: 38, footer: 38, row: 36, list: 216 } as const;

const WRITE_GROUP_CLASS =
  'transition-opacity duration-150 motion-reduce:duration-0 data-[busy=true]:pointer-events-none data-[busy=true]:opacity-50 data-[busy=true]:delay-200';

// ---------------------------------------------------------------------------
// Effort slider + chips
// ---------------------------------------------------------------------------

const effortDefault = (): string => '默认';

const effortLabelSizers = (stopLabels: readonly string[] = []): string[] => [
  ...new Set([
    effortDefault(),
    ...KNOWN_EFFORT_LEVELS.map((value) => choiceShortLabel({ value, label: value }, 'effort')),
    '—',
    ...stopLabels,
  ]),
];

export function NoEffortSlider({ className }: { className?: string | undefined }) {
  return (
    <EffortSlider
      stops={[]}
      value={undefined}
      onValueChange={() => {}}
      ariaLabel="推理强度"
      emptyReason="此模型不支持调节推理强度"
      labelSizers={effortLabelSizers()}
      className={className}
    />
  );
}

function ChipPlaceholder({ kind }: { kind: 'fast' | 'ultracode' }) {
  return (
    <span className="invisible inline-flex">
      <Toggle variant="chip" size="xs" disabled tabIndex={-1}>
        {kind === 'fast' ? <Zap className="size-3" /> : null}
        {kind === 'fast' ? '快速' : 'Ultracode'}
      </Toggle>
    </span>
  );
}

function EffortControl({
  descriptor,
  busy,
  part,
  onSet,
}: {
  descriptor: SessionOptionDescriptor;
  busy: boolean;
  part: 'slider' | 'ultracode';
  onSet: (value: string) => void;
}) {
  const choices = descriptor.kind.type === 'select' ? descriptor.kind.choices : [];
  const current = descriptor.kind.type === 'select' ? descriptor.kind.currentValue : undefined;
  const { stops, ultracode } = effortSliderLevels(choices);
  const ultracodeOn = current === ULTRACODE_EFFORT;
  const [remembered, setRemembered] = useState<string | undefined>(current === ULTRACODE_EFFORT ? undefined : current);
  if (current !== undefined && !ultracodeOn && current !== remembered) {
    setRemembered(current);
  }
  const off = !descriptor.settable;
  const level = ultracodeOn
    ? effortLevelUnderUltracode(stops, remembered)
    : (current ?? stops.find((stop) => stop.value === 'default')?.value);
  const unsetChoice = ultracodeOn ? undefined : choices.find((choice) => choice.value === current && !stops.includes(choice));
  const sliderStops = stops.map((choice) => ({
    value: choice.value,
    label: choiceShortLabel(choice, descriptor.id),
    name: choiceLabel(choice, descriptor.id),
  }));
  if (part === 'slider') {
    return (
      <div role="group" aria-disabled={busy} data-busy={busy} className={cn(WRITE_GROUP_CLASS, 'flex min-w-0 flex-1')}>
        <EffortSlider
          stops={sliderStops}
          value={level}
          onValueChange={onSet}
          ariaLabel="推理强度"
          emptyReason="此模型不支持调节推理强度"
          labelSizers={effortLabelSizers(sliderStops.map((stop) => stop.label))}
          unsetLabel={unsetChoice ? choiceLabel(unsetChoice, descriptor.id) : undefined}
          unsetText={unsetChoice ? undefined : stops.length > 0 ? '未设置' : undefined}
          disabled={off}
          dimmed={ultracodeOn}
          busy={busy}
        />
      </div>
    );
  }
  if (!ultracode) {
    return null;
  }
  return (
    <div role="group" aria-disabled={busy} data-busy={busy} className={cn(WRITE_GROUP_CLASS, 'shrink-0')}>
      <Toggle
        variant="chip"
        size="xs"
        pressed={ultracodeOn}
        disabled={off}
        onPressedChange={(pressed) => {
          if (busy) {
            return;
          }
          const next = pressed ? ULTRACODE_EFFORT : effortLevelUnderUltracode(stops, remembered);
          if (next) {
            onSet(next);
          }
        }}
      >
        {choiceLabel(ultracode, descriptor.id)}
      </Toggle>
    </div>
  );
}

function SpeedChip({
  descriptor,
  busy,
  onSet,
}: {
  descriptor: SessionOptionDescriptor;
  busy: boolean;
  onSet: (value: string) => void;
}) {
  if (descriptor.kind.type !== 'select') {
    return null;
  }
  const current = descriptor.kind.currentValue ?? 'default';
  const choices = descriptor.kind.choices;
  const standard = choices.find((choice) => choice.value === 'default') ?? choices[0];
  const fastTier = choices.find((choice) => choice.value !== 'default');
  if (!standard || !fastTier) {
    return null;
  }
  return (
    <div role="group" aria-disabled={busy} data-busy={busy} className={cn(WRITE_GROUP_CLASS, 'shrink-0')}>
      <Toggle
        variant="chip"
        size="xs"
        pressed={current !== standard.value}
        disabled={!descriptor.settable}
        onPressedChange={(pressed) => {
          if (busy) {
            return;
          }
          onSet(pressed ? fastTier.value : standard.value);
        }}
      >
        <Zap className="size-3" />
        {choiceLabel(fastTier, 'serviceTier')}
      </Toggle>
    </div>
  );
}

/** The composer's inline option row: effort slider, Ultracode and Fast chips. */
export function OptionBar({
  descriptors,
  pendingIds,
  onSet,
}: {
  descriptors: readonly SessionOptionDescriptor[];
  pendingIds: readonly string[];
  onSet: (id: string, value: string | boolean) => void;
}) {
  const effort = descriptors.find((descriptor) => descriptor.category === 'thought_level' && descriptor.kind.type === 'select');
  const fast = descriptors.find((descriptor) => descriptor.id === 'fastMode' && descriptor.kind.type === 'boolean');
  const tier = descriptors.find((descriptor) => descriptor.id === 'serviceTier' && descriptor.kind.type === 'select');
  const effortBusy = effort ? pendingIds.includes(effort.id) : false;
  return (
    <div className="flex min-h-7 min-w-0 items-center gap-2.5 pr-1 pl-2">
      {effort ? (
        <EffortControl descriptor={effort} busy={effortBusy} part="slider" onSet={(value) => onSet(effort.id, value)} />
      ) : (
        <NoEffortSlider />
      )}
      <div className="grid shrink-0 [&>*]:col-start-1 [&>*]:row-start-1">
        <div className="flex gap-1.5">
          <ChipPlaceholder kind="fast" />
          <ChipPlaceholder kind="ultracode" />
        </div>
        <div className="flex items-center justify-end gap-1.5">
          {effort ? (
            <EffortControl descriptor={effort} busy={effortBusy} part="ultracode" onSet={(value) => onSet(effort.id, value)} />
          ) : null}
          {fast && fast.kind.type === 'boolean' ? (
            <div
              role="group"
              aria-disabled={pendingIds.includes(fast.id)}
              data-busy={pendingIds.includes(fast.id)}
              className={cn(WRITE_GROUP_CLASS, 'shrink-0')}
            >
              <Toggle
                variant="chip"
                size="xs"
                pressed={fast.kind.currentValue}
                disabled={!fast.settable}
                onPressedChange={(pressed) => {
                  if (pendingIds.includes(fast.id)) {
                    return;
                  }
                  onSet(fast.id, pressed);
                }}
              >
                <Zap className="size-3" />
                快速
              </Toggle>
            </div>
          ) : null}
          {tier ? (
            <SpeedChip descriptor={tier} busy={pendingIds.includes(tier.id)} onSet={(value) => onSet(tier.id, value)} />
          ) : null}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Agent rail + model rows
// ---------------------------------------------------------------------------

export function AgentPickerModelRow({
  value,
  label,
  detail,
  legacy,
  current,
  disabled,
  onSelect,
}: {
  value: string;
  label: string;
  detail?: string | undefined;
  legacy?: boolean | undefined;
  current: boolean;
  disabled?: boolean | undefined;
  onSelect: () => void;
}) {
  return (
    <CommandItem
      value={value}
      keywords={detail ? [label, detail] : [label]}
      selection="palette"
      disabled={Boolean(disabled)}
      data-current={current}
      aria-current={current || undefined}
      onSelect={onSelect}
      onMouseDown={(event) => event.preventDefault()}
    >
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="min-w-0 truncate" ref={titleOnOverflow(label)}>
          {label}
        </span>
        {detail ? (
          <span className="text-muted-foreground min-w-0 shrink-[0.2] truncate text-xs" ref={titleOnOverflow(detail)}>
            {detail}
          </span>
        ) : null}
      </span>
      {legacy ? (
        <span
          data-legacy-tag=""
          className="bg-foreground/7 text-muted-foreground shrink-0 rounded-[4px] px-[5px] py-px text-[10.5px] leading-[14px]"
        >
          旧版
        </span>
      ) : null}
      <span className="flex size-3.5 shrink-0 items-center justify-center">
        {current ? <Check className="text-muted-foreground size-3.5" /> : null}
      </span>
    </CommandItem>
  );
}

function LegacyModelsToggle({ total, expanded, onToggle }: { total: number; expanded: boolean; onToggle: () => void }) {
  if (total === 0) {
    return null;
  }
  return (
    <CommandItem value="__legacy__" selection="palette" aria-expanded={expanded} onSelect={onToggle}>
      {expanded ? '收起更多模型' : `更多模型 (${total})`}
      <ChevronRight className={cn('text-muted-foreground ml-auto size-3.5 transition-transform', expanded && 'rotate-90')} />
    </CommandItem>
  );
}

export function AgentPickerRail({
  available,
  selected,
  matching,
  defaults,
  disabled = false,
  onSelect,
}: {
  available: readonly AgentId[];
  selected: AgentId;
  defaults?: AgentDefaults | undefined;
  matching?: readonly AgentId[] | undefined;
  disabled?: boolean;
  onSelect: (agent: AgentId) => void;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  const move = (from: HTMLElement, direction: 1 | -1) => {
    const tabs = [...(railRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
    const index = tabs.indexOf(from);
    if (index === -1) {
      return;
    }
    tabs[(index + direction + tabs.length) % tabs.length]?.focus();
  };
  return (
    <div
      ref={railRef}
      role="tablist"
      aria-orientation="vertical"
      aria-label="智能体"
      className="absolute inset-0 flex scrollbar-none flex-col overflow-x-hidden overflow-y-auto py-1"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          return;
        }
        event.stopPropagation();
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (!target) {
          return;
        }
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          move(target, 1);
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          move(target, -1);
        } else if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault();
          const tabs = [...(railRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
          (event.key === 'Home' ? tabs[0] : tabs.at(-1))?.focus();
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          railRef.current
            ?.closest('[data-agent-launch-picker]')
            ?.querySelector<HTMLElement>('[cmdk-input]')
            ?.focus({ preventScroll: true });
        } else if (event.key === 'Tab' && !event.shiftKey) {
          const input = railRef.current?.closest('[data-agent-launch-picker]')?.querySelector<HTMLElement>('[cmdk-input]');
          if (input) {
            event.preventDefault();
            event.stopPropagation();
            input.focus({ preventScroll: true });
          }
        }
      }}
    >
      {available.map((agent) => {
        const isSelected = agent === selected;
        const dimmed = Boolean(matching && matching.length > 0 && !matching.includes(agent));
        const matched = Boolean(matching?.includes(agent));
        return (
          <AgentDefaultMenu key={agent} agent={agent} defaults={defaults}>
            <Button
              variant="plain"
              type="button"
              role="tab"
              tabIndex={isSelected ? 0 : -1}
              aria-selected={isSelected}
              tooltip
              tooltipSide="right"
              aria-label={agentLabel(agent)}
              disabled={disabled}
              data-dim={dimmed || undefined}
              data-match={matched || undefined}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onSelect(agent)}
              className={cn(
                'focus-visible:ring-ring/50 relative mx-auto grid size-[30px] shrink-0 cursor-pointer place-items-center rounded-[8px] transition-[color,background-color,opacity] outline-none focus-visible:ring-2 focus-visible:ring-inset',
                isSelected
                  ? 'bg-foreground/14 text-foreground'
                  : 'text-foreground hover:bg-foreground/4 data-context-menu-open:bg-foreground/4',
                dimmed && 'opacity-25 hover:opacity-[.78]',
              )}
            >
              {matched ? <span className="bg-foreground/55 absolute top-0.5 right-0.5 size-1 rounded-full" /> : null}
              <AgentIcon agent={agent} size={18} />
            </Button>
          </AgentDefaultMenu>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Harness switcher popover
// ---------------------------------------------------------------------------

export function HarnessSwitcherPopover({
  onClose,
  state,
  actions,
  stageOnly = false,
  onBrowseAgent,
}: {
  onClose: (picked?: boolean) => void;
  state: Pick<
    ChatState,
    | 'available'
    | 'activeAgent'
    | 'pendingSwitch'
    | 'selections'
    | 'agents'
    | 'switching'
    | 'catalogBusy'
    | 'catalogWarning'
    | 'pendingOptionIds'
    | 'anyChatActive'
  >;
  actions: Pick<ChatActions, 'setOption' | 'switchTo' | 'refreshModels'>;
  stageOnly?: boolean;
  onBrowseAgent?: (agent: AgentId) => void;
}) {
  const activeAgent = state.activeAgent;
  const pendingSwitch = state.pendingSwitch;
  const [pane, setBrowsed] = useState<AgentId>(pendingSwitch ?? activeAgent);
  const browsed = state.available.includes(pane) ? pane : activeAgent;
  const [query, setQuery] = useState('');
  // The picker, composer pill and next send must read the same per-agent selection.
  const targetAgent = pendingSwitch ?? activeAgent;
  const paneSelection = state.selections[browsed];
  const currentIsLegacy = Boolean(
    state.agents[browsed].models.find((choice) => choice.value === paneSelection.model && choice.legacy),
  );
  const [legacyExpanded, setLegacyExpanded] = useState(currentIsLegacy);
  const [wasLegacy, setWasLegacy] = useState(currentIsLegacy);
  const enterPick = useRef(false);
  const searching = query.trim().length > 0;
  if (wasLegacy !== currentIsLegacy) {
    setWasLegacy(currentIsLegacy);
    if (currentIsLegacy) setLegacyExpanded(true);
  }

  const paneDescriptors = buildSnapshot(state.agents[browsed], paneSelection);

  const searchResults = useMemo(() => {
    if (!searching) {
      return [];
    }
    const needle = query.trim().toLowerCase();
    const rows: { agent: AgentId; choice: SessionOptionSelectChoice; current: boolean }[] = [];
    for (const agent of state.available) {
      const selection = state.selections[agent];
      for (const choice of state.agents[agent].models) {
        const label = choiceLabel(choice);
        if (
          label.toLowerCase().includes(needle) ||
          choice.value.toLowerCase().includes(needle) ||
          agentLabel(agent).toLowerCase().includes(needle)
        ) {
          rows.push({ agent, choice, current: agent === (pendingSwitch ?? activeAgent) && selection.model === choice.value });
        }
      }
    }
    return rows;
  }, [searching, query, state.available, state.agents, state.selections, activeAgent, pendingSwitch]);

  const matchingAgents = useMemo<AgentId[] | undefined>(() => {
    if (!searching) {
      return undefined;
    }
    return [...new Set(searchResults.map((row) => row.agent))];
  }, [searching, searchResults]);

  const paneModels = state.agents[browsed].models;
  const primaryModels = paneModels.filter((choice) => !choice.legacy);
  const legacyModels = paneModels.filter((choice) => choice.legacy);
  const shownLegacy = legacyExpanded ? legacyModels : [];
  const currentModel = browsed === targetAgent ? paneSelection.model : undefined;

  const applyPick = (agent: AgentId, model: string, close: boolean): void => {
    if (state.switching) return;
    if (stageOnly && agent !== browsed) onBrowseAgent?.(agent);
    setBrowsed(agent);
    actions.setOption('model', model, agent);
    if (!stageOnly && agent !== targetAgent) void actions.switchTo(agent);
    if (close) onClose(true);
  };

  const setOptionForPane = (id: string, value: string | boolean): void => {
    if (state.switching || state.pendingOptionIds.includes(id)) return;
    actions.setOption(id, value, browsed);
    // Browsing alone does not switch agents. An explicit option pick does.
    if (!stageOnly && browsed !== targetAgent) void actions.switchTo(browsed);
  };

  const targetModelLabel = modelLabelOf(state.agents[browsed], paneSelection);
  const pendingModelLabel = pendingSwitch ? modelLabelOf(state.agents[pendingSwitch], state.selections[pendingSwitch]) : null;

  return (
    <div
      data-agent-launch-picker="true"
      data-agent-launch-setup=""
      className="scrollbar-sleek flex min-h-0 flex-col overflow-x-hidden overflow-y-auto"
      onKeyDownCapture={(event) => {
        if (
          event.key === 'Tab' &&
          event.shiftKey &&
          event.target instanceof HTMLElement &&
          event.target.matches('[cmdk-input]')
        ) {
          const selectedTab = event.currentTarget.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
          if (selectedTab) {
            event.preventDefault();
            event.stopPropagation();
            selectedTab.focus({ preventScroll: true });
          }
        }
      }}
    >
      <Command
        surface="inline"
        density="switcher"
        shouldFilter={false}
        label="搜索模型"
        className="h-auto min-h-0"
        onPointerDownCapture={() => {
          enterPick.current = false;
        }}
        onKeyDownCapture={(event) => {
          enterPick.current =
            event.key === 'Enter' &&
            !(event.target instanceof HTMLButtonElement) &&
            !event.nativeEvent.isComposing &&
            event.keyCode !== 229;
        }}
      >
        <CommandInput
          variant="switcher"
          autoFocus
          value={query}
          onValueChange={(value) => {
            setQuery(value);
          }}
          aria-label="搜索所有模型和智能体"
          placeholder="搜索所有模型和智能体…"
          trailing={
            query ? (
              <Button
                variant="plain"
                type="button"
                tooltip
                aria-label="清空搜索"
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  setQuery('');
                  event.currentTarget
                    .closest('[data-cmdk-input-wrapper]')
                    ?.querySelector<HTMLInputElement>('[cmdk-input]')
                    ?.focus({ preventScroll: true });
                }}
                className="text-muted-foreground hover:bg-foreground/6 hover:text-foreground dark:hover:bg-accent/50 grid size-5 shrink-0 cursor-pointer place-items-center rounded-[6px]"
              >
                <X className="size-3" />
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="刷新本机模型"
                disabled={!isMyGo() || state.catalogBusy || state.anyChatActive}
                onMouseDown={(event) => event.preventDefault()}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    event.stopPropagation();
                    if (!state.catalogBusy && isMyGo()) {
                      void actions.refreshModels();
                    }
                  }
                }}
                onClick={() => void actions.refreshModels()}
              >
                <RefreshCw className={cn('size-3.5', state.catalogBusy && 'animate-spin')} />
              </Button>
            )
          }
        />
        {state.available.length === 0 ? (
          <div
            role="status"
            className="text-muted-foreground flex min-h-32 items-center justify-center px-6 py-4 text-center text-sm"
          >
            {!isMyGo()
              ? '请在桌面应用中读取本机模型。'
              : state.catalogBusy
                ? '正在读取本机模型…'
                : state.catalogWarning || '未找到可用模型。请安装并登录 Claude Code、Codex 或 Pi 后刷新。'}
          </div>
        ) : (
          <div className="flex h-[216px] min-h-0 shrink-0">
            <div className="relative w-10 shrink-0">
              <AgentPickerRail
                available={state.available}
                selected={browsed}
                matching={matchingAgents}
                disabled={state.switching}
                onSelect={(agent) => {
                  if (state.switching) return;
                  if (stageOnly) onBrowseAgent?.(agent);
                  setBrowsed(agent);
                  setQuery('');
                  setLegacyExpanded(false);
                }}
              />
            </div>
            <div className="border-border relative min-w-0 flex-1 overflow-hidden border-l">
              <CommandList className="h-full max-h-none scroll-py-0 p-0">
                {searching ? (
                  searchResults.length === 0 ? (
                    <CommandEmpty className="text-muted-foreground px-3 py-6 text-center text-xs">
                      未找到匹配的模型。
                    </CommandEmpty>
                  ) : (
                    <CommandGroup>
                      {searchResults.map(({ agent, choice, current }) => (
                        <CommandItem
                          key={`${agent}:${choice.value}`}
                          value={`${agent}:${choice.value}`}
                          keywords={[choiceLabel(choice), agentLabel(agent)]}
                          selection="palette"
                          data-current={current}
                          aria-current={current || undefined}
                          onSelect={() => {
                            const close = enterPick.current;
                            enterPick.current = false;
                            applyPick(agent, choice.value, close);
                          }}
                          onMouseDown={(event) => event.preventDefault()}
                        >
                          <AgentIcon agent={agent} size={14} className="shrink-0" />
                          <span className="flex min-w-0 flex-1 items-baseline gap-2">
                            <span className="min-w-0 truncate">{choiceLabel(choice)}</span>
                            <span className="text-muted-foreground min-w-0 shrink-[0.2] truncate text-xs">
                              {agentLabel(agent)}
                              {agent === 'pi' ? ` · ${choice.value.split('/')[0]}` : ''}
                            </span>
                          </span>
                          {choice.legacy ? (
                            <span className="bg-foreground/7 text-muted-foreground shrink-0 rounded-[4px] px-[5px] py-px text-[10.5px] leading-[14px]">
                              旧版
                            </span>
                          ) : null}
                          <span className="flex size-3.5 shrink-0 items-center justify-center">
                            {current ? <Check className="text-muted-foreground size-3.5" /> : null}
                          </span>
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  )
                ) : (
                  <CommandGroup>
                    {[
                      ...primaryModels.map((choice) => (
                        <AgentPickerModelRow
                          key={choice.value}
                          value={`${browsed}:${choice.value}`}
                          label={choiceLabel(choice)}
                          detail={browsed === 'pi' ? choice.value.split('/')[0] : undefined}
                          current={currentModel === choice.value}
                          onSelect={() => {
                            const close = enterPick.current;
                            enterPick.current = false;
                            applyPick(browsed, choice.value, close);
                          }}
                        />
                      )),
                      ...shownLegacy.map((choice) => (
                        <AgentPickerModelRow
                          key={choice.value}
                          value={`${browsed}:${choice.value}`}
                          label={choiceLabel(choice)}
                          legacy
                          current={currentModel === choice.value}
                          onSelect={() => {
                            const close = enterPick.current;
                            enterPick.current = false;
                            applyPick(browsed, choice.value, close);
                          }}
                        />
                      )),
                      <LegacyModelsToggle
                        key="legacy-toggle"
                        total={legacyModels.length}
                        expanded={legacyExpanded}
                        onToggle={() => setLegacyExpanded((value) => !value)}
                      />,
                    ]}
                  </CommandGroup>
                )}
              </CommandList>
            </div>
          </div>
        )}
      </Command>
      {state.available.length > 0 && state.catalogWarning && (
        <p role="status" className="text-muted-foreground border-t px-3 py-2 text-xs">
          {state.catalogWarning}
        </p>
      )}
      {state.available.length > 0 && (
        <div className="border-border flex h-[38px] shrink-0 flex-col justify-center border-t px-2.5">
          <OptionBar descriptors={paneDescriptors} pendingIds={state.pendingOptionIds} onSet={setOptionForPane} />
        </div>
      )}
      {pendingSwitch ? (
        <div
          role="status"
          className="border-border text-muted-foreground flex shrink-0 items-center justify-between gap-2 border-t px-2.5 py-1.5 text-xs"
        >
          <span>发送下一条消息时将切换到 {pendingModelLabel ?? agentLabel(pendingSwitch)}</span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={state.switching}
            onClick={() => {
              void actions.switchTo(activeAgent);
            }}
          >
            取消
          </Button>
        </div>
      ) : null}
      <span className="sr-only" aria-live="polite">
        {targetModelLabel}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Composer model + options pill
// ---------------------------------------------------------------------------

export function SourceControlModelPicker({
  onDefault,
  available,
  catalog,
  catalogBusy,
  catalogWarning,
  refreshModels,
  agent,
  selections,
  disabled,
  onAgentChange,
  onSelectionChange,
}: {
  onDefault?: () => void;
  available: readonly AgentId[];
  catalog: Record<AgentId, Model[]>;
  catalogBusy: boolean;
  catalogWarning: string;
  refreshModels: () => Promise<void>;
  agent: AgentId;
  selections: Partial<Record<AgentId, AgentSelection>>;
  disabled: boolean;
  onAgentChange: (agent: AgentId) => void;
  onSelectionChange: (agent: AgentId, selection: AgentSelection) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      return;
    }
    if (wasOpen.current) {
      wasOpen.current = false;
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, [open]);
  const usableAgents = available.filter((candidate) => catalog[candidate].length > 0);
  const selectedAgent = usableAgents.includes(agent) ? agent : (usableAgents[0] ?? agent);
  const resolvedSelections = perAgent((candidate) =>
    selectModel(catalog[candidate], selections[candidate] ?? (candidate === selectedAgent ? selections[agent] : undefined)),
  );
  const selection = resolvedSelections[selectedAgent];
  const definition = agentDefinition(selectedAgent, catalog[selectedAgent], selection);
  const modelLabel = modelLabelOf(definition, selection);
  const optionLabel = optionsLabelOf(definition, selection);
  const state = {
    available: usableAgents,
    activeAgent: selectedAgent,
    pendingSwitch: null,
    selections: resolvedSelections,
    agents: perAgent((candidate) => agentDefinition(candidate, catalog[candidate], resolvedSelections[candidate])),
    switching: disabled,
    catalogBusy,
    catalogWarning,
    pendingOptionIds: [],
    anyChatActive: disabled,
  } satisfies Pick<
    ChatState,
    | 'available'
    | 'activeAgent'
    | 'pendingSwitch'
    | 'selections'
    | 'agents'
    | 'switching'
    | 'catalogBusy'
    | 'catalogWarning'
    | 'pendingOptionIds'
    | 'anyChatActive'
  >;
  const actions = {
    setOption: (id: string, value: string | boolean, target = selectedAgent) => {
      if (disabled || !usableAgents.includes(target)) return;
      const current = resolvedSelections[target];
      if (id === 'model') {
        onSelectionChange(target, selectModel(catalog[target], { ...current, model: String(value) }));
      } else if (id === 'effort') {
        onSelectionChange(target, selectModel(catalog[target], { ...current, effort: String(value) }));
      } else if (id === 'fastMode') {
        onSelectionChange(target, selectModel(catalog[target], { ...current, fastMode: Boolean(value) }));
      }
    },
    switchTo: () => {},
    refreshModels,
  } satisfies Pick<ChatActions, 'setOption' | 'switchTo' | 'refreshModels'>;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="outline"
          size="sm"
          data-recovery-model-trigger=""
          disabled={disabled || catalogBusy || usableAgents.length === 0}
          aria-label={`${agentLabel(selectedAgent)} · ${modelLabel}${optionLabel.pill ? ` · ${optionLabel.pill}` : ''}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          className="h-8 w-full justify-between rounded-md px-3 text-left text-[13px] font-normal"
        >
          <span className="flex min-w-0 items-center gap-2">
            <AgentIcon agent={selectedAgent} size={16} className="shrink-0" />
            <span className="truncate">
              {agentLabel(selectedAgent)} · {modelLabel}
              {optionLabel.pill ? ` · ${optionLabel.pill}` : ''}
            </span>
          </span>
          <span className="text-muted-foreground ml-2 flex shrink-0 items-center gap-2">
            <MessageSquare className="size-4" aria-hidden="true" />
            <ChevronDown className="size-4" aria-hidden="true" />
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="选择智能体和模型"
        align="start"
        side="bottom"
        sideOffset={6}
        collisionPadding={12}
        className="bg-popover z-[110] flex w-[min(26rem,var(--radix-popover-content-available-width))] max-w-(--radix-popover-content-available-width) flex-col backdrop-blur-none"
        onKeyDownCapture={(event) => {
          if (event.key === 'Escape') {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
        }}
      >
        {open ? (
          <>
            <HarnessSwitcherPopover
              state={state}
              actions={actions}
              stageOnly
              onClose={() => setOpen(false)}
              onBrowseAgent={(nextAgent) => {
                if (!disabled && nextAgent !== selectedAgent && usableAgents.includes(nextAgent)) onAgentChange(nextAgent);
              }}
            />
            {onDefault && (
              <div className="border-border shrink-0 border-t p-1">
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start text-xs"
                  onClick={() => {
                    onDefault();
                    setOpen(false);
                  }}
                >
                  使用默认智能体
                </Button>
              </div>
            )}
          </>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
