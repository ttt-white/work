import { codeWithContext } from './editor-text';
import { scopedShortcut } from '../../../shared/lib/keyboard-bindings';
import { bindPluginLanguages } from '../../../plugins/appearance/monaco';
import { localPlugins } from '../../../plugins/client';
import 'monaco-editor/esm/nls.messages.zh-cn.js';
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';

globalThis.MonacoEnvironment = {
  getWorker(_, label) {
    switch (label) {
      case 'json':
        return new JsonWorker();
      case 'css':
      case 'scss':
      case 'less':
        return new CssWorker();
      case 'html':
      case 'handlebars':
      case 'razor':
        return new HtmlWorker();
      case 'javascript':
      case 'typescript':
        return new TsWorker();
      default:
        return new EditorWorker();
    }
  },
};
// A standalone worker has no permission to follow unresolved project imports.
// Keep language services local without reporting false missing modules.
for (const defaults of [monaco.typescript.javascriptDefaults, monaco.typescript.typescriptDefaults]) {
  defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSuggestionDiagnostics: true });
  defaults.setCompilerOptions({ ...defaults.getCompilerOptions(), jsx: monaco.typescript.JsxEmit.Preserve });
}
monaco.json.jsonDefaults.setDiagnosticsOptions({ validate: true, enableSchemaRequest: false, allowComments: true });

export function bindCopyContext(editor: monaco.editor.ICodeEditor, path: string, notify: (message: string) => void) {
  const node = editor.getContainerDomNode();
  function handle(event: KeyboardEvent) {
    if (!(event.target instanceof Element) || !event.target.matches('textarea.inputarea') ||
        scopedShortcut('editor', event, true) !== 'copy-context') return;
    const model = editor.getModel();
    const selection = editor.getSelection();
    if (!model || !selection || selection.isEmpty()) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    const value = codeWithContext(path, model.getLanguageId(), selection.startLineNumber, selection.endLineNumber,
      model.getValueInRange(selection));
    const failed = () => notify('无法复制，请检查剪贴板权限');
    if (!navigator.clipboard?.writeText) return failed();
    void navigator.clipboard.writeText(value).then(() => notify('已复制代码、文件路径和行号'), failed);
  }
  node.addEventListener('keydown', handle, true);
  return () => node.removeEventListener('keydown', handle, true);
}

export type DiffNavigation = { go: (direction: 'next' | 'previous') => void };

// The diff widget handles F7 itself. Capture on both panes before the built-in accessible viewer opens.
export function bindDiffShortcuts(diff: monaco.editor.IStandaloneDiffEditor, publish?: (value: DiffNavigation | null) => void) {
  const target = diff.getContainerDomNode();
  const navigation: DiffNavigation = { go(direction) {
    diff.getModifiedEditor().focus();
    diff.goToDiff(direction);
  } };
  const observe = publish && diff.onDidUpdateDiff(() => publish(diff.getLineChanges()?.length ? navigation : null));
  const handle = (event: KeyboardEvent) => {
    if (!(event.target instanceof Element) || !event.target.matches('textarea.inputarea')) return;
    const id = scopedShortcut('editor', event, true);
    if (id !== 'previous-change' && id !== 'next-change') return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) navigation.go(id === 'previous-change' ? 'previous' : 'next');
  };
  target.addEventListener('keydown', handle, true);
  return () => {
    target.removeEventListener('keydown', handle, true);
    observe?.dispose();
    publish?.(null);
  };
}

// A virtualized diff can unmount while Monaco is initializing idle editor contributions.
// Monaco collects disposal errors after teardown. Keep them out of React's cleanup path
// so the owning component can release both text models and other diffs stay mounted.
export function disposeDiffEditor(diff: monaco.editor.IStandaloneDiffEditor) {
  try {
    diff.setModel(null);
  } finally {
    try {
      diff.dispose();
    } catch (error) {
      console.warn('[monaco] 释放差异编辑器时出现异常', error);
    }
  }
}

if (localPlugins()) {
  const unbind = bindPluginLanguages(monaco);
  import.meta.hot?.dispose(unbind);
}

export { monaco };
