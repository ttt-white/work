import * as React from 'react';
import { cn } from '@/lib/class-names';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform);

function KeyCap({ label, className }: { label: React.ReactNode; className?: string | undefined }) {
  return (
    <kbd
      className={cn(
        'border-border/80 bg-secondary/70 text-muted-foreground inline-flex min-w-5 items-center justify-center rounded border px-1.5 py-0.5 font-sans text-xs font-medium shadow-sm',
        className,
      )}
    >
      {label}
    </kbd>
  );
}

export function ShortcutKeyCombo({
  keys,
  className,
  keyCapClassName,
  size = 'default',
}: {
  keys: readonly string[];
  className?: string | undefined;
  keyCapClassName?: string | undefined;
  size?: 'default' | 'compact' | undefined;
}) {
  return (
    <span className={cn('inline-flex items-center gap-1', className)}>
      {keys.map((key, index) => (
        <React.Fragment key={`${key}-${index}`}>
          <KeyCap
            label={key}
            className={cn(size === 'compact' && 'min-w-0 px-1 py-0 text-[10px] leading-4 shadow-none', keyCapClassName)}
          />
          {!IS_MAC && index < keys.length - 1 ? <span className="text-[10px] opacity-65">+</span> : null}
        </React.Fragment>
      ))}
    </span>
  );
}
