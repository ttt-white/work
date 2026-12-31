import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState, type RefObject } from 'react';
import { isMyGo } from 'mygo-runtime';
import {
  ArrowUp,
  Check,
  Copy,
  Download,
  ExternalLink,
  Image as ImageIcon,
  LoaderCircle,
  Maximize,
  Minimize,
  Scan,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { AppService } from '@/mygo';
import { canSendImage, sendBlock, useOptionalChat } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { Input } from '@/chat/ui/input';
import * as Dialog from '@/chat/ui/dialog-base';
import { Dialog as Confirm, DialogContent, DialogDescription, DialogTitle } from '@/chat/ui/dialog';
import { cn } from '@/lib/class-names';
import { FileActionLink } from '../../files/components/file-action-link';
import { focusPaneComposer } from '../../composer/lib/focus-pane-composer';
import { forImageSave } from '../lib/preview-bytes';
import { editedName, editHistory, imageNote, validSize, type ImageFrame, type ImageTool, type Shape } from '../lib/image-edits';
import { asPNG, naturalSize } from '../lib/image-render';
import { useImageBackground } from '../lib/use-image-background';
import { useImageStage } from '../lib/use-image-stage';
import type { ViewerImage, ViewerProps } from './media-viewer';
import { ImageCanvas, type LabelDraft } from './image-canvas';
import { ActionButton, DrawControls, ImageToolbar, LabelControls, ResizeControls, SizeSlider, toolGroup } from './image-tools';

type Props = ViewerProps & { image: ViewerImage };
type EditorHandle = { dirty: boolean; keyDown: (event: KeyboardEvent) => void };
const step = 1.25;
const automatic = { sample: null, tolerance: 24 };
function sourceDisplayPath(source: string): string {
  try {
    return decodeURIComponent(/^file:/i.test(source) ? new URL(source).pathname.replace(/^\/([a-z]:\/)/i, '$1') : source);
  } catch {
    return source;
  }
}

export default function ImageViewer(props: Props) {
  const { image, onClose } = props;
  const [origin, setOrigin] = useState<'local' | 'anonymous' | 'preview'>(() =>
    /^(data:|blob:)/i.test(image.dataUrl) ? 'local' : 'anonymous',
  );
  const [loaded, setLoaded] = useState<HTMLImageElement | null>(null);
  const [failed, setFailed] = useState(!image.dataUrl);
  const returnFocus = useRef<() => void>(null);
  const editor = useRef<EditorHandle>(null);
  const [discard, setDiscard] = useState(false);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) returnFocus.current = () => active.focus({ preventScroll: true });
  }, []);
  const close = () => {
    if (editor.current?.dirty) setDiscard(true);
    else onClose();
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Content
          data-native-chat-media-viewer=""
          aria-describedby={undefined}
          tabIndex={-1}
          className="bg-background/90 text-foreground [@media(prefers-reduced-transparency:reduce)]:bg-background fixed inset-0 z-50 flex max-h-none min-h-0 max-w-none flex-col overflow-hidden backdrop-blur-xl outline-none"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (event.target instanceof HTMLElement) event.target.focus({ preventScroll: true });
          }}
          onPointerDownOutside={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            returnFocus.current?.();
          }}
          onEscapeKeyDown={(event) => editor.current?.keyDown(event)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (!discard && event.key !== 'Escape' && event.currentTarget.contains(event.target as Node))
              editor.current?.keyDown(event.nativeEvent);
          }}
          onClick={(event) => event.stopPropagation()}
        >
          <Dialog.Title className="sr-only">{image.name}</Dialog.Title>
          {!loaded && !failed && (
            <img
              key={origin}
              className="hidden"
              alt=""
              crossOrigin={origin === 'anonymous' ? 'anonymous' : undefined}
              referrerPolicy="no-referrer"
              src={image.dataUrl}
              onLoad={(event) => setLoaded(event.currentTarget)}
              onError={() => {
                if (origin === 'anonymous') setOrigin('preview');
                else setFailed(true);
              }}
            />
          )}
          {loaded ? (
            <Editor
              {...props}
              source={loaded}
              origin={origin}
              close={close}
              controller={editor}
              applied={(groupId) => {
                if (groupId) returnFocus.current = () => focusPaneComposer(groupId);
                onClose();
              }}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center gap-3">
              <span role="status">{failed ? '图片无法加载' : '正在加载图片…'}</span>
              <ActionButton label="关闭图片预览" onClick={onClose}>
                <X />
              </ActionButton>
            </div>
          )}
          <Confirm open={discard} onOpenChange={setDiscard}>
            <DialogContent className="max-w-sm" showClose={false}>
              <DialogTitle>放弃图片编辑？</DialogTitle>
              <DialogDescription>本次修改和说明还没有应用到对话。</DialogDescription>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setDiscard(false)}>
                  继续编辑
                </Button>
                <Button type="button" variant="destructive" onClick={onClose}>
                  放弃修改
                </Button>
              </div>
            </DialogContent>
          </Confirm>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Editor({
  image,
  original,
  onApply,
  applied,
  source,
  origin,
  close,
  controller,
}: Props & {
  source: HTMLImageElement;
  origin: string;
  close: () => void;
  controller: RefObject<EditorHandle | null>;
  applied: (groupId?: string) => void;
}) {
  const chat = useOptionalChat();
  const [target] = useState(() => chat && { tab: chat.state.tabId, version: chat.state.draftVersion });
  const initial = naturalSize(source);
  const [{ past, current, future }, dispatch] = useReducer(editHistory, {
    past: [],
    current: { ...initial, marks: [], comments: [] },
    future: [],
  });
  const exportRef = useRef<(() => string) | null>(null);
  const [tool, setTool] = useState<ImageTool | null>(null);
  const [shape, setShape] = useState<Shape>('pen');
  const [color, setColor] = useState('#e62d39');
  const [penWidth, setPenWidth] = useState(4);
  const [fontSize, setFontSize] = useState(24);
  const [eraser, setEraser] = useState(32);
  const [label, setLabel] = useState<LabelDraft | null>(null);
  const { background, setBackground, result } = useImageBackground(source, current.mask);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [expanded, setExpanded] = useState(false);
  const stageView = useImageStage(current);
  const { manual, view, reset, fit, zoom } = stageView;
  // Chromium can move focus to the document when a control is disabled or
  // unmounted (e.g. the last undo). Keep shortcuts scoped to this dialog.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (active !== document.body && !active?.matches(':disabled')) return;
    const dialog = stageView.stage.current?.closest<HTMLElement>('[role="dialog"]');
    if (dialog && !dialog.closest('[aria-hidden="true"]') && (active === document.body || dialog.contains(active)))
      dialog.focus({ preventScroll: true });
  });
  const changed = !!(
    current.marks.length ||
    current.comments.length ||
    current.mask ||
    current.width !== initial.width ||
    current.height !== initial.height
  );
  const dirty = changed || !!message.trim() || !!label;
  const editable = origin !== 'preview' && validSize(initial);
  const draft = !!onApply || !!chat?.actions.applyImageEdit;
  const pending = !!label || !!background || tool === 'resize';
  const block = chat && sendBlock(chat.state);
  const agent = chat?.state.pendingSwitch ?? chat?.state.activeAgent;
  const textOnly =
    agent && chat?.state.agents[agent].models.find((entry) => entry.value === chat.state.selections[agent].model)?.textOnly;
  const canSend = !!chat?.actions.applyImageEdit && !onApply && !textOnly && canSendImage(chat.state, original);
  const outputName = changed || origin === 'anonymous' ? editedName(image.name) : image.name;
  const frame = useMemo(() => (result?.mask ? { ...current, mask: result.mask } : current), [current, result]);
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(''), 3500);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  function select(next: ImageTool | null) {
    setFeedback('');
    const active = next === tool ? null : next;
    setBackground(active === 'remove' ? { ...automatic } : null);
    setTool(active);
  }
  function commit(next: ImageFrame) {
    setFeedback('');
    dispatch(next);
    if (next.width !== current.width || next.height !== current.height) reset();
  }
  function history(direction: 'undo' | 'redo') {
    const next = direction === 'undo' ? past.at(-1) : future[0];
    if (!next || pending) return;
    if (next.width !== current.width || next.height !== current.height) reset();
    setFeedback('');
    dispatch(direction);
  }
  function saveLabel() {
    if (!label) return;
    if ('comment' in label) {
      const comments = [...current.comments];
      comments[label.index ?? comments.length] = { ...label.comment, text: label.comment.text.trim() };
      commit({ ...current, comments });
    } else commit({ ...current, marks: [...current.marks, { kind: 'text', ...label, text: label.text.trim(), color }] });
    setLabel(null);
  }
  const exportPNG = () => {
    if (!changed) return asPNG(source);
    if (!exportRef.current) throw new Error('无法导出图片，请调整尺寸后重试');
    return exportRef.current();
  };
  const output = () => (changed || origin === 'anonymous' ? exportPNG() : image.dataUrl);
  const copy = async () => {
    try {
      const png = exportPNG();
      if (isMyGo()) await AppService.copyPreviewImage(png);
      else await navigator.clipboard.write([new ClipboardItem({ 'image/png': fetch(png).then((res) => res.blob()) })]);
      setFeedback('已复制图片');
    } catch {
      setFeedback('复制图片失败，请尝试保存图片');
    }
  };
  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const url = output();
      if (isMyGo()) {
        if (await AppService.savePreviewImage(await forImageSave(url), outputName)) setFeedback('已保存图片');
      } else {
        const link = document.createElement('a');
        link.href = url;
        link.download = outputName;
        link.click();
      }
    } catch {
      setFeedback('保存图片失败，请尝试缩小图片');
    } finally {
      setSaving(false);
    }
  };
  const apply = async (send: boolean) => {
    if (saving || pending || (send && (!canSend || block))) return;
    setSaving(true);
    try {
      const dataUrl = await forImageSave(output());
      const edit = { name: outputName, dataUrl, note: imageNote(current.comments, message), original: original ?? undefined };
      if (!controller.current) return;
      if (onApply) onApply(edit);
      else if (chat?.actions.applyImageEdit && target) {
        chat.actions.applyImageEdit(target.tab, target.version, edit, send);
      } else return;
      applied(onApply ? undefined : chat?.state.groupId);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : '无法将图片添加到对话');
    } finally {
      setSaving(false);
    }
  };
  const undo = past.length && !pending ? () => history('undo') : undefined;
  const redo = future.length && !pending ? () => history('redo') : undefined;
  const labelText = label && ('comment' in label ? label.comment.text : label.text);
  const width = tool === 'erase' ? eraser : shape === 'text' ? fontSize : penWidth;
  const note = origin === 'preview' ? '此网站仅允许预览图片' : !editable ? '原图尺寸过大，仅支持预览和保存' : null;
  useImperativeHandle(controller, () => ({
    dirty,
    keyDown(event) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey) return;
      if (event.key === 'Escape') {
        if (label) setLabel(null);
        else if (tool) select(null);
        else if (expanded) setExpanded(false);
        else return;
      } else if (
        event.target instanceof HTMLElement &&
        event.target.closest('input:not([type="range"]),textarea,[contenteditable="true"]')
      )
        return;
      else if (event.metaKey || event.ctrlKey) {
        if (event.key.toLowerCase() === 'z') history(event.shiftKey ? 'redo' : 'undo');
        else if (event.key.toLowerCase() === 'y') history('redo');
        else if (event.key.toLowerCase() === 'c' && editable && !pending) void copy();
        else if (event.key.toLowerCase() === 's' && !pending && origin !== 'preview') void save();
        else return;
      } else if (event.key === '+' || event.key === '=') zoom(view.scale * step);
      else if (event.key === '-') zoom(view.scale / step);
      else if (event.key === '0') reset();
      else return;
      event.preventDefault();
      event.stopPropagation();
    },
  }));
  return (
    <>
      <header className="flex shrink-0 items-center justify-between gap-2 py-2 pr-[calc(12px+var(--mygo-titlebar-inset-right,0px))] pl-[calc(12px+var(--mygo-titlebar-inset-left,0px))] max-[560px]:flex-wrap">
        <div className="flex min-w-0 items-center gap-2 px-1 text-[13px]">
          <ImageIcon className="text-muted-foreground size-4 shrink-0" />
          <span className="truncate font-medium" title={image.name}>
            {image.name}
          </span>
          <span className="text-muted-foreground shrink-0 text-xs tabular-nums max-[680px]:hidden">
            {current.width} × {current.height}
          </span>
        </div>
        <div
          role="group"
          aria-label="图片操作"
          className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1.5"
        >
          <div className={cn(toolGroup, 'gap-0 rounded-full p-0.5')}>
            <ActionButton label="缩小" shortcut="-" disabled={view.scale <= fit / 4} onClick={() => zoom(view.scale / step)}>
              <ZoomOut />
            </ActionButton>
            <Button
              type="button"
              variant="ghost"
              aria-label="实际大小"
              tooltip="实际大小"
              onClick={() => zoom(1)}
              size="sm"
              className="min-w-12 rounded-full px-1 text-xs tabular-nums"
            >
              {Math.round(view.scale * 100)}%
            </Button>
            <ActionButton
              label="放大"
              shortcut="+"
              disabled={view.scale >= Math.max(1, fit * 8)}
              onClick={() => zoom(view.scale * step)}
            >
              <ZoomIn />
            </ActionButton>
            <ActionButton label="适应窗口" shortcut="0" disabled={!manual} onClick={reset}>
              <Scan />
            </ActionButton>
          </div>
          <div className={cn(toolGroup, 'gap-0 rounded-full p-0.5')}>
            {image.sourcePath && isMyGo() && (
              <FileActionLink
                path={sourceDisplayPath(image.sourcePath)}
                imageSource={image.sourcePath}
                workspacePath={image.workspacePath}
                onSettings={close}
                triggerLabel="图片文件操作"
                className="hover:bg-accent inline-flex h-8 items-center justify-center gap-1.5 rounded-full px-2 text-xs"
              >
                <ExternalLink className="size-4" aria-hidden />
                <span className="hidden md:inline">打开</span>
              </FileActionLink>
            )}
            <ActionButton label="复制图片" disabled={!editable || pending} onClick={() => void copy()}>
              {feedback === '已复制图片' ? <Check /> : <Copy />}
            </ActionButton>
            <ActionButton label="保存图片" disabled={origin === 'preview' || saving || pending} onClick={() => void save()}>
              <Download />
            </ActionButton>
            <ActionButton
              label={expanded ? '显示编辑工具' : '隐藏编辑工具'}
              disabled={pending}
              onClick={() => {
                select(null);
                setExpanded(!expanded);
              }}
            >
              {expanded ? <Minimize /> : <Maximize />}
            </ActionButton>
          </div>
          <ActionButton label="关闭图片预览" shortcut="Esc" className={cn(toolGroup, 'rounded-full p-0')} onClick={close}>
            <X />
          </ActionButton>
        </div>
      </header>
      <ImageCanvas
        image={source}
        name={image.name}
        stageView={stageView}
        exportRef={exportRef}
        frame={frame}
        tool={tool}
        color={color}
        shape={shape}
        width={width}
        commit={commit}
        label={label}
        setLabel={setLabel}
        sample={(sample) => setBackground({ sample, tolerance: background?.tolerance ?? automatic.tolerance })}
        onClose={close}
        onError={setFeedback}
      />
      {(feedback || note) && (
        <div
          role="status"
          className="bg-popover text-popover-foreground pointer-events-none absolute top-16 left-1/2 z-10 max-w-[90%] -translate-x-1/2 rounded-xl border px-3 py-2 text-center text-sm shadow-sm"
        >
          {feedback || note}
        </div>
      )}
      {!expanded && editable && (
        <div className="scrollbar-sleek flex max-h-[55%] shrink-0 flex-col items-center gap-2 overflow-auto px-2 pt-1 pb-4 [&>*]:shrink-0">
          {label && (
            <LabelControls
              label={'comment' in label ? '评论内容' : '标注文字'}
              value={labelText ?? ''}
              onChange={(text) =>
                setLabel('comment' in label ? { ...label, comment: { ...label.comment, text } } : { ...label, text })
              }
              confirm={saveLabel}
              cancel={() => setLabel(null)}
              remove={
                'comment' in label && label.index !== undefined
                  ? () => {
                      commit({ ...current, comments: current.comments.filter((_, i) => i !== label.index) });
                      setLabel(null);
                    }
                  : undefined
              }
            />
          )}
          {!label && tool === 'draw' && (
            <DrawControls
              shape={shape}
              selectShape={setShape}
              color={color}
              selectColor={setColor}
              width={width}
              setWidth={shape === 'text' ? setFontSize : setPenWidth}
            />
          )}
          {!label && tool === 'comment' && (
            <div role="status" className="text-muted-foreground py-1 text-xs">
              点选或框选区域。图片上显示编号，评论随消息发送。
            </div>
          )}
          {tool === 'erase' && (
            <div className={toolGroup}>
              <SizeSlider name="橡皮大小" min={4} max={160} value={eraser} onChange={setEraser} />
            </div>
          )}
          {tool === 'resize' && (
            <ResizeControls
              size={current}
              cancel={() => select(null)}
              apply={(size) => {
                commit({ ...current, ...size });
                select(null);
              }}
            />
          )}
          {background && (
            <div className={cn(toolGroup, 'px-2')}>
              <div className="flex min-h-7 w-38 shrink-0 items-center gap-1">
                <span role="status" className="text-muted-foreground flex-1 text-center text-xs leading-3.5 text-balance">
                  {!result ? '正在处理…' : (result.error ?? (background.sample ? '已选取区域' : '自动识别边缘，可点图取色'))}
                </span>
                {background.sample && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="px-1.5"
                    onClick={() => setBackground({ ...background, sample: null })}
                  >
                    自动
                  </Button>
                )}
              </div>
              <SizeSlider
                name="容差"
                min={0}
                max={120}
                value={background.tolerance}
                onChange={(tolerance) => setBackground({ ...background, tolerance })}
                unit=""
              />
              <Button type="button" variant="ghost" size="sm" onClick={() => select(null)}>
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!result?.mask}
                onClick={() => {
                  commit(frame);
                  select(null);
                }}
              >
                应用移除
              </Button>
            </div>
          )}
          <ImageToolbar tool={tool} select={select} disabled={!!label} undo={undo} redo={redo} />
          {textOnly && draft && !onApply && (
            <span role="status" className="text-muted-foreground text-xs">
              当前模型仅支持文字，可先保留到草稿，切换模型后再发送。
            </span>
          )}
          {current.comments.length > 0 && (
            <div className="scrollbar-sleek flex max-w-full gap-1.5 overflow-x-auto" role="group" aria-label="图片评论">
              {current.comments.map((comment, index) => (
                <Button
                  key={index}
                  size="sm"
                  type="button"
                  variant="outline"
                  disabled={pending}
                  className="max-w-60 rounded-full"
                  title={comment.text}
                  onClick={() => {
                    select(null);
                    setLabel({ comment, index });
                  }}
                >
                  <span className="grid size-4 shrink-0 place-items-center rounded-full bg-[#1259c3] text-[11px] text-white">
                    {index + 1}
                  </span>
                  <span className="truncate">{comment.text}</span>
                </Button>
              ))}
            </div>
          )}
          {draft && (
            <div className={cn(toolGroup, 'w-[min(100%,38rem)] flex-nowrap gap-2 py-1.5 pr-1.5 pl-4')}>
              <Input
                aria-label="图片说明"
                surface="embedded"
                placeholder={original ? '添加说明到草稿…' : '和这张图片一起提问…'}
                className="min-w-0 flex-1 pl-0"
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                  event.preventDefault();
                  if (canSend || !original || dirty) void apply(canSend);
                }}
              />
              <Button
                type="button"
                size="sm"
                variant={canSend ? 'secondary' : 'default'}
                className="h-8 rounded-xl px-3"
                disabled={pending || saving || (!!original && !dirty)}
                onClick={() => void apply(false)}
              >
                {original ? '更新附件' : '添加到对话'}
              </Button>
              {canSend && (
                <Button
                  type="button"
                  size="icon-round"
                  aria-label={chat.state.isWorking ? '加入发送队列' : '发送图片'}
                  tooltip={block ?? true}
                  disabled={!!block || pending || saving}
                  onClick={() => void apply(true)}
                >
                  {saving ? <LoaderCircle className="motion-safe:animate-spin" /> : <ArrowUp />}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}
