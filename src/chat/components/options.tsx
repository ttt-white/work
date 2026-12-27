import { useEffect, useRef, useState, type ReactNode } from 'react';
import { retryableLazy } from './retryable-lazy';
import { ChevronDown, FilePenLine, Hand, ShieldAlert, ShieldCheck, type LucideIcon } from 'lucide-react';

import { AgentIcon } from '@/chat/components/AgentIcon';
import { agentLabel, modelLabelOf, optionsLabelOf } from '@/chat/components/option-copy';
import { PERMISSION_LABELS, permissionDescription, chatPermissionMode } from '@/chat/data';
import { useChat } from '@/chat/store';
import type { AgentId, PermissionMode } from '@/chat/types';
import { Button } from '@/chat/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/chat/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { cn } from '@/lib/class-names';

const loadModels = () => import('./model-picker');
const HarnessSwitcherPopover = retryableLazy('模型选择器', async () => ({ default: (await loadModels()).HarnessSwitcherPopover }));
const preloadModels = () => {
  void loadModels().catch(() => {});
};

// ---------------------------------------------------------------------------
// Permission mode picker
// ---------------------------------------------------------------------------

const PERMISSION_ICONS: Record<PermissionMode, LucideIcon> = {
  ask: Hand,
  'accept-edits': FilePenLine,
  auto: ShieldCheck,
  'full-access': ShieldAlert,
};

export function PermissionModeIcon({ mode, className }: { mode: PermissionMode; className?: string }) {
  const Icon = PERMISSION_ICONS[mode];
  return <Icon className={cn('size-3.5 shrink-0', className)} aria-hidden />;
}

function PermissionModeName({ mode, label }: { mode: PermissionMode; label: string }) {
  return (
    <span
      className={cn(
        'flex min-w-0 items-center gap-1.5',
        mode === 'full-access' &&
          'text-status-warning-text [--status-warning-text:color-mix(in_srgb,#ca8a04_70%,var(--foreground))] dark:[--status-warning-text:#eab308]',
      )}
    >
      <PermissionModeIcon mode={mode} />
      <span>{label}</span>
    </span>
  );
}

function PermissionChoiceRadioItem({
  value,
  description,
  disabled,
  onSelect,
  children,
}: {
  value: string;
  description: string;
  disabled?: boolean | undefined;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <DropdownMenuRadioItem
      title={description}
      value={value}
      aria-disabled={disabled || undefined}
      onSelect={(event) => {
        if (disabled) {
          event.preventDefault();
          return;
        }
        onSelect();
      }}
    >
      <div className={cn('min-w-0', disabled && 'opacity-40')}>
        {children}
        <div
          aria-hidden
          className="text-muted-foreground py-0.5 text-xs font-normal [@media(width>=48rem)_and_(hover:hover)]:hidden"
        >
          {description}
        </div>
      </div>
    </DropdownMenuRadioItem>
  );
}

/** The composer's permission-mode pill: an icon that opens the mode list. */
export function PermissionPicker({ agent, disabled }: { agent: AgentId; disabled?: boolean }) {
  const { state, actions } = useChat();
  const target = state.pendingSwitch ?? agent;
  const planning = state.interactionMode === 'plan';
  const current = planning ? 'ask' : chatPermissionMode(target, state.permissions[target]);
  const modes = state.agents[target].permissionModes;
  const title = '权限';
  const selected = planning ? '计划模式（只读）' : PERMISSION_LABELS[current];
  const running = target === state.activeAgent ? state.runningPermission : null;
  const active = running === 'plan' ? '计划模式（只读）' : running && PERMISSION_LABELS[running];
  const described = active && active !== selected ? `${selected} 从下一条消息生效，当前使用${active}` : selected;
  if (modes.length < 2) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          tooltip={described}
          aria-label={`${title} ${described}`}
          className="size-7 pointer-coarse:size-11"
        >
          <PermissionModeIcon mode={current} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="top"
        collisionPadding={8}
        className="w-72 max-w-(--radix-dropdown-menu-content-available-width)"
      >
        <DropdownMenuRadioGroup aria-label={title} value={current}>
          {modes.map((mode) => (
            <PermissionChoiceRadioItem
              key={mode}
              value={mode}
              description={planning ? '退出计划模式后可更改权限' : permissionDescription(mode, target)}
              disabled={disabled || planning}
              onSelect={() => actions.setOption('permissionMode', mode, target)}
            >
              <PermissionModeName mode={mode} label={planning && mode === 'ask' ? '只读' : PERMISSION_LABELS[mode]} />
            </PermissionChoiceRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function SessionOptionPickers({ focusComposer }: { focusComposer?: (() => void) | undefined }) {
  const { state, actions } = useChat();
  const [open, setOpen] = useState(false);
  const pickedCloseRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const escaped = useRef(false);
  const request = state.pickerRequest;
  // Open during render, as Orca does, so the picker mounts in the same commit as the
  // request instead of an effect that Radix can dismiss on the first focus change.
  const [seenRequest, setSeenRequest] = useState(request);
  if (request !== seenRequest) {
    setSeenRequest(request);
    if (request && request.id === 'model') {
      setOpen(true);
    }
  }
  useEffect(() => {
    if (request) {
      actions.consumePickerRequest();
    }
  }, [request, actions]);

  const targetAgent = state.pendingSwitch ?? state.activeAgent;
  const selection = state.selections[targetAgent];
  const modelLabel =
    state.catalogBusy && !state.available.length ? '读取模型中…' : modelLabelOf(state.agents[targetAgent], selection);
  const options = optionsLabelOf(state.agents[targetAgent], selection);
  let queuedSwitch: AgentId | null = null;
  {
    let cursor: AgentId = state.activeAgent;
    for (const item of state.queue) {
      if (item.failure || !item.targetAgent) {
        continue;
      }
      if (item.targetAgent !== cursor) {
        queuedSwitch = item.targetAgent;
        break;
      }
      cursor = item.targetAgent;
    }
  }
  const pendingSwitchHint = state.pendingSwitch
    ? `下一条消息将使用 ${modelLabel}`
    : queuedSwitch
      ? `排队消息将切换到 ${agentLabel(queuedSwitch)}`
      : null;
  const agentPart = state.pendingSwitch && agentLabel(targetAgent) !== modelLabel ? agentLabel(targetAgent) : null;
  const accessibleName = options.pill
    ? `${modelLabel} ${options.pill}${agentPart ? `, ${agentPart}` : ''}`
    : `${modelLabel}${agentPart ? `, ${agentPart}` : ''}`;
  const ariaDescription = [options.effortFull, pendingSwitchHint].filter(Boolean).join('. ') || undefined;

  return (
    <div className="text-chat-foreground-faint flex min-w-0 items-center">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            ref={triggerRef}
            data-native-chat-model-picker=""
            onPointerEnter={preloadModels}
            onFocus={preloadModels}
            aria-label={accessibleName}
            aria-description={ariaDescription}
            tooltip={pendingSwitchHint || '选择模型 · ' + accessibleName}
            aria-disabled={state.switching || undefined}
            className="max-w-72"
            onClick={(event) => {
              if (state.switching) {
                event.preventDefault();
              }
            }}
            onKeyDown={(event) => {
              if (state.switching) {
                if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
                  event.preventDefault();
                }
                return;
              }
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setOpen(true);
              }
            }}
          >
            <span data-composer-label className="-mx-0.5 flex min-w-0 items-center gap-1">
              {state.available.length > 0 ? (
                <span data-agent-icon={targetAgent} aria-hidden className="inline-flex shrink-0">
                  <AgentIcon agent={targetAgent} size={12} />
                </span>
              ) : null}
              <span className="text-chat-foreground truncate">
                {modelLabel}
              </span>
              {options.pill ? <span className="shrink-0">{options.pill}</span> : null}
              <ChevronDown className="size-3 shrink-0" />
            </span>
            <span
              data-composer-compact-icon
              aria-hidden
              className="-mx-0.5 hidden size-3.5 shrink-0"
            >
              <span className="grid size-full place-items-center">
                <AgentIcon agent={state.available.length ? targetAgent : null} size={14} className="size-3.5" />
              </span>
            </span>
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          side="top"
          collisionPadding={8}
          className="flex w-[min(26rem,var(--radix-popover-content-available-width))] max-w-(--radix-popover-content-available-width) flex-col"
          onOpenAutoFocus={(event) => {
            const content = event.currentTarget;
            if (!(content instanceof HTMLElement)) {
              return;
            }
            const search = content.querySelector<HTMLElement>('[cmdk-input]');
            if (search) {
              event.preventDefault();
              search.focus({ preventScroll: true });
            }
          }}
          onKeyDown={(event) => {
            if (
              event.key === 'Escape' &&
              !(event.target instanceof HTMLInputElement) &&
              event.target instanceof Node &&
              event.currentTarget.contains(event.target)
            ) {
              setOpen(false);
            }
          }}
          onEscapeKeyDown={() => {
            escaped.current = true;
          }}
          onCloseAutoFocus={(event) => {
            if (pickedCloseRef.current) {
              event.preventDefault();
              focusComposer?.();
            } else if (escaped.current) {
              event.preventDefault();
              triggerRef.current?.focus({ preventScroll: true });
            }
            pickedCloseRef.current = false;
            escaped.current = false;
          }}
        >
          {open ? (
            <HarnessSwitcherPopover
              loadingFallback={<div className="h-[292px]" aria-busy="true" />}
              state={state}
              actions={actions}
              onClose={(picked) => {
                if (picked) pickedCloseRef.current = true;
                setOpen(false);
              }}
            />
          ) : null}
        </PopoverContent>
      </Popover>
    </div>
  );
}
