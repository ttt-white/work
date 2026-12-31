import { Button } from '@/chat/ui/button';
import { useTranscriptMessages } from '@/chat/store';
import { Input } from '@/chat/ui/input';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { escapeRegExp } from 'es-toolkit';
import {
  memo,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';

import {
  advanceRailWheel,
  railCapacity,
  railDepth,
  railIndexAt,
  railOverview,
  railWheelSteps,
  railY,
  RAIL_IDLE_MS,
  RAIL_MIN_WIDTH,
} from '@/chat/features/transcript/lib/message-rail';
import type { ChatMessage } from '@/chat/types';
import type { TranscriptNavigation } from './transcript-window';
import { cn } from '@/lib/class-names';

const FOLD_INSET = 24;
const FOCUS_REARM = 4;
const RAIL_BUTTON =
  'text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md focus-visible:ring-2 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-30';

type Prompt = { id: string; text: string; label: string; timestamp: number };
type Target = { id: string; slot: number; travel: number | null };
type SearchState = { opener: string; query: string; selected: string };

function excerpt(text: string) {
  return text.trim().replace(/\s+/g, ' ').slice(0, 200);
}

function usePrompts(messages: readonly ChatMessage[]) {
  const [previous, setPrevious] = useState<{ messages: readonly ChatMessage[]; users: ChatMessage[]; prompts: Prompt[] }>(() => ({
    messages: [],
    users: [],
    prompts: [],
  }));
  // The assistant's streaming text doesn't change the prompt index or the sampled ticks.
  if (messages !== previous.messages) {
    const users = messages.filter((message) => message.role === 'user' && message.kind !== 'harness-switch');
    const same = users.length === previous.users.length && users.every((user, i) => user === previous.users[i]);
    const prompts = same
      ? previous.prompts
      : users.map((user, i) => {
          const text = excerpt(user.markdown);
          return {
            id: user.id,
            text,
            label: text || (user.images?.some((item) => item.kind === 'image') ? '图片附件' : `第 ${i + 1} 轮`),
            timestamp: user.timestamp,
          };
        });
    setPrevious({ messages, users, prompts });
    return prompts;
  }
  return previous.prompts;
}

function replyExcerpt(messages: readonly ChatMessage[], id: string) {
  const at = messages.findIndex((message) => message.id === id);
  let reply = '';
  for (let i = at + 1; at >= 0 && i < messages.length; i++) {
    const row = messages[i]!;
    if (row.kind === 'harness-switch') continue;
    if (row.role === 'user') break;
    if (row.markdown) reply = row.markdown;
  }
  return excerpt(reply);
}

function highlighted(text: string, query: string): ReactNode {
  if (!query) return text;
  // Search the original string so case folding cannot shift highlight offsets.
  const match = new RegExp(escapeRegExp(query), 'iu').exec(text);
  if (!match) return text;
  const start = Math.max(0, match.index - 28);
  return (
    <>
      {start > 0 ? '…' : ''}
      {text.slice(start, match.index)}
      <mark className="text-action-text bg-transparent font-semibold">{match[0]}</mark>
      {text.slice(match.index + match[0].length)}
    </>
  );
}

/** One reel with bounded trailing frames. Retargeting its transform also handles rapid reversals. */
function PromptReel({ prompt, index, reply, query }: { prompt: Prompt; index: number; reply: string; query: string }) {
  const [frames, setFrames] = useState([{ prompt, index, reply, position: 0 }]);
  const last = frames.at(-1)!;
  if (last.prompt.id !== prompt.id) {
    const position = last.position + Math.sign(index - last.index);
    setFrames([...frames.slice(-8).filter((frame) => frame.position !== position), { prompt, index, reply, position }]);
  }
  return (
    <span
      className="absolute inset-0 block motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out"
      style={{ transform: `translate3d(0, ${-last.position * 100}%, 0)` }}
    >
      {frames.map((frame) => {
        const active = frame === last;
        const row = active ? prompt : frame.prompt;
        const text = active ? reply : frame.reply;
        return (
          <span
            key={frame.position}
            aria-hidden={!active}
            className="absolute inset-x-0 flex h-full min-w-0 flex-col justify-center gap-1 overflow-hidden px-3"
            style={{ top: `${frame.position * 100}%` }}
          >
            <span
              data-native-chat-rail-current={active ? '' : undefined}
              className="line-clamp-2 text-sm leading-snug font-medium break-words"
            >
              {highlighted(row.label, query)}
            </span>
            {text && <span className="text-muted-foreground line-clamp-2 text-xs break-words">{text}</span>}
          </span>
        );
      })}
    </span>
  );
}

export const MessageTurnRail = memo(function MessageTurnRail({
  messages,
  scrollRef,
  navigation,
  onLeaveEnd,
}: {
  messages: readonly ChatMessage[];
  scrollRef: RefObject<HTMLDivElement | null>;
  navigation: RefObject<TranscriptNavigation | null>;
  onLeaveEnd: () => void;
}) {
  const prompts = usePrompts(messages);
  const hasPrompts = prompts.length > 0;
  const positions = useMemo(() => new Map(prompts.map((prompt, index) => [prompt.id, index])), [prompts]);
  const [size, setSize] = useState({ visible: false, capacity: 20 });
  const [activeId, setActiveId] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [search, setSearch] = useState<SearchState | null>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const ticksRef = useRef<HTMLDivElement>(null);
  const marks = useRef<HTMLDivElement>(null);
  const filter = useRef<HTMLInputElement>(null);
  const focusRequest = useRef<string | null>(null);
  const nodes = useRef<HTMLElement[]>([]);
  const scrollTimer = useRef(0);
  const wheel = useRef({ timer: 0, position: 0, direction: 0 });
  const clicked = useRef<{ id: string; top: number } | null>(null);
  const panelId = useId();
  const enabled = size.visible && hasPrompts;
  const searching = search !== null;
  const query = search?.query.trim() ?? '';
  const results = useMemo(() => {
    if (!query) return prompts;
    const pattern = new RegExp(escapeRegExp(query), 'iu');
    return prompts.filter((prompt) => pattern.test(prompt.text));
  }, [prompts, query]);
  const selectedIndex = useMemo(() => {
    if (!search) return positions.get(target?.id ?? '') ?? -1;
    if (!results.length) return -1;
    const original = positions.get(search.selected) ?? 0;
    const next = results.findIndex((prompt) => (positions.get(prompt.id) ?? 0) >= original);
    return next < 0 ? results.length - 1 : next;
  }, [positions, results, search, target?.id]);
  const selected = results[selectedIndex];
  const selectedId = selected?.id;
  const live = useTranscriptMessages(!!selectedId, messages);
  const reply = useMemo(() => (selectedId ? replyExcerpt(live, selectedId) : ''), [live, selectedId]);
  const open = searching || Boolean(selected && target);
  const active = activeId && positions.has(activeId) ? activeId : prompts.at(-1)?.id;
  const overview = useMemo(
    () =>
      railOverview(results.length, size.capacity, [
        search ? selectedIndex : (positions.get(active ?? '') ?? -1),
        search ? -1 : (positions.get(focusId ?? '') ?? -1),
      ]),
    [active, focusId, positions, results.length, search, selectedIndex, size.capacity],
  );
  const isWheeling = !search && target?.travel != null;
  const deck = isWheeling ? overview.map((_, slot) => selectedIndex + slot - target.slot) : overview;
  const opener = search ? prompts[positions.get(search.opener) ?? -1] : undefined;
  const tabId = opener?.id ?? [focusId, active, selected?.id].find((id) => id && deck.some((index) => results[index]?.id === id));

  const readActive = useEffectEvent(() => {
    const element = scrollRef.current;
    if (!element || (!navigation.current && !nodes.current.length)) return;
    if (clicked.current && positions.has(clicked.current.id) && Math.abs(element.scrollTop - clicked.current.top) <= 2) return;
    clicked.current = null;
    const bottom = element.scrollHeight - element.clientHeight - element.scrollTop <= FOCUS_REARM;
    const list = navigation.current;
    if (list) {
      const index = bottom
        ? prompts.length - 1
        : railIndexAt(prompts.length, (i) => list.top(prompts[i]!.id) ?? Infinity, element.scrollTop + FOLD_INSET + 1);
      setActiveId(prompts[index]?.id ?? null);
      return;
    }
    const fold = element.getBoundingClientRect().top + FOLD_INSET + 1;
    const index = bottom
      ? nodes.current.length - 1
      : railIndexAt(nodes.current.length, (i) => nodes.current[i]!.getBoundingClientRect().top, fold);
    setActiveId(nodes.current[index]?.dataset['nativeChatRailPrompt'] ?? null);
  });

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || !hasPrompts) return;
    const measure = (width: number, height: number) => {
      if (!width || !height) return;
      const visible = width >= RAIL_MIN_WIDTH;
      const capacity = railCapacity(height);
      setSize((old) => (old.visible === visible && old.capacity === capacity ? old : { visible, capacity }));
      if (!visible) {
        setTarget(null);
        setSearch(null);
        setFocusId(null);
      }
    };
    measure(element.clientWidth, element.clientHeight);
    const observer = new ResizeObserver((entries) => {
      const bounds = entries[0]?.contentRect;
      if (bounds) measure(bounds.width, bounds.height);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasPrompts, scrollRef]);

  useLayoutEffect(() => {
    nodes.current =
      enabled && !navigation.current
        ? Array.from(scrollRef.current?.querySelectorAll<HTMLElement>('[data-native-chat-rail-prompt]') ?? [])
        : [];
    readActive();
  }, [enabled, navigation, prompts, scrollRef, messages.length]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element || !enabled) return;
    // No layout reads or React updates from the rail while the transcript is moving.
    const onScroll = () => {
      window.clearTimeout(scrollTimer.current);
      scrollTimer.current = window.setTimeout(() => readActive(), RAIL_IDLE_MS);
    };
    element.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      element.removeEventListener('scroll', onScroll);
      window.clearTimeout(scrollTimer.current);
    };
  }, [enabled, scrollRef]);

  useLayoutEffect(() => {
    if (searching) filter.current?.focus({ preventScroll: true });
  }, [searching]);

  useLayoutEffect(() => {
    if (!focusRequest.current || searching) return;
    const button = ticksRef.current?.querySelector<HTMLButtonElement>(
      `[data-native-chat-rail-tick="${CSS.escape(focusRequest.current)}"]`,
    );
    if (button) {
      focusRequest.current = null;
      button.focus({ preventScroll: true });
    }
  });

  function resetWheel() {
    window.clearTimeout(wheel.current.timer);
    wheel.current.direction = 0;
    marks.current?.style.removeProperty('--rail-fraction');
  }

  useEffect(() => {
    const input = wheel.current;
    return () => window.clearTimeout(input.timer);
  }, []);

  function step(next: number) {
    const item = results[next];
    if (!item) return;
    if (search) setSearch((previous) => previous && { ...previous, selected: item.id });
    else if (target) {
      if (ticksRef.current?.contains(document.activeElement)) {
        focusRequest.current = item.id;
        setFocusId(item.id);
      }
      setTarget((previous) =>
        previous && previous.id !== item.id
          ? { id: item.id, slot: previous.slot, travel: (previous.travel ?? 0) + next - (positions.get(previous.id) ?? next) }
          : previous,
      );
    }
  }

  const browse = useEffectEvent((event: WheelEvent) => {
    if (!open || !selected || !event.deltaY || event.ctrlKey || !event.cancelable) return;
    event.preventDefault();
    const input = wheel.current;
    const previous = input.direction ? Math.round(input.position) : selectedIndex;
    const next = advanceRailWheel(input.position, input.direction, previous, railWheelSteps(event, deck.length), results.length);
    Object.assign(input, { position: next.position, direction: next.direction });
    marks.current?.style.setProperty('--rail-fraction', String(next.fraction));
    window.clearTimeout(input.timer);
    input.timer = window.setTimeout(resetWheel, 140);
    if (next.index !== previous) step(next.index);
  });

  useEffect(() => {
    const element = overlay.current;
    if (!enabled || !element) return;
    const onWheel = (event: WheelEvent) => browse(event);
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [enabled]);

  const browseFromComposer = useEffectEvent((event: KeyboardEvent) => {
    if (
      !target ||
      search ||
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    if (!overlay.current?.matches(':hover') || !(event.target instanceof Element) || overlay.current.contains(event.target))
      return;
    const root = overlay.current.closest('[data-native-chat-root]');
    if (
      event.target.closest('[data-native-chat-root]') !== root ||
      !event.target.matches('[data-native-chat-scroll], [data-native-chat-composer-scope] :is(textarea, [contenteditable])') ||
      event.target.getAttribute('aria-expanded') === 'true'
    )
      return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    event.stopPropagation();
    resetWheel();
    step(selectedIndex + (event.key === 'ArrowDown' ? 1 : -1));
  });

  useEffect(() => {
    if (!enabled || !open || searching) return;
    const onKey = (event: KeyboardEvent) => browseFromComposer(event);
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [enabled, open, searching]);

  function close(restoreFocus = false) {
    if (restoreFocus && opener) {
      focusRequest.current = opener.id;
      setFocusId(opener.id);
    }
    resetWheel();
    setSearch(null);
    setTarget(null);
  }

  function select(prompt: Prompt) {
    const element = scrollRef.current;
    const row = element?.querySelector<HTMLElement>(`[data-native-chat-rail-prompt="${CSS.escape(prompt.id)}"]`);
    if (!element || (!row && !navigation.current)) return;
    close(Boolean(search));
    if (!row) {
      onLeaveEnd();
      navigation.current?.reveal(prompt.id, 'start');
      clicked.current = { id: prompt.id, top: element.scrollTop };
      setActiveId(prompt.id);
      return;
    }
    const wanted = element.scrollTop + row.getBoundingClientRect().top - element.getBoundingClientRect().top - FOLD_INSET;
    const top = Math.max(0, Math.min(element.scrollHeight - element.clientHeight, wanted));
    onLeaveEnd();
    element.scrollTo({ top, behavior: 'instant' });
    clicked.current = { id: prompt.id, top: element.scrollTop };
    setActiveId(prompt.id);
  }

  function startSearch(prompt: Prompt) {
    resetWheel();
    setSearch({ opener: prompt.id, selected: prompt.id, query: '' });
  }

  if (!enabled) return null;

  const count = deck.length;
  const offset = target && count > target.slot ? railY(target.slot + 0.5, count) - railY(count, count) / 2 : 0;
  const peek = search ? 6 : 3;
  const available = Math.min(Math.max(results.length - 1, 0), peek * 2);
  const before = selected
    ? Math.min(selectedIndex, search ? Math.max(peek, available - (results.length - selectedIndex - 1)) : peek)
    : 0;
  const after = selected ? Math.min(results.length - selectedIndex - 1, search ? available - before : peek) : 0;
  const rowHeight = search ? 28 : 24;
  const neighborStart = Math.max(0, selectedIndex - peek * 2 - 2);
  const focusHeight = reply ? 72 : selected && selected.label.length > 52 ? 56 : 38;
  const panelHeight = focusHeight + (before + after) * rowHeight + (search ? 52 : 12);
  const top = search
    ? `max(0px, calc(50% - ${52 + (Math.min(prompts.length - 1, 12) * rowHeight) / 2}px))`
    : `clamp(0px, calc(50% + ${offset - before * rowHeight - focusHeight / 2 - 6}px), calc(100% - ${panelHeight}px))`;
  const isHiddenOpener = opener && !deck.some((index) => results[index]?.id === opener.id);

  const promptButton = (prompt: Prompt, slot: number | null) => {
    const original = positions.get(prompt.id) ?? 0;
    const tabStop = prompt.id === tabId || (!tabId && slot === 0);
    const lit = (selected?.id ?? active) === prompt.id;
    return (
      <Button
        variant="plain"
        key={prompt.id}
        type="button"
        data-native-chat-rail-tick={slot === null ? undefined : prompt.id}
        tabIndex={tabStop ? 0 : -1}
        aria-current={prompt.id === active ? 'true' : undefined}
        aria-label={`第 ${original + 1} / ${prompts.length} 条消息：${prompt.label}`}
        aria-expanded={tabStop ? searching : undefined}
        aria-controls={tabStop && searching ? panelId : undefined}
        aria-keyshortcuts={tabStop ? 'Alt+ArrowDown' : undefined}
        className={
          slot === null
            ? 'sr-only'
            : 'focus-visible:ring-ring flex w-full shrink-0 cursor-pointer items-center justify-center rounded-sm focus-visible:ring-2 focus-visible:outline-none'
        }
        style={slot === null ? undefined : { height: railY(slot + 1, count) - railY(slot, count) }}
        onPointerMove={(event) => {
          if (search || slot === null || event.pointerType === 'touch' || selected?.id === prompt.id) return;
          resetWheel();
          setTarget({ id: prompt.id, slot, travel: target?.travel ?? null });
        }}
        onFocus={(event) => {
          setFocusId(prompt.id);
          if (event.currentTarget.matches(':focus-visible') && !search && slot !== null && !target)
            setTarget({ id: prompt.id, slot, travel: null });
        }}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => select(prompt)}
      >
        {lit && (
          <span
            aria-hidden
            className={cn(
              'bg-foreground h-0.5 rounded-full motion-safe:transition-[width,opacity] motion-safe:duration-150',
              open ? 'w-5 opacity-95' : 'w-2.5 opacity-30',
            )}
          />
        )}
      </Button>
    );
  };

  return (
    <div
      ref={overlay}
      className="[container-type:size] pointer-events-none absolute inset-0 z-10 select-none"
      data-native-chat-typing-redirect-ignore="true"
      onPointerLeave={() => {
        if (!search) close();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget) && !focusRequest.current) {
          setFocusId(null);
          close();
        }
      }}
    >
      <div
        ref={ticksRef}
        data-native-chat-turn-rail=""
        data-native-chat-rail=""
        role="toolbar"
        aria-label="你的消息"
        aria-orientation="vertical"
        className="pointer-events-auto absolute top-1/2 right-2.5 z-30 flex w-6 -translate-y-1/2 flex-col motion-safe:transition-[top] motion-safe:duration-200 motion-safe:ease-out"
        style={search ? { top: `min(50%, calc(${top} + ${panelHeight / 2 + 20}px))`, minHeight: 11 } : undefined}
        onKeyDown={(event) => {
          const index = positions.get(tabId ?? '') ?? 0;
          const item = prompts[index];
          if (!item || event.defaultPrevented || event.nativeEvent.isComposing) return;
          if (event.altKey && event.key === 'ArrowDown' && !event.ctrlKey && !event.metaKey && !event.shiftKey) startSearch(item);
          else if (event.key === 'Escape' && open) close(Boolean(search));
          else if (!event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
            const current = selectedIndex < 0 ? index : selectedIndex;
            const next =
              event.key === 'ArrowUp'
                ? current - 1
                : event.key === 'ArrowDown'
                  ? current + 1
                  : event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? results.length - 1
                      : null;
            if (next === null) return;
            resetWheel();
            if (open && event.key !== 'Home' && event.key !== 'End') step(next);
            else if (results[next]) {
              close();
              focusRequest.current = results[next].id;
              setFocusId(results[next].id);
            }
          } else return;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {open && selected && (
          <>
            <div className="text-muted-foreground absolute inset-x-0 bottom-full flex flex-col items-center gap-1 pb-1 text-[10px] tabular-nums">
              {!search && (
                <Button
                  variant="plain"
                  type="button"
                  tabIndex={-1}
                  data-native-chat-rail-search=""
                  tooltip
                  aria-label="筛选你的消息"
                  className={cn(RAIL_BUTTON, '[@container(height<320px)]:absolute [@container(height<320px)]:right-full')}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => startSearch(selected)}
                >
                  <Search className="size-3.5" />
                </Button>
              )}
              <span aria-hidden>{selectedIndex}</span>
            </div>
            <span
              aria-hidden
              className="text-muted-foreground absolute inset-x-0 top-full pt-1 text-center text-[10px] tabular-nums"
            >
              {results.length - selectedIndex - 1}
            </span>
          </>
        )}
        {deck.map((index, slot) => {
          const prompt = results[index];
          return prompt ? (
            promptButton(prompt, slot)
          ) : (
            <div key={`gap-${slot}`} style={{ height: railY(slot + 1, count) - railY(slot, count) }} />
          );
        })}
        {isHiddenOpener && promptButton(opener, null)}
        <div ref={marks} aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
          {count > 0 &&
            Array.from({ length: count + 2 }, (_, i) => {
              const slot = i - 1;
              const index = isWheeling ? selectedIndex + slot - target.slot : deck[slot];
              const prompt = index === undefined ? undefined : results[index];
              const depth = railDepth(slot, count);
              const pitch = railY(slot + 1, count) - railY(slot, count);
              const y = Math.round(railY(slot, count) + pitch / 2) - 1;
              return (
                <span
                  key={(target?.travel ?? 0) + slot}
                  className="absolute inset-x-0 top-0 flex justify-center motion-safe:transition-[transform,opacity] motion-safe:duration-200 motion-safe:ease-out"
                  style={{
                    transform: `translate3d(0, calc(${y}px - var(--rail-fraction, 0) * ${pitch}px), 0) scaleX(${open ? depth : 1})`,
                    opacity: !prompt || prompt.id === (selected?.id ?? active) ? 0 : open ? depth ** 2 * 0.65 : 0.18,
                  }}
                >
                  <span className={cn('bg-foreground h-0.5 rounded-full motion-safe:transition-[width]', open ? 'w-4' : 'w-2')} />
                </span>
              );
            })}
        </div>
      </div>
      {open && (
        <div
          data-native-chat-rail-preview=""
          data-native-chat-rail-panel={search ? '' : undefined}
          id={search ? panelId : undefined}
          role={search ? 'dialog' : undefined}
          aria-label={search ? '你的消息' : undefined}
          className="native-chat-rail-preview pointer-events-auto absolute right-8.5 z-20 w-100 max-w-[calc(100%-var(--spacing)*12)] pr-2.5 [@container(height<320px)]:pr-8.5"
          style={{ '--rail-panel-top': top, '--rail-panel-height': `${panelHeight}px` } as CSSProperties}
          onMouseDown={(event) => {
            if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
          }}
        >
          <div
            className={cn(
              'bg-popover text-popover-foreground shadow-floating flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-(--work-divider)',
              search && 'border',
            )}
          >
            {search && (
              <div className="text-muted-foreground flex h-10 shrink-0 items-center gap-1 border-b pr-2 pl-3">
                <Search className="size-3.5 shrink-0" />
                <Input
                  surface="plain"
                  ref={filter}
                  data-native-chat-rail-filter=""
                  autoComplete="off"
                  role="combobox"
                  aria-label="筛选你的消息"
                  aria-controls={`${panelId}-list`}
                  aria-expanded={true}
                  aria-autocomplete="list"
                  aria-activedescendant={selected ? `${panelId}-active` : undefined}
                  placeholder="筛选你的消息"
                  className="text-foreground min-w-0 flex-1 bg-transparent px-1 text-sm outline-none"
                  value={search.query}
                  onChange={(event) => {
                    resetWheel();
                    setSearch({ ...search, query: event.target.value, selected: search.opener });
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === 'Escape') {
                      if (search.query) setSearch({ ...search, query: '', selected: search.opener });
                      else close(true);
                    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                      resetWheel();
                      step(selectedIndex + (event.key === 'ArrowDown' ? 1 : -1));
                    } else if (event.key === 'Enter') {
                      if (selected) select(selected);
                    } else return;
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                />
                {query && (
                  <span role="status" aria-label={`${results.length} 条匹配消息`} className="px-1 text-xs tabular-nums">
                    {results.length}
                  </span>
                )}
                <Button
                  variant="plain"
                  type="button"
                  tabIndex={-1}
                  tooltip
                  aria-label="上一条"
                  className={RAIL_BUTTON}
                  disabled={selectedIndex <= 0}
                  onClick={() => {
                    resetWheel();
                    step(selectedIndex - 1);
                  }}
                >
                  <ChevronUp className="size-3.5" />
                </Button>
                <Button
                  variant="plain"
                  type="button"
                  tabIndex={-1}
                  tooltip
                  aria-label="下一条"
                  className={RAIL_BUTTON}
                  disabled={selectedIndex >= results.length - 1}
                  onClick={() => {
                    resetWheel();
                    step(selectedIndex + 1);
                  }}
                >
                  <ChevronDown className="size-3.5" />
                </Button>
                <Button
                  variant="plain"
                  type="button"
                  tabIndex={-1}
                  tooltip
                  aria-label="关闭筛选"
                  className={RAIL_BUTTON}
                  onClick={() => close(true)}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            )}
            <div
              id={search ? `${panelId}-list` : undefined}
              role={search ? 'listbox' : undefined}
              aria-label={search ? '你的消息' : undefined}
              className="relative min-h-0 flex-1 overflow-hidden"
            >
              {selected ? (
                <div
                  className="absolute inset-x-1.5 -translate-y-1/2 motion-safe:transition-[top,height] motion-safe:duration-200 motion-safe:ease-out"
                  style={{
                    top: `clamp(min(50%, ${focusHeight / 2}px), ${before * rowHeight + focusHeight / 2 + 6}px, max(50%, calc(100% - ${focusHeight / 2}px)))`,
                    height: focusHeight,
                  }}
                >
                  {[-1, 1].map((direction) => {
                    const amount = direction < 0 ? before : after;
                    return (
                      <div
                        key={direction}
                        className={cn(
                          'absolute inset-x-0 overflow-hidden',
                          direction < 0 ? 'bottom-full' : 'top-full',
                          !search &&
                            (direction < 0
                              ? '[mask-image:linear-gradient(to_bottom,transparent,#000_65%)]'
                              : '[mask-image:linear-gradient(to_top,transparent,#000_65%)]'),
                        )}
                        style={{ height: amount * rowHeight }}
                      >
                        <div className="relative h-full" style={{ '--rail-row-height': `${rowHeight}px` } as CSSProperties}>
                          {results.slice(neighborStart, selectedIndex + peek * 2 + 3).map((prompt, slot) => {
                            const delta = neighborStart + slot - selectedIndex;
                            const shown = direction < 0 ? delta < 0 && delta >= -before : delta > 0 && delta <= after;
                            return (
                              <Button
                                variant="plain"
                                key={prompt.id}
                                type="button"
                                tabIndex={-1}
                                role={search ? 'option' : undefined}
                                aria-selected={search ? false : undefined}
                                aria-hidden={!shown}
                                inert={!shown}
                                className={cn(
                                  'text-muted-foreground hover:bg-accent hover:text-foreground absolute inset-x-0 top-0 flex h-(--rail-row-height) items-center rounded-md px-3 text-left text-xs motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out',
                                  shown ? 'cursor-pointer' : 'pointer-events-none',
                                )}
                                style={{
                                  transform: `translate3d(0, ${(direction < 0 ? delta + before : delta - 1) * rowHeight}px, 0)`,
                                }}
                                onClick={() => select(prompt)}
                              >
                                <span className="truncate">{highlighted(prompt.label, query)}</span>
                              </Button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                  <Button
                    variant="plain"
                    type="button"
                    tabIndex={-1}
                    id={search ? `${panelId}-active` : undefined}
                    role={search ? 'option' : undefined}
                    aria-selected={search ? true : undefined}
                    aria-posinset={search ? selectedIndex + 1 : undefined}
                    aria-setsize={search ? results.length : undefined}
                    aria-label={selected.label}
                    title={new Date(selected.timestamp).toLocaleString()}
                    className="bg-accent/65 hover:bg-accent absolute inset-0 size-full cursor-pointer overflow-hidden rounded-md text-left"
                    onClick={() => select(selected)}
                  >
                    <PromptReel key={query} prompt={selected} index={selectedIndex} reply={reply} query={query} />
                  </Button>
                </div>
              ) : (
                <p className="text-muted-foreground flex h-full items-center justify-center text-xs">没有匹配的消息</p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
