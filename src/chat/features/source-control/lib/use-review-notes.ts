import { useEditorPreferences } from '../../editor/lib/editor-preferences';
import { createContext, useContext, useMemo, useState, useSyncExternalStore } from 'react';
import { useShellFields, type ReviewTarget } from '@/chat/store';
import {
  formatReviewNotes,
  markdownNotesPrompt,
  matchesNote,
  notesByFile,
  readReviewNotes,
  removeDelivered,
  reviewNotesKey,
  reviewNotesPrompt,
  type ReviewNote,
} from './review-notes';
import { readSidebarPreference, useSidebarPreferences } from '../../../shared/lib/use-sidebar-preferences';

// Delivery can outlive the editor, e.g. when opening its target tab or Settings.
const listeners = new Set<() => void>();
let held: ReadonlySet<string> = new Set();
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}
function snapshot() {
  return held;
}
function hold(batch: ReviewNote[], active: boolean) {
  const next = new Set(held);
  for (const n of batch) {
    if (active) next.add(n.id);
    else next.delete(n.id);
  }
  held = next;
  listeners.forEach((fn) => fn());
}
const empty: ReviewNote[] = [];
export function useReviewNotesState(owner: string | undefined) {
  const { shell, actions } = useShellFields('workspace');
  const key = reviewNotesKey(owner ?? '');
  const [data, update] = useSidebarPreferences(key, readReviewNotes);
  const { reviewNotes } = useEditorPreferences();
  const notes = useMemo(
    () => (!owner ? empty : reviewNotes ? data : data.filter((n) => n.source !== 'markdown')),
    [owner, data, reviewNotes],
  );
  const groups = useMemo(() => notesByFile(notes), [notes]);
  const pending = useSyncExternalStore(subscribe, snapshot);
  const [expanded, setExpanded] = useState('');
  const [confirmation, setConfirmation] = useState<{ owner: string; notes: ReviewNote[]; path?: string } | null>(null);
  const save = (patch: (rows: ReviewNote[]) => ReviewNote[]) => {
    if (!owner) return;
    if (!update(patch)) actions.notifyToast('无法写入本地存储，笔记更改仅保留在当前窗口');
  };
  function change(note: ReviewNote, prior?: ReviewNote) {
    if (!owner || !readReviewNotes([note]).length) return false;
    const status = { applied: false };
    save((rows) => {
      if (!prior) {
        status.applied = true;
        return [...rows, note];
      }
      if (!rows.some((n) => matchesNote(n, prior))) return rows;
      status.applied = true;
      return rows.map((n) => (n.id === note.id ? note : n));
    });
    if (!status.applied) actions.notifyToast('此备注已更改，请检查最新内容');
    return status.applied;
  }
  function remove(batch: ReviewNote[]) {
    save((rows) => removeDelivered(rows, batch));
  }
  const format = (batch: ReviewNote[], content?: string) =>
    content === undefined ? formatReviewNotes(batch) : markdownNotesPrompt(batch, content);
  async function copy(batch: ReviewNote[], content?: string) {
    try {
      await navigator.clipboard.writeText(format(batch, content));
      return true;
    } catch {
      actions.notifyToast('无法复制笔记');
      return false;
    }
  }
  async function send(requested: ReviewNote[], target: ReviewTarget, content?: string) {
    if (!owner) return;
    const current = new Map(readSidebarPreference(key, readReviewNotes).map((n) => [n.id, n]));
    if (
      !requested.length ||
      requested.some((n) => {
        const now = current.get(n.id);
        return held.has(n.id) || !now || !matchesNote(now, n);
      })
    )
      return;
    hold(requested, true);
    try {
      const sent = await actions.sendReviewNotes(shell.workspace.path, target, reviewNotesPrompt(requested, content));
      if (sent) remove(requested);
      else actions.notifyToast('未能确认发送，已保留笔记');
    } catch {
      actions.notifyToast('未能确认发送，已保留笔记');
    } finally {
      hold(requested, false);
    }
  }
  return {
    owner,
    notes,
    groups,
    change,
    remove,
    copy,
    send,
    pending,
    expanded: !!owner && expanded === owner,
    expand: (show: boolean) => setExpanded(show && owner ? owner : ''),
    confirmation: confirmation && confirmation.owner === owner ? confirmation : null,
    clear: (rows: ReviewNote[], path?: string) => {
      if (owner && rows.length) setConfirmation({ owner, notes: rows, ...(path ? { path } : {}) });
    },
    dismiss: () => setConfirmation(null),
  };
}
export const ReviewNotesContext = createContext<ReturnType<typeof useReviewNotesState> | null>(null);
export function useReviewNotes() {
  const state = useContext(ReviewNotesContext);
  if (!state) throw new Error('Missing workspace review context');
  return state;
}
