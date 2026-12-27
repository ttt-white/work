import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Ellipsis } from 'lucide-react';

import { Button } from '@/chat/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';

export type ComposerControl = {
  id: string;
  content: ReactNode;
  /** Lower priorities give way first; absent pins a control beside Send. */
  priority?: number | undefined;
  overflow?: ((close: () => void) => ReactNode) | undefined;
};

type Layout = { compact: boolean; hidden: string[]; terminal: boolean };

export function ComposerToolbar({
  left,
  right,
  primary,
}: {
  left: ComposerControl[];
  right: ComposerControl[];
  primary: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout>({ compact: false, hidden: [], terminal: false });
  const [open, setOpen] = useState(false);
  const menuControls = useRef<string[]>([]);
  const controls = [...left, ...right];
  const measureRef = useRef<() => void>(() => {});

  useLayoutEffect(() => {
    measureRef.current = () => {
      const bar = root.current;
      if (!bar || bar.clientWidth === 0) {
        return;
      }
      const nodes = Array.from(bar.querySelectorAll<HTMLElement>('[data-composer-control]'));
      if (bar.dataset['terminal'] !== 'false') bar.dataset['terminal'] = 'false';
      const widths = new Map<string, number>();
      const gap = (element: Element | null): number =>
        element ? Number.parseFloat(getComputedStyle(element).columnGap) || 0 : 0;
      const leftGap = gap(bar.firstElementChild);
      const rightGap = gap(bar.lastElementChild);
      const groupGap = gap(bar);
      const primaryWidth = primaryRef.current?.getBoundingClientRect().width ?? 0;
      const moreWidth = moreRef.current?.getBoundingClientRect().width ?? 0;
      const required = (hidden: string[]): number => {
        const shown = (items: ComposerControl[]) => items.filter((item) => !hidden.includes(item.id));
        const leading = shown(left);
        const trailing = shown(right);
        const more = hidden.length > 0 || open;
        return (
          [...leading, ...trailing].reduce((sum, item) => sum + (widths.get(item.id) ?? 0), 0) +
          primaryWidth +
          (more ? moreWidth : 0) +
          Math.max(0, leading.length + Number(more) - 1) * leftGap +
          trailing.length * rightGap +
          (leading.length > 0 || more ? groupGap : 0)
        );
      };
      let next: Layout = { compact: false, hidden: [], terminal: false };
      for (const compact of open ? [true] : [false, true]) {
        if (bar.dataset['compact'] !== String(compact)) bar.dataset['compact'] = String(compact);
        for (const node of nodes) {
          widths.set(node.dataset['composerControl']!, node.getBoundingClientRect().width);
        }
        next = { compact, hidden: open ? [...menuControls.current] : [], terminal: false };
        if (required(next.hidden) <= bar.clientWidth) {
          break;
        }
        if (compact) {
          const active = nodes.find((node) => node.querySelector('[aria-expanded="true"]'))?.dataset['composerControl'];
          const candidates = controls
            .filter((item) => item.priority !== undefined && item.id !== active && !next.hidden.includes(item.id))
            .sort((a, b) => a.priority! - b.priority!);
          for (const item of candidates) {
            if (required(next.hidden) <= bar.clientWidth) {
              break;
            }
            next.hidden.push(item.id);
          }
          next.terminal = required(next.hidden) > bar.clientWidth;
          if (next.terminal) bar.dataset['terminal'] = 'true';
          const atomicWidth = Math.max(
            primaryRef.current?.getBoundingClientRect().width ?? 0,
            moreWidth,
            ...controls.filter((item) => !next.hidden.includes(item.id)).map((item) => widths.get(item.id) ?? 0),
          );
          const host = bar.closest<HTMLElement>('[data-composer-field]');
          const atomic = `${atomicWidth}px`;
          if (host && host.style.getPropertyValue('--composer-atomic-width') !== atomic) {
            host.style.setProperty('--composer-atomic-width', atomic);
          }
        }
      }
      if (open) {
        menuControls.current = next.hidden;
      }
      setLayout((previous) =>
        previous.compact === next.compact && previous.hidden.join() === next.hidden.join() && previous.terminal === next.terminal
          ? previous
          : next,
      );
    };
  });

  useLayoutEffect(() => {
    const bar = root.current;
    if (!bar) {
      return;
    }
    // Compact mode changes the size of the observed controls. Defer writes
    // until after WebKit has delivered the current batch of resize events.
    let frame: number | undefined;
    const schedule = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        measureRef.current();
      });
    };
    const resize = new ResizeObserver(schedule);
    const connect = () => {
      resize.disconnect();
      resize.observe(bar);
      const host = bar.closest('[data-composer-field]');
      if (host) {
        resize.observe(host);
      }
      for (const node of bar.querySelectorAll<HTMLElement>('[data-composer-control]')) {
        resize.observe(node);
      }
      if (primaryRef.current) {
        resize.observe(primaryRef.current);
      }
      if (moreRef.current) {
        resize.observe(moreRef.current);
      }
    };
    const mutations = new MutationObserver((records) => {
      // Text and accessibility changes affect width but not the set of
      // controls. Coalesce them with the browser's pending resize notification.
      if (
        records.some(
          (record) =>
            record.type === 'childList' && record.target instanceof Element && !record.target.closest('[data-composer-control]'),
        )
      )
        connect();
      schedule();
    });
    mutations.observe(bar, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-expanded'],
    });
    document.fonts?.addEventListener('loadingdone', schedule);
    connect();
    measureRef.current();
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
      document.fonts?.removeEventListener('loadingdone', schedule);
    };
  }, [open]);

  const renderControl = (item: ComposerControl): ReactNode => {
    const hidden = layout.hidden.includes(item.id);
    return (
      <div
        key={item.id}
        data-composer-control={item.id}
        aria-hidden={hidden || undefined}
        inert={hidden || undefined}
        className={`inline-flex w-max shrink-0 ${hidden ? 'pointer-events-none invisible absolute' : ''}`}
      >
        {item.content}
      </div>
    );
  };
  const more = layout.hidden.length > 0 || open;
  function closeOverflow() {
    setOpen(false);
  }
  return (
    <div
      ref={root}
      data-compact={layout.compact}
      data-terminal={layout.terminal}
      className="group/toolbar text-chat-foreground-faint flex w-full items-center justify-between gap-2 data-[terminal=true]:flex-wrap data-[terminal=true]:justify-end data-[compact=false]:[&_[data-composer-compact-icon]]:hidden data-[compact=true]:[&_[data-composer-compact-icon]]:block data-[compact=true]:[&_[data-composer-label]]:invisible data-[compact=true]:[&_[data-composer-label]]:absolute data-[compact=true]:[&_[data-composer-label]]:w-max data-[terminal=false]:[&_[data-composer-primary-icon]]:hidden data-[terminal=true]:[&_[data-composer-primary-icon]]:block data-[terminal=true]:[&_[data-composer-primary-label]]:hidden"
    >
      <div className="flex shrink-0 items-center gap-1 group-data-[terminal=true]/toolbar:contents">
        {left.map(renderControl)}
        <Popover
          open={open}
          onOpenChange={(value) => {
            menuControls.current = value ? layout.hidden : [];
            setOpen(value);
          }}
        >
          <div
            ref={moreRef}
            inert={!more || undefined}
            aria-hidden={!more || undefined}
            className={more ? 'inline-flex shrink-0' : 'pointer-events-none invisible absolute'}
          >
            <PopoverTrigger asChild>
              <Button type="button" variant="ghost" size="icon-xs" aria-label="更多聊天控件">
                <Ellipsis className="size-4" />
              </Button>
            </PopoverTrigger>
          </div>
          <PopoverContent side="top" align="start" tone="menu" className="w-max max-w-72">
            <div className="flex flex-col gap-2">
              {controls
                .filter((item) => layout.hidden.includes(item.id))
                .map((item) => (
                  <div key={item.id} className="flex items-center">
                    {item.overflow?.(closeOverflow) ?? item.content}
                  </div>
                ))}
            </div>
          </PopoverContent>
        </Popover>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1 group-data-[terminal=true]/toolbar:contents">
        {right.map(renderControl)}
        <div ref={primaryRef} className="inline-flex shrink-0 group-data-[terminal=false]/toolbar:pl-1">
          {primary}
        </div>
      </div>
    </div>
  );
}
