import type { ComponentProps } from 'react';
import { cn } from '@/lib/class-names';

export function Badge({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      data-slot="badge"
      className={cn(
        'bg-muted text-muted-foreground inline-flex min-h-4 max-w-full items-center gap-1 rounded px-1.5 py-px text-[11px] leading-4 wrap-anywhere [&>svg]:size-3 [&>svg]:shrink-0',
        className,
      )}
      {...props}
    />
  );
}
