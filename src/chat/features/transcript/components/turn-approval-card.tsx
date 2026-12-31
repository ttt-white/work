import { useId, useState } from 'react';
import { ShieldQuestion } from 'lucide-react';
import { AGENT_NAMES } from '@/chat/data';
import type { AgentId } from '@/chat/types';
import { Button } from '@/chat/ui/button';
import { AppService, type TurnApproval } from '@/mygo';

export function TurnApprovalCard({ approval }: { approval: TurnApproval & { agent: AgentId; mobileTaskId?: string } }) {
  const detailId = useId();
  const agent = AGENT_NAMES[approval.agent];
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const answer = async (allow: boolean) => {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      if (approval.mobileTaskId)
        await AppService.controlMobileChatTurn(approval.mobileTaskId, allow ? 'allow' : 'deny', approval.id);
      else await AppService.resolveTurnApproval(approval.id, allow);
    } catch (e) {
      setError(e instanceof Error ? e.message : '未能提交决定，请重试');
      setPending(false);
    }
  };
  return (
    <section
      aria-label={agent + ' 请求批准'}
      aria-busy={pending}
      className="border-border bg-card dark:border-foreground/10 mb-1.5 flex min-w-0 flex-col gap-1.5 rounded-lg border px-2.5 pt-1.5 pb-2 dark:bg-[color-mix(in_srgb,var(--foreground)_4.5%,var(--card))]"
    >
      <div role="status" className="flex min-h-6 items-start gap-1.5">
        <ShieldQuestion className="text-chat-foreground-faint mt-[5px] size-3.5 shrink-0" aria-hidden />
        <span className="text-chat-foreground scrollbar-sleek max-h-[4lh] overflow-y-auto text-sm leading-relaxed font-medium wrap-anywhere">
          {agent} 请求批准 · {approval.title}
        </span>
      </div>
      {approval.detail && (
        <pre
          id={detailId}
          tabIndex={0}
          className="scrollbar-sleek bg-muted/60 max-h-[min(25vh,14rem)] overflow-auto rounded-md px-2 py-1.5 font-mono text-xs break-all whitespace-pre-wrap select-text"
        >
          {approval.detail}
        </pre>
      )}
      {error && (
        <span role="alert" className="text-destructive text-xs">
          {error}
        </span>
      )}
      <div className="flex justify-end gap-1.5">
        <Button type="button" variant="ghost" size="xs" disabled={pending} onClick={() => void answer(false)}>
          拒绝
        </Button>
        <Button
          type="button"
          size="xs"
          aria-describedby={approval.detail ? detailId : undefined}
          disabled={pending}
          onClick={() => void answer(true)}
        >
          批准
        </Button>
      </div>
    </section>
  );
}
