import * as React from 'react';
import * as PopoverPrimitive from 'radix-ui/popover';
import { cva } from 'class-variance-authority';

import { cn } from '@/lib/class-names';

const FLOATING_SHADOW = 'shadow-floating';
const MENU_SURFACE_CLASS = 'work-menu';

const popoverToneVariants = cva('', {
  variants: {
    tone: {
      default: cn(
        'overflow-hidden rounded-md border border-floating-border bg-floating-surface text-popover-foreground backdrop-blur-2xl',
        FLOATING_SHADOW,
      ),
      inverted:
        'overflow-visible rounded-lg bg-foreground p-2.5 text-xs text-background shadow-floating',
      menu: cn('overflow-hidden', MENU_SURFACE_CLASS),
      panel:
        'overflow-hidden rounded-[10px] border border-panel-border bg-panel-surface p-0 text-popover-foreground [--foreground:var(--popover-foreground)] shadow-floating',
    },
  },
});

function Popover(props: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}

function PopoverTrigger(props: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

function PopoverAnchor(props: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
}

function PopoverContent({
  className,
  align = 'center',
  sideOffset = 4,
  tone = 'default',
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content> & {
  tone?: 'default' | 'inverted' | 'menu' | 'panel';
}) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'z-[60] origin-(--radix-popover-content-transform-origin) outline-none',
          popoverToneVariants({ tone }),
          className,
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  );
}

function PopoverArrow({
  className,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Arrow>) {
  return (
    <PopoverPrimitive.Arrow
      data-slot="popover-arrow"
      className={cn('fill-popover', className)}
      {...props}
    />
  );
}

export { Popover, PopoverAnchor, PopoverArrow, PopoverContent, PopoverTrigger };
