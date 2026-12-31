import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { IS_MAC } from '@/chat/shared/lib/workbench-shortcuts';
import { Input } from '@/chat/ui/input';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, RotateCcw, Search, X, ZoomIn, ZoomOut } from 'lucide-react';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist';
import type { EventBus, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { type FileTabState, useShellActions } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { AppService } from '@/mygo';

GlobalWorkerOptions.workerSrc = workerUrl;
// MyGo serves hashed assets. Only the bundled PDF resources can be requested
// by the decoder, including the mappings for non-embedded CJK fonts.
const assets = import.meta.glob<string>(
  [
    '../../../../../node_modules/pdfjs-dist/cmaps/*.bcmap',
    '../../../../../node_modules/pdfjs-dist/standard_fonts/*.{ttf,pfb}',
    '../../../../../node_modules/pdfjs-dist/wasm/{jbig2,openjpeg,qcms_bg}.wasm',
  ],
  // Keep even small CMaps out of the JS module. PDF.js requests only the
  // mappings used by this document and can consume the binary response directly.
  { query: '?url&no-inline', import: 'default', eager: true },
);
const resourceFiles = new Map(Object.entries(assets).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1), url]));
class DocumentResources {
  async fetch({ filename }: { filename: string }) {
    const url = resourceFiles.get(filename);
    if (!url) throw new Error('未找到 PDF 字体或图像资源');
    const response = await fetch(url);
    if (!response.ok) throw new Error('PDF 资源读取失败');
    return new Uint8Array(await response.arrayBuffer());
  }
}
const positions = new WeakMap<FileTabState, { top: number; left: number; scale: number | 'page-width' }>();
const bounds = (scale: number) => Math.max(0.25, Math.min(5, scale));
function PdfControl({
  label,
  shortcut,
  icon: Icon,
  onClick,
  disabled,
}: {
  label: string;
  shortcut?: string;
  icon: typeof Search;
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <Button
      type="button"
      size="icon-xs"
      variant="ghost-muted"
      disabled={disabled}
      tooltip={shortcut ? label + ' (' + shortcut + ')' : true}
      aria-label={label}
      onClick={onClick}
    >
      <Icon />
    </Button>
  );
}

export default function PdfPreview({ tab, source }: { tab: FileTabState; source: string | Blob }) {
  const actions = useShellActions();
  const container = useRef<HTMLDivElement>(null);
  const pages = useRef<HTMLDivElement>(null);
  const pdf = useRef<PDFViewer | null>(null);
  const bus = useRef<EventBus | null>(null);
  const [error, setError] = useState('');
  const [scale, setScale] = useState(0);
  const [page, setPage] = useState(1);
  const [count, setCount] = useState(0);
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState({ current: 0, total: 0 });
  const searchBox = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    // Read the scroll offsets while the viewer is still in the document.
    // WebKit reports zero for the detached element during passive cleanup.
    const surface = container.current;
    return () => {
      const instance = pdf.current;
      if (surface && instance?.pagesCount && instance.currentScale > 0) {
        positions.set(tab, {
          scale: instance.currentScaleValue === 'page-width' ? 'page-width' : instance.currentScale,
          top: surface.scrollTop,
          left: surface.scrollLeft,
        });
      }
    };
  }, [tab]);
  useEffect(() => {
    const surface = container.current,
      viewer = pages.current;
    if (!surface || !viewer) return;
    const cancel = new AbortController();
    const { signal } = cancel;
    const previous = positions.get(tab);
    let task: ReturnType<typeof getDocument> | undefined;
    const load = async () => {
      const data = typeof source === 'string' ? decodePDF(source) : new Uint8Array(await source.arrayBuffer());
      signal.throwIfAborted();
      task = getDocument({
        data,
        BinaryDataFactory: DocumentResources,
        useWorkerFetch: false,
        cMapPacked: true,
        enableXfa: false,
        maxImageSize: 32_000_000,
      });
      return task.promise;
    };
    let ready = false;
    const sizing = new ResizeObserver(() => {
      if (ready && pdf.current?.currentScaleValue === 'page-width' && surface.clientWidth)
        pdf.current.currentScaleValue = 'page-width';
    });
    void Promise.all([load(), import('pdfjs-dist/web/pdf_viewer.mjs')])
      .then(([doc, lib]) => {
        if (signal.aborted) return;
        const eventBus = new lib.EventBus();
        const linkService = new lib.PDFLinkService({ eventBus });
        linkService.externalLinkEnabled = false;
        const findController = new lib.PDFFindController({ linkService, eventBus });
        const options = {
          container: surface,
          viewer,
          eventBus,
          linkService,
          findController,
          textLayerMode: 1,
          annotationMode: 0,
          enableAutoLinking: false,
          removePageBorders: true,
          abortSignal: signal,
        };
        const instance = new lib.PDFViewer(options);
        pdf.current = instance;
        bus.current = eventBus;
        linkService.setViewer(instance);
        eventBus.on('pagesinit', () => {
          if (signal.aborted) return;
          const pref = previous?.scale ?? 'page-width';
          if (pref === 'page-width') instance.currentScaleValue = pref;
          else instance.currentScale = pref;
          setCount(doc.numPages);
          setScale(instance.currentScale);
          ready = true;
          sizing.observe(surface);
          if (previous) surface.scrollTo(previous.left, previous.top);
        });
        eventBus.on('scalechanging', ({ scale }: { scale: number }) => setScale(scale));
        eventBus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => setPage(pageNumber));
        const progress = ({ matchesCount }: { matchesCount: { current: number; total: number } }) => {
          if (matchesCount) setMatches(matchesCount);
        };
        eventBus.on('updatefindmatchescount', progress);
        eventBus.on('updatefindcontrolstate', progress);
        surface.addEventListener(
          'wheel',
          (event) => {
            if (!event.ctrlKey) return;
            event.preventDefault();
            const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 800 : 1);
            instance.currentScale = bounds(instance.currentScale * Math.exp(-Math.min(100, Math.max(-100, delta)) / 150));
          },
          { signal, passive: false },
        );
        instance.setDocument(doc);
        linkService.setDocument(doc);
      })
      .catch((reason: unknown) => {
        if (!signal.aborted)
          setError(
            reason instanceof Error && reason.name === 'PasswordException'
              ? '此 PDF 需要密码，请在系统阅读器中打开'
              : '无法加载此 PDF，请检查文件是否完整',
          );
      });
    return () => {
      const instance = pdf.current;
      sizing.disconnect();
      pdf.current = null;
      bus.current = null;
      cancel.abort();
      // PDF.js uses null to detach the viewer, although its declarations omit that case.
      instance?.setDocument(null as unknown as PDFDocumentProxy);
      void instance?.l10n?.destroy().catch(() => {});
      void task?.destroy().catch(() => {});
    };
  }, [source, tab]);
  const zoom = (factor: number) => {
    const instance = pdf.current;
    if (!instance) return;
    if (!factor) instance.currentScaleValue = 'page-width';
    else instance.currentScale = bounds(instance.currentScale * factor);
  };
  const go = (target: number) => {
    if (pdf.current && target >= 1 && target <= count) pdf.current.currentPageNumber = target;
  };
  const find = (value: string, again = false, reverse = false) => {
    if (!value.trim()) {
      setMatches({ current: 0, total: 0 });
      bus.current?.dispatch('findbarclose', { source: null });
    } else
      bus.current?.dispatch('find', {
        source: null,
        type: again ? 'again' : '',
        query: value,
        highlightAll: true,
        caseSensitive: false,
        entireWord: false,
        findPrevious: reverse,
      });
  };
  const closeSearch = () => {
    setSearch(false);
    setQuery('');
    find('');
    container.current?.focus();
  };
  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col text-xs"
      data-pdf-preview=""
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || (!event.metaKey && !event.ctrlKey)) return;
        const key = event.key.toLowerCase();
        if (key === 'f') {
          setSearch(true);
          searchBox.current?.select();
        } else if (key === '=' || key === '+') zoom(1.25);
        else if (key === '-') zoom(0.8);
        else if (key === '0') zoom(0);
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {search && (
        <div className="work-menu absolute top-2 right-3 z-20 flex max-w-[95%] items-center gap-1">
          <Input surface="plain"
            ref={searchBox}
            autoFocus
            aria-label="在 PDF 中查找"
            placeholder="在 PDF 中查找"
            className="bg-background min-w-0 rounded border px-2 py-1"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              find(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                find(query, true, e.shiftKey);
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                closeSearch();
              }
            }}
          />
          <span role="status" className="text-muted-foreground shrink-0 tabular-nums">
            {matches.current} / {matches.total}
          </span>
          <PdfControl
            label="上一项"
            shortcut="Shift+Enter"
            icon={ChevronUp}
            onClick={() => find(query, true, true)}
            disabled={!count || !query}
          />
          <PdfControl
            label="下一项"
            shortcut="Enter"
            icon={ChevronDown}
            onClick={() => find(query, true)}
            disabled={!count || !query}
          />
          <PdfControl label="关闭查找" shortcut="Esc" icon={X} onClick={closeSearch} disabled={!count} />
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        <div
          ref={container}
          tabIndex={0}
          aria-label="PDF 页面"
          className="bg-muted/40 absolute inset-0 overflow-auto outline-none"
        >
          <div ref={pages} className="pdfViewer" />
        </div>
        {!count && (
          <div className="file-pane-status absolute inset-0" role={error ? 'alert' : 'status'}>
            {error || '正在加载 PDF…'}
            {error && !tab.linked && (
              <Button
                variant="outline"
                size="xs"
                onClick={() =>
                  void AppService.revealWorkspaceItem(tab.projectPath, tab.path).catch(() =>
                    actions.notifyToast('无法显示此文件'),
                  )
                }
              >
                在文件管理器中显示
              </Button>
            )}
          </div>
        )}
      </div>
      <div className="work-pane-tools flex-wrap border-t border-(--work-divider) py-1 tabular-nums">
        <PdfControl
          label="缩小"
          shortcut={IS_MAC ? '⌘-' : 'Ctrl+-'}
          icon={ZoomOut}
          onClick={() => zoom(0.8)}
          disabled={!count || scale <= 0.25}
        />
        <PdfControl
          label="适应宽度"
          shortcut={IS_MAC ? '⌘0' : 'Ctrl+0'}
          icon={RotateCcw}
          onClick={() => zoom(0)}
          disabled={!count}
        />
        <PdfControl
          label="放大"
          shortcut={IS_MAC ? '⌘+' : 'Ctrl++'}
          icon={ZoomIn}
          onClick={() => zoom(1.25)}
          disabled={!count || scale >= 5}
        />
        <span>{scale ? Math.round(scale * 100) + '%' : '—'}</span>
        <PdfControl
          label="在 PDF 中查找"
          shortcut={IS_MAC ? '⌘F' : 'Ctrl+F'}
          icon={Search}
          disabled={!count}
          onClick={() => {
            if (search) closeSearch();
            else setSearch(true);
          }}
        />
        <span className="mx-2 min-w-0 flex-1 truncate" ref={titleOnOverflow(tab.title)}>
          {tab.title}
        </span>
        <PdfControl label="上一页" icon={ChevronUp} onClick={() => go(page - 1)} disabled={!count || page <= 1} />
        <span>
          {count ? page : 0} / {count}
        </span>
        <PdfControl label="下一页" icon={ChevronDown} onClick={() => go(page + 1)} disabled={!count || page >= count} />
      </div>
    </div>
  );
}

function decodePDF(source: string) {
  const data = atob(source.slice(source.indexOf(',') + 1));
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
  return bytes;
}
