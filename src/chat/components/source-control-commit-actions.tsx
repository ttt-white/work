import { useCallback, useState } from 'react';
import { ArrowDownUp, ArrowUp, Check, ChevronDown, CloudUpload, Loader2, Plus, TriangleAlert } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { AppService, type GitComparison } from '@/mygo';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/chat/ui/dropdown-menu';
import { useGitRead } from '@/chat/lib/use-git-read';
import { withShortcut } from '@/chat/lib/keyboard-bindings';
import { useKeyboardBindings } from '@/chat/lib/use-keyboard-bindings';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/chat/ui/tooltip';
import { commitActions, type CommitAction, type CommitItem, type PrimaryKind } from '@/chat/lib/git-remote';
import { cn } from '@/lib/class-names';

const primaryIcons: Partial<Record<PrimaryKind, typeof Check>> = {
  stage: Plus,
  commit: Check,
  push: ArrowUp,
  force_push: ArrowUp,
  publish: CloudUpload,
  sync: ArrowDownUp,
};

export type CommitActionsProps = {
  staged: boolean;
  disabled: boolean;
  canCommit: boolean;
  showComposer: boolean;
  comparison: GitComparison | null;
  rebaseBase: string;
};

export function CommitActions({ staged, disabled, canCommit, showComposer, comparison, rebaseBase }: CommitActionsProps) {
  const { shell, actions } = useShell();
  const { workspace, commitDraft, remoteFailure } = shell;
  const { path, branch, detached, changes, indexVersion } = workspace;
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState<CommitAction | null>(null);
  const read = useCallback((signal: AbortSignal) => AppService.gitRemoteStatus.with({ signal })(path, branch), [path, branch]);
  const status = useGitRead(
    isMyGo() && !detached && !shell.workspaceDetailsBusy,
    read,
    workspace,
    JSON.stringify([path, branch, detached]),
  );
  const remote = status.value?.branch === branch && !detached ? status.value : undefined;
  const { primary, rows, trailing, notice } = commitActions({
    busy: disabled,
    staged,
    canCommit,
    remote,
    comparison,
    rebaseBase,
    unstaged: changes.some((entry) => !entry.staged && !entry.conflict),
    trackedChanges: changes.some((entry) => entry.status !== 'untracked'),
  });
  const Icon = primaryIcons[primary.kind];
  const blocked = primary.disabled || (status.loading && primary.kind !== 'commit' && primary.kind !== 'stage');
  const bindings = useKeyboardBindings();
  const hint = disabled || primary.kind === 'stage' || (status.loading && !staged)
    ? undefined
    : withShortcut(primary.title, primary.kind === 'commit' && staged ? bindings.hints.commit : undefined);
  const spinChevron = !!running && running !== primary.kind;

  async function run(kind: CommitAction) {
    if (disabled || running) return;
    if (kind === 'stage') return actions.stageAllChanges(true, changes);
    if (kind === 'commit') return canCommit && actions.commitChanges(commitDraft, workspace);
    if (kind !== 'fetch' && (status.loading || !remote?.version)) return;
    setRunning(kind);
    try {
      if (kind === 'fetch') await actions.fetchGitRefs();
      else if (remote) {
        const success = await actions.runGitRemote({
          kind,
          branch,
          version: remote.version,
          ...(kind === 'rebase_base' ? { baseRef: rebaseBase } : {}),
          ...(kind.startsWith('commit_') ? { message: commitDraft, indexVersion } : {}),
        });
        if (!success) void actions.refreshWorkspace();
      }
    } finally {
      setRunning(null);
    }
  }
  const menuItem = (entry: CommitItem) => {
    const unavailable = entry.disabled || (status.loading && entry.kind !== 'fetch');
    return (
      <DropdownMenuItem
        key={entry.kind}
        className="min-h-7"
        aria-disabled={unavailable || undefined}
        aria-description={entry.title}
        textValue={entry.label}
        onSelect={(event) => {
          if (unavailable) {
            event.preventDefault();
            return;
          }
          setOpen(false);
          void run(entry.kind);
        }}
      >
        <span className="min-w-0 truncate">{entry.label}</span>
        {entry.status && (
          <span
            className={cn(
              'ml-auto shrink-0 pl-3 text-[11px] whitespace-nowrap tabular-nums',
              entry.tone === 'warning'
                ? 'text-status-warning-text'
                : entry.tone === 'active'
                  ? 'text-foreground'
                  : 'text-muted-foreground',
            )}
          >
            {entry.status}
          </span>
        )}
      </DropdownMenuItem>
    );
  };
  return (
    <>
      <div className={cn('flex min-w-0 items-stretch', showComposer && 'mt-1')}>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="flex min-w-0 flex-1" tabIndex={blocked && hint ? 0 : undefined}>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-source-control-primary=""
            aria-description={hint}
            aria-keyshortcuts={canCommit ? bindings.aria.commit : undefined}
            className="w-full rounded-r-none px-3 text-[11px]"
            disabled={blocked}
            onClick={() => void run(primary.kind)}
          >
            {shell.gitBusy && !spinChevron ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : Icon ? (
              <Icon className="size-3.5" aria-hidden="true" />
            ) : null}
            <span className="truncate">{primary.label}</span>
          </Button>
            </span>
          </TooltipTrigger>
          {hint && <TooltipContent side="top" sideOffset={6} className="max-w-72">{hint}</TooltipContent>}
        </Tooltip>
        <DropdownMenu open={open} onOpenChange={setOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="xs"
              variant="outline"
              aria-label="更多提交和远程操作"
              tooltip
              className={cn('border-border shrink-0 rounded-l-none border-l px-1.5', blocked && 'opacity-50')}
            >
              {spinChevron ? <Loader2 className="size-3.5 animate-spin" /> : <ChevronDown className="size-3.5" />}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-58 max-w-[calc(100vw-1rem)]">
            {rows.map(menuItem)}
            {rows.length > 0 && <DropdownMenuSeparator />}
            {trailing.map(menuItem)}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {notice && (
        <p
          id="commit-area-diverged-twins"
          role="status"
          className="text-status-warning-text mt-1 flex items-start gap-1 text-[11px] wrap-anywhere"
        >
          <TriangleAlert className="mt-px size-3 shrink-0" aria-hidden="true" />
          <span className="min-w-0">{notice}</span>
        </p>
      )}
      {remoteFailure && (
        <p
          role="alert"
          aria-live="polite"
          id="commit-area-remote-error"
          className="text-destructive mt-1 text-[11px] wrap-anywhere"
        >
          {remoteFailure}
        </p>
      )}
    </>
  );
}
