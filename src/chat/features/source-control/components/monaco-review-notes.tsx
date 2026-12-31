import { scopedShortcut } from '@/chat/shared/lib/keyboard-bindings';
import { Button } from '@/chat/ui/button';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Plus } from 'lucide-react';
import type { editor as monaco } from 'monaco-editor';
import { markdownExcerpt, orderNoteRange, type NoteRange, type ReviewNote } from '@/chat/features/source-control/lib/review-notes';
import { useReviewNotes } from '@/chat/features/source-control/lib/use-review-notes';
import { NoteEditor, ReviewNoteCard, type NoteDraft } from './review-note-card';

type CodeEditor = monaco.ICodeEditor;
function NoteZone({ editor, line, children }: { editor: CodeEditor; line: number; children: ReactNode }) {
  const [node] = useState(() => document.createElement('div'));
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const content = box.current;
    const model = editor.getModel();
    if (!content || !model) return;
    const zone: monaco.IViewZone = { afterLineNumber: Math.min(line, model.getLineCount()), domNode: node, heightInPx: 80 };
    let id = '';
    editor.changeViewZones((change) => {
      id = change.addZone(zone);
    });
    // Monaco hides all view zones from assistive technology by default.
    // A review zone contains real interactive controls, unlike a spacer.
    const wrapper = node.parentElement;
    node.setAttribute('data-note-zone', '');
    wrapper?.removeAttribute('aria-hidden');
    const measure = () => {
      const next = Math.ceil(content.getBoundingClientRect().height);
      if (!next || next === zone.heightInPx || editor.getModel() !== model) return;
      zone.heightInPx = next;
      editor.changeViewZones((change) => change.layoutZone(id));
    };
    const layout = () => {
      content.style.width = Math.max(0, editor.getLayoutInfo().contentWidth) + 'px';
      measure();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    const listener = editor.onDidLayoutChange(layout);
    layout();
    return () => {
      listener.dispose();
      observer.disconnect();
      node.removeAttribute('data-note-zone');
      if (!wrapper?.querySelector('[data-note-zone]')) wrapper?.setAttribute('aria-hidden', 'true');
      if (editor.getModel() === model) editor.changeViewZones((change) => change.removeZone(id));
    };
  }, [editor, line, node]);
  return createPortal(
    <div
      ref={box}
      className="relative space-y-1 pt-1 pr-6 pb-1.5 text-left whitespace-normal select-text"
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    node,
  );
}
function selectionRange(editor: CodeEditor, requireText: boolean) {
  const selection = editor.getSelection();
  const model = editor.getModel();
  if (!model || !selection) return null;
  const selectedText = model.getValueInRange(selection).trim();
  if (requireText && !selectedText) return null;
  const end =
    selection.endLineNumber - (selection.endColumn === 1 && selection.startLineNumber < selection.endLineNumber ? 1 : 0);
  return { ...orderNoteRange(selection.startLineNumber, end), ...(selectedText ? { selectedText } : {}) };
}
export function MonacoReviewNotes({ editor, path, source }: { editor: CodeEditor; path: string; source: ReviewNote['source'] }) {
  const { groups } = useReviewNotes();
  const [hover, setHover] = useState(0);
  const [selected, setSelection] = useState<ReturnType<typeof selectionRange>>(null);
  const [draft, setDraft] = useState<NoteDraft | null>(null);
  const [drag, setDrag] = useState<NoteRange | null>(null);
  const [layout, setLayout] = useState({ top: 0, left: 0, scroll: 0, height: 0 });
  const anchor = useRef(0);
  const selecting = useRef(false);
  const notes = useMemo(() => {
    const grouped = new Map<number, ReviewNote[]>();
    for (const n of groups.get(path) ?? []) {
      if (n.source === source) grouped.set(n.lineNumber, [...(grouped.get(n.lineNumber) ?? []), n]);
    }
    if (draft && !grouped.has(draft.lineNumber)) grouped.set(draft.lineNumber, []);
    return grouped;
  }, [groups, source, path, draft]);
  useEffect(() => {
    const container = editor.getDomNode();
    if (!container) return;
    function update() {
      const bounds = editor.getDomNode()?.getBoundingClientRect();
      const host = container?.closest('[data-source-editor]')?.getBoundingClientRect();
      if (!bounds || !host) return;
      setLayout({
        top: bounds.top - host.top,
        left: bounds.left - host.left,
        scroll: editor.getScrollTop(),
        height: bounds.height,
      });
      if (!anchor.current) setSelection(source === 'markdown' ? selectionRange(editor, true) : null);
    }
    const initial = requestAnimationFrame(update);
    const handles = [
      editor.onDidLayoutChange(update),
      editor.onDidScrollChange(update),
      editor.onDidChangeCursorSelection(update),
      editor.onMouseMove((e) => {
        if (!anchor.current) setHover(e.target.position?.lineNumber ?? 0);
      }),
    ];
    const clear = (e: MouseEvent) => {
      if (!anchor.current && !(e.relatedTarget instanceof Element && e.relatedTarget.closest('[data-monaco-add-note]')))
        setHover(0);
    };
    const shortcut = (e: KeyboardEvent) => {
      if ((e.target as Element).closest('[data-review-card]')) return;
      if (scopedShortcut('editor', e) !== 'review-note') return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat || draft) return;
      const target = selectionRange(editor, false);
      if (target) open(target);
    };
    function open(range: NoteRange & { selectedText?: string }) {
      const text = source === 'markdown' ? range.selectedText || markdownExcerpt(editor.getValue(), range) : '';
      setDraft({
        ...orderNoteRange(range.startLine ?? range.lineNumber, range.lineNumber),
        filePath: path,
        source,
        ...(text ? { selectedText: text } : {}),
      });
      editor.revealLineInCenterIfOutsideViewport(range.lineNumber);
    }
    container.addEventListener('mouseleave', clear);
    container.addEventListener('keydown', shortcut, true);
    return () => {
      cancelAnimationFrame(initial);
      handles.forEach((h) => h.dispose());
      container.removeEventListener('mouseleave', clear);
      container.removeEventListener('keydown', shortcut, true);
    };
  }, [editor, source, path, draft]);
  useLayoutEffect(() => {
    if (!draft) return;
    const frame = requestAnimationFrame(() => {
      const input = editor.getDomNode()?.querySelector<HTMLTextAreaElement>('[data-review-card] textarea');
      input?.focus({ preventScroll: true });
      editor.revealLineInCenter(draft.lineNumber);
    });
    return () => cancelAnimationFrame(frame);
  }, [editor, draft]);
  const target = selected ?? (hover ? { lineNumber: hover } : null);
  const label = selected ? '在选定的文本上添加注释' : '为 AI 添加注释';
  const top = target ? layout.top + editor.getTopForLineNumber(target.lineNumber) - layout.scroll : 0;
  const reveal = !!target && top >= 0 && top < layout.height;
  return (
    <>
      {Array.from(notes, ([line, items]) => (
        <NoteZone key={line} editor={editor} line={line}>
          {items.map((note) => (
            <ReviewNoteCard key={note.id} note={note} />
          ))}
          {draft?.lineNumber === line && (
            <NoteEditor
              target={draft}
              close={() => {
                setDraft(null);
                editor.focus();
              }}
            />
          )}
        </NoteZone>
      ))}
      {reveal && !draft && (
        <Button variant="plain"
          type="button"
          data-monaco-add-note=""
          aria-label={label}
          shortcut="review-note"
          style={{ top: Math.max(0, top), left: layout.left + 3 }}
          className="bg-primary text-primary-foreground absolute z-20 inline-flex size-5 touch-none items-center justify-center rounded shadow-xs"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            selecting.current = !!selected;
            anchor.current = target.lineNumber;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!anchor.current || selecting.current) return;
            const end = editor.getTargetAtClientPoint(e.clientX, e.clientY)?.position?.lineNumber;
            if (end) {
              const range = orderNoteRange(anchor.current, end);
              setDrag(range);
              editor.setSelection({
                startLineNumber: range.startLine ?? range.lineNumber,
                startColumn: 1,
                endLineNumber: range.lineNumber,
                endColumn: editor.getModel()?.getLineMaxColumn(range.lineNumber) ?? 1,
              });
            }
          }}
          onPointerCancel={() => {
            anchor.current = 0;
            setDrag(null);
          }}
          onClick={() => {
            const range = drag ?? target;
            const text =
              source === 'markdown' ? (!drag && selected?.selectedText) || markdownExcerpt(editor.getValue(), range) : '';
            setDraft({ ...range, filePath: path, source, ...(text ? { selectedText: text } : {}) });
            anchor.current = 0;
            setDrag(null);
            setHover(0);
          }}
        >
          <Plus className="size-3" />
        </Button>
      )}
    </>
  );
}
