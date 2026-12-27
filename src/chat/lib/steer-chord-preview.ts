import { useEffect, useRef, useState, type RefObject } from 'react';

export type SteerChordPreview = 'queue' | 'steer' | 'steer-queued';

export type SteerChordHold = {
  spent: () => boolean;
  spend: () => void;
};

// Long enough that Cmd+C, Cmd+V and other quick chords never flash the button.
export const STEER_CHORD_HOLD_MS = 150;

const PROMPT_EDITOR_ATTR = 'data-native-chat-prompt-editor';

function isPromptEditor(target: EventTarget | null): target is Element {
  return target instanceof Element && target.hasAttribute(PROMPT_EDITOR_ATTR);
}

/** While the chord's modifier is held alone in this composer's text box, Send shows what Cmd/Ctrl+Enter would do. */
export function useSteerChordPreview(
  root: RefObject<HTMLElement | null>,
  {
    alternateSend,
    hasDraft,
    chordSteersHead,
  }: {
    alternateSend?: 'queue' | 'steer' | undefined;
    hasDraft: boolean;
    chordSteersHead: boolean;
  },
  steerHead: (() => unknown) | undefined,
  sendAlternate: () => void,
  pickerOpen: boolean,
  chordKey: 'Meta' | 'Control',
): { preview: SteerChordPreview | null; runPreview: () => void; hold: SteerChordHold } {
  const [chord, setChord] = useState<'up' | 'down' | 'held'>('up');
  const phaseRef = useRef<'up' | 'down' | 'held'>('up');
  const spentRef = useRef(false);
  const [{ hold, release }] = useState(() => {
    const release = (): void => {
      if (phaseRef.current !== 'up') {
        phaseRef.current = 'up';
        setChord('up');
      }
    };
    const hold: SteerChordHold = {
      spent: () => spentRef.current,
      spend: () => {
        spentRef.current = true;
        release();
      },
    };
    return { hold, release };
  });
  const held = chord === 'held';
  const steersHead = chordSteersHead && steerHead !== undefined;
  const enabled = alternateSend !== undefined || steersHead;
  const enabledRef = useRef(enabled);
  useEffect(() => {
    enabledRef.current = enabled;
    if (!enabled) {
      release();
    }
  }, [enabled, release]);

  useEffect(() => {
    const element = root.current;
    if (!(element instanceof HTMLElement)) {
      return;
    }
    const mac = chordKey === 'Meta';
    const resetHold = (): void => {
      spentRef.current = false;
      release();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== chordKey) {
        release();
        return;
      }
      if (!isPromptEditor(event.target)) {
        release();
        return;
      }
      const otherModifier = event.shiftKey || event.altKey || (mac ? event.ctrlKey : event.metaKey);
      if (event.isComposing || otherModifier) {
        release();
      } else if (!event.repeat) {
        spentRef.current = false;
        if (enabledRef.current && phaseRef.current === 'up') {
          phaseRef.current = 'down';
          setChord('down');
        }
      }
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key === chordKey && isPromptEditor(event.target)) {
        resetHold();
      }
    };
    const onFocusOut = (event: FocusEvent): void => {
      const { target } = event;
      if (isPromptEditor(target)) {
        spentRef.current = false;
      }
      release();
    };
    const onHidden = (): void => {
      if (document.hidden) {
        resetHold();
      }
    };
    element.addEventListener('keydown', onKeyDown);
    element.addEventListener('keyup', onKeyUp);
    element.addEventListener('focusout', onFocusOut);
    element.addEventListener('compositionstart', release);
    window.addEventListener('blur', resetHold);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      element.removeEventListener('keydown', onKeyDown);
      element.removeEventListener('keyup', onKeyUp);
      element.removeEventListener('focusout', onFocusOut);
      element.removeEventListener('compositionstart', release);
      window.removeEventListener('blur', resetHold);
      document.removeEventListener('visibilitychange', onHidden);
      resetHold();
    };
  }, [root, chordKey, release]);

  useEffect(() => {
    if (chord !== 'down') {
      return;
    }
    const timer = window.setTimeout(() => {
      const next = document.hasFocus() ? 'held' : 'up';
      phaseRef.current = next;
      setChord(next);
    }, STEER_CHORD_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [chord]);

  const preview: SteerChordPreview | null =
    !held || pickerOpen
      ? null
      : hasDraft
        ? (alternateSend ?? null)
        : steersHead
          ? 'steer-queued'
          : null;

  const runPreview = (): void => {
    if (preview === 'steer-queued') {
      steerHead?.();
    } else if (preview) {
      if (preview === 'queue') {
        hold.spend();
      }
      sendAlternate();
    }
  };
  return { preview, runPreview, hold };
}
