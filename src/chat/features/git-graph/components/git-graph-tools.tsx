import { useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { Ellipsis, SlidersHorizontal } from 'lucide-react';
import { cn } from '@/lib/class-names';
import { graphLayout, noFilters, type SearchFields } from '@/chat/features/git-graph/lib/git-graph-tools';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/chat/ui/select';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';
import { Input } from '@/chat/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';

export type GraphLayout = ReturnType<typeof graphLayout>;
type SaveLayout = Dispatch<SetStateAction<GraphLayout>>;
export function useGraphSize() {
  const container = useRef<HTMLDivElement>(null);
  const [rect, set] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const measure = () => {
      const width = el.clientWidth,
        height = el.clientHeight;
      if (width && height) set((old) => (old.width === width && old.height === height ? old : { width, height }));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, []);
  return { container, ...rect };
}
export function GraphSplitter({
  label,
  vertical,
  value,
  min,
  max,
  initial,
  resize,
  reverse = false,
  column = false,
}: {
  label: string;
  vertical: boolean;
  value: number;
  min: number;
  max: number;
  initial: number;
  resize: (value: number) => void;
  reverse?: boolean;
  column?: boolean;
}) {
  const drag = useRef<{ pos: number; size: number } | null>(null);
  function change(n: number) {
    resize(Math.max(min, Math.min(max, Math.round(n))));
  }
  const sign = reverse ? -1 : 1;
  return (
    <div
      role="separator"
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-label={label}
      tabIndex={0}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      className={cn(
        'group focus-visible:bg-ring relative z-10 shrink-0 touch-none outline-none',
        vertical ? 'w-1 cursor-col-resize' : 'h-1 cursor-row-resize',
        column && 'absolute inset-y-0 right-0 w-2',
      )}
      onDoubleClick={() => change(initial)}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pos: vertical ? event.clientX : event.clientY, size: value };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start && event.currentTarget.hasPointerCapture(event.pointerId))
          change(start.size + sign * ((vertical ? event.clientX : event.clientY) - start.pos));
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        const previous = vertical ? 'ArrowLeft' : 'ArrowUp',
          next = vertical ? 'ArrowRight' : 'ArrowDown';
        if (![previous, next, 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        change(
          event.key === 'Home'
            ? initial
            : event.key === 'End'
              ? max
              : value + (event.key === next ? 1 : -1) * sign * (event.shiftKey ? 32 : 12),
        );
      }}
    >
      <div
        className={cn(
          'group-hover:bg-ring/60 group-active:bg-ring absolute',
          column ? 'bg-border/60' : 'bg-border',
          vertical ? 'inset-y-0 left-1/2 w-px' : 'inset-x-0 top-1/2 h-px',
        )}
      />
    </div>
  );
}

export function GraphFilters({
  values,
  change,
  legacy,
}: {
  values: SearchFields;
  change: (filters: SearchFields) => void;
  legacy: boolean;
}) {
  const active = Object.values(values).some(Boolean);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant={active ? 'secondary' : 'ghost-muted'} size="icon-toolbar" aria-label="筛选提交" tooltip>
          <SlidersHorizontal />
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="筛选提交" className="flex w-72 flex-col gap-3 p-3 text-xs" align="end">
        <div className="flex items-center justify-between">
          <strong>筛选提交</strong>
          <Button variant="ghost-muted" size="xs" onClick={() => change(noFilters)}>
            清除筛选
          </Button>
        </div>
        {(['author', 'path', 'after', 'before'] as const).map((key) => {
          const label = { author: '作者或邮箱', path: '文件或目录路径', after: '开始日期', before: '结束日期（含当天）' }[key];
          return (
            <label key={key} className="flex flex-col gap-1">
              {label}
              <Input
                density="compact"
                type={key === 'after' || key === 'before' ? 'date' : 'text'}
                value={values[key]}
                disabled={key === 'path' && legacy}
                onChange={(e) => change({ ...values, [key]: e.target.value })}
              />
            </label>
          );
        })}
        <div className="flex gap-1">
          {[
            ['', '全部'],
            ['merge', '仅合并'],
            ['normal', '排除合并'],
          ].map(([key, label]) => (
            <Button
              key={key}
              size="xs"
              variant={values.merge === key ? 'secondary' : 'outline'}
              aria-pressed={values.merge === key}
              onClick={() => change({ ...values, merge: key ?? '' })}
            >
              {label}
            </Button>
          ))}
        </div>
        <p className="text-muted-foreground text-[11px] leading-4">
          可组合输入 author:张三 修复、path:src/、is:merge、after:2026-12-01 和 before:2026-12-28。含空格的路径请用双引号括起。
        </p>
      </PopoverContent>
    </Popover>
  );
}

export function GraphDisplay({
  layout,
  resize,
  extended,
}: {
  layout: GraphLayout;
  resize: (next: Partial<GraphLayout>) => void;
  extended: boolean;
}) {
  const controls = [
    ['hideRemotes', '远程分支', '隐藏远程分支', '显示远程分支'],
    ['dateOrder', '提交排序', '按日期排序', '按拓扑排序'],
    ['compact', '行间距', '紧凑视图', '标准视图'],
  ] as const;
  return controls.map(
    ([key, label, enabled, disabled]) =>
      (extended || key === 'compact') && (
        <Select key={key} value={layout[key] ? 'on' : 'off'} onValueChange={(value) => resize({ [key]: value === 'on' })}>
          <SelectTrigger
            size="xs"
            aria-label={label}
            className="hover:bg-accent text-foreground border-transparent bg-transparent shadow-none"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value="on" className="text-xs">
              {enabled}
            </SelectItem>
            <SelectItem value="off" className="text-xs">
              {disabled}
            </SelectItem>
          </SelectContent>
        </Select>
      ),
  );
}

export function GraphSettings({
  narrow,
  extended,
  layout,
  save,
  legacy,
  manage,
}: {
  layout: GraphLayout;
  save: SaveLayout;
  narrow: boolean;
  extended: boolean;
  legacy: boolean;
  manage: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="icon-toolbar" variant="ghost-muted" tooltip aria-label="更多图谱操作">
          <Ellipsis />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="更多图谱操作"
        className="scrollbar-sleek flex max-h-[var(--radix-popover-content-available-height)] w-56 flex-col gap-2 overflow-auto p-3 text-xs"
        align="end"
      >
        {!legacy && (
          <>
            <Button
              variant="outline"
              size="toolbar"
              onClick={() => {
                setOpen(false);
                manage();
              }}
            >
              高级 Git 管理
            </Button>
            <label className="flex items-center gap-2 border-b py-2">
              <Checkbox
                checked={layout.firstParent}
                onCheckedChange={() => save((old) => ({ ...old, firstParent: !old.firstParent }))}
              />
              仅第一父提交
            </label>
          </>
        )}
        {narrow && <GraphDisplay layout={layout} resize={(next) => save((old) => ({ ...old, ...next }))} extended={extended} />}
        <span className="text-muted-foreground text-[11px]">显示列 · 拖动列边界调整宽度</span>
        {(['author', 'date', 'hash'] as const).map((key) => (
          <label key={key} className="flex items-center gap-2">
            <Checkbox checked={layout[key]} onCheckedChange={() => save((old) => ({ ...old, [key]: !old[key] }))} />
            {{ author: '作者', date: '日期', hash: '哈希' }[key]}
          </label>
        ))}
        <label className="flex items-center gap-2 border-t pt-2">
          <Checkbox checked={layout.preview} onCheckedChange={() => save((old) => ({ ...old, preview: !old.preview }))} />
          内嵌差异预览
        </label>
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() => save((old) => ({ ...graphLayout(null), firstParent: old.firstParent }))}
        >
          重置布局
        </Button>
      </PopoverContent>
    </Popover>
  );
}
