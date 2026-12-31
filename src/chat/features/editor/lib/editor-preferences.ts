import type { EditorEndOfLine } from './editor-text.ts';
import { useSyncExternalStore } from 'react';

export type EditorPreferences = {
  wordWrap: boolean;
  ambiguous: boolean;
  finalNewline: boolean;
  endOfLine: EditorEndOfLine;
  minimap: boolean;
  inlineBlame: boolean;
  fontSize: number | null;
  family: string;
  markdown: 'source' | 'rich';
  autoSave: boolean;
  delay: number;
  spellcheck: boolean;
  reviewNotes: boolean;
};
const key = 'work.editor.preferences.v1';
function preferences(input: Partial<EditorPreferences>): EditorPreferences {
  const limit = (n: unknown, min: number, max: number, otherwise: number) =>
    typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : otherwise;
  return {
    wordWrap: input.wordWrap !== false,
    ambiguous: input.ambiguous !== false,
    finalNewline: input.finalNewline === true,
    endOfLine: input.endOfLine === 'lf' || input.endOfLine === 'crlf' ? input.endOfLine : 'auto',
    minimap: input.minimap === true,
    inlineBlame: input.inlineBlame === true,
    fontSize: input.fontSize == null ? null : limit(input.fontSize, 10, 24, 14),
    family: typeof input.family === 'string' ? input.family.slice(0, 200) : '',
    markdown: input.markdown === 'source' ? 'source' : 'rich',
    autoSave: input.autoSave === true,
    delay: limit(input.delay, 250, 10000, 1000),
    spellcheck: input.spellcheck !== false,
    reviewNotes: input.reviewNotes !== false,
  };
}
function load() {
  try {
    return preferences(JSON.parse(localStorage.getItem(key) ?? '{}'));
  } catch {
    return preferences({});
  }
}
let current = load();
const subscribers = new Set<() => void>();
function subscribe(fn: () => void) {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}
if (typeof window !== 'undefined')
  window.addEventListener('storage', (event) => {
    if (event.key === key || event.key === null) {
      current = load();
      subscribers.forEach((fn) => fn());
    }
  });
export function updateEditorPreferences(patch: Partial<EditorPreferences>) {
  current = preferences({ ...current, ...patch });
  try {
    localStorage.setItem(key, JSON.stringify(current));
  } catch {
    /* storage may be disabled */
  }
  subscribers.forEach((fn) => fn());
}
export function editorPreferences() {
  return current;
}
export function useEditorPreferences() {
  return useSyncExternalStore(subscribe, editorPreferences);
}
