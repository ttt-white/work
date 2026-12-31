import { useCallback, useLayoutEffect } from 'react';
import { isMyGo } from 'mygo-runtime';
import { AppService } from '@/mygo';
import { monaco } from '../../editor/lib/monaco';
import { useShell, type FileTabState } from '@/chat/store';
import { useScopedRead } from '../../../shared/lib/use-scoped-read';
import { useStatusItems, publishLine } from '../../../app/use-status-items';
import { blameDetails, blameLabel, lineAttribution } from './line-blame';

export function useMonacoBlame(editor: monaco.editor.ICodeEditor | null, tab: FileTabState, group: string, inline: boolean) {
  const { shell } = useShell();
  const [{ blame }] = useStatusItems();
  const { path, projectPath, id } = tab;
  const enabled =
    !!editor &&
    isMyGo() &&
    (blame || inline) &&
    group === shell.activeGroupId &&
    !shell.settingsOpen &&
    !!shell.workspace.branch &&
    shell.workspace.path === projectPath;
  const load = useCallback(
    (signal: AbortSignal) => AppService.readEditorBlame.with({ signal })(projectPath, path),
    [projectPath, path],
  );
  const { value } = useScopedRead(enabled, load, shell.workspace.branchVersion);
  useLayoutEffect(() => {
    if (!enabled || !editor || !value?.text || !editor.getModel()) return;
    const owner = editor.getId();
    const marks = editor.createDecorationsCollection();
    // Monaco recreates injected spans as lines scroll into view.
    const root = inline ? editor.getDomNode() : null;
    let details = '';
    const describe = ({ target }: PointerEvent) => {
      if (details && target instanceof HTMLElement && target.classList.contains('work-inline-blame')) target.title = details;
    };
    root?.addEventListener('pointerover', describe);
    let timer: number | undefined;
    let version: number | undefined;
    let mapping: ReturnType<typeof lineAttribution>;
    const refresh = () => {
      const model = editor.getModel();
      const position = editor.getPosition();
      if (timer !== undefined || !model || !position) return;
      if (model.getVersionId() !== version) {
        version = model.getVersionId();
        mapping = model.getLineCount() <= 120_000 ? lineAttribution(value, model.getLinesContent()) : undefined;
      }
      const line = position.lineNumber;
      const commit = mapping?.[line - 1];
      publishLine(owner, id, commit);
      if (!inline || commit === undefined) {
        marks.clear();
        return;
      }
      const end = model.getLineMaxColumn(line);
      details = commit ? blameDetails(commit).join('\n') : '';
      marks.set([
        {
          range: new monaco.Range(line, end, line, end),
          options: {
            showIfCollapsed: true,
            after: {
              content: '\u00a0'.repeat(5) + blameLabel(commit),
              inlineClassName: 'work-inline-blame text-muted-foreground opacity-75 not-italic',
              cursorStops: monaco.editor.InjectedTextCursorStops.Left,
            },
          },
        },
      ]);
    };
    const moved = editor.onDidChangeCursorPosition(refresh);
    const changed = editor.onDidChangeModelContent(() => {
      marks.clear();
      publishLine(owner, id, undefined, true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        refresh();
      }, 250);
    });
    refresh();
    return () => {
      root?.removeEventListener('pointerover', describe);
      window.clearTimeout(timer);
      moved.dispose();
      changed.dispose();
      marks.clear();
      publishLine(owner, id);
    };
  }, [enabled, id, editor, inline, value]);
}
