import { forImageSave } from '@/chat/features/editor/lib/preview-bytes';
import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import * as Dialog from '@/chat/ui/dialog-base';
import { isMyGo } from 'mygo-runtime';
import { Check, Copy, Download, FileText, Maximize, X, ZoomIn, ZoomOut } from 'lucide-react';

import { AppService } from '@/mygo';
import { FileActionLink } from '@/chat/features/files/components/file-action-link';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';

export type ViewerImage = {
  name: string;
  dataUrl: string;
  sourcePath?: string;
  workspacePath?: string | undefined;
};

const FIT = { scale: 1, x: 0, y: 0 };
const MIN_SCALE = 0.35;
const MAX_SCALE = 8;
const STEP = 1.25;

function sourceDisplayPath(source: string): string {
  try {
    return decodeURIComponent(/^file:/i.test(source) ? new URL(source).pathname.replace(/^\/([a-z]:\/)/i, '$1') : source);
  } catch {
    return source;
  }
}

export function asPNG(image: HTMLImageElement) {
  const { naturalWidth: width, naturalHeight: height } = image;
  if (!width || !height || width * height > 32_000_000) throw new Error('图片未加载或尺寸过大');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法读取图片');
  context.drawImage(image, 0, 0);
  return canvas.toDataURL('image/png');
}

function ViewerContent({ image, onClose }: { image: ViewerImage; onClose: () => void }) {
  const img = useRef<HTMLImageElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const down = useRef<{ id: number; x: number; y: number; originX: number; originY: number } | null>(null);
  const stagePress = useRef(false);
  const [transform, setTransform] = useState(FIT);
  const [dragging, setDragging] = useState(false);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState('');
  const fromData = image.dataUrl.startsWith('data:') || image.dataUrl.startsWith('blob:');
  const returnFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, []);

  const constrain = (x: number, y: number, scale: number) => {
    const width = img.current?.offsetWidth ?? 0;
    const height = img.current?.offsetHeight ?? 0;
    const box = stage.current;
    const maxX = Math.max(0, (width * scale - (box?.clientWidth ?? width)) / 2);
    const maxY = Math.max(0, (height * scale - (box?.clientHeight ?? height)) / 2);
    return { x: Math.max(-maxX, Math.min(maxX, x)), y: Math.max(-maxY, Math.min(maxY, y)), scale };
  };
  const zoom = (factor: number, clientX?: number, clientY?: number) =>
    setTransform((old) => {
      const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, old.scale * factor));
      const bounds = stage.current?.getBoundingClientRect();
      const dx = clientX !== undefined && bounds ? clientX - bounds.left - bounds.width / 2 : 0;
      const dy = clientY !== undefined && bounds ? clientY - bounds.top - bounds.height / 2 : 0;
      const ratio = scale / old.scale;
      return constrain(dx + (old.x - dx) * ratio, dy + (old.y - dy) * ratio, scale);
    });
  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (down.current?.id !== event.pointerId) return;
    down.current = null;
    setDragging(false);
  };
  const copy = async () => {
    try {
      if (!img.current) return;
      const png = asPNG(img.current);
      if (isMyGo()) await AppService.copyPreviewImage(png);
      else {
        const blob = await (await fetch(png)).blob();
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      }
      setFeedback('已复制图片');
    } catch {
      setFeedback('复制图片失败');
    }
  };
  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      if (isMyGo()) {
        if (await AppService.savePreviewImage(await forImageSave(image.dataUrl), image.name)) setFeedback('已保存图片');
      } else {
        const link = document.createElement('a');
        link.href = image.dataUrl;
        link.download = image.name;
        link.click();
      }
    } catch {
      setFeedback('保存图片失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog.Content
      data-native-chat-media-viewer=""
      aria-describedby={undefined}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex max-h-none min-h-0 max-w-none flex-col overflow-hidden bg-black/80 outline-none"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        if (event.target instanceof HTMLElement) event.target.focus({ preventScroll: true });
      }}
      onPointerDownOutside={(event) => event.preventDefault()}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        returnFocus.current?.focus({ preventScroll: true });
      }}
      onKeyDown={(event) => {
        if (event.defaultPrevented || !ready || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === '+' || event.key === '=') zoom(STEP);
        else if (event.key === '-') zoom(1 / STEP);
        else if (event.key === '0') setTransform(FIT);
        else return;
        event.preventDefault();
      }}
    >
      <div
        ref={stage}
        className={cn(
          'absolute inset-0 grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] place-items-center overflow-hidden p-5',
          dragging && 'cursor-grabbing',
        )}
        onClick={(event) => {
          if (event.target === event.currentTarget && stagePress.current) onClose();
          stagePress.current = false;
        }}
        onWheel={(event) => {
          if (!ready || event.deltaY === 0) return;
          zoom(
            Math.exp(-Math.max(-160, Math.min(160, event.deltaY)) * (event.deltaMode ? 0.08 : 0.003)),
            event.clientX,
            event.clientY,
          );
        }}
        onPointerDown={(event) => {
          stagePress.current = event.button === 0 && event.target === event.currentTarget;
          if (!ready || event.button !== 0 || event.target !== img.current || transform.scale <= 1) return;
          down.current = { id: event.pointerId, x: event.clientX, y: event.clientY, originX: transform.x, originY: transform.y };
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragging(true);
        }}
        onPointerMove={(event) => {
          const drag = down.current;
          if (!drag || drag.id !== event.pointerId) return;
          setTransform(constrain(drag.originX + event.clientX - drag.x, drag.originY + event.clientY - drag.y, transform.scale));
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
      >
        {image.dataUrl && !failed ? (
          <img
            ref={img}
            src={image.dataUrl}
            alt={image.name}
            draggable={false}
            onLoad={() => setReady(true)}
            onError={() => {
              setReady(false);
              setFailed(true);
            }}
            onDoubleClick={() => (transform.scale === 1 ? zoom(2) : setTransform(FIT))}
            data-preview-scale={transform.scale}
            className={cn(
              'max-h-full max-w-full touch-none object-contain shadow-2xl select-none',
              transform.scale > 1 && !dragging && 'cursor-grab',
            )}
            style={{ transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})` }}
          />
        ) : (
          <div role="status" className="bg-card text-card-foreground rounded-lg px-4 py-3 text-sm">
            图片无法加载
          </div>
        )}
      </div>
      <div className="pointer-events-none absolute inset-x-3 top-12 flex items-start justify-end gap-3">
        <Dialog.Title className="border-border bg-background text-foreground pointer-events-auto mr-auto min-w-0 truncate rounded-md border px-2 py-1 text-sm shadow-xs">
          {image.name}
        </Dialog.Title>
        <div
          role="group"
          aria-label="图片操作"
          className="border-border bg-background text-foreground pointer-events-auto flex shrink-0 items-center gap-0.5 rounded-md border p-0.5 shadow-xs"
        >
          <ViewerButton
            label="缩小"
            shortcut="-"
            disabled={!ready || transform.scale <= MIN_SCALE}
            onClick={() => zoom(1 / STEP)}
          >
            <ZoomOut />
          </ViewerButton>
          <ViewerButton label="放大" shortcut="+" disabled={!ready || transform.scale >= MAX_SCALE} onClick={() => zoom(STEP)}>
            <ZoomIn />
          </ViewerButton>
          <ViewerButton
            label="适应窗口"
            shortcut="0"
            disabled={!ready || transform.scale === 1}
            onClick={() => setTransform(FIT)}
          >
            <Maximize />
          </ViewerButton>
          <ViewerButton label="复制图片" disabled={!ready || !fromData} onClick={() => void copy()}>
            {feedback === '已复制图片' ? <Check /> : <Copy />}
          </ViewerButton>
          <ViewerButton label="保存图片" disabled={!ready || !fromData || saving} onClick={() => void save()}>
            <Download />
          </ViewerButton>
          {image.sourcePath && isMyGo() ? (
            <FileActionLink
              path={sourceDisplayPath(image.sourcePath)}
              imageSource={image.sourcePath}
              workspacePath={image.workspacePath}
              onSettings={onClose}
              triggerLabel="图片文件操作"
              className="hover:bg-accent inline-flex size-7 items-center justify-center rounded-md"
            >
              <FileText className="size-4" aria-hidden />
            </FileActionLink>
          ) : null}
          <ViewerButton label="关闭图片预览" shortcut="Esc" onClick={onClose}>
            <X />
          </ViewerButton>
        </div>
      </div>
      {feedback && (
        <span
          role="status"
          className="bg-background text-foreground absolute top-[86px] right-3 rounded-md px-2 py-1 text-xs shadow-xs"
        >
          {feedback}
        </span>
      )}
    </Dialog.Content>
  );
}

function ViewerButton({
  label,
  shortcut,
  disabled,
  onClick,
  children,
}: {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      tooltip={shortcut ? label + ' (' + shortcut + ')' : true}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

export function MediaViewer({ image, onClose }: { image: ViewerImage | null; onClose: () => void }) {
  if (!image) return null;
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <ViewerContent key={image.name + '\0' + (image.sourcePath ?? '')} image={image} onClose={onClose} />
      </Dialog.Portal>
    </Dialog.Root>
  );
}
