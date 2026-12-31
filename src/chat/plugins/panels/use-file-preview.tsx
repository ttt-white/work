import { X } from 'lucide-react';
import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { PluginRef } from '../../../mygo';
import { useShellActions } from '../../store';
import { Button } from '../../ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../ui/dialog';
import { mountSharedStyles } from '../chat/shared-styles';
import { connectPreviews, type PanelPreviews, type PreviewSlot } from './panel-preview';

const SharedFilePreview = lazy(() => import('../workspace/shared-file-preview').then((m) => ({ default: m.SharedFilePreview })));
export const PreviewVisible = createContext(true);

// A trusted React component may be mounted directly inside the panel's shadow root.
export function PanelFilePreview({ previews, fileRef }: { previews: PanelPreviews; fileRef: string }) {
  const visible = useContext(PreviewVisible);
  const root = useRef<HTMLDivElement>(null);
  const file = useSyncExternalStore(previews.subscribe, () => previews.read(fileRef));
  useLayoutEffect(() => (visible && root.current ? mountSharedStyles(root.current) : undefined), [visible]);
  if (!visible) return null;
  return (
    <div ref={root} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" data-plugin-file-preview="">
      {file ? (
        <Suspense
          fallback={
            <span role="status" className="m-auto text-xs">
              正在加载预览…
            </span>
          }
        >
          <SharedFilePreview key={fileRef} file={file} />
        </Suspense>
      ) : (
        <p className="text-muted-foreground m-auto p-3 text-xs" role="status">
          文件引用已失效，请重新选择文件
        </p>
      )}
    </div>
  );
}

export function useFilePreview(visible: boolean) {
  const actions = useShellActions();
  const [view, setView] = useState<{ previews: PanelPreviews; slot: PreviewSlot }>();
  const attachPreview = useCallback(
    (node: HTMLElement, scope: PluginRef, surface: string, entry: string, instance: string, signal: AbortSignal) => {
      const previews = connectPreviews(
        node,
        scope,
        surface,
        entry,
        instance,
        signal,
        (slot) => setView(slot ? { previews, slot } : undefined),
        actions.openPreviewTab,
      );
      return previews;
    },
    [actions],
  );
  if (!visible || !view) return { attachPreview, previewSlot: null };
  const { previews, slot } = view;
  const close = () => previews.close(slot.sessionId);
  const body = <PanelFilePreview previews={previews} fileRef={slot.fileRef} />;
  const previewSlot =
    slot.target === 'dialog' ? (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent aria-describedby={undefined} className="h-[80dvh] max-w-5xl gap-2 overflow-hidden">
          <DialogHeader>
            <DialogTitle className="truncate">{slot.name}</DialogTitle>
          </DialogHeader>
          {body}
        </DialogContent>
      </Dialog>
    ) : (
      <section
        aria-label="文件预览"
        className="bg-background flex min-h-0 min-w-0 flex-1 flex-col border-t border-(--work-divider) @xl/plugin-preview:border-t-0 @xl/plugin-preview:border-l"
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-(--work-divider) px-2 py-1">
          <span className="min-w-0 flex-1 truncate text-xs" title={slot.name}>
            {slot.name}
          </span>
          <Button type="button" variant="ghost-muted" size="icon-toolbar" aria-label="关闭预览" onClick={close}>
            <X />
          </Button>
        </header>
        {body}
      </section>
    );
  return { attachPreview, previewSlot };
}
