import { scopedShortcut } from '@/chat/shared/lib/keyboard-bindings';
import { syntaxOptions, useEditorTheme } from '@/chat/plugins/appearance/monaco';
import { modelText as normalize } from '@/chat/features/editor/lib/editor-text';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useReviewNotes } from '@/chat/features/source-control/lib/use-review-notes';
import { useDiffPreferences } from '@/chat/features/source-control/lib/use-diff-preferences';
import { MonacoReviewNotes } from '../../source-control/components/monaco-review-notes';
import { bindCopyContext, bindDiffShortcuts, disposeDiffEditor, monaco, type DiffNavigation } from '@/chat/features/editor/lib/monaco';
import { useShellFields, type FileTabState } from '@/chat/store';
import { useEditorPreferences, updateEditorPreferences } from '@/chat/features/editor/lib/editor-preferences';
import { isMarkdown } from '@/chat/features/files/lib/workspace-files';
import { useMonacoBlame } from '@/chat/features/source-control/lib/use-monaco-blame';

const views = new WeakMap<FileTabState, monaco.editor.ICodeEditorViewState>();

export default function MonacoSourceEditor({
  tab,
  editorRef,
  readOnly,
  original,
  onDiffNavigation,
  groupId,
}: {
  original?: string;
  onDiffNavigation?: (value: DiffNavigation | null) => void;
  groupId: string;
  tab: FileTabState;
  editorRef: RefObject<HTMLElement | null>;
  readOnly: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const view = useRef<monaco.editor.ICodeEditor | null>(null);
  const diffView = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const [mounted, mount] = useState<monaco.editor.ICodeEditor | null>(null);
  const { owner } = useReviewNotes();
  const [options, toggleDiff] = useDiffPreferences();
  const { shell, actions } = useShellFields('theme');
  const prefs = useEditorPreferences();
  useMonacoBlame(original === undefined ? mounted : null, tab, groupId, prefs.inlineBlame);
  const content = tab.draft ?? tab.content;
  const writing = useRef(false);
  const { id, path, revealLocation } = tab;
  useLayoutEffect(() => {
    const parent = container.current;
    if (!parent) return;
    const uri = monaco.Uri.from({ scheme: 'workspace', authority: id, path: '/' + path });
    const model = monaco.editor.createModel(normalize(tab.draft ?? tab.content), isMarkdown(path) ? 'markdown' : undefined, uri);
    model.setEOL(monaco.editor.EndOfLineSequence.LF);
    model.updateOptions({ tabSize: 2 });
    const shared: monaco.editor.IEditorConstructionOptions = {
      ...syntaxOptions,
      readOnly: !!tab.readOnly,
      automaticLayout: true,
      ariaLabel: '文件内容',
      dropIntoEditor: { enabled: false },
      renderLineHighlight: 'line',
      lineNumbers: 'on',
      lineNumbersMinChars: 3,
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      cursorSmoothCaretAnimation: 'off',
      padding: { top: 6 },
      find: { addExtraSpaceOnTop: false, autoFindInSelection: 'never', seedSearchStringFromSelection: 'selection' },
      links: false,
      // Monaco cancels its outstanding word-highlighter delay with an unhandled
      // rejection on rapid tab switches. Keep selection highlighting active.
      occurrencesHighlight: 'off',
      // App shortcuts and focus handoffs target the native textarea in WKWebView.
      editContext: false,
      stickyScroll: { enabled: false },
    };
    const baseline =
      original === undefined
        ? null
        : monaco.editor.createModel(normalize(original), model.getLanguageId(), uri.with({ scheme: 'committed' }));
    const diff = baseline
      ? monaco.editor.createDiffEditor(parent, {
          ...shared,
          originalEditable: false,
          enableSplitViewResizing: true,
          renderSideBySideInlineBreakpoint: 0,
          renderOverviewRuler: false,
          ignoreTrimWhitespace: false,
        })
      : null;
    const unbindDiff = diff && bindDiffShortcuts(diff, onDiffNavigation);
    if (diff && baseline) diff.setModel({ original: baseline, modified: model });
    const editor = diff ? diff.getModifiedEditor() : monaco.editor.create(parent, { ...shared, model });
    diffView.current = diff;
    view.current = editor;
    mount(editor);
    const saved = views.get(tab);
    if (saved) editor.restoreViewState(saved);
    const input = editor.getDomNode()?.querySelector('textarea');
    editorRef.current = input ?? parent;
    const listener = editor.onDidChangeModelContent(() => {
      if (!writing.current && !tab.readOnly) actions.editFile(id, model.getValue(monaco.editor.EndOfLinePreference.LF));
    });
    const unbindCopy = bindCopyContext(editor, path, actions.notifyToast);
    const unbindBaseCopy = diff && bindCopyContext(diff.getOriginalEditor(), path, actions.notifyToast);
    const shortcut = editor.onKeyDown((e) => {
      const event = e.browserEvent;
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      const action = scopedShortcut('editor', event);
      if (action === 'save') {
        e.preventDefault();
        e.stopPropagation();
        if(!tab.linked)void actions.saveFile(id);
      } else if (action === 'go-line' || action === 'replace') {
        const command = editor.getAction(action === 'go-line' ? 'editor.action.gotoLine' : 'editor.action.startFindReplaceAction');
        if (!command?.isSupported()) return;
        e.preventDefault();
        e.stopPropagation();
        void command.run();
      } else if (action === 'word-wrap') {
        e.preventDefault();
        e.stopPropagation();
        if (diff) toggleDiff('wrap');
        else updateEditorPreferences({ wordWrap: editor.getOption(monaco.editor.EditorOption.wordWrap) === 'off' });
      } else if (action === 'markdown-preview' && isMarkdown(path)) {
        e.preventDefault();
        e.stopPropagation();
        if(!tab.linked)actions.openMarkdownPreview(path, groupId, id);
      }
    });
    if (document.activeElement === document.body && !document.querySelector('[role=dialog],[role=alertdialog]')) editor.focus();
    return () => {
      const state = editor.saveViewState();
      if (state) views.set(tab, state);
      listener.dispose();
      shortcut.dispose();
      editorRef.current = null;
      view.current = null;
      diffView.current = null;
      unbindBaseCopy?.();
      unbindCopy();
      unbindDiff?.();
      if (diff) disposeDiffEditor(diff);
      else editor.dispose();
      baseline?.dispose();
      model.dispose();
    };
  }, [id, path, actions, editorRef, tab, original, groupId, toggleDiff, onDiffNavigation]);
  const pluginFont = useEditorTheme(monaco, shell.theme);
  useLayoutEffect(() => {
    const typography: monaco.editor.IEditorOptions = {
      fontSize: prefs.fontSize ?? 14,
      fontFamily: pluginFont || prefs.family.trim() || 'ui-monospace, "SF Mono", Menlo, Monaco, "Cascadia Mono", Consolas, monospace',
      unicodeHighlight: { ambiguousCharacters: !isMarkdown(path) && prefs.ambiguous, allowedLocales: { 'zh-cn': true } },
    };
    diffView.current?.updateOptions({
      ...typography,
      renderSideBySide: options.split,
      diffWordWrap: options.wrap ? 'on' : 'off',
      renderWhitespace: options.whitespace ? 'all' : 'none',
      readOnly,
    });
    view.current?.updateOptions({
      readOnly,
      linkedEditing: !readOnly,
      ...typography,
      minimap: { enabled: prefs.minimap },
      wordWrap: (diffView.current ? options.wrap : prefs.wordWrap) ? 'on' : 'off',
    });
  }, [mounted, prefs, readOnly, path, options, original, pluginFont]);
  useLayoutEffect(() => {
    const editor = view.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    const value = normalize(content);
    if (value === model.getValue(monaco.editor.EndOfLinePreference.LF)) return;
    const position = editor.saveViewState();
    writing.current = true;
    try {
      model.setValue(value);
      if (position) editor.restoreViewState(position);
    } finally {
      writing.current = false;
    }
  }, [content]);
  useLayoutEffect(() => {
    const editor = view.current;
    const model = editor?.getModel();
    if (!editor || !model || !revealLocation) return;
    const position = model.validatePosition({ lineNumber: revealLocation.line, column: revealLocation.column });
    editor.setPosition(position);
    editor.revealPositionInCenter(position);
    editor.focus();
    actions.finishFileReveal(id, revealLocation);
  }, [actions, id, revealLocation]);
  return (
    <div className="relative min-h-0 min-w-0 flex-1" data-source-editor="">
      <div ref={container} className="absolute inset-0 overflow-hidden" />
      {mounted && owner && !tab.linked && (original !== undefined || (isMarkdown(path) && prefs.reviewNotes)) && (
        <MonacoReviewNotes
          key={owner + path}
          editor={mounted}
          path={path}
          source={original !== undefined ? 'diff' : 'markdown'}
        />
      )}
    </div>
  );
}
