import { Button } from '@/chat/ui/button';
import { Coffee, Loader2 } from 'lucide-react';
import { awakeChoices, useAwakeStatus } from '@/chat/lib/use-awake-status';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuCheckboxItem,
  DropdownMenuSeparator,
} from '@/chat/ui/dropdown-menu';

export function AwakeStatusButton() {
  const { mode, screen, active, available, busy, update, lid, lidActive, lidPending, lidError } = useAwakeStatus();
  const label = awakeChoices.find((choice) => choice.mode === mode)?.label ?? '关闭';
  const status = available ? `${label} · ${active ? '生效中' : '未生效'}` : '服务不可用';
  const modeStatus = mode === 'auto' ? (active ? '生效中' : '空闲') : label;
  const lidStatus = lidPending ? '，正在调整合盖设置' : lidActive ? '，合盖保持联网' : '';
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="plain"
          type="button"
          tooltip={available ? `保持电脑唤醒：${modeStatus}${lidStatus}` : '防休眠服务不可用'}
          data-awake-trigger=""
          data-awake-active={active}
          className="text-muted-foreground hover:bg-accent/70 hover:text-foreground inline-flex cursor-pointer items-center rounded px-1 py-0.5 transition-colors"
          aria-label={`防止电脑休眠，${status}${lidStatus}`}
        >
          {lidPending ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <Coffee className={active ? 'text-foreground size-3' : 'size-3'} />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="end"
        sideOffset={8}
        collisionPadding={8}
        className="w-64 max-w-[calc(100vw-1rem)]"
        data-awake-menu=""
      >
        <DropdownMenuLabel className="flex items-center justify-between gap-3">
          <span>防止电脑休眠</span>
          <span className="text-muted-foreground font-normal">{status}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup value={mode} onValueChange={(next) => void update(next)}>
          {awakeChoices.map((row) => (
            <DropdownMenuRadioItem key={row.mode} value={row.mode} disabled={!available || busy} className="py-1.5">
              <span className="flex flex-col">
                <span>{row.label}</span>
                <span className="text-muted-foreground text-[11px] font-normal">{row.description}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={mode !== 'off' && screen}
          disabled={mode === 'off' || !available || busy}
          onCheckedChange={(value) => void update(mode, value === true)}
        >
          <span className="flex flex-col">
            <span>保持屏幕常亮</span>
            <span className="text-muted-foreground text-[11px] font-normal">不让屏幕关闭</span>
          </span>
        </DropdownMenuCheckboxItem>
        {lid && (
          <DropdownMenuCheckboxItem
            checked={lid.checked}
            disabled={lid.disabled}
            onCheckedChange={(value) => lid.onChange(value === true)}
          >
            <span className="flex flex-col">
              <span>{lid.label}</span>
              <span className={`text-[11px] font-normal ${lidError ? 'text-destructive' : 'text-muted-foreground'}`}>
                {lid.description}
              </span>
            </span>
          </DropdownMenuCheckboxItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
