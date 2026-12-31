import { useWorkerFeed } from '@/chat/features/orchestration/lib/use-worker-feed';
import { Workflow } from 'lucide-react';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';
export function OrchestrationStatus() {
  const { actions } = useShell();
  const rows = useWorkerFeed();
  let waiting = 0,
    running = 0;
  for (const row of rows) {
    waiting += row.waiting;
    running += row.active;
  }
  const label = waiting ? waiting + ' 个工作者等待答复' : running ? running + ' 个工作者运行中' : undefined;
  return (
    <Button
      tooltip={label || true}
      data-orchestration-trigger=""
      variant="plain"
      aria-label="编排"
      className={cn('app-status-btn inline-flex items-center gap-1', !!waiting && 'text-status-warning-text')}
      onClick={() => actions.openOrchestration()}
    >
      <Workflow className="size-3.5" />
      {(running > 0 || waiting > 0) && <span className="tabular-nums">{waiting || running}</span>}
    </Button>
  );
}
