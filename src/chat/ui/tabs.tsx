import type { ComponentProps } from 'react';
import * as TabsPrimitive from 'radix-ui/tabs';
import { cn } from '@/lib/class-names';

export const Tabs = TabsPrimitive.Root;
export const TabsContent = TabsPrimitive.Content;

export function TabsList({ className, ...props }: ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn('group/tabs bg-muted inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg p-0.5', className)}
      // A click from an input can inherit its keyboard focus ring in WebKit.
      onPointerDownCapture={(event) => {
        event.currentTarget.dataset['pointerFocus'] = '';
      }}
      onPointerCancel={(event) => {
        delete event.currentTarget.dataset['pointerFocus'];
      }}
      onKeyDownCapture={(event) => {
        delete event.currentTarget.dataset['pointerFocus'];
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) delete event.currentTarget.dataset['pointerFocus'];
      }}
      {...props}
    />
  );
}

export function TabsTrigger({ className, ...props }: ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        'text-muted-foreground hover:text-foreground inline-flex h-6 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap outline-none disabled:pointer-events-none disabled:opacity-50',
        'data-[state=active]:bg-card data-[state=active]:text-card-foreground data-[state=active]:shadow-xs',
        'focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-solid group-data-pointer-focus/tabs:focus-visible:outline-none',
        className,
      )}
      {...props}
    />
  );
}
