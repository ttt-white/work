import { inlineImage } from '@/chat/features/editor/lib/preview-bytes';
import { conversationImage, useConversationFolder } from '@/chat/features/files/lib/conversation-files';
import { Button } from '@/chat/ui/button';
import { documentLink } from '@/chat/features/markdown/lib/markdown-source';
import {
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { isMyGo } from 'mygo-runtime';
import { defaultUrlTransform, type Components, type ExtraProps, type UrlTransform } from 'react-markdown';
import { AppService } from '@/mygo';
import { useShellFields } from '@/chat/store';
import { useCodeHighlight } from '@/chat/features/editor/lib/use-code-highlight';
import { Check, Copy, WrapText } from 'lucide-react';

import { MediaViewer, type ViewerImage } from '@/chat/features/editor/components/media-viewer';
import { FileActionLink } from '@/chat/features/files/components/file-action-link';
import { markdownWordTokens, type MarkdownFadeHold } from '@/chat/features/transcript/lib/word-fade';
import {
  markdownBlockContent,
  MemoizedMarkdown,
  REMARK_PLUGINS,
  useMarkdownBlocks,
} from '@/chat/features/markdown/components/markdown-block-pipeline';
import {
  isLocalImageSource,
  isLocalRasterImagePath,
  remarkLinkedImagePreviews,
} from '@/chat/features/markdown/lib/markdown-linked-images';
import { markdownFileTarget } from '@/chat/features/markdown/lib/markdown-file-target';
export { isLocalRasterImagePath } from '@/chat/features/markdown/lib/markdown-linked-images';
import { cn } from '@/lib/class-names';

const IS_WINDOWS = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
const CODE_CLIPBOARD_LINE_ENDING_MAX_LENGTH = 256 * 1024;

/** Windows clipboard wants CRLF for copied code, matching Orca's clipboard line endings. */
function toCodeClipboardText(text: string): string {
  if (!IS_WINDOWS || text.length > CODE_CLIPBOARD_LINE_ENDING_MAX_LENGTH) return text;
  return text.replace(/\r?\n/g, '\r\n');
}

/** Existing words stay opaque when a reply first starts growing. */
function useWordFadeArmed(fading: boolean): boolean {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!fading) {
      setArmed(false);
      return;
    }
    const frame = requestAnimationFrame(() => setArmed(true));
    return () => cancelAnimationFrame(frame);
  }, [fading]);
  return armed && fading;
}

const CODE_LANGUAGE_LABELS: Record<string, string> = {
  ts: 'TypeScript',
  tsx: 'TSX',
  js: 'JavaScript',
  jsx: 'JSX',
  json: 'JSON',
  bash: 'Bash',
  sh: 'Shell',
  shell: 'Shell',
  zsh: 'Zsh',
  go: 'Go',
  py: 'Python',
  python: 'Python',
  css: 'CSS',
  html: 'HTML',
  md: 'Markdown',
  markdown: 'Markdown',
  yaml: 'YAML',
  yml: 'YAML',
  sql: 'SQL',
  rust: 'Rust',
  rs: 'Rust',
  swift: 'Swift',
  diff: 'Diff',
};

function languageLabel(language: string): string {
  const lower = language.toLowerCase();
  return CODE_LANGUAGE_LABELS[lower] ?? language;
}

function extractText(children: ReactNode): string {
  if (typeof children === 'string') {
    return children;
  }
  if (Array.isArray(children)) {
    return children.map(extractText).join('');
  }
  if (isValidElement<{ children?: ReactNode }>(children)) {
    return extractText(children.props.children);
  }
  return '';
}

// @protected-copy: preserve code controls used by approval prompts.
const Measuring = createContext(false);
export function CodeBlock({ language, children }: { language?: string | undefined; children?: ReactNode }) {
  const code = extractText(children).replace(/\n$/, '');
  const [wrapped, setWrapped] = useState(false);
  const [copied, setCopied] = useState(false);
  const measuring = useContext(Measuring);
  const highlighted = useCodeHighlight(code, measuring ? undefined : language);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );
  const copy = () => {
    void navigator.clipboard?.writeText(toCodeClipboardText(code)).then(() => {
      setCopied(true);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        timer.current = null;
        setCopied(false);
      }, 1500);
    });
  };
  return (
    <div
      dir="ltr"
      data-native-chat-code-block={code ? '' : undefined}
      className="group/code bg-chat-code-surface relative my-2 max-w-full min-w-0 overflow-hidden rounded-lg"
    >
      {language ? (
        <div className="flex h-7 items-center justify-between pr-1 pl-3">
          <span
            data-code-language={language}
            data-native-chat-find-skip=""
            className="text-chat-foreground-faint min-w-0 font-sans text-xs"
          >
            <span className="truncate">{languageLabel(language)}</span>
          </span>
          {code ? (
            <div className="flex shrink-0 items-center gap-0.5">
              <Button
                variant="plain"
                type="button"
                onClick={() => setWrapped((value) => !value)}
                tooltip
                aria-label={wrapped ? '关闭自动换行' : '自动换行'}
                aria-pressed={wrapped}
                className={cn(
                  'text-chat-foreground-faint hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring flex size-6 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none',
                  wrapped && 'bg-accent text-accent-foreground',
                )}
              >
                <WrapText className="size-3.5" />
              </Button>
              <Button
                variant="plain"
                type="button"
                onClick={copy}
                tooltip
                aria-label={copied ? '已复制' : '复制代码'}
                className={cn(
                  'text-chat-foreground-faint hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring flex size-6 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none',
                  copied && 'text-status-success',
                )}
              >
                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      <pre
        data-native-chat-code-content=""
        tabIndex={wrapped ? undefined : 0}
        role="region"
        aria-label={language ? languageLabel(language) + ' 代码' : '代码'}
        className={cn(
          'scrollbar-sleek text-chat-code text-chat-code-foreground m-0 max-w-full font-mono',
          wrapped ? '[overflow-wrap:anywhere] whitespace-pre-wrap' : 'overflow-x-auto',
          language ? 'px-3.5 pt-0.5 pb-3' : 'mr-17 p-3 pr-1.5',
        )}
      >
        {highlighted === null ? (
          <code className="native-chat-code">{code}</code>
        ) : (
          <code
            className={cn('native-chat-code', language && `language-${language}`)}
            dangerouslySetInnerHTML={{ __html: highlighted }}
          />
        )}
      </pre>
      {code && !language ? (
        <div className="can-hover:pointer-events-none can-hover:opacity-0 absolute top-1.5 right-1.5 flex items-center gap-0.5 opacity-100 transition-opacity group-focus-within/code:pointer-events-auto group-focus-within/code:opacity-100 group-hover/code:pointer-events-auto group-hover/code:opacity-100">
          <Button
            variant="plain"
            type="button"
            onClick={() => setWrapped((value) => !value)}
            tooltip
            aria-label={wrapped ? '关闭自动换行' : '自动换行'}
            aria-pressed={wrapped}
            className={cn(
              'text-chat-foreground-faint hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring flex size-6 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none',
              wrapped && 'bg-accent text-accent-foreground',
            )}
          >
            <WrapText className="size-3.5" />
          </Button>
          <Button
            variant="plain"
            type="button"
            onClick={copy}
            tooltip
            aria-label={copied ? '已复制' : '复制代码'}
            className={cn(
              'text-chat-foreground-faint hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring flex size-6 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none',
              copied && 'text-status-success',
            )}
          >
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** A text/group span from `rehypeWordFade`: text before the fade window stays plain,
 *  and each word in the window is a span keyed by its offset so it keeps its node. */
function FadingSpan({ node, children, ...props }: ComponentProps<'span'> & ExtraProps) {
  const from = node?.properties?.['dataFadeFrom'];
  if (typeof from !== 'number') {
    return <span {...props}>{children}</span>;
  }
  const text = String(children ?? '');
  const start = Number(node?.properties?.['dataFadeOffset'] ?? 0) + from;
  return (
    <span data-word-group="" data-fade-start={start} data-fade-end={start - from + text.length}>
      {text.slice(0, from)}
      {markdownWordTokens(text.slice(from)).map(({ value, offset }) =>
        value.trim() === '' ? (
          value
        ) : (
          <span key={start + offset} data-word="">
            {value}
          </span>
        ),
      )}
    </span>
  );
}

const EMPTY_REHYPE_PLUGINS: NonNullable<ComponentProps<typeof MemoizedMarkdown>['rehypePlugins']> = [];

const RASTER_DATA_URL = /^data:image\/(?:png|jpeg|gif|webp);base64,/i;
const IMAGE_REMARK_PLUGINS = [...REMARK_PLUGINS, remarkLinkedImagePreviews];
const MarkdownWorkspace = createContext<string | undefined>(undefined);

function ChatMarkdownImage({ src, alt, node }: ComponentProps<'img'> & ExtraProps) {
  const { shell } = useShellFields('workspace');
  const path = useContext(MarkdownWorkspace) ?? shell.workspace.path;
  const [loaded, setLoaded] = useState<{ source: string; path: string; data: string }>();
  const [failed, setFailed] = useState<string>();
  const [viewing, setViewing] = useState<ViewerImage | null>(null);
  const local = !!src && isLocalImageSource(src);
  const source = src && local ? markdownFileTarget(src)?.path : undefined;
  const conversation = useConversationFolder(source ?? '', path);
  const auto = node?.properties?.['dataNativeChatAutoImage'] !== undefined;
  useEffect(() => {
    if (!src || !local || !isMyGo()) return;
    let current = true;
    const controller = new AbortController();
    const read = conversation ? conversationImage(conversation, source ?? '') : inlineImage(path, src, controller.signal);
    void read.then(
      (data) => {
        if (current) setLoaded({ source: src, path, data });
      },
      () => {
        if (current) setLoaded({ source: src, path, data: '' });
      },
    );
    return () => {
      current = false;
      controller.abort();
    };
  }, [src, local, path, source, conversation]);
  const imageSrc = local ? (loaded?.source === src && loaded?.path === path ? loaded?.data : undefined) : src;
  if (!src || (local && !isMyGo()) || imageSrc === '' || (imageSrc && failed === imageSrc)) {
    return auto ? null : (
      <span className="text-chat-foreground-faint text-xs">{alt ? `图片无法加载：${alt}` : '图片无法加载'}</span>
    );
  }
  if (!imageSrc) return <span className="text-chat-foreground-faint text-xs">正在加载图片…</span>;
  return (
    <>
      <Button
        variant="plain"
        type="button"
        onClick={() =>
          setViewing({
            name: alt || src.split('/').pop() || '图片',
            dataUrl: imageSrc,
            ...(local && !conversation ? { sourcePath: src, workspacePath: path } : {}),
          })
        }
        aria-label={alt ? `查看图片：${alt}` : '查看图片'}
        className="focus-visible:ring-ring my-2 block max-w-full cursor-zoom-in rounded-lg focus-visible:ring-2 focus-visible:outline-none"
      >
        <img
          src={imageSrc}
          alt={alt ?? ''}
          className="border-border/60 block h-auto max-w-full rounded-lg border"
          decoding="async"
          onError={() => setFailed(imageSrc)}
        />
      </Button>
      <MediaViewer image={viewing} onClose={() => setViewing(null)} />
    </>
  );
}

function ChatMarkdownLink({ href, children }: { href?: string | undefined; children?: ReactNode }) {
  const [viewing, setViewing] = useState<ViewerImage | null>(null);
  const { shell, actions } = useShellFields('workspace');
  const workspacePath = useContext(MarkdownWorkspace) ?? shell.workspace.path;
  const target = href && isMyGo() ? markdownFileTarget(href) : undefined;
  const conversation = useConversationFolder(target?.path ?? '', workspacePath);
  if (href && target) {
    const image = !conversation && isLocalRasterImagePath(href);
    const { path, location } = target;
    const openImage = async () => {
      try {
        const dataUrl = await AppService.readTranscriptImage(workspacePath, href);
        setViewing({ name: extractText(children).trim() || path, dataUrl, sourcePath: href, workspacePath });
      } catch {
        actions.notifyToast('图片不存在或不在可访问的文件夹内');
      }
    };
    return (
      <>
        <FileActionLink
          path={path}
          location={location}
          workspacePath={workspacePath}
          className="native-chat-markdown-file-link"
          {...(image ? { imageSource: href, onOpen: openImage } : {})}
        >
          {children}
        </FileActionLink>
        {image ? <MediaViewer image={viewing} onClose={() => setViewing(null)} /> : null}
      </>
    );
  }
  return (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  );
}

const chatUrlTransform: UrlTransform = (url, key, node) => {
  if (isMyGo()) {
    if (key === 'src' && node.tagName === 'img' && (isLocalImageSource(url) || RASTER_DATA_URL.test(url))) return url;
    if (key === 'href' && node.tagName === 'a' && markdownFileTarget(url)) return url;
  }
  // A malformed file URL should not fall back to an uncontrolled file-navigation link.
  if (key === 'href' && /^(?:file:|[a-z]:[\\/])/i.test(url)) return '';
  return defaultUrlTransform(url);
};

const CHAT_COMPONENTS: Components = {
  span: FadingSpan,
  table({ children }) {
    return (
      <div
        data-native-chat-table-scroll=""
        role="region"
        aria-label="消息表格"
        tabIndex={0}
        className="scrollbar-sleek focus-visible:outline-ring my-3 w-full max-w-full min-w-0 overflow-x-auto overscroll-x-contain rounded-lg outline-offset-2 focus-visible:outline-2"
      >
        <table className="m-0!">{children}</table>
      </div>
    );
  },
  img(props) {
    const measuring = useContext(Measuring);
    return measuring ? <span className="text-xs">{props.alt}</span> : <ChatMarkdownImage {...props} />;
  },
  pre({ children }) {
    if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
      const className = children.props.className ?? '';
      const language = /language-([\w+#.-]+)/.exec(className)?.[1];
      return <CodeBlock language={language}>{children.props.children}</CodeBlock>;
    }
    return <CodeBlock>{children}</CodeBlock>;
  },
  a: ChatMarkdownLink,
};

// A shared preview grants one document, never access to files referenced by it.
const PREVIEW_COMPONENTS: Components = {
  ...CHAT_COMPONENTS,
  img: ({ alt }) => <span>{alt}</span>,
  a: ({ children }) => <span>{children}</span>,
};
export function PreviewMarkdown({ content }: { content: string }) {
  return (
    <div className="native-chat-markdown scrollbar-sleek min-h-0 flex-1 overflow-auto p-4">
      <MemoizedMarkdown remarkPlugins={REMARK_PLUGINS} components={PREVIEW_COMPONENTS}>
        {content}
      </MemoizedMarkdown>
    </div>
  );
}

export function FileMarkdown({
  content,
  path,
  workspacePath,
  blocks,
}: {
  content: string;
  path: string;
  workspacePath: string;
  blocks: () => (root: import('mdast').Root) => void;
}) {
  return (
    <MarkdownWorkspace.Provider value={workspacePath}>
      <div className="native-chat-markdown">
        <MemoizedMarkdown
          remarkPlugins={[...REMARK_PLUGINS, blocks]}
          components={CHAT_COMPONENTS}
          urlTransform={(url, key, node) => {
            const resolved = documentLink(path, url);
            if (key === 'src' && !isLocalImageSource(resolved) && !RASTER_DATA_URL.test(resolved)) return '';
            return chatUrlTransform(resolved, key, node);
          }}
        >
          {content}
        </MemoizedMarkdown>
      </div>
    </MarkdownWorkspace.Provider>
  );
}

export function ChatMarkdown({
  measuring = false,
  content,
  className,
  streaming = false,
  fadeFrom,
  fadeHold,
  fadeAnimates = true,
  quoteSource = false,
  workspacePath,
}: {
  measuring?: boolean;
  content: string;
  className?: string | undefined;
  streaming?: boolean | undefined;
  fadeFrom?: number | undefined;
  fadeHold?: MarkdownFadeHold | undefined;
  fadeAnimates?: boolean | undefined;
  quoteSource?: boolean | undefined;
  workspacePath?: string | undefined;
}) {
  const wordFadeArmed = useWordFadeArmed(fadeFrom !== undefined && fadeAnimates);
  const { blocks, repaired } = useMarkdownBlocks(content, streaming, REMARK_PLUGINS);
  // Once a reply fades, every block keeps the word renderer (plain where nothing fades), so a
  // block leaving the window keeps its nodes and a reader's selection in it.
  const [hadWordFade, setHadWordFade] = useState(fadeFrom !== undefined);
  if (fadeFrom !== undefined && !hadWordFade) {
    setHadWordFade(true);
  }
  void hadWordFade;
  return (
    <Measuring.Provider value={measuring}>
      <MarkdownWorkspace.Provider value={workspacePath}>
        <div
          className={cn('native-chat-markdown text-sm leading-relaxed', className)}
          data-word-fade={wordFadeArmed ? '' : undefined}
          data-block-fade={wordFadeArmed && streaming ? '' : undefined}
          data-native-chat-quote-source={quoteSource ? '' : undefined}
        >
          {blocks.map((block, index) => {
            // Only blocks reaching into the fade window or a held selection fade; earlier ones
            // stay memoized and plain.
            const blockEnd = block.start + block.text.length;
            const held = fadeHold !== undefined && fadeHold.from < blockEnd && fadeHold.to > block.start;
            // A held block the window has passed keeps one value, so its memo holds.
            const blockFadeFrom =
              fadeFrom !== undefined && (fadeFrom < blockEnd || held)
                ? Math.min(block.text.length, Math.max(0, fadeFrom - block.start))
                : undefined;
            const displayed = repaired && index === blocks.length - 1 ? repaired : block;
            return (
              <MemoizedMarkdown
                key={block.start}
                block={displayed.tree ? displayed : undefined}
                remarkPlugins={quoteSource && isMyGo() ? IMAGE_REMARK_PLUGINS : REMARK_PLUGINS}
                rehypePlugins={EMPTY_REHYPE_PLUGINS}
                fadeFrom={blockFadeFrom}
                fadeSettled={!held && index < blocks.length - 1}
                fadeBase={block.start}
                {...(held && fadeHold
                  ? { fadeHoldFrom: fadeHold.from - block.start, fadeHoldTo: fadeHold.to - block.start }
                  : {})}
                components={CHAT_COMPONENTS}
                urlTransform={chatUrlTransform}
              >
                {markdownBlockContent(displayed)}
              </MemoizedMarkdown>
            );
          })}
        </div>
      </MarkdownWorkspace.Provider>
    </Measuring.Provider>
  );
}
