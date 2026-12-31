import {
  ArrowLeft,
  CheckCheck,
  ExternalLink,
  GitPullRequest,
  LoaderCircle,
  Mail,
  MailOpen,
  Search,
  Settings2,
} from 'lucide-react';
import { useState } from 'react';
import { filterPulls, isOpenPull, pullBranch, pullSource, pullStatus, pullTarget, repositoryName } from '@/chat/features/github/lib/github-pulls';
import { formatCompactTime } from '@/chat/features/sidebar/lib/sidebar-projects';
import { useGitHub } from '@/chat/features/github/lib/use-github';
import { Button } from '@/chat/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/chat/ui/dialog';
import { Input } from '@/chat/ui/input';
import { SelectField } from '@/chat/ui/select';
import { cn } from '@/lib/class-names';
import type { GitHubProject } from '@/mygo';
import { GitHubSyncButton } from './github-pulls';
import { PullIcon } from './github-provider';
import { GitHubMergeButton, GitHubMergeDialog, type MergeSelection } from './github-merge';

export default function GitHubDialog({
  project,
  initialPullNumber,
}: {
  project: GitHubProject;
  initialPullNumber?: number | undefined;
}) {
  const github = useGitHub();
  const [selection, setFilter] = useState('open');
  const filter = selection === 'review' && !project.viewer ? 'open' : selection;
  const [query, search] = useState('');
  const [merge, selectMerge] = useState<MergeSelection>();
  const [detailNumber, setDetailNumber] = useState(initialPullNumber);
  const detail = project.pulls.find((pull) => pull.number === detailNumber && isOpenPull(pull));
  const filtered = filterPulls(project, filter, query);
  const unread = project.pulls.filter((pull) => isOpenPull(pull) && pull.unread);
  const name = repositoryName(project.repository);
  const last = project.syncedAt
    ? new Date(project.syncedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : '';
  return (
    <Dialog
      open
      onOpenChange={(opened) => {
        if (!opened) github.close();
      }}
    >
      <DialogContent className="@container h-[min(640px,85dvh)] max-w-3xl gap-0 overflow-hidden p-0">
        <DialogHeader className="gap-1 border-b border-(--work-divider) px-4 py-3 pr-12">
          <div className="flex min-w-0 items-center gap-2">
            <GitPullRequest className="size-4 shrink-0" />
            <DialogTitle className="min-w-0 truncate text-[15px] font-semibold" title={name}>
              {name}
            </DialogTitle>
            <span className="text-muted-foreground mr-auto shrink-0 text-xs">拉取请求</span>
            <GitHubSyncButton project={project} />
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label="GitHub 项目设置"
              tooltip
              onClick={() => github.settings(project.path)}
            >
              <Settings2 />
            </Button>
          </div>
          <DialogDescription className="text-muted-foreground text-xs">
            {[
              project.viewer ? '@' + project.viewer : project.syncedAt ? '公开访问' : 'GitHub',
              project.syncing ? '正在同步…' : last ? '上次同步 ' + last : '尚未同步',
              project.more ? '仅显示部分进行中的 PR' : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </DialogDescription>
        </DialogHeader>
        {!detail && (
          <div className="flex flex-wrap items-center gap-2 border-b border-(--work-divider) px-4 py-2">
            <div className="relative min-w-36 flex-1">
              <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
              <Input
                aria-label="搜索 GitHub PR"
                placeholder="搜索编号、标题、作者或分支"
                inset="leadingIcon"
                density="compact"
                autoComplete="off"
                value={query}
                onChange={(event) => search(event.target.value)}
              />
            </div>
            <SelectField
              label="筛选 GitHub PR"
              size="xs"
              className="w-28"
              value={filter}
              change={setFilter}
              options={[
                { value: 'open', label: '进行中' },
                { value: 'unread', label: '未读' },
                ...(project.viewer ? [{ value: 'review', label: '待我审查' }] : []),
              ]}
            />
            <Button
              variant={unread.length ? 'outline' : 'ghost-muted'}
              size="xs"
              tooltip="将本项目所有进行中的 PR 标为已读，包括筛选外的 PR"
              disabled={!unread.length}
              onClick={() =>
                github.mark(
                  unread.map((pull) => pullTarget(project, pull)),
                  true,
                )
              }
            >
              <CheckCheck data-icon="inline-start" />
              {unread.length ? '全部标为已读 (' + unread.length + ')' : '全部已读'}
            </Button>
          </div>
        )}
        {project.problem && (
          <div className="bg-destructive/5 text-destructive flex items-center gap-1.5 px-4 py-2 text-xs" role="alert">
            <span className="min-w-0 flex-1">
              {project.problem}
              {last ? '。当前显示上次同步的结果。' : ''}
            </span>
            <Button variant="link" size="xs" onClick={() => github.settings(project.path)}>
              检查设置
            </Button>
          </div>
        )}
        {detail ? (
          <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
            <div className="flex flex-col gap-2">
              <div className="text-muted-foreground flex items-center gap-2 text-xs">
                <span className="inline-flex items-center gap-1 rounded-sm bg-(--work-field) px-1.5 py-0.5 font-mono">
                  <PullIcon pull={detail} className="size-3" />#{detail.number}
                </span>
                <span>{pullStatus(detail)}</span>
              </div>
              <h2 className="text-base leading-6 font-semibold wrap-anywhere">{detail.title}</h2>
            </div>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 border-y border-(--work-divider) py-3 text-xs">
              <dt className="text-muted-foreground">作者</dt>
              <dd className="min-w-0 truncate">{detail.author ? '@' + detail.author : '未知'}</dd>
              <dt className="text-muted-foreground">分支</dt>
              <dd className="min-w-0 font-mono wrap-anywhere">{pullBranch(detail, project.repository)}</dd>
              <dt className="text-muted-foreground">最近更新</dt>
              <dd>{new Date(detail.updatedAt).toLocaleString('zh-CN')}</dd>
            </dl>
            <p className="text-muted-foreground text-xs leading-relaxed">
              PR 描述和讨论暂未同步到 Work。你可以在 GitHub 中查看完整内容。
            </p>
          </div>
        ) : (
          <div
            key={filter + '\n' + query}
            className="scrollbar-sleek divide-border/40 flex min-h-0 flex-1 flex-col divide-y overflow-y-auto"
            aria-busy={project.syncing}
          >
            {filtered.map((pull) => (
              <div
                key={pull.number}
                data-github-pull={pull.number}
                className="flex items-center gap-2 px-4 py-2 hover:bg-(--work-hover)"
              >
                <Button
                  variant="plain"
                  className="group flex min-w-0 flex-1 items-start gap-2 rounded-sm text-left"
                  aria-label={'查看 PR #' + pull.number + ' ' + pull.title}
                  onClick={() => {
                    setDetailNumber(pull.number);
                    if (pull.unread) github.mark([pullTarget(project, pull)], true);
                  }}
                >
                  <span className="text-muted-foreground relative mt-px inline-flex shrink-0 items-center gap-1 rounded-sm bg-(--work-field) px-1.5 py-0.5 font-mono text-[11px]">
                    <PullIcon pull={pull} className="size-3" />#{pull.number}
                    {pull.unread && (
                      <span
                        aria-label="未读"
                        className="app-project-unread-dot ring-background absolute -top-0.5 -right-0.5 ring-2"
                      />
                    )}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span
                      title={pull.title}
                      className={cn(
                        'line-clamp-2 text-[13px] leading-5 wrap-anywhere group-hover:underline',
                        pull.unread ? 'font-semibold' : 'font-medium',
                      )}
                    >
                      {pull.title}
                    </span>
                    <span className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
                      {pull.author && (
                        <span className="max-w-1/3 shrink-0 truncate" title={'@' + pull.author}>
                          @{pull.author}
                        </span>
                      )}
                      <span className="flex min-w-0 gap-1 font-mono text-[11px]" title={pullBranch(pull, project.repository)}>
                        <span className="truncate">{pullSource(pull, project.repository)}</span>
                        <span className="max-w-1/2 shrink-0 truncate"> → {pull.base}</span>
                      </span>
                    </span>
                    <span className="text-muted-foreground text-[11px] @min-[42rem]:hidden">{pullStatus(pull)}</span>
                  </span>
                  <span className="text-muted-foreground mt-0.5 hidden max-w-44 shrink-0 text-right text-xs @min-[42rem]:block">
                    {pullStatus(pull)}
                  </span>
                  <time
                    className="text-muted-foreground mt-0.5 shrink-0 text-[11px] tabular-nums"
                    title={new Date(pull.updatedAt).toLocaleString('zh-CN')}
                  >
                    {formatCompactTime(pull.updatedAt)}
                  </time>
                </Button>
                {pull.state === 'open' && <GitHubMergeButton project={project} pull={pull} select={selectMerge} />}
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={'将 #' + pull.number + (pull.unread ? ' 标为已读' : ' 标为未读')}
                  tooltip={pull.unread ? '标为已读' : '标为未读'}
                  onClick={() => github.mark([pullTarget(project, pull)], pull.unread)}
                >
                  {pull.unread ? <MailOpen /> : <Mail />}
                </Button>
              </div>
            ))}
            {!filtered.length && (
              <div
                role="status"
                className="text-muted-foreground m-auto flex flex-col items-center gap-2 p-5 text-center text-sm"
              >
                {project.syncing ? (
                  <LoaderCircle className="size-5 animate-spin motion-reduce:animate-none" />
                ) : (
                  <GitPullRequest className="size-5" />
                )}
                {project.syncing
                  ? '正在同步…'
                  : project.problem && !last
                    ? '暂时无法读取 PR'
                    : query || filter !== 'open'
                      ? '没有匹配的 PR'
                      : '暂无进行中的 PR'}
                {(query || filter !== 'open') && (
                  <Button
                    variant="link"
                    size="xs"
                    onClick={() => {
                      search('');
                      setFilter('open');
                    }}
                  >
                    清除筛选
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
        <div className="border-border text-muted-foreground flex shrink-0 items-center justify-between gap-2 border-t px-4 py-2 text-xs">
          {detail ? (
            <>
              <Button variant="ghost-muted" size="xs" onClick={() => setDetailNumber(undefined)}>
                <ArrowLeft data-icon="inline-start" />
                返回 PR 列表
              </Button>
              {detail.state === 'open' && <GitHubMergeButton project={project} pull={detail} select={selectMerge} />}
              <Button asChild variant="ghost-muted" size="xs">
                <a href={'https://' + project.repository + '/pull/' + detail.number} target="_blank" rel="noreferrer">
                  在 GitHub 查看
                  <ExternalLink data-icon="inline-end" />
                </a>
              </Button>
            </>
          ) : (
            <>
              <span role="status">{filtered.length} 个 PR</span>
              <Button asChild variant="ghost-muted" size="xs">
                <a href={'https://' + project.repository + '/pulls'} target="_blank" rel="noreferrer">
                  在 GitHub 查看全部
                  <ExternalLink data-icon="inline-end" />
                </a>
              </Button>
            </>
          )}
        </div>
      </DialogContent>
      {merge && <GitHubMergeDialog project={project} selection={merge} close={() => selectMerge(undefined)} />}
    </Dialog>
  );
}
