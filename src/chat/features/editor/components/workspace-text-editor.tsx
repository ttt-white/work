import { scopedShortcut } from '@/chat/shared/lib/keyboard-bindings';
import { useKeyboardBindings } from '@/chat/shared/lib/use-keyboard-bindings';
import { Input } from '@/chat/ui/input';
import { Textarea } from '@/chat/ui/textarea';
import { useEffectEvent, useId, useLayoutEffect, useMemo, useState, type FormEvent, type RefObject } from 'react';
import {
  editorLineAt,
  editorLineTarget,
  editorLinkedLocation,
  indexEditorLines,
  visibleEditorLines,
} from '@/chat/features/editor/lib/editor-lines';
import type { FileLocation } from '@/chat/features/markdown/lib/markdown-file-target';

// Match the textarea's line-height and padding; wrap stays off so rows are physical file lines.
const ROW_HEIGHT = 24;
const TOP_PADDING = 12;

export function WorkspaceTextEditor({
  editorRef,
  content,
  readOnly,
  revealLocation,
  onReveal,
  onChange,
}: {
  editorRef: RefObject<HTMLTextAreaElement | null>;
  content: string;
  readOnly: boolean;
  revealLocation?: FileLocation | undefined;
  onReveal: (location: FileLocation) => void;
  onChange: (text: string) => void;
}) {
  // The textarea DOM normalizes CRLF/CR for selection offsets. Keep the stored
  // text unchanged until an actual edit; navigation never writes to the draft.
  const text = useMemo(() => content.replace(/\r\n?/g, '\n'), [content]);
  const starts = useMemo(() => indexEditorLines(text), [text]);
  const [viewport, setViewport] = useState({ top: 0, height: 0 });
  const [caret, setCaret] = useState(0);
  const [jump, setJump] = useState<{ input: string; invalid: boolean } | null>(null);
  const inputId = useId();
  const { aria } = useKeyboardBindings();
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const measure = () => setViewport({ top: editor.scrollTop, height: editor.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(editor);
    return () => observer.disconnect();
  }, [editorRef]);
  const active = editorLineAt(starts, caret);
  const visible = visibleEditorLines(viewport.top, viewport.height, starts.length, ROW_HEIGHT, TOP_PADDING);

  const cancelJump = () => {
    setJump(null);
    editorRef.current?.focus({ preventScroll: true });
  };
  const reveal = (editor: HTMLTextAreaElement, target: { line: number; offset: number }) => {
    editor.focus({ preventScroll: true });
    editor.setSelectionRange(target.offset, target.offset);
    setCaret(target.offset);
    editor.scrollTop = TOP_PADDING + (target.line - 0.5) * ROW_HEIGHT - editor.clientHeight / 2;
    const start = starts[target.line - 1]!;
    editor.scrollLeft = 0;
    if (target.offset > start && editor.scrollWidth > editor.clientWidth) {
      // Measure with the editor's own font, tab size and whitespace rules.
      const measure = document.createElement('span');
      const style = getComputedStyle(editor);
      Object.assign(measure.style, {
        position: 'absolute',
        visibility: 'hidden',
        whiteSpace: 'pre',
        font: style.font,
        tabSize: style.tabSize,
      });
      measure.textContent = text.slice(start, target.offset);
      editor.parentElement?.append(measure);
      const width = measure.getBoundingClientRect().width;
      measure.remove();
      if (width > editor.clientWidth - 32) editor.scrollLeft = width - editor.clientWidth / 2;
    }
    setViewport({ top: editor.scrollTop, height: editor.clientHeight });
  };

  const revealLink = useEffectEvent((location: FileLocation) => {
    const editor = editorRef.current;
    if (!editor) return;
    reveal(editor, editorLinkedLocation(text, starts, location.line, location.column));
    onReveal(location);
  });
  useLayoutEffect(() => {
    if (revealLocation) revealLink(revealLocation);
  }, [revealLocation]);

  const goToLine = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const editor = editorRef.current;
    if (!editor || !jump) return;
    const target = editorLineTarget(text, starts, jump.input);
    if (!target) {
      setJump({ ...jump, invalid: true });
      return;
    }
    setJump(null);
    reveal(editor, target);
  };

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <div
        aria-hidden="true"
        className="border-border/60 bg-muted/25 text-muted-foreground relative shrink-0 overflow-hidden border-r text-right font-mono text-[13px] leading-6 tabular-nums"
        style={{ width: `calc(${Math.max(2, String(starts.length).length)}ch + 1rem)` }}
      >
        <div className="absolute inset-x-0 pr-2" style={{ top: visible.offset }}>
          {Array.from({ length: visible.end - visible.start }, (_, index) => {
            const line = visible.start + index + 1;
            return (
              <div key={line} data-file-line-number={line} className={line === active ? 'text-foreground' : undefined}>
                {line}
              </div>
            );
          })}
        </div>
      </div>
      <Textarea variant="plain"
        ref={editorRef}
        aria-label="文件内容"
        aria-keyshortcuts={aria['go-line']}
        className="text-foreground h-full min-h-0 min-w-0 flex-1 resize-none bg-transparent px-4 py-3 font-mono text-[13px] leading-6 outline-none"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        wrap="off"
        readOnly={readOnly}
        value={content}
        onChange={(event) => {
          setCaret(event.currentTarget.selectionEnd);
          onChange(event.currentTarget.value);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionEnd)}
        onScroll={(event) => setViewport({ top: event.currentTarget.scrollTop, height: event.currentTarget.clientHeight })}
        onKeyDown={(event) => {
          if (scopedShortcut('editor', event.nativeEvent) !== 'go-line') return;
          event.preventDefault();
          event.stopPropagation();
          setJump({ input: String(editorLineAt(starts, event.currentTarget.selectionEnd)), invalid: false });
        }}
      />
      {jump ? (
        <div
          data-file-go-to-line=""
          className="border-border bg-popover text-popover-foreground shadow-floating absolute inset-x-3 top-1 z-10 mx-auto max-w-sm rounded-md border p-2"
        >
          <form aria-label="转到行" onSubmit={goToLine} className="flex flex-col gap-1.5">
            <label htmlFor={inputId} className="text-xs">
              转到行
            </label>
            <Input surface="plain"
              id={inputId}
              autoFocus
              value={jump.input}
              aria-invalid={jump.invalid}
              aria-describedby={`${inputId}-hint`}
              className="border-input bg-background focus-visible:outline-ring w-full rounded border px-2 py-1 text-sm focus-visible:outline-2"
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setJump({ input: event.currentTarget.value, invalid: false })}
              onBlur={() => setJump(null)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                cancelJump();
              }}
              onCompositionStart={() => {
                if (jump.invalid) setJump({ ...jump, invalid: false });
              }}
            />
            {jump.invalid ? (
              <span id={`${inputId}-hint`} role="alert" className="text-destructive text-xs">
                请输入有效的行号（1–{starts.length}）和列号。
              </span>
            ) : (
              <span id={`${inputId}-hint`} className="text-muted-foreground text-xs">
                输入行号或「行:列」，按 Enter 跳转（1–{starts.length} 行）
              </span>
            )}
          </form>
        </div>
      ) : null}
    </div>
  );
}
