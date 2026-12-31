import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ChevronRight, ListTree, X } from 'lucide-react';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';

interface Heading {
  element: HTMLElement;
  level: number;
  title: string;
  parents: HTMLElement[];
  nested: boolean;
}
function readHeadings(root: HTMLElement) {
  const list: Heading[] = [];
  const stack: Heading[] = [];
  for (const element of root.querySelectorAll<HTMLElement>('[data-markdown-body] :is(h1,h2,h3,h4,h5,h6)')) {
    const level = Number(element.tagName.slice(1));
    while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
    const heading: Heading = {
      element,
      title: element.textContent.trim() || '无标题',
      level,
      nested: false,
      parents: stack.map((parent) => parent.element),
    };
    if (stack.length) stack[stack.length - 1]!.nested = true;
    list.push(heading);
    stack.push(heading);
  }
  return list;
}
let lastWidth = 240;
export function MarkdownOutline({ root, close }: { root: RefObject<HTMLDivElement | null>; close: () => void }) {
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [folded, setFolded] = useState<Set<HTMLElement>>(new Set());
  const [width, resize] = useState(lastWidth);
  const [maxWidth, setMaxWidth] = useState(600);
  const start = useRef(0);
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(800);
  useLayoutEffect(() => {
    const host = root.current;
    if (!host) return;
    const measure = () => {
      setMaxWidth(Math.min(600, Math.max(200, host.clientWidth - 320)));
      setHeight(host.clientHeight);
    };
    const refresh = () => {
      const next = readHeadings(host);
      setHeadings((prev) =>
        prev.length === next.length &&
        prev.every((h, i) => h.element === next[i]?.element && h.title === next[i].title && h.level === next[i].level)
          ? prev
          : next,
      );
      setFolded((old) => {
        if (!old.size) return old;
        const kept = next.filter((h) => h.nested && old.has(h.element));
        return kept.length === old.size ? old : new Set(kept.map((h) => h.element));
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    const reader = new MutationObserver(refresh);
    reader.observe(host.querySelector('[data-markdown-body]') ?? host, { subtree: true, childList: true, characterData: true });
    refresh();
    measure();
    return () => {
      observer.disconnect();
      reader.disconnect();
    };
  }, [root]);
  const visible = headings.filter((h) => !h.parents.some((parent) => folded.has(parent)));
  const nested = headings.some((h) => h.nested);
  const row = 23;
  const first = visible.length > 200 ? Math.max(0, Math.min(visible.length - 1, Math.floor(scroll / row) - 8)) : 0;
  const count = visible.length > 200 ? Math.ceil(height / row) + 16 : visible.length;
  const clamp = (n: number) => Math.max(200, Math.min(maxWidth, n));
  const save = (n: number) => {
    lastWidth = clamp(n);
    resize(lastWidth);
  };
  return (
    <aside
      aria-label="目录"
      className="bg-background border-border/70 relative flex min-h-0 max-w-full shrink-0 flex-col border-r @max-[561px]:absolute @max-[561px]:inset-y-0 @max-[561px]:left-0 @max-[561px]:z-30 @max-[561px]:shadow-xl"
      style={{ width: clamp(width) }}
    >
      <div className="text-muted-foreground border-border/70 flex min-h-10 min-w-0 items-center gap-2 border-b pr-2.5 pl-3 text-xs font-semibold">
        <ListTree className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">目录</span>
        <div role="group" aria-label="按级别折叠" className="ml-auto flex gap-0.5">
          {[1, 2, 3, 4, 5].map((level) => (
            <Button
              type="button"
              key={level}
              variant="ghost"
              size="icon-xs"
              className="min-w-6 px-1 text-[10px]"
              tooltip={level === 5 ? '全部展开' : '折叠到 H' + level}
              aria-label={level === 5 ? '展开所有标题级别' : '折叠到标题级别 ' + level}
              onClick={() =>
                setFolded(new Set(level === 5 ? [] : headings.filter((h) => h.nested && h.level >= level).map((h) => h.element)))
              }
            >
              H{level}
            </Button>
          ))}
        </div>
        <Button type="button" variant="ghost" size="icon-xs" aria-label="关闭目录" onClick={close}>
          <X />
        </Button>
      </div>
      <div className="scrollbar-sleek min-h-0 flex-1 overflow-auto p-2" onScroll={(e) => setScroll(e.currentTarget.scrollTop)}>
        {!headings.length && <div className="text-muted-foreground px-1.5 py-2 text-xs">无标题</div>}
        <div style={{ height: row * visible.length, paddingTop: first * row }}>
          {visible.slice(first, first + count).map((h, i) => (
            <div
              key={first + i}
              className="hover:bg-accent flex w-full min-w-0 items-center gap-1 rounded-md pr-1 text-xs"
              style={{ height: row, paddingLeft: 12 + 12 * h.parents.length }}
            >
              {h.nested ? (
                <Button variant="plain"
                  type="button"
                  tooltip
                  aria-label={(folded.has(h.element) ? '展开 ' : '折叠 ') + h.title}
                  aria-expanded={!folded.has(h.element)}
                  className="flex size-4 shrink-0 items-center justify-center"
                  onClick={() =>
                    setFolded((prev) => {
                      const next = new Set(prev);
                      if (!next.delete(h.element)) next.add(h.element);
                      return next;
                    })
                  }
                >
                  <ChevronRight className={cn('text-muted-foreground size-3', !folded.has(h.element) && 'rotate-90')} />
                </Button>
              ) : (
                nested && <span className="size-4 shrink-0" />
              )}
              <Button variant="plain"
                type="button"
                ref={titleOnOverflow(h.title)}
                className="min-w-0 flex-1 truncate text-left"
                onClick={() => {
                  h.element.scrollIntoView({ block: 'start' });
                  if ((root.current?.clientWidth ?? 0) <= 560) close();
                }}
              >
                {h.title}
              </Button>
            </div>
          ))}
        </div>
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整目录大小"
        aria-valuemin={200}
        aria-valuemax={maxWidth}
        aria-valuenow={clamp(width)}
        tabIndex={0}
        className="hover:bg-ring/60 focus-visible:bg-ring absolute inset-y-0 -right-0.5 z-10 w-1 cursor-col-resize touch-none"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          start.current = e.clientX - clamp(width);
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) save(e.clientX - start.current);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            save(clamp(width) + (e.key === 'ArrowLeft' ? -10 : 10));
          }
        }}
      />
    </aside>
  );
}
