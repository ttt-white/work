import { useChatExtension } from '../../chat/lib/chat-extension';
import { Input } from '@/chat/ui/input';
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Check, CornerDownRight, ListEnd, LoaderCircle, Mic, PencilRuler, Plus, Square, X } from 'lucide-react';

import { ComposerToolbar, type ComposerControl } from '@/chat/features/composer/components/composer-toolbar';
import { ContextUsageRing } from '@/chat/features/agents/components/context-usage-ring';
import { PermissionPicker, SessionOptionPickers } from '@/chat/features/agents/components/options';
import type { SteerChordPreview } from '@/chat/features/composer/lib/steer-chord-preview';
import type { ComposerDictation } from '@/chat/features/composer/lib/use-composer-dictation';
import { sendBlock, useChat } from '@/chat/store';
import { Button } from '@/chat/ui/button';

function AttachButton({ onAttach }: { onAttach: () => void }) {
  return (
    <Button
      type="button"
      variant="chat-ghost"
      size="icon-toolbar"
      aria-label="添加附件"
      onClick={onAttach}
      className="pointer-coarse:size-11"
    >
      <Plus className="size-4" />
    </Button>
  );
}

function DictationButton({ dictation }: { dictation: ComposerDictation }) {
  const { view, unavailable, hold, start, finish, toggle } = dictation;
  const label = view ? '停止听写' : hold ? '按住听写' : '开始听写';
  return (
    <Button
      type="button"
      variant={view ? 'secondary' : 'chat-ghost'}
      size="icon-toolbar"
      data-dictation-button=""
      aria-label={label}
      tooltip={unavailable || label}
      shortcut={unavailable ? undefined : 'dictation'}
      aria-description={unavailable || undefined}
      disabled={!!unavailable}
      onClick={hold ? undefined : toggle}
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (!hold || event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        start();
      }}
      onPointerUp={(event) => {
        if (hold && event.isPrimary && event.button === 0) finish();
      }}
      onPointerCancel={() => {
        if (hold) finish();
      }}
      onPointerLeave={(event) => {
        if (hold && event.buttons === 1) finish();
      }}
      className="pointer-coarse:size-11"
    >
      {view ? <Square className="size-3.5 fill-current" /> : <Mic className="size-4" />}
    </Button>
  );
}

export function DictationIndicator({ dictation }: { dictation: ComposerDictation }) {
  const { view, cancel, finish } = dictation;
  const [seconds, setSeconds] = useState(0);
  const phase = view?.phase;
  useEffect(() => {
    if (phase !== 'listening') return;
    const start = performance.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((performance.now() - start) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [phase]);
  if (!view) return null;
  const stopping = phase === 'stopping';
  const status = view.queued
    ? '听写完成后发送'
    : stopping
      ? '正在完成听写…'
      : phase === 'starting'
        ? '正在启动听写…'
        : '正在聆听…';
  return (
    <div
      data-dictation-pill=""
      className="border-border bg-popover/95 text-popover-foreground shadow-floating absolute bottom-full left-1/2 mb-2 flex h-10 w-[min(440px,100%)] -translate-x-1/2 items-center gap-2 rounded-full border px-2 text-[13px] backdrop-blur"
      onMouseDown={(event) => event.preventDefault()}
    >
      <Button
        type="button"
        variant="ghost-muted"
        size="icon-round-compact"
        aria-label="取消听写"
        tooltip="取消听写 (Esc)"
        aria-keyshortcuts="Escape"
        onClick={cancel}
      >
        <X />
      </Button>
      {phase === 'listening' ? (
        <Mic className="size-4 shrink-0" />
      ) : (
        <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" />
      )}
      <span role="status" className="text-muted-foreground min-w-0 flex-1 truncate">
        {phase === 'listening' && view.preview ? (
          <span className="flex justify-end overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_24px)] whitespace-nowrap">
            <span className="shrink-0">{view.preview}</span>
          </span>
        ) : (
          status
        )}
      </span>
      <span className="text-muted-foreground text-xs tabular-nums">
        {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
      </span>
      <Button type="button" size="icon-round-compact" aria-label="完成听写" disabled={stopping} onClick={finish}>
        <Check strokeWidth={2.5} />
      </Button>
    </div>
  );
}

function ModeChip({
  label,
  exitLabel,
  onExit,
  disabled,
}: {
  label: string;
  exitLabel: string;
  onExit: () => void;
  disabled?: boolean | undefined;
}) {
  return (
    <Button
      type="button"
      variant="secondary"
      size="xs"
      tooltip
      aria-label={exitLabel}
      onClick={onExit}
      disabled={disabled}
      className="group/mode-chip"
    >
      <PencilRuler aria-hidden className="group-hover/mode-chip:hidden group-focus-visible/mode-chip:hidden" />
      <X aria-hidden className="hidden group-hover/mode-chip:block group-focus-visible/mode-chip:block" />
      <span data-composer-label>{label}</span>
    </Button>
  );
}

export function ComposerActions({
  dictation,
  focusComposer,
  steerPreview = null,
  onSteerPreview,
}: {
  dictation: ComposerDictation;
  focusComposer: () => void;
  steerPreview?: SteerChordPreview | null | undefined;
  onSteerPreview?: (() => void) | undefined;
}) {
  const { state, actions } = useChat();
  const extension = useChatExtension();
  const fileRef = useRef<HTMLInputElement>(null);
  const hasDraft = !!dictation.view || state.draft.trim() !== '' || state.attachments.length > 0;
  const stops = state.isWorking && (extension ? !!extension.stop : !hasDraft);
  const blocked = sendBlock(state);
  const sendDisabled = stops ? state.isStopping : !hasDraft || !!blocked;
  const handleCriticalAction = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.detail > 1) {
      return;
    }
    if (stops) {
      actions.stop();
    } else {
      dictation.send();
    }
  };
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);
  const showPreview = !extension && steerPreview !== null && (steerPreview === 'steer-queued' || !sendDisabled);
  const sendLabel = stops ? (state.isStopping ? '正在停止…' : '停止生成') : '发送';
  const sendHint =
    !stops && state.isWorking && hasDraft && !state.pendingSwitch
      ? isMac
        ? '⌘ Enter 中断并发送'
        : 'Ctrl+Enter 中断并发送'
      : null;

  const attach = (
    <>
      <AttachButton
        onAttach={() => {
          fileRef.current?.click();
        }}
      />
      <Input
        surface="plain"
        ref={fileRef}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/webp,image/gif,text/*,.md,.json,.csv,.ts,.tsx,.js,.jsx,.go,.css,.html"
        className="hidden"
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          if (files.length > 0) {
            void actions.addFiles(files);
          }
          event.currentTarget.value = '';
        }}
      />
    </>
  );

  const targetAgent = state.pendingSwitch ?? state.activeAgent;
  const showPermissions = state.agents[targetAgent].permissionModes.length > 1;
  const left: ComposerControl[] = [
    { id: 'attach', priority: 6, content: attach },
    ...(showPermissions
      ? [
          {
            id: 'permissions',
            priority: 5,
            content: <PermissionPicker agent={targetAgent} />,
          },
        ]
      : []),
    ...(state.interactionMode === 'plan'
      ? [
          {
            id: 'plan',
            priority: 4,
            content: (
              <ModeChip
                label="计划"
                exitLabel="退出计划模式"
                onExit={() => {
                  actions.setOption('interactionMode', 'default');
                  focusComposer();
                }}
              />
            ),
            overflow: (close: () => void) => (
              <ModeChip
                label="计划"
                exitLabel="退出计划模式"
                onExit={() => {
                  actions.setOption('interactionMode', 'default');
                  focusComposer();
                  close();
                }}
              />
            ),
          },
        ]
      : []),
  ];

  const right: ComposerControl[] = [
    { id: 'model', content: <SessionOptionPickers focusComposer={focusComposer} /> },
    { id: 'context', priority: 0, content: <ContextUsageRing /> },
    ...(dictation.enabled ? [{ id: 'dictation', priority: 2, content: <DictationButton dictation={dictation} /> }] : []),
  ];

  const primary = showPreview ? (
    <Button
      type="button"
      variant="composer-primary"
      size="icon-round"
      data-native-chat-steer-preview={steerPreview}
      aria-label={steerPreview === 'steer-queued' ? '立即发送队首消息' : '中断并发送'}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        if (event.detail <= 1) {
          onSteerPreview?.();
        }
      }}
    >
      {steerPreview === 'queue' ? <ListEnd className="size-4" /> : <CornerDownRight className="size-4" />}
    </Button>
  ) : (
    <span className="inline-flex">
      <Button
        type="button"
        variant={stops ? 'composer-secondary' : 'composer-primary'}
        size="icon-round"
        data-native-chat-critical-action={stops ? 'stop' : undefined}
        aria-label={sendLabel}
        tooltip={stops ? sendLabel : (blocked ?? sendHint ?? '发送 (Enter)')}
        aria-description={stops ? undefined : (blocked ?? undefined)}
        disabled={sendDisabled}
        onMouseDown={(event) => {
          event.preventDefault();
          const button = event.currentTarget;
          const focusedChat = button.ownerDocument.activeElement
            ?.closest('[data-native-chat-prompt-editor]')
            ?.closest('[data-native-chat-root]');
          if (event.button === 0 && focusedChat && !focusedChat.contains(button)) {
            focusComposer();
          }
        }}
        onClick={handleCriticalAction}
      >
        {stops ? <Square className="size-3.5 fill-current" /> : <ArrowUp className="size-4" />}
      </Button>
    </span>
  );

  return extension ? (
    <div className="flex w-full min-w-0 items-end gap-2">
      <div className="min-w-0 flex-1">{extension.toolbar}</div>
      <div className="shrink-0">{primary}</div>
    </div>
  ) : (
    <ComposerToolbar left={left} right={right} primary={primary} />
  );
}
