import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { Textarea } from '@/chat/ui/textarea';
import { useLayoutEffect, useRef, useState } from 'react';
import { CornerDownLeft, Pencil, Trash } from 'lucide-react';
import { Button } from '@/chat/ui/button';
import { noteLocation, noteBodyState, type NoteRange, type ReviewNote } from '@/chat/features/source-control/lib/review-notes';
import { useReviewNotes } from '@/chat/features/source-control/lib/use-review-notes';

const card =
  'relative z-[1] w-full min-w-0 max-w-[420px] space-y-2 rounded-lg border border-[color-mix(in_srgb,var(--foreground)_10%,var(--border))] bg-background px-3.5 py-3 font-sans shadow-xs dark:bg-[color-mix(in_srgb,var(--foreground)_2%,var(--background))]';
export type NoteDraft = NoteRange & Pick<ReviewNote, 'source' | 'filePath' | 'selectedText'>;
export function NoteEditor({ target, prior, close }: { target: NoteDraft; prior?: ReviewNote; close: () => void }) {
  const { change } = useReviewNotes();
  const [text, setText] = useState(prior?.body ?? '');
  const field = useRef<HTMLTextAreaElement>(null);
  const state = noteBodyState(text);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
    el.closest('[data-review-card]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, []);
  const save = () => {
    if (state !== 'ready') return;
    const body = text.trim();
    if (
      change(
        prior ? { ...prior, body, updatedAt: Date.now() } : { ...target, body, createdAt: Date.now(), id: crypto.randomUUID() },
        prior,
      )
    )
      close();
  };
  return (
    <div data-review-card="" className={card} onKeyDown={(e) => e.stopPropagation()}>
      <div className="text-muted-foreground text-[11px] font-semibold tracking-[0.04em]">
        {prior ? '备注 第 ' + noteLocation(prior) + ' 行' : '行 ' + noteLocation(target)}
      </div>
      <Textarea variant="plain"
        ref={field}
        aria-label={prior ? '编辑备注' : '为 AI 添加注释'}
        placeholder="为 AI 添加注释"
        value={text}
        rows={2}
        aria-invalid={state === 'too-long'}
        className="border-input focus:border-ring focus:ring-ring/30 bg-background text-foreground aria-invalid:border-destructive block max-h-60 min-h-14 w-full resize-none overflow-auto rounded-md border px-3 py-2 text-[13px] leading-[1.45] outline-none focus:ring-2"
        onChange={(e) => {
          const el = e.currentTarget;
          el.style.height = 'auto';
          el.style.height = el.scrollHeight + 2 + 'px';
          setText(el.value);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            close();
            return;
          }
          if (e.key === 'Enter' && !e.altKey && (!e.shiftKey || (!prior && (e.metaKey || e.ctrlKey)))) {
            e.preventDefault();
            save();
          }
        }}
      />
      {state === 'too-long' && (
        <p className="text-destructive text-xs" role="alert">
          请移除注释开头多余的空格或空行。
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={close}>
          取消
        </Button>
        <Button type="button" size="sm" disabled={state !== 'ready'} onClick={save}>
          {prior ? '保存' : '添加备注'}
          <CornerDownLeft className="ml-1 size-3 opacity-70" />
        </Button>
      </div>
    </div>
  );
}
export function ReviewNoteCard({ note, excerpt }: { note: ReviewNote; excerpt?: string }) {
  const { remove } = useReviewNotes();
  const [editing, setEditing] = useState<ReviewNote>();
  if (editing) return <NoteEditor target={editing} prior={editing} close={() => setEditing(undefined)} />;
  return (
    <div className={card} data-review-card={note.id} tabIndex={-1}>
      <div className="flex min-w-0 items-center justify-between gap-1.5">
        <div className="text-muted-foreground min-w-0 text-[13px] font-medium">备注 第 {noteLocation(note)} 行</div>
        <div className="border-border bg-background inline-flex shrink-0 items-center rounded-md border px-0.5">
          <Button variant="plain"
            type="button"
            className="text-muted-foreground hover:text-foreground hover:bg-foreground/5 inline-flex h-6 min-w-7 items-center justify-center rounded-sm px-1.5"
            tooltip
            aria-label="编辑备注"
            onClick={() => setEditing(note)}
          >
            <Pencil className="size-3" />
          </Button>
          <span className="bg-border h-3 w-px" />
          <Button variant="plain"
            type="button"
            className="text-muted-foreground hover:text-destructive hover:bg-destructive/10 inline-flex h-6 min-w-7 items-center justify-center rounded-sm px-1.5"
            tooltip
            aria-label="删除注释"
            onClick={() => remove([note])}
          >
            <Trash className="size-3" />
          </Button>
        </div>
      </div>
      {excerpt && (
        <div className="text-muted-foreground border-border truncate border-l-2 pl-2 text-xs" ref={titleOnOverflow(excerpt)}>
          {excerpt}
        </div>
      )}
      <div className="text-foreground text-[13.5px] leading-normal wrap-anywhere whitespace-pre-wrap">{note.body}</div>
    </div>
  );
}
