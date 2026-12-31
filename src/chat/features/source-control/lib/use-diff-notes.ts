import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { scopedShortcut } from '../../../shared/lib/keyboard-bindings';
import type { PatchRow } from './git-review';
import { commentRange, type NoteRange, type ReviewNote } from './review-notes';
import { useReviewNotes } from './use-review-notes';

function readLine(host: HTMLElement, node: Node | null) {
  const origin = node instanceof Element ? node : node?.parentElement;
  const el = origin?.closest<HTMLElement>('[data-review-line]');
  return el && host.contains(el) ? Number(el.dataset['reviewLine']) : 0;
}
export function useDiffNotes(path: string, rows: PatchRow[]) {
  const { groups, owner } = useReviewNotes();
  const host = useRef<HTMLDivElement>(null);
  const anchor = useRef(0);
  const cursor = useRef(0);
  const frame = useRef(0);
  const [draft, setDraft] = useState<NoteRange | null>(null);
  const [drag, setDrag] = useState<NoteRange | null>(null);
  const lines = useMemo(() => new Set(rows.flatMap((row) => (row.full ?? row.right)?.after ?? [])), [rows]);
  const saved = useMemo(() => {
    const result = new Map<number, ReviewNote[]>();
    for (const note of groups.get(path) ?? []) {
      if (note.source !== 'diff') continue;
      const bucket = result.get(note.lineNumber) ?? [];
      bucket.push(note);
      result.set(note.lineNumber, bucket);
    }
    return result;
  }, [groups, path]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  function open(range: NoteRange | null) {
    if (!range || !owner || !path) return;
    if (draft) host.current?.querySelector('textarea')?.focus();
    else setDraft(range);
  }
  function close() {
    setDraft(null);
    host.current?.focus({ preventScroll: true });
  }
  function keyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (!owner || !path || scopedShortcut('editor', e.nativeEvent, true) !== 'review-note') return;
    const selection = window.getSelection();
    const from = readLine(e.currentTarget, selection?.anchorNode ?? null);
    const to = readLine(e.currentTarget, selection?.focusNode ?? null);
    const start = from || cursor.current || lines.values().next().value;
    if (!start) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    const end = to && from ? to : start;
    const trim = end > start && selection?.focusOffset === 0;
    open(commentRange(start, trim ? end - 1 : end, lines));
  }
  function pointerDown(e: PointerEvent<HTMLButtonElement>, line: number) {
    if (e.button !== 0 || !e.isPrimary || !host.current) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    anchor.current = line;
    cursor.current = line;
    setDrag({ lineNumber: line });
  }
  function move(x: number, y: number) {
    cancelAnimationFrame(frame.current);
    const root = host.current;
    if (!root || !anchor.current) return;
    const scroll = root.closest<HTMLElement>('[data-patch-scroll]');
    let point = y;
    if (scroll) {
      const rect = scroll.getBoundingClientRect();
      point = Math.min(rect.bottom - 8, Math.max(rect.top + 40, y));
      if (point !== y) {
        const before = scroll.scrollTop;
        scroll.scrollTop += Math.sign(y - point) * Math.min(20, Math.abs(y - point));
        if (before !== scroll.scrollTop) frame.current = requestAnimationFrame(() => move(x, y));
      }
    }
    const line = readLine(root, document.elementFromPoint(x, point));
    if (!line || line === cursor.current) return;
    cursor.current = line;
    setDrag(commentRange(anchor.current, line, lines));
  }
  function finish(commit: boolean) {
    if (!anchor.current) return;
    cancelAnimationFrame(frame.current);
    if (commit) open(commentRange(anchor.current, cursor.current, lines));
    anchor.current = 0;
    setDrag(null);
  }
  function controls(line: number) {
    return {
      onPointerDown: (e: PointerEvent<HTMLButtonElement>) => pointerDown(e, line),
      onPointerMove: (e: PointerEvent<HTMLButtonElement>) => {
        if (anchor.current) move(e.clientX, e.clientY);
      },
      onPointerUp: () => finish(true),
      onLostPointerCapture: () => finish(false),
      onPointerCancel: () => finish(false),
      onClick: (e: { detail: number }) => {
        if (!e.detail) open({ lineNumber: line });
      },
    };
  }
  return {
    enabled: !!owner && !!path,
    host,
    saved,
    draft,
    range: drag ?? draft,
    controls,
    close,
    keyDown,
    record: (node: Node) => {
      if (host.current && !anchor.current) cursor.current = readLine(host.current, node) || cursor.current;
    },
  };
}
