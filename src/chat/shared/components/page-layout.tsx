import type { ComponentProps } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';

export const pageSurface = 'work-panel rounded-(--shell-card-radius) border border-(--work-divider) bg-clip-padding';
export const automationPageHeader = 'h-11 gap-2 px-(--rail-page-gutter) @max-[40rem]:px-4';
export const pageCard = 'rounded-xl border border-(--work-divider) bg-card text-foreground';

export function PageHeader({ className, divided = true, ...props }: ComponentProps<'header'> & { divided?: boolean }) {
  return (
    <header
      className={cn(
        'flex h-11 shrink-0 items-center justify-between gap-2 border-b px-4 text-[13px] transition-colors',
        divided ? 'border-(--work-divider)' : 'border-transparent',
        className,
      )}
      {...props}
    />
  );
}

export function ClosePageButton({ label, close }: { label: string; close: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost-muted"
      size="icon-sm"
      className="size-7"
      aria-label={label}
      tooltip={label + ' (Esc)'}
      tooltipSide="bottom"
      aria-keyshortcuts="Escape"
      onClick={close}
    >
      <X data-icon="inline-start" />
    </Button>
  );
}
