import { scopedShortcut } from '@/chat/shared/lib/keyboard-bindings';
import { Button } from '@/chat/ui/button';
import { MarkdownOutline } from './markdown-outline';
import { markdownParts, documentLink } from '@/chat/features/markdown/lib/markdown-source';
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import type { Node as DocumentNode } from '@tiptap/pm/model';
import { MarkdownListError } from '@/chat/features/markdown/lib/markdown-lists';
import { MessageSquare, Plus } from 'lucide-react';
import { inlineImage } from '@/chat/features/editor/lib/preview-bytes';
import { cn } from '@/lib/class-names';
import { useShellActions, type FileTabState } from '@/chat/store';
import { useEditorPreferences } from '@/chat/features/editor/lib/editor-preferences';

import { previewBlocks, markdownWriter, parseMarkdownSource, richExtensions, richImage } from '@/chat/features/markdown/lib/markdown-document';
import { markdownExcerpt, orderNoteRange, type NoteRange } from '@/chat/features/source-control/lib/review-notes';
import { useReviewNotes } from '@/chat/features/source-control/lib/use-review-notes';
import { ReviewNotesMenu } from '../../source-control/components/review-notes-menu';
import { NoteEditor, ReviewNoteCard, type NoteDraft } from '../../source-control/components/review-note-card';
import { RichMarkdownToolbar } from './rich-markdown-toolbar';
import { FileMarkdown } from './markdown';

type DocumentProps = {
  tab: FileTabState;
  source: FileTabState;
  groupId: string;
  editorRef: RefObject<HTMLElement | null>;
  readOnly: boolean;
  content: string;
  preview: boolean;
};
const normalize = (text: string) => text.replace(/\r\n?/g, '\n');
function localImage(tab: FileTabState) {
  return richImage.extend({
    addNodeView() {
      return ({ node }) => {
        const element = document.createElement('span');
        const src = String(node.attrs['src'] ?? '');
        const alt = String(node.attrs['alt'] || src);
        element.textContent = alt;
        const relative = documentLink(tab.path, src);
        if (!relative || /^(?:[a-z]+:|[\\/])/i.test(src)) return { dom: element };
        const controller = new AbortController();
        void inlineImage(tab.projectPath, relative, controller.signal)
          .then(
            (data) => {
              if (controller.signal.aborted) return;
              const picture = document.createElement('img');
              picture.src = data;
              picture.alt = alt;
              picture.className = 'inline-block h-auto max-w-full rounded';
              element.replaceChildren(picture);
            },
            () => {},
          );
        return { dom: element, destroy: () => controller.abort() };
      };
    },
  });
}

function MarkdownBody({
  tab,
  source,
  groupId,
  content,
  preview,
  children,
  toolbar,
  ranges,
}: {
  tab: FileTabState;
  source: FileTabState;
  groupId: string;
  content: string;
  preview: boolean;
  children: ReactNode;
  toolbar?: ReactNode;
  ranges: RefObject<NoteRange[]>;
}) {
  const actions = useShellActions();
  const { groups, owner } = useReviewNotes();
  const prefs = useEditorPreferences();
  const enabled = !!owner && prefs.reviewNotes;
  const notes = useMemo(() => groups.get(tab.path)?.filter((n) => n.source === 'markdown') ?? [], [groups, tab.path]);
  const [hide, setHide] = useState(false);
  const [draft, setDraft] = useState<NoteDraft | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLElement>(null);
  const { frontMatter } = useMemo(() => markdownParts(content), [content]);
  const banner = !source.hideFrontMatter && frontMatter !== null && (
    <div
      className={cn(
        'border-border/60 bg-muted/40 text-muted-foreground shrink-0 px-3 py-2',
        preview ? 'mb-4 rounded border' : 'border-b',
      )}
    >
      <div className="mb-1 text-[10px] font-medium tracking-wider uppercase">
        前言{!preview && <span className="ml-2 font-normal tracking-normal opacity-70">(在源模式下编辑)</span>}
      </div>
      <pre
        className={cn('scrollbar-sleek overflow-auto font-mono text-xs whitespace-pre-wrap', preview ? 'max-h-48' : 'max-h-32')}
      >
        {frontMatter}
      </pre>
    </div>
  );
  const [hover, setHover] = useState<{ index: number; top: number } | null>(null);
  const shown = enabled && !!(draft || (!hide && notes.length));
  const bodySelector = preview ? '[data-markdown-preview] .native-chat-markdown' : '.tiptap';
  function rangeOf(index: number) {
    if (!preview) return ranges.current[index];
    const el = host.current?.querySelector(bodySelector)?.children[index];
    const start = Number(el?.getAttribute('data-markdown-start')),
      end = Number(el?.getAttribute('data-markdown-end'));
    return start && end ? orderNoteRange(start, end) : undefined;
  }
  useLayoutEffect(() => {
    const aside = rail.current,
      body = host.current?.querySelector<HTMLElement>(bodySelector);
    if (!shown || !aside || !body) return;
    const position = () => {
      const cells = Array.from(body.children);
      const coords = cells.map((el, i) => ({
        el,
        range: preview ? Number(el.getAttribute('data-markdown-end')) : ranges.current[i]?.lineNumber,
      }));
      const top = aside.getBoundingClientRect().top;
      const vertical = aside.getBoundingClientRect().left > body.getBoundingClientRect().left + 100;
      let end = 0;
      for (const child of Array.from(aside.children)) {
        if (!(child instanceof HTMLElement)) continue;
        const line = Number(child.dataset['reviewStart']);
        const anchor = coords.find((c) => c.range && c.range >= line)?.el;
        const target = anchor && vertical ? anchor.getBoundingClientRect().top - top : 0;
        const gap = Math.max(0, target - end);
        child.style.paddingTop = gap + 'px';
        end += child.getBoundingClientRect().height + 8;
      }
    };
    const observer = new ResizeObserver(position);
    observer.observe(body);
    for (const card of aside.querySelectorAll('[data-review-card]')) observer.observe(card);
    const frame = requestAnimationFrame(position);
    position();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [shown, notes, preview, bodySelector, ranges, content, draft, hide, source.showOutline, source.hideFrontMatter]);
  function block(node: Node | null) {
    const body = host.current?.querySelector<HTMLElement>(bodySelector);
    if (!body || !node || !body.contains(node)) return null;
    let element = node instanceof HTMLElement ? node : node.parentElement;
    while (element && element !== body && element.parentElement !== body) element = element.parentElement;
    if (!element || element === body) return null;
    const index = Array.from(body.children).indexOf(element);
    return { element, index };
  }
  const open = (index?: number) => {
    if (!enabled || draft) return;
    const selection = window.getSelection();
    const anchor = block(selection?.anchorNode ?? null);
    const focus = block(selection?.focusNode ?? null);
    const selected = anchor && focus && selection && !selection.isCollapsed ? selection.toString().trim() : '';
    const start = selected && anchor && focus ? Math.min(anchor.index, focus.index) : (index ?? focus?.index ?? 0);
    const end = selected && anchor && focus ? Math.max(anchor.index, focus.index) : start;
    const left = rangeOf(start),
      right = rangeOf(end);
    if (!left || !right) return;
    const range = orderNoteRange(left.startLine ?? left.lineNumber, right.lineNumber);
    const selectedText = selected || markdownExcerpt(content, range);
    setDraft({ ...range, filePath: tab.path, source: 'markdown', ...(selectedText ? { selectedText } : {}) });
    setHide(false);
    setHover(null);
  };
  const railItems = [
    ...(hide ? [] : notes.map((note) => ({ note, target: note }))),
    ...(draft ? [{ note: null, target: draft }] : []),
  ];
  const send = <ReviewNotesMenu path={tab.path} groupId={groupId} markdownContent={content} />;
  const toggle = hide ? '显示评论笔记' : '隐藏评论注释';
  const jump = () => host.current?.querySelector<HTMLElement>('[data-review-card]')?.scrollIntoView({ block: 'center' });
  return (
    <div
      className="bg-background @container relative flex min-h-0 min-w-0 flex-1"
      ref={host}
      onKeyDownCapture={(e) => {
        if ((e.target as Element).closest('[data-review-card]')) return;
        const action = scopedShortcut('editor', e.nativeEvent);
        if (action === 'review-note' && enabled) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) open();
        }
        if (action === 'markdown-preview' && !preview) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) actions.openMarkdownPreview(tab.path, groupId, tab.id);
        }
      }}
    >
      {source.showOutline && (
        <MarkdownOutline root={host} close={() => actions.setEditorPanel(source.id, 'showOutline', false)} />
      )}
      <div className="@container relative flex min-h-0 min-w-0 flex-1 flex-col">
        {toolbar && (
          <div className="work-pane-tools border-b border-(--work-divider) py-1">
            {toolbar}
            {enabled && notes.length > 0 && (
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <Button variant="plain"
                  type="button"
                  tooltip
                  aria-label={toggle}
                  aria-expanded={!hide}
                  className="text-muted-foreground hover:bg-accent flex h-[26px] items-center gap-1 rounded px-2 text-xs"
                  onClick={() => setHide(!hide)}
                >
                  <MessageSquare className="size-3.5" />
                  {notes.length}
                </Button>
                {send}
              </div>
            )}
          </div>
        )}
        {!preview && banner}
        <div className="scrollbar-sleek relative min-h-0 flex-1 overflow-auto" onMouseLeave={() => setHover(null)}>
          {preview && enabled && (
            <div className="mt-6 ml-auto flex min-h-7 w-fit max-w-full items-center gap-1.5 pr-8">
              <Button variant="plain"
                type="button"
                tooltip
                aria-label="跳转到第一个评论笔记"
                className="text-muted-foreground hover:bg-accent flex h-[26px] items-center gap-1 rounded px-2 text-xs disabled:opacity-50"
                disabled={!notes.length}
                onClick={jump}
              >
                <MessageSquare className="size-3.5" />
                评审笔记
              </Button>
              {send}
            </div>
          )}
          <div
            style={{ fontSize: prefs.fontSize ?? 14 }}
            className={cn(
              'relative mx-auto flex min-h-full max-w-[calc(60em+4rem)] flex-col gap-2 px-8',
              preview && enabled ? 'pt-2' : 'pt-6',
              shown && 'max-w-[calc(60em+22rem)]',
              shown && (preview ? '@[761px]:flex-row' : '@[520px]:flex-row'),
            )}
          >
            <div
              data-markdown-body=""
              className="[&_h5]:text-muted-foreground [&_summary.is-empty]:before:text-muted-foreground relative min-w-0 flex-1 pb-8 [&_.native-chat-markdown]:leading-[1.7]! [&_[data-type=details]]:relative [&_[data-type=details]]:pl-6 [&_[data-type=details]_summary]:list-none [&_h1]:text-[1.85em]! [&_h1]:font-bold! [&_h1]:tracking-[-0.02em] [&_h2]:text-[1.4em]! [&_h3]:text-[1.15em]! [&_h4]:text-[1em]! [&_h5]:text-[0.92em] [&_summary]:cursor-pointer [&_summary.is-empty]:before:pointer-events-none [&_summary.is-empty]:before:float-left [&_summary.is-empty]:before:content-[attr(data-placeholder)]"
              onMouseMove={(e) => {
                if (!enabled || draft) return;
                const found = block(e.target as Node);
                if (!found) return;
                const top = found.element.getBoundingClientRect().top - e.currentTarget.getBoundingClientRect().top;
                if (hover?.index !== found.index || hover.top !== top) setHover({ index: found.index, top });
              }}
            >
              {preview && banner}
              {children}
              {enabled && hover && !draft && (
                <Button variant="plain"
                  type="button"
                  shortcut="review-note"
                  aria-label="为 AI 添加注释"
                  className="bg-primary text-primary-foreground absolute -right-6 z-10 flex size-5 items-center justify-center rounded shadow-xs"
                  style={{ top: hover.top }}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => open(hover.index)}
                >
                  <Plus className="size-3" />
                </Button>
              )}
            </div>
            {shown && (
              <aside
                aria-label="评审笔记"
                ref={rail}
                className={cn(
                  'min-w-0 shrink-0 space-y-2 pb-10',
                  preview
                    ? '@[761px]:ml-7 @[761px]:w-[clamp(220px,28cqw,300px)]'
                    : '@[520px]:ml-7 @[520px]:w-[clamp(220px,24cqw,250px)]',
                )}
              >
                {railItems
                  .sort(({ target: a }, { target: b }) => (a.startLine ?? a.lineNumber) - (b.startLine ?? b.lineNumber))
                  .map(({ target, note }) => (
                    <div key={note?.id ?? 'draft'} data-review-start={target.startLine ?? target.lineNumber}>
                      {note ? (
                        <ReviewNoteCard note={note} excerpt={note.selectedText || markdownExcerpt(content, note)} />
                      ) : (
                        <NoteEditor target={target} close={() => setDraft(null)} />
                      )}
                    </div>
                  ))}
              </aside>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Preview(props: DocumentProps) {
  const { content, tab, editorRef } = props;
  const source = useRef<NoteRange[]>([]);
  const parts = useMemo(() => markdownParts(content), [content]);
  const blocks = useMemo(() => () => previewBlocks(parts.body, parts.prefix.split('\n').length - 1), [parts]);
  return (
    <MarkdownBody {...props} ranges={source}>
      <div
        ref={(element) => {
          editorRef.current = element;
        }}
        data-markdown-preview=""
        className="outline-none"
        tabIndex={0}
      >
        <FileMarkdown content={parts.body} blocks={blocks} path={tab.path} workspacePath={tab.projectPath} />
      </div>
    </MarkdownBody>
  );
}
function RichDocument(props: DocumentProps) {
  const { content, tab, editorRef, readOnly } = props;
  const actions = useShellActions();
  const prefs = useEditorPreferences();
  const [initial] = useState(() => parseMarkdownSource(content));
  const last = useRef<string | undefined>(undefined);
  const write = useRef<ReturnType<typeof markdownWriter> | undefined>(undefined);
  const ranges = useRef<NoteRange[]>([]);
  // Reject an unsafe list transaction before it reaches the editor, its undo
  // history or autosave. Reuse the checked serialization in onUpdate.
  const prepared = useRef<{ doc: DocumentNode; result: ReturnType<ReturnType<typeof markdownWriter>> } | null>(null);
  const listGuard = useMemo(() => Extension.create({
    name: 'markdownListGuard',
    addProseMirrorPlugins() {
      return [new Plugin({
        filterTransaction(transaction) {
          if (!write.current || !transaction.docChanged || transaction.getMeta('preventUpdate')) return true;
          try {
            prepared.current = { doc: transaction.doc, result: write.current(transaction.doc.toJSON()) };
            return true;
          } catch (error) {
            if (!(error instanceof MarkdownListError)) throw error;
            queueMicrotask(() => actions.notifyToast(error.message));
            return false;
          }
        },
      })];
    },
  }), [actions]);
  const editor = useEditor({
    extensions: [...richExtensions.filter((e) => e !== richImage), localImage(tab), listGuard],
    content: initial.document,
    editable: !readOnly,
    immediatelyRender: false,
    shouldRerenderOnTransaction: true,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': '富文本编辑器',
        class:
          'native-chat-markdown min-h-full leading-[1.7] wrap-anywhere outline-none [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted/60 [&_pre]:p-3 [&_pre]:text-xs [&_[data-markdown-literal]]:whitespace-pre-wrap [&_ul[data-type=taskList]]:list-none [&_ul[data-type=taskList]>li]:flex [&_ul[data-type=taskList]>li]:gap-2',
      },
      handleClick: (_, __, event) => {
        if (event.target instanceof Element && event.target.closest('a')) {
          event.preventDefault();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: instance }) => {
      if (!write.current || !instance.isEditable) return;
      const next = prepared.current?.doc === instance.state.doc ? prepared.current.result : write.current(instance.getJSON());
      prepared.current = null;
      ranges.current = next.ranges;
      if (next.text === last.current) return;
      last.current = next.text;
      actions.editFile(tab.id, next.text);
    },
  });
  useLayoutEffect(() => {
    if (!editor) return;
    const next = normalize(content);
    if (last.current === next) return;
    const src = last.current === undefined ? initial : parseMarkdownSource(next);
    if (last.current !== undefined) editor.commands.setContent(src.document, { emitUpdate: false });
    const doc = editor.getJSON();
    write.current = markdownWriter(src, doc);
    ranges.current = write.current(doc).ranges;
    last.current = next;
  }, [editor, content, initial]);
  useLayoutEffect(() => {
    if (!editor) return;
    editor.setEditable(!readOnly, false);
    const el = editor.view.dom;
    el.setAttribute('spellcheck', String(prefs.spellcheck));
    editorRef.current = el;
    return () => {
      if (editorRef.current === el) editorRef.current = null;
    };
  }, [editor, editorRef, readOnly, prefs.spellcheck]);
  return (
    <MarkdownBody {...props} ranges={ranges} toolbar={editor && <RichMarkdownToolbar editor={editor} tab={tab} />}>
      <EditorContent editor={editor} className="h-full min-h-full" />
    </MarkdownBody>
  );
}
export default function MarkdownDocument(props: DocumentProps) {
  return props.preview ? <Preview {...props} /> : <RichDocument {...props} />;
}
