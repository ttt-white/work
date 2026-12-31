// Which replies an open transcript is still drawing, and how far each has got.
// Ported from Orca's shared/native-chat/transcript/row-content/native-chat-reply-reveals.ts.

import { createContext, useState } from 'react';
import type { NativeChatTextReveal } from '@/chat/features/transcript/lib/native-chat-text-reveal';

export type NativeChatReplyReveals = {
  /** Tail replies first seen while the transcript was open; exclude history already written before opening. */
  begun: Set<string>;
  /** How much of a row was drawn when it left the window, so returning does not replay it. */
  drawn: Map<string, NativeChatTextReveal>;
};

type NativeChatReplyRevealTracker = {
  reveals: NativeChatReplyReveals;
  rowKeys: readonly string[];
  loadedMessageIds: ReadonlySet<string> | null;
  known: Set<string>;
};

function createTracker(): NativeChatReplyRevealTracker {
  return {
    reveals: { begun: new Set(), drawn: new Map() },
    rowKeys: [],
    loadedMessageIds: null,
    known: new Set(),
  };
}

/** Absent outside a transcript: such a row neither begins nor is remembered. */
export const NativeChatReplyRevealsContext = createContext<NativeChatReplyReveals | null>(null);

// Our workbench unmounts an inactive chat tab, so the tracker outlives the transcript for its tab.
const trackers = new Map<string, NativeChatReplyRevealTracker>();
const TRACKER_LIMIT = 64;

function trackerFor(transcriptKey: string): NativeChatReplyRevealTracker {
  let tracker = trackers.get(transcriptKey);
  if (!tracker) {
    tracker = createTracker();
    trackers.set(transcriptKey, tracker);
    if (trackers.size > TRACKER_LIMIT) {
      const oldest = trackers.keys().next().value;
      if (oldest !== undefined) {
        trackers.delete(oldest);
      }
    }
  } else {
    // Reinsert in LRU order.
    trackers.delete(transcriptKey);
    trackers.set(transcriptKey, tracker);
  }
  return tracker;
}

function trackRows(
  state: NativeChatReplyRevealTracker,
  rowKeys: readonly string[],
  loadedMessageIds: ReadonlySet<string> | null,
): NativeChatReplyReveals {
  if (state.rowKeys !== rowKeys || state.loadedMessageIds !== loadedMessageIds) {
    const lastKey = rowKeys.at(-1);
    const { begun, drawn } = state.reveals;
    const loaded = loadedMessageIds ?? new Set(rowKeys);
    // Progress belongs to the row that made it: a later row carrying the key starts its own.
    const present = loadedMessageIds === null ? loaded : begun.size + drawn.size > 2 ? new Set(rowKeys) : null;
    for (const key of begun) {
      if (present ? !present.has(key) : !rowKeys.includes(key)) {
        begun.delete(key);
      }
    }
    for (const key of drawn.keys()) {
      if (present ? !present.has(key) : !rowKeys.includes(key)) {
        drawn.delete(key);
      }
    }
    // Remember loaded rows across section collapse/reopen so returning history cannot begin a new reveal.
    if (lastKey !== undefined && !state.known.has(lastKey) && state.known.size > 0) {
      begun.add(lastKey);
    }
    for (const key of state.known) {
      if (!loaded.has(key)) {
        state.known.delete(key);
      }
    }
    for (const key of rowKeys) {
      state.known.add(key);
    }
    state.rowKeys = rowKeys;
    state.loadedMessageIds = loadedMessageIds;
  }
  return state.reveals;
}

/** Update once per row/message change during render so first paint sees correct reveal state; idempotent. */
export function useNativeChatReplyReveals(
  transcriptKey: string,
  rowKeys: readonly string[],
  loadedMessageIds: ReadonlySet<string> | null = null,
): NativeChatReplyReveals {
  const [firstTracker] = useState(() => trackerFor(transcriptKey));
  // A reused surface switching tabs gets that tab's tracker.
  const tracker = trackers.get(transcriptKey) ?? firstTracker;
  return trackRows(tracker, rowKeys, loadedMessageIds);
}
