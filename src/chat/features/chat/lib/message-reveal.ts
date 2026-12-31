// Transcript message reveal with landing ring and optional keyboard focus, ported from Orca's
// native-chat-reply-context.ts.

export const NATIVE_CHAT_REVEAL_EVENT = 'native-chat:reveal-message';
export const NATIVE_CHAT_MESSAGES_CHANGED_EVENT = 'native-chat:messages-changed';

type RevealDetail = {
  messageId: string;
  probe: boolean;
  focus: boolean;
  found: string | null;
};

/** Tells `from`'s chat that its transcript's messages changed, so a reply strip asks again. */
export function announceNativeChatMessagesChanged(from: Element | null): void {
  from?.closest('[data-native-chat-root]')?.dispatchEvent(new Event(NATIVE_CHAT_MESSAGES_CHANGED_EVENT));
}

/** Each chat's latest jump; an older one still waiting for its row must not land after it. */
const latestReveal = new WeakMap<Element, number>();
let revealSequence = 0;

const LANDED_MS = 1500;
const LANDING_FRAMES = 60;
const landedTimers = new WeakMap<Element, ReturnType<typeof setTimeout>>();

function markNativeChatRevealedMessage(root: Element, messageId: string, focus: boolean, request: number, frame = 0): void {
  if (latestReveal.get(root) !== request) {
    return;
  }
  const row = root.querySelector<HTMLElement>(`[data-native-chat-message-id="${CSS.escape(messageId)}"]`);
  if (!row) {
    if (frame < LANDING_FRAMES) {
      requestAnimationFrame(() => markNativeChatRevealedMessage(root, messageId, focus, request, frame + 1));
    }
    return;
  }
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const behavior = reduced ? 'instant' : 'smooth';
  const scroll = row.closest<HTMLElement>('[data-native-chat-scroll]');
  if (scroll && row.offsetHeight > scroll.clientHeight) {
    // Put the beginning of a long answer below the top inset, including its landing ring.
    scroll.scrollBy({ top: row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 24, behavior });
  } else {
    row.scrollIntoView({ block: 'center', behavior });
  }
  row.setAttribute('data-native-chat-reply-landed', '');
  // Keyboard users land on the message; a mouse click keeps the caret in the message box.
  if (focus) {
    if (!row.hasAttribute('tabindex')) {
      row.tabIndex = -1;
    }
    row.focus({ preventScroll: true });
  }
  const existing = landedTimers.get(row);
  if (existing !== undefined) {
    clearTimeout(existing);
  }
  landedTimers.set(
    row,
    setTimeout(() => row.removeAttribute('data-native-chat-reply-landed'), LANDED_MS),
  );
}

/** Ask the transcript containing `from` to reveal a message; `probe` only checks that it exists. */
export function requestNativeChatMessageReveal(
  from: Element | null,
  messageId: string,
  options: { probe: boolean; focus?: boolean },
): boolean {
  const root = from?.closest('[data-native-chat-root]');
  if (!root) {
    return false;
  }
  const detail: RevealDetail = {
    messageId,
    probe: options.probe,
    focus: options.focus === true,
    found: null,
  };
  root.dispatchEvent(new CustomEvent<RevealDetail>(NATIVE_CHAT_REVEAL_EVENT, { detail }));
  if (detail.found === null) {
    return false;
  }
  if (!options.probe) {
    revealSequence += 1;
    latestReveal.set(root, revealSequence);
    markNativeChatRevealedMessage(root, detail.found, options.focus === true, revealSequence);
  }
  return true;
}

export function focusChatComposer(from: Element | null) {
  from
    ?.closest('[data-native-chat-root]')
    ?.querySelector<HTMLElement>('[data-native-chat-prompt-editor]')
    ?.focus({ preventScroll: true });
}
