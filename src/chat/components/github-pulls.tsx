import {
  CircleAlert,
  ExternalLink,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  RefreshCw,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { isOpenPull, pullBranch, pullForBranch, pullStatus, repositoryName } from '@/chat/lib/github-pulls';
import { GitHubContext, useGitHub, useGitHubState } from '@/chat/lib/use-github';
import { useGitHubBar } from '@/chat/lib/use-source-control-settings';
import { Button } from '@/chat/ui/button';
import { DropdownMenuCheckboxItem, DropdownMenuGroup, DropdownMenuSeparator } from '@/chat/ui/dropdown-menu';
import { cn } from '@/lib/class-names';
import type { GitHubProject, GitHubPullRequest } from '@/mygo';
import { CopyCommand } from './agent-cli-updates';
import { retryableDialog } from './retryable-lazy';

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

export function GitHubSyncButton({ project }: { project: GitHubProject }) {
  const github = useGitHub();
  return (
    <Button
      variant="ghost-muted"
      size="icon-xs"
      disabled={project.syncing}
      aria-label="刷新 GitHub PR"
      onClick={() => github.refresh(project.path)}
    >
      <RefreshCw className={cn(project.syncing && 'animate-spin motion-reduce:animate-none')} />
    </Button>
  );
}

export function GitHubBarMenuItem({ path }: { path: string }) {
  const github = useGitHub();
  const bar = useGitHubBar(path, github.projects.has(path));
  if (!github.enabled) return null;
  return (
    <DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem checked={bar.visible} onCheckedChange={(show) => bar.set({ mode: show ? 'show' : 'hide' })}>
        显示 GitHub 入口
      </DropdownMenuCheckboxItem>
    </DropdownMenuGroup>
  );
}

export function GitHubSourceBar({ path, branch, detached }: { path: string; branch: string; detached: boolean }) {
  const github = useGitHub();
  const project = github.projects.get(path);
  const bar = useGitHubBar(path, !!project);
  if (!github.enabled || !bar.visible) return null;
  const current = pullForBranch(project, branch, detached);
  const count = project?.pulls.filter(isOpenPull).length;
  const unread = project?.pulls.filter((pull) => pull.unread).length;
  return (
    <div className="work-pane-tools border-b border-(--work-divider)">
      <Button
        variant="plain"
        className="hover:text-foreground flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left"
        onClick={() => github.open(path)}
        tooltip={
          project
            ? [repositoryName(project.repository), project.problem || (current && pullStatus(current))].filter(Boolean).join('\n')
            : '在项目设置中关联 GitHub 仓库'
        }
        aria-label={project ? '查看项目 GitHub PR' : '连接 GitHub'}
      >
        {current ? <PullIcon pull={current} /> : <GitPullRequest className="size-3.5 shrink-0" />}
        <span className="truncate">
          {!project ? '连接 GitHub' : current ? '#' + current.number + ' ' + current.title : 'GitHub PR'}
        </span>
        {project?.problem ? <CircleAlert aria-label="同步失败" className="text-destructive size-3.5 shrink-0" /> : null}
        {unread ? <span className="text-foreground shrink-0 font-medium">{unread} 未读</span> : null}
        {project && !current && !unread && !!project.syncedAt && <span className="shrink-0 tabular-nums">{count} 进行中</span>}
      </Button>
      {project && <GitHubSyncButton project={project} />}
    </div>
  );
}

export function GitHubLoginCommand({ repository }: { repository: string | undefined }) {
  const host = repository?.split('/')[0] ?? 'github.com';
  const login = 'gh auth login --hostname ' + host + ' --web';
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code className="text-foreground min-w-0 text-xs break-all select-text">{login}</code>
      <CopyCommand label="复制命令" command={login} />
      <Button asChild variant="link" size="xs">
        <a href="https://cli.github.com/" target="_blank" rel="noreferrer">
          安装指南
          <ExternalLink data-icon="inline-end" />
        </a>
      </Button>
    </div>
  );
}
