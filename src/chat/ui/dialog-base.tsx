import type { ComponentProps } from 'react';
import * as Primitive from 'radix-ui/dialog';
import { cn } from '@/lib/class-names';

export * from 'radix-ui/dialog';

// Custom editors keep their layout, focus guards and z-order while sharing
// the same viewport, input-method and text rules as the standard dialog.
export function Content({ className, onEscapeKeyDown, ...props }: ComponentProps<typeof Primitive.Content>) {
  return (
    <Primitive.Content
      data-slot="dialog-content"
      className={cn(
        'scrollbar-sleek max-h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain',
        className,
      )}
      {...props}
      onEscapeKeyDown={(event) => {
        if (event.isComposing || event.keyCode === 229) event.preventDefault();
        else onEscapeKeyDown?.(event);
      }}
    />
  );
}

export function Title({ className, ...props }: ComponentProps<typeof Primitive.Title>) {
  return <Primitive.Title data-slot="dialog-title" className={cn('leading-snug wrap-anywhere', className)} {...props} />;
}

export function Description({ className, ...props }: ComponentProps<typeof Primitive.Description>) {
  return <Primitive.Description data-slot="dialog-description" className={cn('wrap-anywhere', className)} {...props} />;
}
