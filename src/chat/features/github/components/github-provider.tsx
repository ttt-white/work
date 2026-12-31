import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from 'lucide-react';
import type { ReactNode } from 'react';
import { pullBranch, pullStatus } from '@/chat/features/github/lib/github-pulls';
import { GitHubContext, useGitHub, useGitHubState } from '@/chat/features/github/lib/use-github';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';
import type { GitHubProject, GitHubPullRequest } from '@/mygo';
import { retryableDialog } from '../../../shared/components/retryable-lazy';

const GitHubDialog = retryableDialog('GitHub 拉取请求', () => import('./github-dialog'));

export function GitHubProvider({ children }: { children: ReactNode }) {
  const github = useGitHubState();
  return (
    <GitHubContext value={github}>
      {children}
      {github.dialog && (
        <GitHubDialog
          key={JSON.stringify([github.dialog.path, github.dialog.repository, github.dialogPullNumber])}
          project={github.dialog}
          initialPullNumber={github.dialogPullNumber}
          onLoadErrorClose={github.close}
        />
      )}
    </GitHubContext>
  );
}

export function PullIcon({ pull, className }: { pull: GitHubPullRequest; className?: string }) {
  const Icon =
    pull.state === 'merged'
      ? GitMerge
      : pull.state === 'closed'
        ? GitPullRequestClosed
        : pull.state === 'draft'
          ? GitPullRequestDraft
          : GitPullRequest;
  const tone =
    pull.state === 'merged'
      ? 'text-(--git-graph-remote-ref)'
      : pull.state === 'closed'
        ? 'text-destructive'
        : pull.state === 'draft'
          ? 'text-muted-foreground'
          : 'text-status-success';
  return <Icon className={cn('size-3.5 shrink-0', tone, className)} aria-hidden />;
}

export function PullBadge({ project, pull }: { project: GitHubProject; pull: GitHubPullRequest }) {
  const github = useGitHub();
  const label = '#' + pull.number + ' ' + pull.title;
  return (
    <Button
      variant="plain"
      aria-label={'查看 PR ' + label}
      title={[label, pullStatus(pull), pullBranch(pull, project.repository)].join('\n')}
      className="pointer-events-auto inline-flex shrink-0 items-center gap-1 rounded-sm font-mono hover:underline"
      onClick={() => github.openPull(project.path, pull.number)}
    >
      <PullIcon pull={pull} className="size-3" />#{pull.number}
      {pull.unread && <span className="app-project-unread-dot" aria-label="未读" />}
    </Button>
  );
}
