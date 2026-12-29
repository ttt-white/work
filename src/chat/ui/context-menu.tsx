import * as React from 'react';
import { flushSync } from 'react-dom';
import * as Primitive from 'radix-ui/context-menu';
import { FloatingLayerContext, useFloatingLayer } from './floating-layer';

export * from 'radix-ui/context-menu';

// Keep direct context menus as light as the workbench dropdowns.
export function Root({ modal = false, ...props }: React.ComponentProps<typeof Primitive.Root>) {
  return <Primitive.Root {...props} modal={modal} />;
}

export function Content({ ref, ...props }: React.ComponentProps<typeof Primitive.Content>) {
  const layer = useFloatingLayer(ref);
  return (
    <FloatingLayerContext value={layer.owner}>
      <Primitive.Content data-slot="context-menu-content" {...props} ref={layer.ref} />
    </FloatingLayerContext>
  );
}

export function SubContent({ ref, ...props }: React.ComponentProps<typeof Primitive.SubContent>) {
  const layer = useFloatingLayer(ref);
  return (
    <FloatingLayerContext value={layer.owner}>
      <Primitive.SubContent data-slot="context-menu-sub-content" {...props} ref={layer.ref} />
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

export function SubTrigger({ onPointerEnter, ...props }: React.ComponentProps<typeof Primitive.SubTrigger>) {
  const submenu = React.useContext(SubContext);
  return (
    <Primitive.SubTrigger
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
