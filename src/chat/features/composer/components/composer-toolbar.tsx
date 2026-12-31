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

type ControlWidths = {
  controls: Map<string, number>;
  primary: number;
  more: number;
  leftGap: number;
  rightGap: number;
  groupGap: number;
};
type ToolbarMetrics = { compact?: ControlWidths; expanded?: ControlWidths; terminalPrimary?: number };

function measureControls(bar: HTMLElement, primary: HTMLElement, more: HTMLElement): ControlWidths {
  const gap = (element: Element | null) => (element ? Number.parseFloat(getComputedStyle(element).columnGap) || 0 : 0);
  return {
    controls: new Map(
      Array.from(bar.querySelectorAll<HTMLElement>('[data-composer-control]'), (node) => [
        node.dataset['composerControl']!,
        node.getBoundingClientRect().width,
      ]),
    ),
    primary: primary.getBoundingClientRect().width,
    more: more.getBoundingClientRect().width,
    leftGap: gap(bar.firstElementChild),
    rightGap: gap(bar.lastElementChild),
    groupGap: gap(bar),
  };
}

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
  const measureRef = useRef<(invalidate?: boolean) => void>(() => {});
  const metrics = useRef<ToolbarMetrics>({});
  const lastWidth = useRef<number | null>(null);

  useLayoutEffect(() => {
    measureRef.current = (invalidate) => {
      if (invalidate) metrics.current = {};
      const bar = root.current;
      const primaryNode = primaryRef.current;
      const moreNode = moreRef.current;
      if (!bar || !primaryNode || !moreNode) return;
      const width = bar.clientWidth;
      lastWidth.current = width;
      if (!width) return;

      const mode = (compact: boolean, terminal: boolean) => {
        if (bar.dataset['compact'] !== String(compact)) bar.dataset['compact'] = String(compact);
        if (bar.dataset['terminal'] !== String(terminal)) bar.dataset['terminal'] = String(terminal);
      };
      const cache = metrics.current;
      const measure = (compact: boolean) => {
        const variant = compact ? 'compact' : 'expanded';
        if (!cache[variant]) {
          mode(compact, false);
          cache[variant] = measureControls(bar, primaryNode, moreNode);
        }
        return cache[variant];
      };
      const required = (sizes: ControlWidths, hidden: readonly string[]): number => {
        const widthOf = (items: ComposerControl[]) => {
          let width = 0;
          let count = 0;
          for (const item of items) {
            if (hidden.includes(item.id)) continue;
            width += sizes.controls.get(item.id) ?? 0;
            count++;
          }
          return { width, count };
        };
        const leading = widthOf(left);
        const trailing = widthOf(right);
        const more = hidden.length > 0 || open;
        return (
          leading.width +
          trailing.width +
          sizes.primary +
          (more ? sizes.more : 0) +
          Math.max(0, leading.count + Number(more) - 1) * sizes.leftGap +
          trailing.count * sizes.rightGap +
          (leading.count || more ? sizes.groupGap : 0)
        );
      };
      const next: Layout = { compact: false, hidden: open ? [...menuControls.current] : [], terminal: false };
      if (open || required(measure(false), []) > width) {
        next.compact = true;
        const sizes = measure(true);
        if (required(sizes, next.hidden) > width) {
          const active = bar
            .querySelector('[data-composer-control] [aria-expanded="true"]')
            ?.closest<HTMLElement>('[data-composer-control]')?.dataset['composerControl'];
          const candidates = controls
            .filter((item) => item.priority !== undefined && item.id !== active && !next.hidden.includes(item.id))
            .sort((a, b) => a.priority! - b.priority!);
          for (const item of candidates) {
            if (required(sizes, next.hidden) <= width) break;
            next.hidden.push(item.id);
          }
          next.terminal = required(sizes, next.hidden) > width;
          if (next.terminal && cache.terminalPrimary === undefined) {
            mode(true, true);
            cache.terminalPrimary = primaryNode.getBoundingClientRect().width;
          }
          const atomicWidth = Math.max(
            next.terminal ? (cache.terminalPrimary ?? 0) : sizes.primary,
            sizes.more,
            ...controls.filter((item) => !next.hidden.includes(item.id)).map((item) => sizes.controls.get(item.id) ?? 0),
          );
          const host = bar.closest<HTMLElement>('[data-composer-field]');
          const atomic = atomicWidth + 'px';
          if (host && host.style.getPropertyValue('--composer-atomic-width') !== atomic) {
            host.style.setProperty('--composer-atomic-width', atomic);
          }
        }
      }
      // Keep measurements in sync with React until it applies the new layout.
      mode(layout.compact, layout.terminal);
      if (open) menuControls.current = next.hidden;
      if (layout.compact !== next.compact || layout.terminal !== next.terminal || layout.hidden.join() !== next.hidden.join()) {
        setLayout(next);
      }
    };
  });

  useLayoutEffect(() => {
    const bar = root.current;
    const primaryNode = primaryRef.current;
    const moreNode = moreRef.current;
    if (!bar || !primaryNode || !moreNode) return;
    let frame: number | undefined;
    let invalidate = false;
    const schedule = (dirty = false) => {
      invalidate ||= dirty;
      if (frame !== undefined) return;
      // Apply writes after WebKit has delivered its current observations.
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const dirtyWidths = invalidate;
        invalidate = false;
        measureRef.current(dirtyWidths);
      });
    };
    const resize = new ResizeObserver((entries) => {
      const cache = metrics.current;
      const sizes = bar.dataset['compact'] === 'true' ? cache.compact : cache.expanded;
      let dirty = false;
      let changedWidth = false;
      for (const entry of entries) {
        if (entry.target === bar) {
          changedWidth = Math.round(entry.contentRect.width) !== lastWidth.current;
          continue;
        }
        if (!sizes) continue;
        const id = (entry.target as HTMLElement).dataset['composerControl'];
        const expected = id
          ? sizes.controls.get(id)
          : entry.target === moreNode
            ? sizes.more
            : bar.dataset['terminal'] === 'true'
              ? cache.terminalPrimary
              : sizes.primary;
        const width = entry.borderBoxSize[0]?.inlineSize ?? entry.target.getBoundingClientRect().width;
        if (expected === undefined || Math.abs(width - expected) > 0.1) dirty = true;
      }
      if (dirty || changedWidth) schedule(dirty);
    });
    const connect = () => {
      resize.disconnect();
      resize.observe(bar);
      for (const node of bar.querySelectorAll('[data-composer-control]')) {
        resize.observe(node, { box: 'border-box' });
      }
      resize.observe(primaryNode, { box: 'border-box' });
      resize.observe(moreNode, { box: 'border-box' });
    };
    const mutations = new MutationObserver((records) => {
      // Text can change the expanded widths while compact controls stay the
      // same size. Also recalculate when a trigger opens before hiding it.
      if (
        records.some(
          (record) =>
            record.type === 'childList' && record.target instanceof Element && !record.target.closest('[data-composer-control]'),
        )
      )
        connect();
      schedule(records.some((record) => record.type !== 'attributes'));
    });
    mutations.observe(bar, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-expanded'],
    });
    const onFontsLoaded = () => schedule(true);
    document.fonts?.addEventListener('loadingdone', onFontsLoaded);
    connect();
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
      document.fonts?.removeEventListener('loadingdone', onFontsLoaded);
    };
  }, []);

  useLayoutEffect(() => {
    measureRef.current();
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
          <PopoverContent aria-label="更多聊天控件" side="top" align="start" tone="menu" className="w-max max-w-72">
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
