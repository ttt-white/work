// Paced streaming text reveal, ported from Orca's use-native-chat-paced-text.ts.

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { documentInputPending, createNativeChatRevealScheduler } from '@/chat/features/transcript/lib/native-chat-reveal-scheduler';
import {
  nativeChatTextAppended,
  playNativeChatTextRevealOnClock,
  receiveNativeChatText,
  startNativeChatTextReveal,
  type NativeChatTextReveal,
} from '@/chat/features/transcript/lib/native-chat-text-reveal';
import {
  selectedFadingWords,
  watchDocumentRange,
  type MarkdownFadeHold,
} from '@/chat/features/transcript/lib/word-fade';
import { NativeChatReplyRevealsContext } from '@/chat/features/transcript/lib/native-chat-reply-reveals';

const WORD_FADE_MS = 300;
const FADE_MAX_CHARS = 1500;
const PLAIN_REVEAL_MS = 1;
const ARRIVAL_STEP_MS = 60;
const REVEAL_BUSY_SHARE = 1 / 4;

export const revealFrames = createNativeChatRevealScheduler(
  ARRIVAL_STEP_MS,
  REVEAL_BUSY_SHARE,
  documentInputPending,
);

// 60 Hz phone/desktop preference; Orca shares usePrefersReducedMotion across the app.
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
function subscribeReducedMotion(onChange: () => void): () => void {
  const media = window.matchMedia(REDUCED_MOTION_QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}
function prefersReducedMotion(): boolean {
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}
function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion, () => false);
}

export type NativeChatPacedText = {
  text: string;
  revealing: boolean;
  fading: boolean;
  fadeFrom: number | undefined;
  fadeHold: MarkdownFadeHold | undefined;
  fadeAnimates: boolean;
};

type ShownSample = { at: number; length: number };
type Shown = { length: number; fadeFrom: number; hold?: MarkdownFadeHold };

export function useNativeChatPacedText(
  rowKey: string,
  text: string,
  streaming: boolean,
  root: RefObject<HTMLElement | null>,
  immediate = false,
): NativeChatPacedText {
  const reducedMotion = usePrefersReducedMotion() || immediate;
  const reveals = useContext(NativeChatReplyRevealsContext);
  const revealMs = reducedMotion ? PLAIN_REVEAL_MS : undefined;
  const [initial] = useState<NativeChatTextReveal>(() =>
    startNativeChatTextReveal(
      text,
      streaming,
      reveals?.drawn.get(rowKey),
      reveals?.begun.has(rowKey) === true,
      performance.now(),
      revealMs,
    ),
  );
  const pace = useRef(initial);
  const samples = useRef<ShownSample[]>([{ at: -Infinity, length: initial.shown }]);
  const [{ length: shown, fadeFrom, hold }, setShownState] = useState<Shown>({
    length: initial.shown,
    fadeFrom: initial.shown,
  });
  const [frames] = useState(revealFrames);
  const setShown = useCallback(
    (length: number, plain = false): void => {
      const now = performance.now();
      if (plain) {
        samples.current = [{ at: -Infinity, length }];
      }
      const history = samples.current;
      history.push({ at: now, length });
      while (history.length > 1 && (history[1]?.at ?? 0) <= now - WORD_FADE_MS) {
        history.shift();
      }
      setShownState((previous) => {
        if (previous.length === length) {
          return previous;
        }
        const selected = selectedFadingWords(root.current);
        const hold =
          selected?.from === previous.hold?.from && selected?.to === previous.hold?.to
            ? previous.hold
            : selected;
        const fadeFrom = Math.max(Math.min(history[0]?.length ?? length, length), length - FADE_MAX_CHARS);
        return { length, fadeFrom, ...(hold ? { hold } : {}) };
      });
    },
    [root],
  );
  const [grew, setGrew] = useState(initial.shown < text.length);

  useLayoutEffect(() => {
    const previous = pace.current;
    if (streaming && nativeChatTextAppended(previous, text)) {
      setGrew(true);
    }
    pace.current = receiveNativeChatText(
      previous,
      text,
      streaming,
      reducedMotion,
      performance.now(),
      revealMs,
    );
    if (pace.current.shown >= text.length) {
      setShown(pace.current.shown);
    }
    reveals?.drawn.set(rowKey, pace.current);
  }, [text, streaming, revealMs, reducedMotion, setShown, reveals, rowKey]);

  const source = text;
  const behind = shown < source.length;
  const onScreen = useRef(initial.shown);
  const pendingAt=useRef<number|undefined>(undefined);
  useLayoutEffect(() => {
    onScreen.current = shown;
    if(pendingAt.current!==undefined){
      frames.stepCost?.(performance.now()-pendingAt.current);
      pendingAt.current=undefined;
    }
  }, [frames,shown]);

  useEffect(() => {
    if (!behind) {
      if (!streaming) {
        reveals?.drawn.delete(rowKey);
      }
      return;
    }
    return playNativeChatTextRevealOnClock(
      () => pace.current,
      (next) => {
        pace.current = next;
        reveals?.drawn.set(rowKey, next);
        if (next.shown === onScreen.current) {
          return;
        }
        // A synchronous flush also commits unrelated shell updates in the
        // middle of a frame. Let React batch the paced text and its arrival.
        pendingAt.current ??= performance.now();
        setShown(next.shown);
      },
      frames,
      revealMs,
    );
  }, [behind, streaming, reveals, rowKey, frames, revealMs, setShown]);

  const revealing = !reducedMotion && ((streaming && grew) || behind);
  const [lingering, setLingering] = useState(false);
  useEffect(() => {
    if (revealing) {
      setLingering(true);
      return;
    }
    if(!lingering)return;
    let due = false;
    const settle = (): void => {
      if (due && selectedFadingWords(root.current) === undefined) {
        document.removeEventListener('selectionchange', settle);
        setLingering(false);
      }
    };
    document.addEventListener('selectionchange', settle);
    const timer = setTimeout(() => {
      due = true;
      settle();
    }, WORD_FADE_MS);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('selectionchange', settle);
    };
  }, [revealing, lingering, root]);

  const fading = !reducedMotion && (revealing || lingering);
  useEffect(() => (fading ? watchDocumentRange() : undefined), [fading]);
  return {
    text: reducedMotion ? source : source.slice(0, Math.min(shown, source.length)),
    revealing,
    fading,
    fadeFrom: fading ? fadeFrom : undefined,
    fadeHold: fading ? hold : undefined,
    fadeAnimates: true,
  };
}
