import { previewBlob } from '@/chat/features/editor/lib/preview-bytes';
import { PluginSuggestion } from '../../../plugins/market/suggestions';
import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { IS_MAC } from '@/chat/shared/lib/workbench-shortcuts';
import { WorkspaceMediaPlayer } from '../../editor/components/workspace-media-player';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { Copy, File, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import * as ContextMenu from '@/chat/ui/context-menu';
import { AppService, type WorkspaceDocument } from '@/mygo';
import { type FileTabState, useShellActions } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { openKeyboardContextMenu } from '@/chat/shared/lib/keyboard-context-menu';
import { containImage, fitImage, zoomImage, type ImageView } from '@/chat/features/editor/lib/image-viewport';
import { asPNG } from '../../editor/components/media-viewer';

function sizeLabel(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

const views = new WeakMap<FileTabState, { version: string; view: ImageView }>();
const PdfPreview = lazy(() => import('../../editor/components/pdf-preview'));
const step = 1.25;
export function WorkspaceImage({
  tab,
  src,
  size,
  version,
  vector = false,
  onUnsupported,
}: {
  tab: FileTabState;
  src: string;
  size: number;
  version: string;
  vector?: boolean;
  onUnsupported?: (() => void) | undefined;
}) {
  const actions = useShellActions();
  const stage = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const [image, setImage] = useState({ width: 0, height: 0 });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [failed, setFailed] = useState(false);
  const [manual, setManual] = useState<ImageView | null>(() => {
    const cached = views.get(tab);
    return cached?.version === version ? cached.view : null;
  });
  const drag = useRef<{ id: number; x: number; y: number; view: ImageView; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const fit = fitImage(image, viewport, vector);
  const view = containImage(manual ?? { scale: fit, x: 0, y: 0 }, image, viewport);
  const { scale, x, y } = view;
  const loaded = image.width > 0 && !failed;
  const percent = Math.round(scale * 100);
  const change = (next: ImageView | null) => {
    if (next) {
      next = containImage(next, image, viewport);
      views.set(tab, { version, view: next });
    } else views.delete(tab);
    setManual(next);
  };
  const zoom = (next: number, cx = 0, cy = 0) => change(zoomImage(view, next, fit, cx, cy));
  useLayoutEffect(() => {
    const node = stage.current;
    if (!node) return;
    const measure = () => setViewport({ width: node.clientWidth, height: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const node = stage.current;
    if (!node || !loaded) return;
    const wheel = (event: WheelEvent) => {
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 800 : 1;
      event.preventDefault();
      if (event.ctrlKey) {
        const box = node.getBoundingClientRect();
        zoom(
          scale * Math.exp(-Math.max(-100, Math.min(100, event.deltaY * unit)) / 150),
          event.clientX - box.left - box.width / 2,
          event.clientY - box.top - box.height / 2,
        );
      } else if (scale > fit) change({ scale, x: x - event.deltaX * unit, y: y - event.deltaY * unit });
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  });
  const release = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
    if (!start.moved && event.type === 'pointerup') {
      const box = event.currentTarget.getBoundingClientRect();
      if (manual && (scale >= 1 || event.altKey)) change(null);
      else
        zoom(
          event.altKey ? scale / step : scale === 1 ? scale * step : 1,
          event.clientX - box.left - box.width / 2,
          event.clientY - box.top - box.height / 2,
        );
    }
  };
  const copy = async () => {
    try {
      if (!img.current) return;
      await AppService.copyPreviewImage(asPNG(img.current));
      actions.notifyToast('已复制图片');
    } catch {
      actions.notifyToast('复制图片失败');
    }
  };
  const control = 'hover:bg-accent hover:text-foreground rounded p-1 disabled:opacity-50';
  return (
    <div
      className="text-muted-foreground flex min-h-0 flex-1 flex-col text-xs"
      data-image-viewer=""
      onKeyDown={(event) => {
        if (
          !loaded ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.altKey ||
          !(event.metaKey || event.ctrlKey)
        )
          return;
        if (event.key === '0') change(null);
        else if (event.key === '+' || event.key === '=') zoom(scale * step);
        else if (event.key === '-') zoom(scale / step);
        else if (event.key === 'c') void copy();
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild disabled={!loaded}>
          <div
            ref={stage}
            role="group"
            tabIndex={0}
            aria-label="图片预览"
            onKeyDown={openKeyboardContextMenu}
            className="bg-muted/20 focus-visible:ring-ring relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden outline-none select-none focus-visible:ring-1 focus-visible:ring-inset"
            style={{ cursor: !loaded ? 'default' : dragging ? 'grabbing' : scale > fit ? 'grab' : 'zoom-in' }}
            onPointerDown={(event) => {
              if (!loaded || event.button !== 0 || !event.isPrimary || event.ctrlKey) return;
              event.currentTarget.focus({ preventScroll: true });
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, view, moved: false };
            }}
            onPointerMove={(event) => {
              const start = drag.current;
              if (!start || event.pointerId !== start.id) return;
              const dx = event.clientX - start.x,
                dy = event.clientY - start.y;
              if (!start.moved && Math.hypot(dx, dy) < 3) return;
              start.moved = true;
              if (scale <= fit) return;
              setDragging(true);
              change({ ...start.view, x: start.view.x + dx, y: start.view.y + dy });
            }}
            onPointerUp={release}
            onPointerCancel={release}
            onLostPointerCapture={release}
          >
            {failed ? (
              <span role="alert">图片无法加载</span>
            ) : (
              <img
                ref={img}
                src={src}
                alt={tab.title}
                draggable={false}
                className="pointer-events-none max-h-none max-w-none shrink-0"
                onLoad={(event) => {
                  const el = event.currentTarget;
                  setImage({ width: el.naturalWidth, height: el.naturalHeight });
                }}
                onError={() => {
                  setFailed(true);
                  onUnsupported?.();
                }}
                style={{
                  visibility: loaded ? 'visible' : 'hidden',
                  width: image.width * scale,
                  height: image.height * scale,
                  transform: 'translate(' + x + 'px,' + y + 'px)',
                }}
              />
            )}
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className="work-menu z-[90] min-w-36 text-xs">
            <ContextMenu.Item
              className="data-highlighted:bg-accent flex items-center gap-2 rounded-md px-2 py-1.5 outline-none"
              onSelect={() => void copy()}
            >
              <Copy className="size-3.5" />
              复制图片
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      <div className="work-pane-tools flex-wrap gap-x-3 border-t border-(--work-divider) py-1 tabular-nums">
        <div className="flex items-center gap-1">
          <Button
            variant="plain"
            type="button"
            className={control}
            tooltip={IS_MAC ? '缩小 (⌘-)' : '缩小 (Ctrl+-)'}
            aria-label="缩小"
            disabled={!loaded || scale <= Math.min(1, fit / 4)}
            onClick={() => zoom(scale / step)}
          >
            <ZoomOut size={14} />
          </Button>
          <Button
            variant="plain"
            type="button"
            className={control}
            tooltip={IS_MAC ? '适应窗口 (⌘0)' : '适应窗口 (Ctrl+0)'}
            aria-label="适应窗口"
            disabled={!manual}
            onClick={() => change(null)}
          >
            <RotateCcw size={14} />
          </Button>
          <Button
            variant="plain"
            type="button"
            className={control}
            tooltip={IS_MAC ? '放大 (⌘+)' : '放大 (Ctrl++)'}
            aria-label="放大"
            disabled={!loaded || scale >= Math.max(1, fit * 8)}
            onClick={() => zoom(scale * step)}
          >
            <ZoomIn size={14} />
          </Button>
          <Button
            variant="plain"
            type="button"
            className="hover:bg-accent hover:text-foreground ml-1 rounded px-1 disabled:hover:bg-transparent"
            tooltip="实际大小"
            aria-label="实际大小"
            disabled={!loaded || percent === 100}
            onClick={() => zoom(1)}
          >
            {loaded ? percent + '%' : '—'}
          </Button>
        </div>
        <span className="min-w-0 truncate" ref={titleOnOverflow(tab.title)}>
          {tab.title}
        </span>
        {loaded && (
          <span>
            {image.width} × {image.height}
          </span>
        )}
        <span>{sizeLabel(size)}</span>
      </div>
    </div>
  );
}

export function WorkspaceFilePreview({
  tab,
  document: doc,
  onUnsupported,
  suggest = !tab.linked,
}: {
  tab: FileTabState;
  document: WorkspaceDocument;
  onUnsupported?: () => void;
  suggest?: boolean;
}) {
  const actions = useShellActions();
  const [failed, setFailed] = useState(false);
  const blob = ['image', 'audio', 'video', 'pdf'].includes(doc.kind) ? previewBlob(doc) : undefined;
  const [objectURL, setURL] = useState<{ blob: Blob; url: string }>();
  useLayoutEffect(() => {
    if (!blob || doc.kind === 'pdf') return;
    const url = URL.createObjectURL(blob);
    setURL({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob, doc.kind]);
  if (blob && doc.kind !== 'pdf' && objectURL?.blob !== blob) return null;
  const source = blob && objectURL?.blob === blob ? objectURL.url : doc.content;
  if (doc.kind === 'image')
    return <WorkspaceImage tab={tab} src={source} size={doc.size} version={doc.version} onUnsupported={onUnsupported} />;
  if (doc.kind === 'pdf')
    return (
      <Suspense
        fallback={
          <div role="status" className="file-pane-status">
            正在加载 PDF…
          </div>
        }
      >
        <PdfPreview tab={tab} source={blob ?? doc.content} />
      </Suspense>
    );
  const reveal = tab.linked ? null : (
    <Button
      type="button"
      size="xs"
      variant="outline"
      onClick={() =>
        void AppService.revealWorkspaceItem(tab.projectPath, tab.path).catch(() => actions.notifyToast('无法显示此文件'))
      }
    >
      在文件管理器中显示
    </Button>
  );
  if (doc.kind === 'excerpt')
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-document-kind="excerpt">
        <div className="work-pane-tools flex-wrap justify-between gap-2 border-b border-(--work-divider) py-1">
          文件大小为 {sizeLabel(doc.size)}，只读显示开头约 128 KB。{reveal}
        </div>
        <pre tabIndex={0} className="min-h-0 flex-1 overflow-auto p-3 font-mono text-xs leading-5">
          {doc.content}
        </pre>
      </div>
    );
  if (!failed && (doc.kind === 'audio' || doc.kind === 'video')) {
    return (
      <WorkspaceMediaPlayer
        key={doc.version}
        tab={tab}
        kind={doc.kind}
        version={doc.version}
        src={source}
        size={sizeLabel(doc.size)}
        reveal={tab.linked ? null : reveal}
        failed={() => {
          setFailed(true);
          onUnsupported?.();
        }}
      />
    );
  }
  return (
    <div className="file-pane-status" role="status" data-document-kind={doc.kind}>
      <File />
      <span>
        {failed ? '当前系统不支持此媒体格式' : doc.kind === 'oversized' ? '媒体超过 8 MB 预览上限' : '无法预览此二进制文件'} ·{' '}
        {sizeLabel(doc.size)}
      </span>
      {suggest && <PluginSuggestion path={tab.path} />}
      {reveal}
    </div>
  );
}
