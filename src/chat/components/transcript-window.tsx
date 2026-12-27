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
  scroll.scrollTop = top + offset;
  return true;
}

// Preserve the reading anchor if the find bar changes the viewport.
type AnchorProps = Viewport & { finding: boolean; children: ReactNode };
class FindAnchor extends Component<AnchorProps, Record<string, never>, ReadingPosition | null> {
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
  following,
  initial,
  finding,
  render,
}: Viewport & {
  messages: readonly ChatMessage[];
  rowKeys: readonly string[];
  initial: ReadingPosition | null;
  finding: boolean;
  render: (message: ChatMessage, index: number) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [margin, setMargin] = useState(40);
  const [focused, setFocused] = useState<string>();
  const indexes = useMemo(() => new Map(rowKeys.map((id, i) => [id, i])), [rowKeys]);
  const active = focused ? indexes.get(focused) : undefined;
  const rangeExtractor = useCallback(
    (range: Range) => {
      const visible = defaultRangeExtractor(range);
      if (active !== undefined && !visible.includes(active)) {
        if (active < range.startIndex) visible.unshift(active);
        else visible.push(active);
      }
      return visible;
    },
    [active],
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
  useImperativeHandle(
    navigation,
    () => ({
      reveal(id, edge) {
        const index = indexes.get(id);
        if (index === undefined) return false;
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
  const total = virtual.getTotalSize();
  return (
    <FindAnchor finding={finding} scrollRef={scrollRef} navigation={navigation} following={following}>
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
    </FindAnchor>
  );
}
