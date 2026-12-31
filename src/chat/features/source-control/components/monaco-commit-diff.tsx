import { syntaxOptions, useEditorTheme } from '@/chat/plugins/appearance/monaco';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { bindCopyContext, bindDiffShortcuts, disposeDiffEditor, monaco } from '@/chat/features/editor/lib/monaco';
import { useEditorPreferences } from '@/chat/features/editor/lib/editor-preferences';
import type { DiffPreferences } from '@/chat/features/source-control/lib/use-diff-preferences';
import { useReviewNotes } from '@/chat/features/source-control/lib/use-review-notes';
import { useShell } from '@/chat/store';
import { MonacoReviewNotes } from './monaco-review-notes';

type Props = {
  path: string;
  allowNotes:boolean;
  original: string;
  modified: string;
  options: DiffPreferences;
  measure?: (height: number) => void;
};

// Each mount owns both models. Include the editor identity in the URI so that
// the same revision can appear in two different splits without sharing state.
export default function MonacoCommitDiff({ path, original, modified, options, measure, allowNotes }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const active = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const [editor, setEditor] = useState<monaco.editor.ICodeEditor | null>(null);
  const { shell, actions } = useShell();
  const { owner } = useReviewNotes();
  const settings = useEditorPreferences();
  const id = useId();
  const combined = !!measure;
  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const pathBase = '/' + encodeURIComponent(id) + '/' + path;
    const side = (scheme: string, text: string) =>
      monaco.editor.createModel(text, undefined, monaco.Uri.from({ scheme, path: pathBase }));
    const before = side('commit-original', original),
      after = side('commit-modified', modified);
    const diff = monaco.editor.createDiffEditor(el, {
      ...syntaxOptions,
      readOnly: true,
      originalEditable: false,
      dropIntoEditor: { enabled: false },
      links: false,
      automaticLayout: true,
      scrollBeyondLastLine: false,
      renderOverviewRuler: false,
      renderSideBySideInlineBreakpoint: 0,
      minimap: { enabled: false },
      editContext: false,
      occurrencesHighlight: 'off',
      stickyScroll: { enabled: false },
      lineNumbers: 'on',
      scrollbar: {
        verticalScrollbarSize: 20,
        horizontalScrollbarSize: 20,
        verticalSliderSize: 20,
        horizontalSliderSize: 20,
        ...(combined ? { vertical: 'hidden', handleMouseWheel: false } : {}),
      },
      hideUnchangedRegions: { enabled: combined },
      find: { addExtraSpaceOnTop: false, autoFindInSelection: 'never' },
    });
    const right = diff.getModifiedEditor(),
      left = diff.getOriginalEditor();
    let frame = 0,
      ready = false;
    function resize() {
      if (!ready || !measure || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!el?.isConnected || !el.clientWidth) return;
        measure?.(Math.max(60, Math.ceil(Math.max(right.getContentHeight(), left.getContentHeight())) + 19));
      });
    }
    const subs = [
      diff.onDidUpdateDiff(() => {
        if (!ready && !combined) {
          const change = diff.getLineChanges()?.[0];
          if (change) right.revealLineInCenter(Math.max(1, change.modifiedStartLineNumber));
        }
        ready = true;
        resize();
      }),
      right.onDidContentSizeChange(resize),
      left.onDidContentSizeChange(resize),
    ];
    const unbindCopy = [left, right].map((editor) => bindCopyContext(editor, path, actions.notifyToast));
    const unbindDiff = bindDiffShortcuts(diff);
    diff.setModel({ original: before, modified: after });
    active.current = diff;
    setEditor(right);
    // Vertical wheel input belongs to the shared list. Forward horizontal
    // trackpad gestures to the corresponding editor, including shift-wheel.
    function wheel(event: WheelEvent) {
      const dx = event.deltaX || (event.shiftKey ? event.deltaY : 0);
      if (!dx || (Math.abs(event.deltaY) > Math.abs(dx) && !event.shiftKey)) return;
      const target = left.getDomNode()?.contains(event.target as Node) ? left : right;
      if (target.getScrollWidth() <= target.getLayoutInfo().contentWidth) return;
      target.setScrollLeft(target.getScrollLeft() + dx * (event.deltaMode === 1 ? 20 : 1));
      event.preventDefault();
    }
    if (combined) el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      active.current = null;
      if (frame) cancelAnimationFrame(frame);
      el.removeEventListener('wheel', wheel);
      subs.forEach((s) => s.dispose());
      unbindCopy.forEach((off) => off());
      unbindDiff();
      disposeDiffEditor(diff);
      before.dispose();
      after.dispose();
    };
  }, [path, original, modified, id, combined, measure, actions]);
  const pluginFont = useEditorTheme(monaco, shell.theme);
  useLayoutEffect(() => {
    const diff = active.current;
    if (!diff) return;
    const wrap = options.wrap ? 'on' : 'off';
    diff.updateOptions({
      renderSideBySide: options.split,
      wordWrap: wrap,
      diffWordWrap: wrap,
      ignoreTrimWhitespace: !options.whitespace,
      fontSize: settings.fontSize ?? 14,
      fontFamily: pluginFont || settings.family.trim() || 'ui-monospace, "SF Mono", Menlo, Monaco, "Cascadia Mono", Consolas, monospace',
      unicodeHighlight: { ambiguousCharacters: settings.ambiguous, allowedLocales: { 'zh-cn': true } },
    });
    const originalEditor = diff.getOriginalEditor();
    originalEditor.updateOptions({
      lineNumbers: options.split ? 'on' : 'off',
      wordWrap: wrap,
      wordWrapOverride2: options.split && options.wrap ? 'inherit' : 'off',
    });
    diff.getModifiedEditor().updateOptions({ lineNumbers: 'on' });
  }, [editor, options, settings, pluginFont]);
  return (
    <div className="relative h-full min-h-0 min-w-0 overflow-hidden" data-source-editor="" data-commit-editor={path}>
      <div ref={container} className="absolute inset-0" />
      {allowNotes && editor && owner && <MonacoReviewNotes key={editor.getId()} editor={editor} path={path} source="diff" />}
    </div>
  );
}
