import { useChatExtension } from '../../chat/lib/chat-extension';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { Editor } from '@tiptap/react';
import { isMyGo } from 'mygo-runtime';
import { getEditorText, promptLeafText } from '@/chat/features/composer/lib/prompt-document';
import {
  spacedTranscript,
  startDictationRun,
  type DictationIntent,
  type DictationView,
} from '@/chat/features/composer/lib/dictation';
import { useChat, useShell } from '@/chat/store';
import { AppService, type DictationCapability } from '@/mygo';

import { shortcutAction } from '../../../shared/lib/keyboard-bindings';
import { shortcutCovered } from '../../../shared/lib/workbench-shortcuts';
const nativeDictation = {
  start: (language: string, signal: AbortSignal) => AppService.startDictation.with({ signal })(language),
  next: (id: string, signal: AbortSignal) => AppService.nextDictationEvent.with({ signal })(id),
  finish: AppService.finishDictation,
  cancel: AppService.cancelDictation,
};

// macOS may send only the modifier's keyup for a shortcut. Only modifiers
// held when dictation started belong to that shortcut.
function dictationPress({ key, code, metaKey, ctrlKey, altKey, shiftKey }: KeyboardEvent) {
  const matchesKey = (event: KeyboardEvent) =>
    code && event.code ? code === event.code : key.toLowerCase() === event.key.toLowerCase();
  return {
    at: performance.now(),
    matchesKey,
    releasedBy(event: KeyboardEvent) {
      if (event.key === 'Meta') return metaKey && !event.metaKey;
      if (event.key === 'Control') return ctrlKey && !event.ctrlKey;
      if (event.key === 'Alt') return altKey && !event.altKey;
      if (event.key === 'Shift') return shiftKey && !event.shiftKey;
      return matchesKey(event);
    },
  };
}

export function useVoiceCapability(check: boolean, preference: string) {
  const language = preference === 'auto' ? navigator.language : preference;
  const [result, setResult] = useState<(DictationCapability & { language: string }) | null>(null);
  useEffect(() => {
    if (!check || !isMyGo()) return;
    const controller = new AbortController();
    const { signal } = controller;
    void AppService.dictationCapability
      .with({ signal })(language)
      .then(
        (response) => {
          if (!signal.aborted) setResult({ ...response, language });
        },
        () => {
          if (!signal.aborted) setResult({ language, supported: false, reason: '无法检查本机听写支持，请重试。' });
        },
      );
    return () => controller.abort();
  }, [check, language]);
  const reason = !isMyGo()
    ? '本机听写仅在桌面应用中可用。'
    : result?.language !== language
      ? '正在检查本机语音识别…'
      : result.supported
        ? ''
        : result.reason || '本机语音识别不可用。';
  return { language, reason };
}

export function useComposerDictation(editorRef: RefObject<Editor | null>) {
  const { state, actions } = useChat();
  const extension = useChatExtension();
  const scope = JSON.stringify([
    state.groupId,
    state.tabId,
    state.workspace.path,
    state.workspace.branch,
    state.draftVersion,
    state.editingQueueId,
    state.pendingSwitch ?? state.activeAgent,
  ]);
  return usePromptDictation(editorRef, {
    scope,
    active: !extension && state.isActiveGroup,
    blocked: extension ? '此聊天未启用听写' : state.workspaceBusy ? '工作区切换中' : '',
    capture: () => actions.captureDictationTarget(state.tabId),
    deliver: (intent) => actions[intent](),
  });
}

export function usePromptDictation(
  editorRef: RefObject<Editor | null>,
  {
    scope,
    active,
    blocked,
    capture,
    deliver,
  }: {
    scope: string;
    active: boolean;
    blocked: string;
    capture: () => ((text: string) => boolean) | null;
    deliver: (intent: DictationIntent) => void;
  },
) {
  const { shell, actions: shellActions } = useShell();
  const { voice } = shell;
  const { language, reason } = useVoiceCapability(voice.enabled, voice.language);
  const [view, setView] = useState<DictationView | null>(null);
  const current = useRef<ReturnType<typeof startDictationRun> | null>(null);
  const held = useRef<ReturnType<typeof dictationPress> | null>(null);
  const heldPointer = useRef<number | null>(null);
  const unavailable = !voice.enabled ? '在“设置 → 聊天与语音”中开启听写' : reason || blocked;

  useLayoutEffect(
    () => () => {
      held.current = null;
      current.current?.cancel();
    },
    [scope, shell.settingsOpen, voice, language],
  );
  useLayoutEffect(() => {
    if (!active) current.current?.cancel();
  }, [active]);

  function start(pointerId?: number) {
    const editor = editorRef.current;
    if (unavailable || current.current || !editor || editor.isDestroyed || editor.view.composing) return;
    const ownsDraft = capture();
    if (!ownsDraft) return;
    // A newly restored editor has its synthetic selection at the start. Append
    // in that case, but keep the caret or range the user actually focused.
    if (!editor.view.hasFocus() && editor.state.selection.empty && editor.state.selection.from === 1) {
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    }
    editor.view.focus();
    heldPointer.current = pointerId ?? null;
    current.current = startDictationRun(nativeDictation, language, {
      change(next) {
        if (!next) {
          current.current = null;
          held.current = null;
          heldPointer.current = null;
        }
        setView(next);
      },
      error: shellActions.notifyToast,
      deliver(text, intent) {
        if (editorRef.current !== editor || editor.isDestroyed || !ownsDraft(getEditorText(editor))) return;
        if (editor.view.composing || !editor.isEditable) {
          shellActions.notifyToast('编辑器正在输入，未覆盖草稿。请重新听写。');
          return;
        }
        const { doc, selection, tr } = editor.state;
        const before = doc.textBetween(selection.$from.start(), selection.from, '\n', promptLeafText);
        const after = doc.textBetween(selection.to, selection.$to.end(), '\n', promptLeafText);
        // A plain-text transaction preserves selection, undo, and the composer's normal onUpdate path.
        editor.view.dispatch(tr.insertText(spacedTranscript(before, text, after)).scrollIntoView());
        if (intent && ownsDraft(getEditorText(editor))) deliver(intent);
      },
    });
  }
  function finish() {
    current.current?.finish();
  }
  function releasePointer(pointerId: number) {
    if (heldPointer.current !== pointerId) return;
    heldPointer.current = null;
    current.current?.finish();
  }
  function cancel() {
    current.current?.cancel();
  }
  function toggle() {
    if (current.current) finish();
    else start();
  }
  function send(intent: DictationIntent = 'send') {
    if (current.current) current.current.finish(intent);
    else deliver(intent);
  }

  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!active || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    // Pressing Space or Enter on the microphone moves focus into the draft.
    // Repeats of the initiating key still belong to push-to-talk.
    if (event.repeat && held.current?.matchesKey(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === 'Escape' && current.current) {
      event.preventDefault();
      event.stopPropagation();
      cancel();
      return;
    }
    const target = event.target;
    const shortcut = shortcutAction(event, undefined, true) === 'dictation';
    const holdKey =
      voice.mode === 'hold' &&
      (event.key === ' ' || event.key === 'Enter') &&
      target instanceof Element &&
      target.closest('[data-dictation-button]');
    if ((!shortcut && !holdKey) || shell.settingsOpen || (!current.current && unavailable)) return;
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed) return;
    const root = editor.view.dom.closest('[data-native-chat-root]');
    if (target !== document.body && !(target instanceof Node && root?.contains(target))) return;
    if (shortcutCovered()) return;
    if (target instanceof Element && target.closest('input, textarea, select, [role="dialog"], [role="menu"]')) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || held.current || heldPointer.current !== null) return;
    if (current.current) return finish();
    start();
    if (current.current && voice.mode !== 'toggle') held.current = dictationPress(event);
  });
  const release = useEffectEvent((event?: KeyboardEvent) => {
    const press = held.current;
    if (press && event && !press.releasedBy(event)) return;
    held.current = null;
    // Losing focus can swallow keyup. Only an actual short release counts as a tap.
    if (voice.mode === 'hold' || (press && (!event || performance.now() - press.at >= 300))) finish();
  });
  useEffect(() => {
    const down = (event: KeyboardEvent) => keyDown(event);
    const up = (event: KeyboardEvent) => {
      if (held.current) release(event);
    };
    const blur = () => release();
    // The toolbar can move or collapse before the pointer is released.
    const pointerEnd = (event: PointerEvent) => releasePointer(event.pointerId);
    const hidden = () => {
      if (document.hidden) current.current?.cancel();
    };
    const leave = () => current.current?.cancel();
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('pointerup', pointerEnd, true);
    window.addEventListener('pointercancel', pointerEnd, true);
    window.addEventListener('blur', blur);
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('pointerup', pointerEnd, true);
      window.removeEventListener('pointercancel', pointerEnd, true);
      window.removeEventListener('blur', blur);
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, []);
  return {
    enabled: voice.enabled,
    view,
    hold: voice.mode === 'hold',
    unavailable: view ? '' : unavailable,
    start,
    releasePointer,
    finish,
    toggle,
    cancel,
    send,
  };
}

export type ComposerDictation = ReturnType<typeof useComposerDictation>;
