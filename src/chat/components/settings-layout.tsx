import { pageCard } from './page-layout';
import { Button } from '@/chat/ui/button';
import { Switch } from '@/chat/ui/switch';
import { cn } from '@/lib/class-names';

export function SettingsToggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return <Switch disabled={disabled ?? false} checked={checked} aria-label={label} onCheckedChange={onChange} />;
}

export function SettingsCard({
  id,
  title,
  action,
  children,
}: {
  id?: string;
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section id={id} tabIndex={id ? -1 : undefined} className="space-y-2 outline-none">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-foreground text-sm font-semibold">{title}</h3>
        {action}
      </div>
      <div className={cn(pageCard, '@container/settings divide-y divide-(--work-divider) overflow-hidden')}>{children}</div>
    </section>
  );
}

export function SettingsRow({
  title,
  description,
  icon,
  control,
  onClick,
}: {
  title: string;
  description?: string;
  icon?: React.ReactNode;
  control?: React.ReactNode;
  onClick?: () => void;
}) {
  const Tag = onClick ? Button : 'div';
  return (
    <Tag
      {...(onClick ? { type: 'button' as const, variant: 'plain' as const, onClick } : {})}
      className={cn(
        'flex min-h-10 w-full items-center justify-between gap-3 px-3 py-2 text-left @max-[22rem]/settings:flex-wrap @max-[22rem]/settings:gap-2',
        onClick && 'hover:bg-(--work-hover) cursor-pointer transition-colors',
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 @max-[22rem]/settings:basis-48">
        {icon ? <span className="text-muted-foreground shrink-0">{icon}</span> : null}
        <div className="min-w-0 flex-1">
          <div className="work-section-title wrap-anywhere">{title}</div>
          {description ? (
            <div className="text-muted-foreground mt-0.5 text-xs leading-[18px] wrap-anywhere">{description}</div>
          ) : null}
        </div>
      </div>
      {control ? <div className="flex max-w-full shrink-0 items-center gap-2">{control}</div> : null}
    </Tag>
  );
}
