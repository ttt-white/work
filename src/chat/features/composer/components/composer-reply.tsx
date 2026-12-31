import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Reply, X } from 'lucide-react';

import { useChat } from '@/chat/store';
import type { ReplyTarget } from '@/chat/types';
import { Button } from '@/chat/ui/button';
import { NATIVE_CHAT_MESSAGES_CHANGED_EVENT, requestNativeChatMessageReveal } from '@/chat/features/chat/lib/message-reveal';

// ---------------------------------------------------------------------------
// Reply strip
// ---------------------------------------------------------------------------

export function ReplyStrip({ onDone }: { onDone: () => void }) {
  const { state, actions } = useChat();
  const target = state.replyTarget;
  const liveRef = useRef<HTMLSpanElement>(null);
  const [cancelledAnnouncement, setCancelledAnnouncement] = useState('');
  const targetId = target?.messageId;
  const targetKey = target ? `${target.messageId}:${target.author}:${target.excerpt.slice(0, 12)}` : null;
  useEffect(() => {
    if (targetKey) {
      setCancelledAnnouncement('');
    }
  }, [targetKey]);
  const words: { short: string; label: string; name?: string } | null = !target
    ? null
    : target.author === 'user'
      ? { short: '你', label: '正在回复你的消息' }
      : (() => {
          const name = target.agentLabel ?? '智能体';
          return { short: name, label: `正在回复 ${name}`, name };
        })();
  const announcement = words ? words.label : cancelledAnnouncement;

  useEffect(() => {
    const live = liveRef.current;
    if (!live) {
      return;
    }
    live.textContent = '';
    const timer = window.setTimeout(() => {
      live.textContent = announcement;
    }, 100);
    return () => window.clearTimeout(timer);
  }, [targetId, announcement]);

  return (
    <>
      <span ref={liveRef} className="sr-only" role="status" aria-live="polite" />
      {target && words ? (
        <ReplyStripRow
          key={targetKey ?? target.messageId}
          target={target}
          words={words}
          onCancel={() => {
            setCancelledAnnouncement('已取消回复');
            actions.setReplyTarget(null);
            onDone();
          }}
        />
      ) : null}
    </>
  );
}

function ReplyStripRow({
  target,
  words,
  onCancel,
}: {
  target: ReplyTarget;
  words: { short: string; label: string; name?: string };
  onCancel: () => void;
}) {
  const snippet = target.excerpt.split(/\r?\n/).find((line) => line.trim()) ?? '';
  const linked = target.messageId !== '';
  const rowRef = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(true);
  useEffect(() => {
    if (!linked) {
      return;
    }
    const probe = () => setAvailable(requestNativeChatMessageReveal(rowRef.current, target.messageId, { probe: true }));
    probe();
    const root = rowRef.current?.closest('[data-native-chat-root]');
    root?.addEventListener(NATIVE_CHAT_MESSAGES_CHANGED_EVENT, probe);
    return () => root?.removeEventListener(NATIVE_CHAT_MESSAGES_CHANGED_EVENT, probe);
  }, [linked, target.messageId]);
  return (
    <div
      ref={rowRef}
      role="group"
      aria-label={words.label}
      className="bg-(--work-field) text-muted-foreground @container/reply mb-2 grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 rounded-md py-1 pr-1 pl-2 text-xs"
    >
      <Reply aria-hidden className="size-3.5 @max-[16em]/reply:size-3" />
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 @max-[16em]/reply:contents">
        <span className="truncate @max-[16em]/reply:hidden" ref={titleOnOverflow(words.label)}>
          {words.name ? (
            <>
              正在回复 <span className="text-foreground font-medium">{words.name}</span>
            </>
          ) : (
            words.label
          )}
        </span>
        <span
          className="text-2xs text-foreground -mx-0.5 hidden truncate font-medium @max-[16em]/reply:block"
          title={words.label}
        >
          {words.short}
        </span>
        {!linked ? (
          <span
            className="min-w-0 flex-[1_1_10em] truncate [overflow-wrap:anywhere] @max-[16em]/reply:col-span-full @max-[16em]/reply:line-clamp-2 @max-[16em]/reply:whitespace-normal"
            ref={titleOnOverflow(snippet)}
          >
            {snippet}
          </span>
        ) : available ? (
          <Button
            variant="plain"
            type="button"
            aria-label={`显示原消息: ${snippet}`}
            onClick={(event) => {
              const fromKeyboard = event.detail === 0;
              if (
                !requestNativeChatMessageReveal(event.currentTarget, target.messageId, {
                  probe: false,
                  focus: fromKeyboard,
                })
              ) {
                // The transcript will show unavailable if the message disappears; this row keeps it.
              }
            }}
            className="group/snip text-muted-foreground hover:text-foreground focus-visible:text-foreground focus-visible:ring-ring flex min-w-0 flex-[1_1_10em] items-center gap-1 rounded-sm text-left focus-visible:ring-2 focus-visible:outline-none @max-[16em]/reply:col-span-full @max-[16em]/reply:min-h-5 @max-[16em]/reply:justify-between @max-[16em]/reply:pr-1.5"
          >
            <span
              ref={titleOnOverflow(snippet)}
              className="min-w-0 truncate [overflow-wrap:anywhere] group-hover/snip:underline group-focus-visible/snip:underline @max-[16em]/reply:line-clamp-2 @max-[16em]/reply:whitespace-normal"
            >
              {snippet}
            </span>
            <ArrowUpRight aria-hidden className="size-3 shrink-0 opacity-70" />
          </Button>
        ) : (
          <span className="flex min-w-0 flex-[1_1_14em] items-center gap-1 @max-[16em]/reply:col-span-full @max-[16em]/reply:block">
            <span className="max-w-full shrink-0 [overflow-wrap:anywhere] italic">消息不可用</span>
            {snippet ? (
              <span className="min-w-0 truncate [overflow-wrap:anywhere] @max-[16em]/reply:hidden" ref={titleOnOverflow(snippet)}>
                <span className="@max-[16em]/reply:hidden">· </span>
                {snippet}
              </span>
            ) : null}
          </span>
        )}
      </div>
      <Button
        variant="plain"
        type="button"
        tooltip aria-label="取消回复"
        onClick={onCancel}
        className="hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring col-start-3 row-start-1 flex size-6 items-center justify-center rounded-md focus-visible:ring-2 focus-visible:outline-none"
      >
        <X className="size-3.5" />
      </Button>
    </div>
  );
}
