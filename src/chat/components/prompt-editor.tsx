import { useEffect, useLayoutEffect, useRef, type MutableRefObject, type ReactNode } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { Document } from '@tiptap/extension-document';
import { HardBreak } from '@tiptap/extension-hard-break';
import { ListKeymap } from '@tiptap/extension-list/keymap';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Text } from '@tiptap/extension-text';
import { UndoRedo } from '@tiptap/extensions/undo-redo';
import { Placeholder } from '@tiptap/extensions/placeholder';
import { TextSelection } from '@tiptap/pm/state';
import { Slice } from '@tiptap/pm/model';
import { closeHistory } from '@tiptap/pm/history';

import { ComposerMarkdown } from '@/chat/components/composer-markdown';
import { PromptAgentContext, PromptSkill } from '@/chat/components/prompt-skill';
import { markdownKeyEdit, type MarkdownKey } from '@/chat/lib/markdown-line-edits';
import { promptDocument, promptLeafText, promptSkills, promptTextPosition, SKILL_NODE } from '@/chat/lib/prompt-document';
import type { PickedSkill } from '@/chat/lib/slash-picker';
import type { AgentId } from '@/chat/types';
import { cn } from '@/lib/class-names';

const getEditorText = (editor: Editor): string =>
  editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n', promptLeafText);

const getEditorCaret = (editor: Editor): number =>
  editor.state.doc.textBetween(0, editor.state.selection.from, '\n', promptLeafText).length;

/** Replace just the query. An undo restores what was typed without flattening other skill nodes. */
export function completePrompt(editor: Editor, start: number, end: number, text: string, skill?: PickedSkill) {
  const { state, view } = editor;
  const from = promptTextPosition(state.doc, start);
  const to = promptTextPosition(state.doc, end);
  const content = skill ? [state.schema.node(SKILL_NODE, { skill }), state.schema.text(' ')] : state.schema.text(text);
  const tr = closeHistory(state.tr).replaceWith(from, to, content);
  tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(to)));
  view.dispatch(tr.scrollIntoView());
  view.dispatch(closeHistory(editor.state.tr));
  view.focus();
}

/** Apply the text edits backwards so that their offsets still refer to the original document. */
export function applyMarkdownKeyEdit(editor: Editor, key: MarkdownKey, shift: boolean): boolean {
  const { state } = editor;
  const end = state.doc.textBetween(0, state.selection.to, '\n', promptLeafText).length;
  const edit = markdownKeyEdit(getEditorText(editor), getEditorCaret(editor), end, key, shift);
  if (!edit) return false;
  const tr = state.tr;
  for (const change of [...edit.changes].reverse()) {
    const from = promptTextPosition(state.doc, change.from);
    const to = promptTextPosition(state.doc, change.to);
    const replacement = state.schema.nodeFromJSON(promptDocument(change.text));
    tr.replace(from, to, new Slice(replacement.content, 1, 1));
  }
  const from = promptTextPosition(tr.doc, edit.selection.start);
  const to = promptTextPosition(tr.doc, edit.selection.end);
  tr.setSelection(TextSelection.create(tr.doc, from, to));
  editor.view.dispatch(tr);
  return true;
}

const EDITOR_CLASS =
  'w-full bg-transparent px-2 py-1 text-sm outline-none text-chat-foreground-strong placeholder:text-chat-foreground-faint overflow-y-auto scrollbar-sleek [&[contenteditable=false]]:cursor-not-allowed [&[contenteditable=false]]:opacity-50 [&_p.is-editor-empty:only-child]:before:float-start [&_p.is-editor-empty:only-child]:before:h-0 [&_p.is-editor-empty:only-child]:before:pointer-events-none [&_p.is-editor-empty:only-child]:before:content-[attr(data-placeholder)] [&_p.is-editor-empty:only-child]:before:text-chat-foreground-faint whitespace-pre-wrap break-words [&_p]:m-0';

export type PromptEditorProps = {
  agent: AgentId;
  value: string;
  pickedSkills: readonly PickedSkill[];
  onChange: (value: string, skills: PickedSkill[]) => void;
  onCaretChange?: ((text: string, caret: number) => void) | undefined;
  onFiles?: ((files: File[]) => void) | undefined;
  onKeyDown?: ((event: KeyboardEvent) => void) | undefined;
  placeholder: string;
  disabled?: boolean | undefined;
  className?: string | undefined;
  editorRef?: MutableRefObject<Editor | null> | undefined;
  ariaExpanded?: boolean | undefined;
  ariaControls?: string | undefined;
  ariaActiveDescendant?: string | undefined;
  children?: ReactNode;
};

export function PromptEditor({
  agent,
  value,
  pickedSkills,
  onChange,
  onCaretChange,
  onFiles,
  onKeyDown,
  placeholder,
  disabled = false,
  className,
  editorRef,
  ariaExpanded,
  ariaControls,
  ariaActiveDescendant,
  children,
}: PromptEditorProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const composingRef = useRef(false);
  const lastSkills = useRef(pickedSkills);
  const callbacks = useRef({ onChange, onCaretChange, onFiles, onKeyDown });
  useLayoutEffect(() => {
    callbacks.current = { onChange, onCaretChange, onFiles, onKeyDown };
  }, [onChange, onCaretChange, onFiles, onKeyDown]);

  const editor = useEditor({
    extensions: [
      // The prompt only accepts plain paragraphs and skill nodes. Keep the
      // same extension order and key bindings as the configured StarterKit.
      Document,
      HardBreak,
      UndoRedo,
      ListKeymap,
      Paragraph.configure({ HTMLAttributes: { dir: 'auto' } }),
      Text,
      Placeholder.configure({
        placeholder: ({ editor: current }) => current.view.dom?.getAttribute('data-placeholder-text') ?? placeholder,
        showOnlyWhenEditable: false,
      }),
      PromptSkill,
      ComposerMarkdown,
    ],
    content: promptDocument(value, pickedSkills),
    editable: !disabled,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: {
        'data-slot': 'prompt-editor',
        'data-native-chat-prompt-editor': 'true',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': placeholder,
        'data-placeholder-text': placeholder,
        spellcheck: 'true',
        class: cn(EDITOR_CLASS, className),
      },
      clipboardTextSerializer: (slice) => slice.content.textBetween(0, slice.content.size, '\n', promptLeafText),
      handlePaste: (view, event) => {
        const files = [...(event.clipboardData?.files ?? [])];
        if (files.length > 0 && callbacks.current.onFiles) {
          event.preventDefault();
          callbacks.current.onFiles?.(files);
          return true;
        }
        const text = event.clipboardData?.getData('text/plain');
        if (text == null) {
          return false;
        }
        event.preventDefault();
        const normalized = text.replace(/\r\n?/g, '\n');
        view.dispatch(view.state.tr.insertText(normalized));
        return true;
      },
    },
    onUpdate: ({ editor: current }) => {
      const text = getEditorText(current);
      const skills = promptSkills(current.state.doc);
      lastSkills.current = skills;
      callbacks.current.onChange(text, skills);
      callbacks.current.onCaretChange?.(text, getEditorCaret(current));
    },
    onSelectionUpdate: ({ editor: current }) => {
      callbacks.current.onCaretChange?.(getEditorText(current), getEditorCaret(current));
    },
  });

  useEffect(() => {
    if (editorRef) {
      editorRef.current = editor;
    }
    return () => {
      if (editorRef) {
        editorRef.current = null;
      }
    };
  }, [editor, editorRef]);

  // A recalled prompt can have the same text but different skill picks.
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) {
      return;
    }
    const current = getEditorText(editor);
    if (value === current && (pickedSkills === lastSkills.current || (!pickedSkills.length && !lastSkills.current.length))) {
      return;
    }
    if (composingRef.current) {
      return;
    }
    lastSkills.current = pickedSkills;
    editor
      .chain()
      .setContent(promptDocument(value, pickedSkills), { emitUpdate: false })
      .setMeta('addToHistory', value !== current)
      .run();
    // Do not steal focus when syncing externally: a slash command that opens a picker
    // clears the draft, and refocusing the editor here dismisses that picker.
    callbacks.current.onCaretChange?.(value, value.length);
  }, [value, pickedSkills, editor]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) {
      return;
    }
    if (editor.options.editable !== !disabled) editor.setEditable(!disabled, false);
  }, [disabled, editor]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) {
      return;
    }
    const dom = editor.view.dom;
    if (dom.getAttribute('data-placeholder-text') === placeholder && dom.getAttribute('aria-label') === placeholder) return;
    dom.setAttribute('aria-label', placeholder);
    dom.setAttribute('data-placeholder-text', placeholder);
    if (!composingRef.current) {
      editor.view.dispatch(editor.state.tr);
    }
  }, [placeholder, editor]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) {
      return;
    }
    const dom = editor.view.dom;
    if (ariaExpanded === undefined) {
      dom.removeAttribute('aria-expanded');
    } else {
      dom.setAttribute('aria-expanded', ariaExpanded ? 'true' : 'false');
    }
    if (ariaControls === undefined) {
      dom.removeAttribute('aria-controls');
    } else {
      dom.setAttribute('aria-controls', ariaControls);
    }
    if (ariaActiveDescendant === undefined) {
      dom.removeAttribute('aria-activedescendant');
    } else {
      dom.setAttribute('aria-activedescendant', ariaActiveDescendant);
    }
  }, [editor, ariaExpanded, ariaControls, ariaActiveDescendant]);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) {
      return;
    }
    const handler = (event: KeyboardEvent) => {
      if (composingRef.current || event.isComposing || event.keyCode === 229) {
        if (event.key === 'Enter') {
          event.preventDefault();
        }
        return;
      }
      callbacks.current.onKeyDown?.(event);
    };
    wrapper.addEventListener('keydown', handler, true);
    return () => wrapper.removeEventListener('keydown', handler, true);
  }, []);

  return (
    <div
      ref={wrapperRef}
      className="group/suggestion relative"
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={() => {
        composingRef.current = false;
      }}
    >
      <PromptAgentContext value={agent}>
        <EditorContent
          editor={editor}
          data-disabled={disabled || undefined}
          className="data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50"
        />
      </PromptAgentContext>
      {children}
    </div>
  );
}

export { getEditorCaret, getEditorText };
