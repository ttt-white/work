import { Button } from '@/chat/ui/button';
import { useState } from 'react';

import { useChat } from '@/chat/store';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { Progress } from '@/chat/ui/progress';
import { cn } from '@/lib/class-names';

const RING_SIZE = 16;
const RING_STROKE = 2;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function formatTokenCount(tokens: number): string {
  if (tokens >= 1000) {
    const value = Math.round(tokens / 100) / 10;
    return `${value % 1 === 0 ? value.toFixed(0) : value.toFixed(1)}k`;
  }
  return String(tokens);
}

export function ContextUsageRing() {
  const { state } = useChat();

  const agent = state.pendingSwitch ?? state.activeAgent;
  const activeModelId = state.selections[agent]?.model;
  const activeModel = state.agents[agent]?.models.find((m) => m.value === activeModelId);
  const usedTokens = state.usage?.tokens ?? 0;
  const contextWindow = state.usage?.window || activeModel?.contextWindow || 200_000;
  return <UsageRing usedTokens={usedTokens} contextWindow={contextWindow} />;
}
export function UsageRing({ usedTokens, contextWindow }: { usedTokens: number; contextWindow: number }) {
  const [open, setOpen] = useState(false);
  const percentage = contextWindow ? Math.min(100, (usedTokens / contextWindow) * 100) : 0;
  const critical = percentage >= 80;
  const tokens = contextWindow
    ? {
        used: formatTokenCount(usedTokens),
        window: formatTokenCount(contextWindow),
      }
    : null;
  const percent = String(Math.round(percentage * 10) / 10);
  const label = tokens ? `上下文 ${tokens.used}/${tokens.window} token，已用 ${percent}%` : `上下文已用 ${percent}%`;
  return (
    <div className="flex" onContextMenu={() => setOpen(false)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="plain"
            type="button"
            aria-label={label}
            tooltip={!open && label}
            data-native-chat-context-usage={percentage}
            className={cn(
              'text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring flex size-7 items-center justify-center rounded-md outline-none focus-visible:ring-2 pointer-coarse:size-11',
              critical && 'text-destructive',
            )}
            onMouseDown={(event) => event.preventDefault()}
          >
            <svg
              width={RING_SIZE}
              height={RING_SIZE}
              viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
              aria-hidden="true"
              className="-rotate-90"
            >
              <circle
                cx={RING_SIZE / 2}
                cy={RING_SIZE / 2}
                r={RING_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth={RING_STROKE}
                className="opacity-25"
              />
              <circle
                cx={RING_SIZE / 2}
                cy={RING_SIZE / 2}
                r={RING_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth={RING_STROKE}
                strokeLinecap="round"
                strokeDasharray={RING_CIRCUMFERENCE}
                strokeDashoffset={RING_CIRCUMFERENCE * (1 - percentage / 100)}
              />
            </svg>
          </Button>
        </PopoverTrigger>
        <PopoverContent
          aria-label={label}
          side="top"
          align="end"
          sideOffset={8}
          className="w-72"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <div className="p-4">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="text-foreground font-medium">上下文</span>
              <span className="text-muted-foreground tabular-nums">
                {tokens ? `${tokens.used}/${tokens.window} (${percent}%)` : `${percent}%`}
              </span>
            </div>
            {percentage > 0 && <Progress value={percentage} aria-label={label} className="mt-2 h-1.5" />}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
