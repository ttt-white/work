import { AlertCircle, Info, X } from 'lucide-react';

import { useChat } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';

// ---------------------------------------------------------------------------
// Notices
// ---------------------------------------------------------------------------

export function ComposerNotices({ className }: { className?: string | undefined }) {
  const { state, actions } = useChat();
  const notices = state.notices;
  if (notices.length === 0) {
    return <ul aria-live="polite" className={className} />;
  }
  const ordered = [...notices].sort((a, b) => Number(b.kind === 'error') - Number(a.kind === 'error'));
  return (
    <ul
      aria-live="polite"
      className={cn(
        'divide-border border-border bg-card text-card-foreground divide-y overflow-hidden rounded-md border text-xs',
        ordered[0]?.kind === 'error' && 'border-destructive/30',
        className,
      )}
    >
      {ordered.map((notice) => {
        const isError = notice.kind === 'error';
        const Icon = isError ? AlertCircle : Info;
        return (
          <li key={notice.id} data-notice-kind={notice.kind} className={cn(isError && 'bg-destructive/5')}>
            <div className="flex items-start gap-2 px-2.5 py-1.5">
              <Icon
                aria-hidden
                className={cn('mt-0.5 size-3.5 shrink-0', isError ? 'text-destructive' : 'text-muted-foreground')}
              />
              <p
                className={cn(
                  'min-w-0 flex-1 py-px leading-5 [overflow-wrap:anywhere] select-text',
                  isError ? 'text-foreground' : 'text-muted-foreground',
                )}
              >
                {notice.text}
              </p>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="关闭提示"
                onClick={() => actions.dismissNotice(notice.id)}
              >
                <X />
              </Button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
