import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { ResolveConflicts } from './source-control-recovery';
import { useEffect, useState } from 'react';
import { MoreHorizontal, TriangleAlert } from 'lucide-react';
import type { GitOperation } from '@/mygo';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/chat/ui/dropdown-menu';

const labels: Record<string, [string, string]> = {
  'cherry-pick': ['挑拣中', '中止拣选'],
  revert: ['正在撤销提交', '中止撤销提交'],
  rebase: ['变基中', '中止变基'],
  merge: ['合并中', '中止合并'],
};
export function OperationRow({
  operation,
  repository,
  disabled,
  unresolved,
}: {
  operation: GitOperation;
  repository: string;
  disabled: boolean;
  unresolved: boolean;
}) {
  const { shell, actions } = useShell();
  const [armed, setArmed] = useState<number | null>(null);
  useEffect(() => {
    if (armed === null) return;
    const timer = window.setTimeout(() => setArmed(null), 3000);
    return () => window.clearTimeout(timer);
  }, [armed]);
  const [status, abort] = labels[operation.kind] ?? [operation.kind, '中止'];
  const busy = disabled || shell.workspaceLocked;
  const branch = operation.branch || (shell.workspace.detached ? '' : shell.workspace.branch);
  const detail = !operation.identity
    ? '无法确认正在进行的操作，请刷新源代码管理后重试'
    : !operation.canContinue
      ? '当前步骤尚未应用，请中止或在终端中完成操作'
      : unresolved
        ? '请先解决冲突'
        : '';
  return (
    <div className="shrink-0 px-3 py-2">
      <div
        data-testid="source-control-operation-row"
        className="-mx-2 flex min-h-7 min-w-0 items-center gap-1.5 rounded-md bg-amber-500/12 px-2 py-1.5 dark:bg-amber-500/15"
      >
        <span
          tabIndex={detail ? 0 : undefined}
          title={detail || undefined}
          role="status"
          className="flex min-w-0 flex-1 flex-col"
        >
          <span className="flex min-w-0 items-center gap-1.5 text-xs leading-4 font-medium text-amber-700 dark:text-amber-300">
            <TriangleAlert className="size-3.5 shrink-0" />
            <span className="truncate">{status}</span>
          </span>
          {branch && (
            <span
              className="text-muted-foreground truncate text-[11px] leading-3.5"
              ref={titleOnOverflow(detail ? undefined : branch)}
            >
              {branch}
            </span>
          )}
        </span>
        {unresolved && (
          <ResolveConflicts key={shell.workspace.indexVersion} repository={repository} disabled={busy || !operation.identity} />
        )}
        {!unresolved && operation.canContinue && (
          <Button
            size="xs"
            disabled={busy || !operation.identity}
            onClick={() => void actions.recoverGitOperation(operation, 'continue')}
          >
            继续
          </Button>
        )}
        <DropdownMenu
          onOpenChange={(open) => {
            if (!open) setArmed(null);
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button variant="ghost-muted" size="icon-xs" aria-label="更多操作">
              <MoreHorizontal className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              aria-disabled={busy || !operation.identity}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && e.repeat) e.preventDefault();
              }}
              onSelect={(e) => {
                if (busy || !operation.identity) {
                  e.preventDefault();
                  return;
                }
                const now = performance.now();
                if (armed === null || now - armed > 3000) {
                  setArmed(now);
                  e.preventDefault();
                  return;
                }
                if (now - armed < 500) {
                  e.preventDefault();
                  return;
                }
                setArmed(null);
                void actions.recoverGitOperation(operation, 'abort');
              }}
            >
              {armed === null ? abort : <span className="font-medium">再次选择以中止</span>}
            </DropdownMenuItem>
            {!operation.identity && <p className="text-muted-foreground max-w-60 px-2.5 pb-1.5 text-xs">{detail}</p>}
            <span className="sr-only" aria-live="polite">
              {armed === null ? '' : '再次选择以中止'}
            </span>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
