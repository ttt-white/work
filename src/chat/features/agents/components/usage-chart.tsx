import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom';
import { memo, useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { UsageSnapshot } from '@/mygo';
import { sourceLabels, tokenLabels, usageLabel } from '../lib/usage-stats';
import { useFloatingLayer } from '../../../ui/floating-layer';

const number = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 });
const left = 46,
  top = 15,
  width = 638,
  height = 155;
function seriesColor(index: number) {
  if (index < 12) return 'var(--chart-' + (index + 1) + ')';
  // Additional projects receive distinct hues, rather than repeating a palette.
  const hue = ((index - 12) * 137.507764 + 34) % 360;
  return 'oklch(var(--usage-chart-lightness-' + (index % 2) + ') 0.17 ' + hue.toFixed(3) + ')';
}
function usagePlot(data: UsageSnapshot, group: string) {
  const options =
    group === 'agent'
      ? data.agents
      : group === 'model'
        ? data.models
        : group === 'project'
          ? data.projects
          : group === 'source'
            ? Object.keys(sourceLabels)
            : Object.keys(tokenLabels);
  const universe = [...new Set([...options, ...data.groups.map((g) => g.key)])].sort();
  const categories = data.groups.map((g) => ({
    key: g.key,
    label: usageLabel(g.key, group),
    color: seriesColor(universe.indexOf(g.key)),
    path: '',
  }));
  const max = Math.max(1, ...data.series.map((b) => b.total));
  const step = width / Math.max(1, data.series.length);
  const series = data.series.map((b, i) => {
    let offset = 0;
    const label = [b.date, b.total.toLocaleString('zh-CN') + ' Token'];
    const values = [];
    for (const c of categories) {
      const value = b.values[c.key] ?? 0;
      if (value <= 0) continue;
      const h = (height * value) / max;
      offset += h;
      // One SVG path per category keeps long histories inexpensive to hover.
      c.path +=
        'M' +
        (left + i * step + step * 0.15) +
        ',' +
        (top + height - offset) +
        'h' +
        Math.max(0.3, step * 0.7) +
        'v' +
        h +
        'h-' +
        Math.max(0.3, step * 0.7) +
        'Z';
      label.push(c.label + ' ' + value.toLocaleString('zh-CN'));
      values.push({ key: c.key, label: c.label, color: c.color, value });
    }
    return { date: b.date, total: b.total, values, label: label.join('，') };
  });
  return { categories, series, max, step };
}
const UsagePlot = memo(function UsagePlot({
  plot,
  id,
  grain,
  select,
}: {
  plot: ReturnType<typeof usagePlot>;
  id: string;
  grain: string;
  select: (date?: string, anchor?: SVGGElement) => void;
}) {
  return (
    <svg viewBox="0 0 700 205" className="w-full overflow-visible" role="group" aria-labelledby={id}>
      <title id={id}>
        Token 用量趋势，按{grain === 'month' ? '月' : grain === 'week' ? '周' : '日'}统计；使用 Tab 查看每个时间段的数值
      </title>
      {[0, 0.5, 1].map((v) => (
        <g key={v}>
          <line
            x1={left}
            x2={left + width}
            y1={top + height * (1 - v)}
            y2={top + height * (1 - v)}
            stroke="var(--work-divider)"
            strokeDasharray={v ? '3 4' : undefined}
          />
          <text x={left - 8} y={top + height * (1 - v) + 3} textAnchor="end" fill="var(--muted-foreground)" fontSize="10">
            {number.format(plot.max * v)}
          </text>
        </g>
      ))}
      {plot.categories.map((c) => (
        <path key={c.key} d={c.path} fill={c.color} data-usage-series={c.key} pointerEvents="none" />
      ))}
      {plot.series.map((b, i) => (
        <g
          key={b.date}
          tabIndex={0}
          role="group"
          data-usage-bar={b.date}
          aria-label={b.label}
          onFocus={(event) => select(b.date, event.currentTarget)}
          onBlur={() => select(undefined)}
          onPointerEnter={(event) => select(b.date, event.currentTarget)}
          onPointerLeave={() => select(undefined)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              select(undefined);
            }
          }}
          className="group/usage-bar outline-none"
        >
          <rect
            x={left + i * plot.step}
            y={top}
            width={plot.step}
            height={height}
            fill="var(--foreground)"
            className="opacity-0 group-hover/usage-bar:opacity-[0.06] group-focus/usage-bar:opacity-[0.06]"
          />
          {(i === 0 ||
            i === plot.series.length - 1 ||
            (plot.series.length > 6 && i % Math.ceil(plot.series.length / 5) === 0)) && (
            <text
              x={left + (i + 0.5) * plot.step}
              y={top + height + 18}
              textAnchor="middle"
              fontSize="10"
              fill="var(--muted-foreground)"
            >
              {b.date.slice(5)}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
});

function UsageBarTooltip({ anchor, bar }: { anchor: SVGGElement; bar: ReturnType<typeof usagePlot>['series'][number] }) {
  const id = useId();
  const tooltip = useRef<HTMLDivElement>(null);
  const layer = useFloatingLayer(tooltip);
  useLayoutEffect(() => {
    const panel = tooltip.current;
    if (!panel) return;
    let active = true;
    anchor.setAttribute('aria-describedby', id);
    const update = () => {
      void computePosition(anchor, panel, {
        strategy: 'fixed',
        placement: 'top',
        middleware: [offset(8), flip({ padding: 8 }), shift({ padding: 8, crossAxis: true })],
      }).then(({ x, y }) => {
        if (!active) return;
        panel.style.left = x + 'px';
        panel.style.top = y + 'px';
        panel.setAttribute('data-positioned', '');
      });
    };
    const cleanup = autoUpdate(anchor, panel, update);
    return () => {
      active = false;
      cleanup();
      if (anchor.getAttribute('aria-describedby') === id) anchor.removeAttribute('aria-describedby');
    };
  }, [anchor, bar, id]);
  return createPortal(
    <div
      ref={layer.ref}
      id={id}
      role="tooltip"
      data-usage-tooltip=""
      className="bg-popover text-popover-foreground border-border shadow-floating pointer-events-none invisible fixed top-0 left-0 z-[160] max-h-[calc(100vh-1rem)] w-64 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border p-3 text-xs data-positioned:visible"
    >
      <p className="font-medium">{bar.date}</p>
      <div className="mt-2 flex items-center justify-between gap-4 border-b border-(--work-divider) pb-2">
        <span className="text-muted-foreground">总量</span>
        <strong className="font-medium tabular-nums">{bar.total.toLocaleString('zh-CN')} Token</strong>
      </div>
      <div className="mt-2 flex flex-col gap-1.5">
        {bar.values.map((entry) => (
          <div key={entry.key} className="flex min-w-0 items-center gap-2">
            <span className="size-2 shrink-0 rounded-sm" style={{ background: entry.color }} />
            <span className="min-w-0 flex-1 truncate">{entry.label}</span>
            <span className="shrink-0 tabular-nums">{entry.value.toLocaleString('zh-CN')}</span>
          </div>
        ))}
        {!bar.values.length && <p className="text-muted-foreground">该时段无已知用量</p>}
      </div>
    </div>,
    document.body,
  );
}

export const UsageChart = memo(function UsageChart({ data, group }: { data: UsageSnapshot; group: string }) {
  const id = useId();
  const [selected, setSelected] = useState<{ date: string; anchor: SVGGElement; data: UsageSnapshot }>();
  const select = useCallback(
    (date?: string, anchor?: SVGGElement) => {
      setSelected(date && anchor ? { date, anchor, data } : undefined);
    },
    [data],
  );
  const plot = useMemo(() => usagePlot(data, group), [data, group]);
  const focus = selected?.data === data ? plot.series.find((b) => b.date === selected.date) : undefined;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <UsagePlot plot={plot} id={id} grain={data.grain} select={select} />
      {focus && selected && <UsageBarTooltip key={selected.date} anchor={selected.anchor} bar={focus} />}
      <div
        className="text-muted-foreground flex max-h-28 flex-wrap gap-x-4 gap-y-1 overflow-y-auto text-xs"
        aria-label="图表图例"
      >
        {plot.categories.map((c) => (
          <span key={c.key} className="inline-flex min-w-0 items-center gap-1.5" title={c.label}>
            <span className="size-2 shrink-0 rounded-sm" style={{ background: c.color }} />
            <span className="max-w-40 truncate">{c.label}</span>
          </span>
        ))}
      </div>
      <p className="text-muted-foreground min-h-4 text-[11px]">悬停或聚焦时间段查看用量；图表仅包含已知数值。</p>
    </div>
  );
});
