import { useEditorTheme } from '@/chat/plugins/appearance/monaco';
import { useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react';
import { monaco } from '@/chat/features/editor/lib/monaco';
import { useEditorPreferences } from '@/chat/features/editor/lib/editor-preferences';
import { useShell } from '@/chat/store';

export default function Prompt({
  ref,
  value,
  change,
}: {
  ref: Ref<{ focus: () => void }>;
  value: string;
  change: (value: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null),
    view = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const { shell } = useShell(),
    prefs = useEditorPreferences();
  useImperativeHandle(ref, () => ({ focus: () => view.current?.focus() }), []);
  const latest = useRef({ value, change });
  useLayoutEffect(() => {
    latest.current = { value, change };
  }, [value, change]);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const editor = monaco.editor.create(el, {
      value: latest.current.value,
      language: 'plaintext',
      ariaLabel: '自动化提示词',
      automaticLayout: true,
      editContext: false,
      placeholder: '运行每周依赖项审计并总结有风险的变更。',
      contextmenu: true,
      dropIntoEditor: { enabled: false },
      folding: false,
      glyphMargin: false,
      hover: { enabled: false },
      lineDecorationsWidth: 16,
      lineNumbers: 'off',
      lineNumbersMinChars: 0,
      links: false,
      minimap: { enabled: false },
      overviewRulerBorder: false,
      overviewRulerLanes: 0,
      padding: { top: 12, bottom: 12 },
      parameterHints: { enabled: false },
      quickSuggestions: false,
      renderLineHighlight: 'none',
      scrollBeyondLastLine: false,
      scrollbar: { alwaysConsumeMouseWheel: false, horizontalScrollbarSize: 8, verticalScrollbarSize: 8 },
      stickyScroll: { enabled: false },
      suggestOnTriggerCharacters: false,
      tabSize: 2,
      wordBasedSuggestions: 'off',
      wordWrap: 'on',
      occurrencesHighlight: 'off',
      find: { addExtraSpaceOnTop: false, autoFindInSelection: 'never', seedSearchStringFromSelection: 'selection' },
    });
    editor.getModel()?.setEOL(monaco.editor.EndOfLineSequence.LF);
    view.current = editor;
    const sub = editor.onDidChangeModelContent(() => {
      const next = editor.getValue();
      if (next !== latest.current.value) latest.current.change(next);
    });
    return () => {
      view.current = null;
      sub.dispose();
      editor.dispose();
    };
  }, []);
  useLayoutEffect(() => {
    const editor = view.current;
    const model = editor?.getModel();
    if (!editor || !model || model.getValue() === value) return;
    // Template replacement should be a single undoable action, including in a new draft.
    editor.pushUndoStop();
    editor.executeEdits('automation-template', [{ range: model.getFullModelRange(), text: value }]);
    editor.pushUndoStop();
  }, [value]);
  const pluginFont = useEditorTheme(monaco, shell.theme);
  useLayoutEffect(() => {
    view.current?.updateOptions({
      fontSize: prefs.fontSize ?? 14,
      fontFamily: pluginFont || prefs.family || 'Menlo, Monaco, Consolas, monospace',
    });
  }, [prefs.fontSize, prefs.family, pluginFont]);
  return <div ref={host} data-automation-prompt="" className="absolute inset-0" />;
}
