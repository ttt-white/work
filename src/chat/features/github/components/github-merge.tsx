import { ChevronDown, ExternalLink, GitMerge, LoaderCircle, RefreshCw, TriangleAlert } from 'lucide-react';
import { useCallback, useState } from 'react';
import { currentMergePull, mergeTarget, mergeWarning, pullBranch, repositoryName } from '@/chat/features/github/lib/github-pulls';
import { useGitHub } from '@/chat/features/github/lib/use-github';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import { useShellActions } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/chat/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/chat/ui/dropdown-menu';
import { cn } from '@/lib/class-names';
import { AppService, type GitHubMergeTarget, type GitHubProject, type GitHubPullRequest } from '@/mygo';
import { GitHubLoginCommand } from './github-pulls';

const methods = {
  merge: { name: '创建合并提交', label: 'Merge', detail: '保留原有提交，并在目标分支创建一个合并提交。' },
  squash: { name: '压缩并合并', label: 'Squash', detail: '将所有更改压缩成一个提交，添加到目标分支。' },
  rebase: { name: '变基并合并', label: 'Rebase', detail: '在目标分支上依次重放提交，生成新的提交 SHA。' },
};

type Method = keyof typeof methods;
export type MergeSelection = { target: GitHubMergeTarget; method?: Method; checks: string; keepBranchReason?: string };
type MergeButtonProps = { project: GitHubProject; pull: GitHubPullRequest; select: (selection: MergeSelection) => void };

export function GitHubMergeButton({ project, pull, select }: MergeButtonProps) {
  const [open, setOpen] = useState(false);
  const needsLogin = !project.viewer;
  const blocked = pull.review === 'REVIEW_REQUIRED' || pull.review === 'CHANGES_REQUESTED';
  const button = (
    <Button
      variant="plain"
      disabled={pull.merging}
      aria-label={'合并 PR #' + pull.number}
      tooltip={needsLogin ? '登录 GitHub 后合并' : '查看合并方式'}
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition hover:brightness-110',
        needsLogin || blocked
          ? 'border-border/60 bg-background/70 text-muted-foreground'
          : mergeWarning(pull.checks)
            ? 'border-status-warning/30 bg-status-warning/10 text-status-warning-text'
            : 'border-status-success/30 bg-status-success/10 text-status-success',
      )}
      onClick={needsLogin ? () => select({ target: mergeTarget(project, pull), checks: '' }) : undefined}
    >
      {pull.merging ? (
        <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" />
      ) : (
        <GitMerge className="size-3" />
      )}
      <span className="@max-[22rem]:sr-only">{pull.merging ? '合并中' : '合并'}</span>
      {!needsLogin && <ChevronDown className="size-2.5 opacity-60" />}
    </Button>
  );
  if (needsLogin) return button;
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
      {open && (
        <DropdownMenuContent align="end" className="w-56" collisionPadding={12}>
          <MergeChoices
            key={JSON.stringify([project.viewer, pull.headRepository, pull.head, pull.headSha, pull.base, pull.version])}
            project={project}
            pull={pull}
            select={select}
          />
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  );
}

function MergeChoices({ project, pull, select }: MergeButtonProps) {
  const github = useGitHub();
  const [target] = useState(() => mergeTarget(project, pull));
  const read = useCallback((signal: AbortSignal) => AppService.checkGitHubMerge.with({ signal })(target), [target]);
  const { value, error, loading } = useScopedRead(true, read, 0);
  const warning = value && mergeWarning(value.checks);
  return (
    <DropdownMenuGroup>
      {loading && (
        <div role="status" className="text-muted-foreground flex items-center gap-2 px-2.5 py-2 text-xs">
          <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" />
          正在检查合并条件…
        </div>
      )}
      {error && (
        <>
          <p role="alert" className="text-muted-foreground px-2.5 py-2 text-xs leading-relaxed wrap-anywhere">
            {error}
          </p>
          <DropdownMenuItem disabled={project.syncing} onSelect={() => github.refresh(project.path)}>
            <RefreshCw />
            刷新 PR
          </DropdownMenuItem>
        </>
      )}
      {warning && <p className="text-status-warning-text px-2.5 py-2 text-xs leading-relaxed">{warning}</p>}
      {value?.methods
        .filter((method): method is Method => Object.hasOwn(methods, method))
        .map((method) => (
          <DropdownMenuItem
            key={method}
            disabled={pull.merging}
            onSelect={() => select({ target, method, checks: value.checks, keepBranchReason: value.keepBranchReason })}
          >
            <GitMerge />
            {methods[method].name}
            <span className="text-muted-foreground ml-auto text-xs">{methods[method].label}</span>
          </DropdownMenuItem>
        ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => github.visit(project, pull)}>
        <ExternalLink />在 GitHub 查看
      </DropdownMenuItem>
    </DropdownMenuGroup>
  );
}

export function GitHubMergeDialog({
  project,
  selection,
  close,
}: {
  project: GitHubProject;
  selection: MergeSelection;
  close: () => void;
}) {
  const { target, method, checks, keepBranchReason } = selection;
  const github = useGitHub();
  const actions = useShellActions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [deleteBranch, setDeleteBranch] = useState(keepBranchReason === '');
  const [branchWarning, setBranchWarning] = useState('');
  const pull = currentMergePull(project, target);
  const cleaning = busy && deleteBranch && project.pulls.some((row) => row.number === target.number && row.state === 'merged');
  const warning = mergeWarning(checks);
  const problem = error || (method && !busy && !branchWarning && !pull ? 'PR 或登录账号已变化，请刷新列表后重新选择。' : '');
  async function submit() {
    if (!method || !pull || pull.merging || busy || problem || branchWarning) return;
    setBusy(true);
    try {
      const result = await AppService.mergeGitHubPull(target, method, checks, deleteBranch);
      if (result.branchWarning) {
        setBranchWarning(result.branchWarning);
        return;
      }
      actions.notifyToast(
        '已将 PR #' + target.number + ' 合并到 ' + target.base + (result.branchDeleted ? '，远程来源分支已删除' : ''),
      );
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
      github.reload();
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!busy && !open) close();
      }}
    >
      <DialogContent showClose={!busy} className="max-w-md gap-4 p-5">
        <DialogHeader className="gap-1.5 pr-5">
          <DialogTitle className="flex items-center gap-2 text-[15px] font-semibold">
            <GitMerge className="size-4 shrink-0" />
            {branchWarning || cleaning
              ? 'PR #' + target.number + ' 已合并'
              : (method ? methods[method].name : '登录 GitHub 后合并') + ' PR #' + target.number}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground text-xs leading-relaxed wrap-anywhere">
            {repositoryName(target.repository)}
            {method && ' · @' + target.viewer}
          </DialogDescription>
        </DialogHeader>
        {branchWarning || cleaning ? (
          <div className="space-y-2 text-[13px] leading-relaxed wrap-anywhere">
            <p className="text-muted-foreground font-mono text-xs">
              {target.head} → {target.base}
            </p>
            {branchWarning ? (
              <p role="alert" className="text-status-warning-text">
                {branchWarning}
              </p>
            ) : (
              <p role="status">正在检查远程来源分支是否可以删除…</p>
            )}
          </div>
        ) : !method ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm leading-relaxed">
              公开访问仅支持查看。请在本机终端运行以下命令，登录有合并权限的账号后刷新 PR 列表。
            </p>
            <GitHubLoginCommand repository={target.repository} />
          </div>
        ) : (
          pull && (
            <div className="flex min-w-0 flex-col gap-2.5">
              <div className="border-border bg-muted/40 flex flex-col gap-1.5 rounded-lg border p-3 text-[13px] wrap-anywhere select-text">
                <span className="line-clamp-3 font-medium" title={pull.title}>
                  {pull.title}
                </span>
                <span className="text-muted-foreground font-mono text-xs">{pullBranch(pull, target.repository)}</span>
                <span className="text-muted-foreground font-mono text-xs" title={target.headSha}>
                  {target.headSha.slice(0, 12)}
                </span>
              </div>
              <p className="text-[13px] leading-relaxed">
                {methods[method].detail}确认后将直接更新 GitHub 上的{' '}
                <strong className="font-mono wrap-anywhere">{target.base}</strong> 分支。
              </p>
              {keepBranchReason ? (
                <p className="text-muted-foreground text-xs leading-5">{keepBranchReason}</p>
              ) : (
                <label className="flex items-start gap-2 text-[13px] leading-5">
                  <Checkbox
                    className="mt-0.5"
                    aria-label="合并后删除远程来源分支"
                    checked={deleteBranch}
                    disabled={busy || pull.merging}
                    onCheckedChange={(checked) => setDeleteBranch(checked === true)}
                  />
                  <span>
                    合并后删除远程来源分支
                    <span className="text-muted-foreground block text-xs leading-5">
                      {deleteBranch ? '保留本地分支和工作树。' : 'GitHub 仍可能按仓库设置自动删除来源分支。'}
                    </span>
                  </span>
                </label>
              )}
              {warning && (
                <p className="text-status-warning-text flex items-start gap-1.5 text-xs leading-5">
                  <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                  {warning}
                </p>
              )}
            </div>
          )
        )}
        {problem && (
          <p role="alert" className="text-destructive text-[13px] leading-relaxed wrap-anywhere">
            {problem}
          </p>
        )}
        <DialogFooter className="flex-wrap">
          <Button asChild size="xs" variant="ghost-muted" className="mr-auto">
            <a href={'https://' + target.repository + '/pull/' + target.number} target="_blank" rel="noreferrer">
              在 GitHub 查看
              <ExternalLink data-icon="inline-end" />
            </a>
          </Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={close}>
            {branchWarning ? '完成' : '取消'}
          </Button>
          {branchWarning ? null : method && !problem ? (
            <Button size="sm" disabled={busy || !pull || pull.merging} onClick={() => void submit()}>
              {busy ? (
                <LoaderCircle data-icon="inline-start" className="animate-spin motion-reduce:animate-none" />
              ) : (
                <GitMerge data-icon="inline-start" />
              )}
              {cleaning ? '清理分支中…' : busy || pull?.merging ? '合并中…' : '确认合并'}
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={project.syncing}
              onClick={() => {
                github.refresh(project.path);
                close();
              }}
            >
              <RefreshCw data-icon="inline-start" />
              刷新 PR
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
