import { ChevronRight, Copy, MessageSquare, TextCursorInput } from 'lucide-react';
import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useVaultReveal } from '@/chat/lib/use-vault-reveal';
import { vaultDetailTurns, vaultPreviewText } from '@/chat/lib/vault-view';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';
import type { SessionRecord } from '@/mygo';

function CopyPrompt({ prompt }: { prompt: string }) {
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(''), 1600);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setFeedback('已复制');
    } catch {
      setFeedback('复制失败');
    }
  };
  return (
    <Button type="button" variant="plain" className="orca-vault-copy-btn" aria-label="复制首次提示" onClick={() => void copy()}>
      <Copy />
      <span aria-live="polite">{feedback || '复制'}</span>
    </Button>
  );
}

type PreviewLine = { role?: string; text: string };

function PreviewSection({ lines, prompt, repeated = false }: { lines: PreviewLine[]; prompt?: string; repeated?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const contentId = useId();
  const label = prompt ? '首次提示' : '最近轮次';
  const canToggle = repeated || expanded || overflow;
  const reveal = useVaultReveal();
  const toggle = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (repeated || expanded || !body.current) return;
    const paragraphs = Array.from(body.current.querySelectorAll('p'));
    const measure = () => {
      const clipped = paragraphs.some((el) => el.scrollHeight > el.clientHeight + 1);
      if (!clipped && document.activeElement === toggle.current) body.current?.focus({ preventScroll: true });
      setOverflow(clipped);
    };
    measure();
    const observer = new ResizeObserver(measure);
    paragraphs.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [repeated, expanded, lines]);
  return (
    <section data-ai-vault-first-prompt={prompt ? '' : undefined} aria-label={label}>
      <div className="orca-vault-detail-section-heading">
        {!repeated && (
          <>
            {prompt ? <TextCursorInput /> : <MessageSquare />}
            <span className="flex-1">{label}</span>
          </>
        )}
        {canToggle && (
          <Button
            ref={toggle}
            type="button"
            variant="plain"
            className={cn('orca-vault-prompt-toggle group', repeated && 'mr-auto')}
            aria-label={(expanded ? '收起' : '展开') + label}
            aria-controls={contentId}
            aria-expanded={expanded}
            onClick={(event) => {
              if (!expanded) reveal(event.currentTarget.closest('section'));
              setExpanded(!expanded);
            }}
          >
            <ChevronRight className="group-aria-expanded:rotate-90 motion-safe:transition-transform" />
            {repeated ? label : expanded ? '收起' : '展开'}
          </Button>
        )}
        {prompt && <CopyPrompt prompt={prompt} />}
      </div>
      <div id={contentId} tabIndex={-1} ref={body} hidden={repeated && !expanded} className="orca-vault-preview-lines">
        {lines.map(({ role, text }, index) => (
          <div key={index} className={cn('min-w-0', role && 'orca-vault-turn')}>
            {role && role !== lines[index - 1]?.role && (
              <span className="orca-vault-turn-role">{role === 'user' ? '你' : '智能体'}</span>
            )}
            <p className={cn('orca-vault-detail-text', !expanded && 'line-clamp-3')}>{text}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

export const VaultSessionPreview = memo(function VaultSessionPreview({
  messages,
  prompt,
  title,
}: {
  messages: SessionRecord['messages'];
  prompt: string;
  title: string;
}) {
  const first = vaultPreviewText(prompt);
  const lines = vaultDetailTurns(title, messages, prompt).map(({ role, text }) => ({
    role,
    text: vaultPreviewText(text),
  }));
  return (
    <>
      {first && <PreviewSection lines={[{ text: first }]} prompt={prompt} repeated={first === vaultPreviewText(title)} />}
      {lines.length > 0 ? (
        <PreviewSection lines={lines} />
      ) : (
        <div className="text-muted-foreground text-xs">暂无更多消息预览</div>
      )}
    </>
  );
});
