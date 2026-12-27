import { useState, type ReactNode } from 'react';
import { Input } from '@/chat/ui/input';
import { Clock, Info } from 'lucide-react';
import { Button } from '@/chat/ui/button';

export const labelStyle = 'text-xs font-medium text-muted-foreground';
export const controlStyle =
  'flex h-8 w-full min-w-0 items-center gap-2 rounded-md border border-input bg-background px-2 text-[13px] outline-none transition-[color,box-shadow] focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/50 disabled:opacity-50 aria-invalid:border-destructive dark:bg-input/30';
export function Field({
  label,
  children,
  help,
  sub = false,
}: {
  label: string;
  children: ReactNode;
  help?: string;
  sub?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className={sub ? 'text-muted-foreground text-xs' : labelStyle}>
        {help ? (
          <span className="inline-flex items-center gap-1">
            {label}
            <Button
              variant="ghost-muted"
              size="icon-xs"
              type="button"
              tooltip={help}
              aria-label={label + '帮助'}
              className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 size-3.5 rounded-sm outline-none focus-visible:ring-[3px]"
            >
              <Info className="size-3.5" />
            </Button>
          </span>
        ) : (
          label
        )}
      </div>
      {children}
    </div>
  );
}
function TimeDigit({ value, hour = false, commit }: { value: number; hour?: boolean; commit: (n: number) => void }) {
  const [draft, edit] = useState<string | null>(null),
    min = hour ? 1 : 0,
    max = hour ? 12 : 59;
  const display = (n: number) => (hour ? String(n) : String(n).padStart(2, '0'));
  const clamp = (text: string) => Math.max(min, Math.min(max, Number(text)));
  return (
    <Input
      surface="embedded"
      type="text"
      inputMode="numeric"
      autoComplete="off"
      spellCheck={false}
      aria-label={hour ? '小时' : '分钟'}
      value={draft ?? display(value)}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => {
        if (draft !== null) commit(clamp(draft));
        edit(null);
      }}
      onChange={(event) => {
        const next = event.target.value.replace(/\D/g, '').slice(0, 2);
        if (next.length === 2) {
          commit(clamp(next));
          edit(null);
        } else edit(next);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const n = draft ? clamp(draft) : value;
          const next = e.key === 'ArrowUp' ? (n >= max ? min : n + 1) : n <= min ? max : n - 1;
          commit(next);
          edit(null);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      className="text-foreground selection:bg-primary/20 focus-visible:bg-accent/50 h-7 w-9 rounded-sm border-0 bg-transparent p-0 text-center text-sm tracking-wide tabular-nums outline-none"
    />
  );
}
export function TimeField({ time, minuteOnly, change }: { time: string; minuteOnly: boolean; change: (time: string) => void }) {
  const hour = Number(time.slice(0, 2)),
    minute = Number(time.slice(3)),
    period = hour >= 12 ? 'PM' : 'AM';
  const send = (h: number, m: number) => change(String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0'));
  return (
    <div className={controlStyle}>
      <Clock className="text-muted-foreground size-4 shrink-0" />
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {!minuteOnly && <TimeDigit hour value={hour % 12 || 12} commit={(n) => send((n % 12) + (hour >= 12 ? 12 : 0), minute)} />}
        <span aria-hidden className="text-muted-foreground text-sm select-none">
          :
        </span>
        <TimeDigit value={minute} commit={(m) => send(hour, m)} />
        {!minuteOnly && (
          <Button
            variant="ghost-muted"
            size="icon-xs"
            type="button"
            aria-label={'上午或下午 ' + period}
            aria-pressed={period === 'PM'}
            onClick={() => send((hour + 12) % 24, minute)}
            className="text-muted-foreground hover:bg-accent/60 hover:text-foreground focus-visible:bg-accent/60 focus-visible:text-foreground ml-auto h-7 w-auto shrink-0 rounded-sm px-2 text-sm font-medium transition-colors outline-none"
          >
            {period}
          </Button>
        )}
      </div>
    </div>
  );
}
