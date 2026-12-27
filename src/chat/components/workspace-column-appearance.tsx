import {
  Ban,
  Circle,
  CircleAlert,
  CircleDashed,
  CircleDot,
  CircleEllipsis,
  CirclePause,
  CirclePlay,
  Flag,
  Timer,
} from 'lucide-react';
import type { WorkspaceColumn } from '@/mygo';
import { Button } from '@/chat/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { cn } from '@/lib/class-names';

function WorkflowIcon({ className, kind }: { className?: string | undefined; kind: 'progress' | 'review' | 'done' }) {
  const done = kind === 'done';
  return (
    <svg className={className} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <circle
        cx="6"
        cy="6"
        r={done ? 5.1 : 4.9}
        fill={done ? 'currentColor' : 'var(--background)'}
        stroke={done ? 'none' : 'currentColor'}
        strokeWidth="1.45"
      />
      <path
        d={kind === 'progress' ? 'M6 3.75v2.7' : done ? 'M4 6.05 5.25 7.25 8.05 4.7' : 'M4.15 6.05 5.25 7.05 7.7 4.75'}
        stroke={done ? 'white' : 'currentColor'}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.25"
      />
    </svg>
  );
}
const Progress = ({ className }: { className?: string }) => <WorkflowIcon kind="progress" className={className} />;
const Review = ({ className }: { className?: string }) => <WorkflowIcon kind="review" className={className} />;
const Done = ({ className }: { className?: string }) => <WorkflowIcon kind="done" className={className} />;
const icons = [
  ['circle', '圆形', Circle],
  ['circle-dot', '圆点', CircleDot],
  ['circle-progress', '进度', Progress],
  ['circle-dashed', '虚线', CircleDashed],
  ['circle-ellipsis', '等待', CircleEllipsis],
  ['git-pull-request', '审核', Review],
  ['timer', '计时器', Timer],
  ['flag', '旗帜', Flag],
  ['circle-alert', '提醒', CircleAlert],
  ['circle-pause', '暂停', CirclePause],
  ['circle-play', '播放', CirclePlay],
  ['circle-check', '勾选', Done],
  ['ban', '阻塞', Ban],
  ['conductor-done', '完成', Done],
  ['conductor-review', '评审中', Review],
  ['conductor-progress', '进行中', Progress],
] as const;
const colors = [
  ['neutral', '中性', 'var(--muted-foreground)'],
  ['blue', '蓝色', 'var(--color-blue-500)'],
  ['sky', '天蓝', 'var(--color-sky-500)'],
  ['violet', '紫色', 'var(--color-violet-500)'],
  ['amber', '琥珀', 'var(--color-amber-500)'],
  ['emerald', '翠绿', 'var(--color-emerald-500)'],
  ['rose', '玫红', 'var(--color-rose-500)'],
  ['zinc', '灰色', 'var(--color-zinc-500)'],
  ['conductor-done', '完成色', '#c7a594'],
  ['conductor-review', '评审色', '#16a34a'],
  ['conductor-progress', '进行色', '#d4a300'],
] as const;

export function columnVisual(column: WorkspaceColumn) {
  const color = colors.find(([id]) => id === column.color)?.[2] ?? colors[0][2];
  const icon = icons.find(([id]) => id === column.icon)?.[2] ?? CircleDot;
  return { icon, color };
}

export function ColumnAppearance({
  column,
  change,
  disabled,
}: {
  column: WorkspaceColumn;
  change: (patch: Partial<Pick<WorkspaceColumn, 'color' | 'icon'>>) => void;
  disabled: boolean;
}) {
  const { icon: Icon, color } = columnVisual(column);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="relative size-7"
          aria-label={`自定义${column.label}外观`}
        >
          <span className="absolute size-4 rounded-full opacity-20" style={{ backgroundColor: color }} />
          <span className="relative" style={{ color }}>
            <Icon className="size-3.5" />
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        data-workspace-status-appearance-popover=""
        tone="menu"
        side="left"
        align="end"
        sideOffset={8}
        className="w-72 p-2"
        aria-label="状态外观"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div className="text-muted-foreground px-1 py-1 text-[11px] font-semibold">颜色</div>
        <div className="grid grid-cols-8 gap-1">
          {colors.map(([id, name, swatch]) => (
            <Button variant="plain"
              type="button"
              key={id}
              tooltip={name}
              disabled={disabled}
              aria-label={`将${column.label}颜色设为${name}`}
              aria-pressed={column.color === id}
              className={cn(
                'hover:bg-accent focus-visible:ring-ring flex size-8 items-center justify-center rounded-md border border-transparent outline-none focus-visible:ring-1',
                column.color === id && 'bg-accent border-ring',
              )}
              onClick={() => change({ color: id })}
            >
              <span className="size-3.5 rounded-full" style={{ backgroundColor: swatch }} />
            </Button>
          ))}
        </div>
        <div className="text-muted-foreground mt-2 px-1 py-1 text-[11px] font-semibold">图标</div>
        <div className="grid grid-cols-6 gap-1">
          {icons.map(([id, name, Symbol]) => (
            <Button
              type="button"
              key={id}
              tooltip={name}
              disabled={disabled}
              aria-label={`将${column.label}图标设为${name}`}
              aria-pressed={column.icon === id}
              className="size-8"
              size="icon-xs"
              variant={column.icon === id ? 'secondary' : 'ghost'}
              onClick={() => change({ icon: id })}
            >
              <Symbol />
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
