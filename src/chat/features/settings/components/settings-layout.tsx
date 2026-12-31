import { pageCard } from '../../../shared/components/page-layout';
import { Button } from '@/chat/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/chat/ui/collapsible';
import { Switch } from '@/chat/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/chat/ui/toggle-group';
import { cn } from '@/lib/class-names';
import { ChevronDown } from 'lucide-react';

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
  scrollArea,
  children,
}: {
  id?: string;
  title: string;
  action?: React.ReactNode;
  scrollArea?: { label: string; ref?: React.Ref<HTMLDivElement> };
  children: React.ReactNode;
}) {
  return (
    <section
      data-settings-card=""
      id={id}
      tabIndex={id ? -1 : undefined}
      className={cn('outline-none', scrollArea ? 'flex h-full flex-col gap-2' : 'space-y-2')}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h3 className="text-foreground text-sm font-semibold">{title}</h3>
        {action}
      </div>
      <div
        ref={scrollArea?.ref}
        role={scrollArea ? 'region' : undefined}
        aria-label={scrollArea?.label}
        tabIndex={scrollArea ? 0 : undefined}
        className={cn(
          pageCard,
          '@container/settings divide-y divide-(--work-divider)',
          scrollArea ? 'scrollbar-sleek min-h-0 overflow-y-auto overscroll-contain' : 'overflow-hidden',
        )}
      >
        {children}
      </div>
    </section>
  );
}

export function SettingsRow({
  title,
  description,
  icon,
  control,
  wideControl,
  onClick,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  control?: React.ReactNode;
  wideControl?: boolean;
  onClick?: () => void;
}) {
  const Tag = onClick ? Button : 'div';
  return (
    <Tag
      {...(onClick ? { type: 'button' as const, variant: 'plain' as const, onClick } : {})}
      className={cn(
        'flex min-h-12 w-full items-center justify-between gap-3 px-4 py-3 text-left @max-[22rem]/settings:flex-wrap @max-[22rem]/settings:gap-2',
        wideControl && '@max-[26rem]/settings:flex-wrap @max-[26rem]/settings:gap-2',
        onClick && 'cursor-pointer transition-colors hover:bg-(--work-hover)',
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 @max-[22rem]/settings:basis-48">
        {icon ? <span className="text-muted-foreground shrink-0">{icon}</span> : null}
        <div className="min-w-0 flex-1">
          <div className="work-section-title wrap-anywhere">{title}</div>
          {description ? (
            <div className="text-muted-foreground mt-0.5 text-xs leading-normal wrap-anywhere">{description}</div>
          ) : null}
        </div>
      </div>
      {control ? (
        <div
          className={cn(
            'flex max-w-full shrink-0 items-center gap-2',
            wideControl && 'w-48 flex-col @max-[26rem]/settings:w-full',
          )}
        >
          {control}
        </div>
      ) : null}
    </Tag>
  );
}

export function SettingsChoiceRow<T extends string>({
  title,
  description,
  value,
  options,
  onChange,
  children,
}: {
  title: string;
  description: React.ReactNode;
  value: T;
  options: Record<T, string>;
  onChange: (value: T) => void;
  children?: React.ReactNode;
}) {
  const keys = Object.keys(options) as T[];
  return (
    <SettingsRow
      wideControl
      title={title}
      description={description}
      control={
        <>
          <ToggleGroup
            type="single"
            variant="segmented-card"
            size="xs"
            spacing={1}
            aria-label={title}
            value={value}
            onValueChange={(next) => {
              const choice = keys.find((key) => key === next);
              if (choice) onChange(choice);
            }}
            className="auto-cols-[minmax(max-content,1fr)] grid-flow-col grid-cols-none"
          >
            {keys.map((key) => (
              <ToggleGroupItem key={key} value={key}>
                {options[key]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {children}
        </>
      }
    />
  );
}

export function SettingsDisclosure({
  title,
  description,
  summary,
  defaultOpen,
  children,
}: {
  title: string;
  description?: string;
  summary: React.ReactNode;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Collapsible defaultOpen={defaultOpen}>
      <CollapsibleTrigger variant="full-bleed-row" className="min-h-10 gap-3 px-3">
        <span className="min-w-0 flex-1">
          <span className="work-section-title block wrap-anywhere">{title}</span>
          {description && (
            <span className="text-muted-foreground mt-0.5 block text-xs leading-normal font-normal wrap-anywhere">
              {description}
            </span>
          )}
        </span>
        <span className="text-muted-foreground flex shrink-0 items-center gap-2 text-xs font-normal">
          <span className="flex items-center gap-1.5 group-data-[state=open]:hidden">{summary}</span>
          <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" />
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-3 px-3 pt-1 pb-3">{children}</CollapsibleContent>
    </Collapsible>
  );
}
