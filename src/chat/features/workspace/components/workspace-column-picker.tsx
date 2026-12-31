import type { WorkspaceColumn } from '@/mygo';
import { Button } from '@/chat/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { cn } from '@/lib/class-names';

import { columnVisual, columnIcons, columnColors } from './workspace-column-appearance';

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
        <Button type="button" variant="ghost" size="icon-xs" className="relative size-7" aria-label={`自定义${column.label}外观`}>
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
          {columnColors.map(([id, name, swatch]) => (
            <Button
              variant="plain"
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
          {columnIcons.map(([id, name, Symbol]) => (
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
