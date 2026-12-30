import * as React from 'react';
import { flushSync } from 'react-dom';
import * as Primitive from 'radix-ui/context-menu';
import { cn } from '@/lib/class-names';
import { FloatingLayerContext, useFloatingLayer } from './floating-layer';

export * from 'radix-ui/context-menu';

// Keep direct context menus as light as the workbench dropdowns.
export function Root({ modal = false, ...props }: React.ComponentProps<typeof Primitive.Root>) {
  return <Primitive.Root {...props} modal={modal} />;
}

const SURFACE_CLASS =
  'work-menu scrollbar-sleek z-[80] max-h-[min(calc(100dvh-1rem),var(--radix-context-menu-content-available-height,100dvh))] min-w-[min(11rem,calc(100vw-1rem))] max-w-[calc(100vw-1rem)] overflow-x-hidden overflow-y-auto overscroll-contain outline-none';

export function Content({ ref, className, onEscapeKeyDown, ...props }: React.ComponentProps<typeof Primitive.Content>) {
  const layer = useFloatingLayer(ref);
  return (
    <FloatingLayerContext value={layer.owner}>
      <Primitive.Content
        data-slot="context-menu-content"
        className={cn(SURFACE_CLASS, className)}
        {...props}
        ref={layer.ref}
        onEscapeKeyDown={(event) => {
          if (event.isComposing || event.keyCode === 229) event.preventDefault();
          onEscapeKeyDown?.(event);
        }}
      />
    </FloatingLayerContext>
  );
}

export function SubContent({ ref, className, onEscapeKeyDown, ...props }: React.ComponentProps<typeof Primitive.SubContent>) {
  const layer = useFloatingLayer(ref);
  return (
    <FloatingLayerContext value={layer.owner}>
      <Primitive.SubContent
        data-slot="context-menu-sub-content"
        className={cn(SURFACE_CLASS, className)}
        {...props}
        ref={layer.ref}
        onEscapeKeyDown={(event) => {
          if (event.isComposing || event.keyCode === 229) event.preventDefault();
          onEscapeKeyDown?.(event);
        }}
      />
    </FloatingLayerContext>
  );
}

const SubContext = React.createContext<{ open: boolean; change: (open: boolean) => void } | null>(null);

export function Sub({
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof Primitive.Sub>) {
  const [uncontrolled, setUncontrolled] = React.useState(defaultOpen);
  const open = controlledOpen ?? uncontrolled;
  const change = React.useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setUncontrolled(next);
      onOpenChange?.(next);
    },
    [controlledOpen, onOpenChange],
  );
  return (
    <SubContext value={{ open, change }}>
      <Primitive.Sub {...props} open={open} onOpenChange={change} />
    </SubContext>
  );
}

export function SubTrigger({ className, onPointerEnter, ...props }: React.ComponentProps<typeof Primitive.SubTrigger>) {
  const submenu = React.useContext(SubContext);
  return (
    <Primitive.SubTrigger
      data-slot="context-menu-sub-trigger"
      className={cn('tab-context-item', className)}
      {...props}
      onPointerEnter={(event) => {
        onPointerEnter?.(event);
        if (event.defaultPrevented || props.disabled || event.pointerType !== 'mouse' || !submenu || submenu.open) return;
        event.currentTarget.focus({ preventScroll: true });
        // Retain Radix's pointer movement and keyboard handlers, skipping only
        // the delayed opening that would otherwise run on the next pointermove.
        flushSync(() => submenu.change(true));
      }}
    />
  );
}

export function Item({ className, ...props }: React.ComponentProps<typeof Primitive.Item>) {
  return <Primitive.Item data-slot="context-menu-item" className={cn('tab-context-item', className)} {...props} />;
}

export function CheckboxItem({ className, ...props }: React.ComponentProps<typeof Primitive.CheckboxItem>) {
  return (
    <Primitive.CheckboxItem data-slot="context-menu-checkbox-item" className={cn('tab-context-item', className)} {...props} />
  );
}

export function RadioItem({ className, ...props }: React.ComponentProps<typeof Primitive.RadioItem>) {
  return <Primitive.RadioItem data-slot="context-menu-radio-item" className={cn('tab-context-item', className)} {...props} />;
}

export function Label({ className, ...props }: React.ComponentProps<typeof Primitive.Label>) {
  return (
    <Primitive.Label
      data-slot="context-menu-label"
      className={cn('text-muted-foreground px-2 py-1.5 text-xs font-medium', className)}
      {...props}
    />
  );
}

export function Separator({ className, ...props }: React.ComponentProps<typeof Primitive.Separator>) {
  return <Primitive.Separator data-slot="context-menu-separator" className={cn('tab-context-separator', className)} {...props} />;
}
