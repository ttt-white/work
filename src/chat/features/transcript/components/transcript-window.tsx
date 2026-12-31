import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import {
  Component,
  Fragment,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import type { ChatMessage } from '@/chat/types';

export type TranscriptNavigation = {
  reveal: (id: string, edge: 'start' | 'center') => boolean;
  top: (id: string) => number | undefined;
};

type ReadingPosition = { id: string; offset: number };
type Viewport = {
  scrollRef: RefObject<HTMLDivElement | null>;
  navigation: RefObject<TranscriptNavigation | null>;
  following: RefObject<boolean>;
};

function capturePosition({ scrollRef, following }: Viewport) {
  const scroll = scrollRef.current;
  if (!scroll || following.current) return null;
  const top = scroll.getBoundingClientRect().top;
  const selector = scroll.querySelector('[data-native-chat-window]')
    ? '[data-native-chat-row-key]'
    : '[data-native-chat-message-id]';
  for (const item of scroll.querySelectorAll<HTMLElement>(selector)) {
    const rect = item.getBoundingClientRect();
    if (rect.bottom <= top) continue;
    const id = item.dataset['nativeChatRowKey'] ?? item.dataset['nativeChatMessageId'];
    if (id) return { id, offset: top - rect.top };
  }
  return null;
}

function restorePosition({ scrollRef, navigation }: Viewport, { id, offset }: ReadingPosition) {
  const scroll = scrollRef.current;
  if (!scroll) return false;
  const key = CSS.escape(id);
  const row = scroll.querySelector('[data-native-chat-row-key="' + key + '"], [data-native-chat-message-id="' + key + '"]');
  const top = row
    ? scroll.scrollTop + row.getBoundingClientRect().top - scroll.getBoundingClientRect().top
    : navigation.current?.top(id);
  if (top === undefined) return false;
  // A temporary search expansion can be many viewports taller than its preview.
  // Restoring an offset past the new row would land several turns away.
  scroll.scrollTop = row && offset >= row.getBoundingClientRect().height ? top - 24 : top + offset;
  return true;
}

// Preserve the reading anchor if the find bar changes the viewport.
type AnchorProps = Viewport & { finding: boolean; children: ReactNode };
export class FindAnchor extends Component<AnchorProps, Record<string, never>, ReadingPosition | null> {
  override getSnapshotBeforeUpdate(previous: AnchorProps) {
    return previous.finding !== this.props.finding ? capturePosition(this.props) : null;
  }
  override componentDidUpdate(_previous: AnchorProps, _state: Record<string, never>, position?: ReadingPosition | null) {
    if (position) restorePosition(this.props, position);
  }
  override render() {
    return this.props.children;
  }
}

const readingPositions = new Map<string, ReadingPosition & { version: number }>();
export function useTranscriptPosition({ scrollRef, navigation }: Omit<Viewport, 'following'>, tabId: string, version: number) {
  const following = useRef(true);
  const [initial] = useState(() => {
    const saved = readingPositions.get(tabId);
    return saved && saved.version === version ? saved : null;
  });
  useLayoutEffect(() => {
    const viewport = { scrollRef, navigation, following };
    readingPositions.delete(tabId);
    if (initial?.version === version && restorePosition(viewport, initial)) following.current = false;
    return () => {
      const position = capturePosition(viewport);
      if (position) {
        readingPositions.set(tabId, { ...position, version });
        const oldest = readingPositions.keys().next().value;
        if (readingPositions.size > 64 && oldest) readingPositions.delete(oldest);
      }
    };
  }, [scrollRef, navigation, initial, tabId, version]);
  return { following, initial };
}

// The transcript uses a 16px flex gap, a 40px top inset and a 24px reading inset.
// Render normal-flow messages so that a late image or disclosure can grow in place.
export function TranscriptWindow({
  messages,
  rowKeys,
  scrollRef,
  navigation,
  initial,
  temporaryPrompt,
  render,
}: Omit<Viewport, 'following'> & {
  messages: readonly ChatMessage[];
  rowKeys: readonly string[];
  initial: ReadingPosition | null;
  temporaryPrompt: string | null;
  render: (message: ChatMessage, index: number) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [margin, setMargin] = useState(40);
  const pendingCenter = useRef<number | undefined>(undefined);
  const [focused, setFocused] = useState<string>();
  const indexes = useMemo(() => new Map(rowKeys.map((id, i) => [id, i])), [rowKeys]);
  // The expanded row must stay mounted while the virtualizer measures its new
  // height. A match near the end may already be beyond the old overscan range.
  const active = focused ? indexes.get(focused) : undefined;
  const matched = temporaryPrompt ? indexes.get(temporaryPrompt) : undefined;
  const rangeExtractor = useCallback(
    (range: Range) => {
      const visible = defaultRangeExtractor(range);
      if (active === undefined && matched === undefined) return visible;
      for (const index of [active, matched]) {
        if (index !== undefined && !visible.includes(index)) visible.push(index);
      }
      return visible.sort((a, b) => a - b);
    },
    [active, matched],
  );
  const virtual = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: messages.length,
    getScrollElement: () => scrollRef.current,
    getItemKey: useCallback((index: number) => rowKeys[index]!, [rowKeys]),
    estimateSize: (index) => {
      const message = messages[index]!;
      if (message.kind === 'harness-switch') return 24;
      const lines = Math.max(1, Math.ceil(message.markdown.length / 68));
      return (message.role === 'user' ? 48 : 36) + Math.min(lines, message.role === 'user' ? 10 : 70) * 21;
    },
    overscan: 6,
    useAnimationFrameWithResizeObserver: true,
    // A row may fold and re-open between ResizeObserver delivery and its frame.
    // The queued entry can then be stale and shift an already positioned match.
    measureElement: (element) => element.offsetHeight,
    gap: 16,
    scrollMargin: margin,
    scrollPaddingStart: 24,
    initialRect: { width: 736, height: 800 },
    initialOffset: (list) => {
      const height = list.getTotalSize();
      const index = initial && indexes.get(initial.id);
      if (initial && index != null) return (list.measurementsCache[index]?.start ?? 0) + initial.offset;
      return Math.max(0, height - 800);
    },
    rangeExtractor,
  });
  useLayoutEffect(() => {
    const container = root.current;
    const scroller = scrollRef.current;
    if (!container || !scroller) return;
    // A diagnostic above the messages can wrap when the pane is resized.
    const measure = () => {
      if (!scroller.clientHeight) return;
      const size = Math.round(container.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop);
      setMargin((old) => (old === size ? old : size));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(container.parentElement ?? container);
    return () => observer.disconnect();
  }, [scrollRef]);
  useLayoutEffect(() => {
    if (matched === undefined) return;
    // Commit the new size before find scrolls to a range past the old row end.
    // Waiting for the next ResizeObserver frame would compensate the same delta twice.
    const row = root.current?.querySelector<HTMLElement>('[data-index="' + matched + '"]');
    if (row) virtual.resizeItem(matched, row.offsetHeight);
  }, [matched, virtual]);
  useImperativeHandle(
    navigation,
    () => ({
      reveal(id, edge) {
        const index = indexes.get(id);
        if (index === undefined) return false;
        pendingCenter.current = edge === 'center' ? index : undefined;
        virtual.scrollToIndex(index, { align: edge });
        return true;
      },
      top(id) {
        const index = indexes.get(id);
        return index === undefined ? undefined : virtual.measurementsCache[index]?.start;
      },
    }),
    [indexes, virtual],
  );
  const rows = virtual.getVirtualItems();
  useLayoutEffect(() => {
    // Find and reply jumps only need the row mounted. Once their target exists,
    // a later virtualizer correction to the row center would undo the exact jump.
    if (pendingCenter.current === undefined || !rows.some((row) => row.index === pendingCenter.current)) return;
    pendingCenter.current = undefined;
    virtual.cancelScroll();
  }, [rows, virtual]);
  const total = virtual.getTotalSize();
  return (
    <div
      ref={root}
      data-native-chat-window=""
      style={{ minHeight: total }}
      className="relative w-full"
      onFocusCapture={(event) =>
        setFocused(event.target.closest<HTMLElement>('[data-native-chat-row-key]')?.dataset['nativeChatRowKey'])
      }
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined);
      }}
    >
      {rows.map((row, position) => {
        const previous = rows[position - 1]?.end ?? margin;
        const message = messages[row.index]!;
        return (
          <Fragment key={message.id}>
            <div aria-hidden style={{ height: Math.max(0, row.start - previous) }} />
            <div
              ref={virtual.measureElement}
              data-index={row.index}
              data-native-chat-row-key={message.id}
              className="flow-root w-full"
            >
              {render(message, row.index)}
            </div>
          </Fragment>
        );
      })}
      <div aria-hidden style={{ height: Math.max(0, total - ((rows.at(-1)?.end ?? margin) - margin)) }} />
    </div>
  );
}
