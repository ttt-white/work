import * as React from 'react';
import { Command as CommandPrimitive } from 'cmdk';
import { SearchIcon } from 'lucide-react';

import { cn } from '@/lib/class-names';

const COMMAND_ITEM_BASE_CLASS =
  'relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*="size-"])]:size-4';

type CommandDensity = 'default' | 'menu' | 'model' | 'switcher' | 'card' | 'workspace';
type CommandSurface = 'default' | 'inline' | 'menu';

function commandClassName(surface: CommandSurface = 'default', density: CommandDensity = 'default'): string {
  return cn(
    'flex h-full w-full flex-col overflow-hidden rounded-md outline-none',
    surface === 'default' && 'bg-popover text-popover-foreground',
    surface === 'inline' && 'bg-transparent text-foreground',
    surface === 'menu' && 'rounded-none bg-transparent text-foreground',
    density === 'menu' && '[&_[cmdk-item]]:py-[4px] [&_[cmdk-item]]:text-[12px]',
    density === 'workspace' &&
      'h-auto max-h-(--radix-popover-content-available-height) [&_[cmdk-group-heading]]:flex [&_[cmdk-group-heading]]:h-8 [&_[cmdk-group-heading]]:snap-start [&_[cmdk-group-heading]]:items-center [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-item]]:min-h-8 [&_[cmdk-item]]:snap-start [&_[cmdk-item]]:cursor-pointer [&_[cmdk-item]]:rounded-md [&_[cmdk-item]]:text-[13px]',
    density === 'model' &&
      '[&_[cmdk-group]]:p-1 [&_[cmdk-item]]:h-8 [&_[cmdk-item]]:rounded-md [&_[cmdk-item]]:px-2 [&_[cmdk-item]]:py-0 [&_[cmdk-item]]:text-[13px]',
    density === 'switcher' &&
      'rounded-none [&_[cmdk-group]]:p-0 [&_[cmdk-item]]:h-9 [&_[cmdk-item]]:cursor-pointer [&_[cmdk-item]]:gap-2 [&_[cmdk-item]]:rounded-none [&_[cmdk-item]]:px-2.5 [&_[cmdk-item]]:py-0 [&_[cmdk-item]]:text-[13px] [&_[cmdk-item]]:leading-[18.57px]',
    density === 'card' &&
      'rounded-[12px] border border-border [&_[cmdk-group]]:p-0 [&_[cmdk-item]]:h-9 [&_[cmdk-item]]:gap-2.5 [&_[cmdk-item]]:rounded-[7px] [&_[cmdk-item]]:px-2.5 [&_[cmdk-item]]:py-0',
  );
}

export function Command({
  className,
  surface,
  density,
  ...props
}: React.ComponentProps<typeof CommandPrimitive> & {
  surface?: CommandSurface | undefined;
  density?: CommandDensity | undefined;
}) {
  return <CommandPrimitive data-slot="command" className={cn(commandClassName(surface, density), className)} {...props} />;
}

export function CommandInput({
  className,
  wrapperClassName,
  iconClassName,
  variant = 'default',
  leading,
  trailing,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Input> & {
  wrapperClassName?: string | undefined;
  iconClassName?: string | undefined;
  variant?: 'default' | 'menu' | 'pill' | 'switcher' | 'picker' | undefined;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
}) {
  return (
    <div
      data-cmdk-input-wrapper=""
      className={cn(
        variant === 'switcher'
          ? 'border-border flex h-[38px] shrink-0 items-center gap-2 border-b bg-transparent px-[11px] py-0'
          : cn(
              'bg-muted/30 flex items-center px-2.5 py-0',
              variant === 'default' && 'border-border h-8 border-b',
              variant === 'menu' && 'border-menu-separator h-8 border-b bg-transparent px-2.5 py-0',
              variant === 'pill' &&
                'bg-muted/70 focus-within:border-border focus-within:bg-background h-8 rounded-md border border-transparent px-2.5 py-0 transition-[background-color,border-color]',
              variant === 'picker' && 'border-border h-8 border-b px-2.5 py-0',
            ),
        wrapperClassName,
      )}
    >
      <SearchIcon
        className={cn(
          'mr-2 h-4 w-4 shrink-0 opacity-50',
          variant === 'menu' && 'hidden',
          variant === 'pill' && 'text-muted-foreground mr-2 size-3.5 opacity-70',
          variant === 'switcher' && 'mr-0 size-3.5 opacity-50',
          variant === 'picker' && 'text-muted-foreground size-3.5 opacity-100',
          iconClassName,
        )}
      />
      {leading}
      <CommandPrimitive.Input
        data-slot="command-input"
        className={cn(
          'text-form placeholder:text-muted-foreground flex h-full w-full min-w-0 rounded-md bg-transparent py-1 text-ellipsis outline-none placeholder:text-ellipsis disabled:cursor-not-allowed disabled:opacity-50',
          variant === 'menu' && 'h-8 py-0 text-[13px]',
          (variant === 'pill' || variant === 'picker') && 'h-full py-0 text-[13px]',
          variant === 'switcher' && 'h-9 flex-1 rounded-none py-0 text-[13px] leading-[18.57px]',
          className,
        )}
        {...props}
      />
      {trailing}
    </div>
  );
}

export function CommandList({
  className,
  animateHeight = false,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.List> & {
  animateHeight?: boolean | undefined;
}) {
  return (
    <CommandPrimitive.List
      data-slot="command-list"
      className={cn(
        'scrollbar-sleek max-h-[min(400px,60vh)] scroll-pt-4 scroll-pb-4 overflow-x-hidden overflow-y-auto',
        animateHeight &&
          'h-[min(var(--cmdk-list-height),400px,60vh)] transition-[height] duration-150 ease-out motion-reduce:transition-none',
        className,
      )}
      {...props}
    />
  );
}

export function CommandEmpty({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return (
    <CommandPrimitive.Empty
      data-slot="command-empty"
      className={cn('text-muted-foreground py-6 text-center text-sm', className)}
      {...props}
    />
  );
}

export function CommandGroup({
  className,
  variant = 'default',
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Group> & {
  variant?: 'default' | 'menu' | undefined;
}) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(
        'text-foreground [&_[cmdk-group-heading]]:text-muted-foreground overflow-hidden',
        variant === 'menu'
          ? '[&_[cmdk-group-heading]]:text-2xs p-0 [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-[5px] [&_[cmdk-group-heading]]:pb-[3px] [&_[cmdk-group-heading]]:font-semibold'
          : 'p-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium',
        className,
      )}
      {...props}
    />
  );
}

export function CommandItem({
  className,
  selection = 'default',
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Item> & {
  selection?: 'default' | 'palette' | 'menu' | undefined;
}) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        COMMAND_ITEM_BASE_CLASS,
        selection === 'palette' && 'jump-palette-item',
        selection === 'menu' &&
          'data-[selected=true]:text-popover-foreground data-[selected=true]:bg-black/8 dark:data-[selected=true]:bg-white/14',
        className,
      )}
      {...props}
    />
  );
}
