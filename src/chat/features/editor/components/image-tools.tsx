import {
  ArrowUpRight,
  Check,
  Circle,
  Eraser,
  Link2,
  MessageSquarePlus,
  PenLine,
  Redo2,
  Scaling,
  Square,
  Trash2,
  Type,
  Undo2,
  Unlink2,
  WandSparkles,
  X,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button } from '@/chat/ui/button';
import { Input } from '@/chat/ui/input';
import { cn } from '@/lib/class-names';
import { maxSide, resizeDimensions, validSize, type ImageTool, type Shape } from '../lib/image-edits';
import type { ImageSize } from '../lib/image-viewport';

const tools = [
  ['draw', '标注', PenLine],
  ['comment', '添加评论', MessageSquarePlus],
  ['remove', '移除背景', WandSparkles],
  ['erase', '擦除', Eraser],
  ['resize', '调整大小', Scaling],
] as const;
const shapes = [
  ['pen', '画笔', PenLine],
  ['arrow', '箭头', ArrowUpRight],
  ['rect', '矩形', Square],
  ['ellipse', '椭圆', Circle],
  ['text', '文字', Type],
] as const;
const colors = [
  ['红色', '#e62d39'],
  ['橙色', '#fa8b00'],
  ['绿色', '#009764'],
  ['蓝色', '#1267e5'],
  ['黑色', '#1b1b1f'],
  ['白色', '#ffffff'],
] as const;

export const toolGroup =
  'bg-popover text-popover-foreground border-foreground/10 flex max-w-full flex-wrap items-center justify-center gap-1 rounded-2xl border p-1 shadow-sm';
const selected =
  'aria-pressed:bg-primary/12 aria-pressed:text-primary aria-pressed:ring-primary/20 aria-pressed:ring-1 aria-pressed:ring-inset';

export function ActionButton({
  label,
  children,
  onClick,
  disabled,
  pressed,
  shortcut,
  className,
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean | undefined;
  pressed?: boolean;
  shortcut?: string;
  className?: string;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      aria-pressed={pressed}
      tooltip={shortcut ? label + ' (' + shortcut + ')' : true}
      disabled={disabled}
      onClick={onClick}
      className={cn('rounded-full pointer-coarse:size-10', selected, className)}
    >
      {children}
    </Button>
  );
}

export function ImageToolbar({
  tool,
  select,
  undo,
  redo,
  disabled,
}: {
  tool: ImageTool | null;
  select: (tool: ImageTool) => void;
  undo: (() => void) | undefined;
  redo: (() => void) | undefined;
  disabled: boolean;
}) {
  return (
    <div role="group" aria-label="图片编辑工具" className={cn(toolGroup, 'gap-0.5')}>
      {tools.map(([value, label, Icon]) => (
        <Button
          key={value}
          type="button"
          size="sm"
          variant="ghost"
          className={cn('h-8 min-w-8 gap-1.5 rounded-xl text-[13px] pointer-coarse:h-10 pointer-coarse:min-w-10', selected)}
          aria-label={label}
          tooltip
          aria-pressed={tool === value}
          disabled={disabled}
          onClick={() => select(value)}
        >
          <Icon />
          <span className="hidden min-[560px]:inline">{label}</span>
        </Button>
      ))}
      <span className="bg-border mx-1 h-4 w-px" aria-hidden />
      <ActionButton label="撤销" onClick={() => undo?.()} disabled={!undo}>
        <Undo2 />
      </ActionButton>
      <ActionButton label="重做" onClick={() => redo?.()} disabled={!redo}>
        <Redo2 />
      </ActionButton>
    </div>
  );
}

export function SizeSlider({
  name,
  min,
  max,
  value,
  onChange,
  unit = ' px',
}: {
  name: string;
  min: number;
  max: number;
  value: number;
  onChange: (value: number) => void;
  unit?: string;
}) {
  return (
    <label className="flex items-center gap-2 px-2 text-xs whitespace-nowrap">
      {name}
      <input
        aria-label={name}
        type="range"
        min={min}
        max={max}
        className="accent-primary h-7 w-24 cursor-pointer"
        value={value}
        onChange={(event) => onChange(event.target.valueAsNumber)}
      />
      <span className="min-w-8 tabular-nums">
        {value}
        {unit}
      </span>
    </label>
  );
}

export function DrawControls({
  shape,
  selectShape,
  color,
  selectColor,
  width,
  setWidth,
}: {
  shape: Shape;
  selectShape: (value: Shape) => void;
  color: string;
  selectColor: (value: string) => void;
  width: number;
  setWidth: (value: number) => void;
}) {
  return (
    <div role="group" aria-label="标注选项" className={toolGroup}>
      <div className="flex">
        {shapes.map(([value, label, Icon]) => (
          <ActionButton key={value} label={label} pressed={shape === value} onClick={() => selectShape(value)}>
            <Icon />
          </ActionButton>
        ))}
      </div>
      <div className="border-border flex items-center border-x px-1.5">
        {colors.map(([name, value]) => (
          <Button
            key={value}
            type="button"
            variant="plain"
            tooltip
            aria-label={name}
            aria-pressed={color === value}
            className="group grid size-7 place-items-center rounded-full"
            onClick={() => selectColor(value)}
          >
            <span
              className="border-foreground/20 group-aria-pressed:ring-foreground/70 ring-offset-popover grid size-5 place-items-center rounded-full border group-aria-pressed:ring-1 group-aria-pressed:ring-offset-2"
              style={{ background: value }}
            >
              {color === value && (
                <Check aria-hidden className={cn('size-3', value === '#ffffff' ? 'text-black' : 'text-white')} strokeWidth={3} />
              )}
            </span>
          </Button>
        ))}
      </div>
      <SizeSlider
        name={shape === 'text' ? '字号' : '粗细'}
        min={shape === 'text' ? 10 : 1}
        max={shape === 'text' ? 96 : 24}
        value={width}
        onChange={setWidth}
      />
    </div>
  );
}

export function ResizeControls({
  size,
  apply,
  cancel,
}: {
  size: ImageSize;
  apply: (size: ImageSize) => void;
  cancel: () => void;
}) {
  const [locked, setLocked] = useState(true);
  const [next, setNext] = useState<ImageSize>(size);
  const valid = validSize(next);
  const input = (field: keyof ImageSize, name: string) => (
    <label className="flex items-center gap-1.5 text-xs">
      {name}
      <Input
        type="number"
        aria-label={name + '（像素）'}
        min={1}
        max={maxSide}
        step={1}
        className="w-22 text-sm tabular-nums"
        value={Number.isFinite(next[field]) ? next[field] : ''}
        onChange={(event) => setNext(resizeDimensions(locked ? size : next, field, event.target.valueAsNumber, locked))}
      />
    </label>
  );
  return (
    <form
      className={cn(toolGroup, 'gap-2 px-2.5 py-1.5')}
      aria-label="调整图片大小"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) apply(next);
      }}
    >
      {input('width', '宽')}
      <ActionButton
        label="锁定比例"
        pressed={locked}
        onClick={() => {
          if (!locked) setNext(resizeDimensions(size, 'width', next.width, true));
          setLocked(!locked);
        }}
      >
        {locked ? <Link2 /> : <Unlink2 />}
      </ActionButton>
      {input('height', '高')}
      <span className="text-muted-foreground text-xs">px</span>
      <Button type="button" variant="ghost" size="sm" onClick={cancel}>
        取消
      </Button>
      <Button type="submit" size="sm" disabled={!valid || (next.width === size.width && next.height === size.height)}>
        应用尺寸
      </Button>
      {!valid && (
        <span role="alert" className="text-destructive basis-full text-center text-xs">
          宽高须为 1 至 16384 的整数，最多 3200 万像素
        </span>
      )}
    </form>
  );
}

export function LabelControls({
  label,
  value,
  onChange,
  confirm,
  cancel,
  remove,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  confirm: () => void;
  cancel: () => void;
  remove: (() => void) | undefined;
}) {
  return (
    <form
      className={cn(toolGroup, 'w-[min(100%,30rem)] flex-nowrap gap-1 pr-2 pl-3')}
      onSubmit={(event) => {
        event.preventDefault();
        if (value.trim()) confirm();
      }}
    >
      <Input
        autoFocus
        aria-label={label}
        placeholder={label}
        surface="embedded"
        className="min-w-0 flex-1 pl-0"
        value={value}
        maxLength={500}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229))
            event.preventDefault();
        }}
      />
      {remove && (
        <ActionButton label="删除评论" onClick={remove}>
          <Trash2 />
        </ActionButton>
      )}
      <ActionButton label="取消" onClick={cancel}>
        <X />
      </ActionButton>
      <Button size="sm" type="submit" disabled={!value.trim()}>
        完成
      </Button>
    </form>
  );
}
