import { useCallback, useState, type MouseEvent } from 'react';
import { Copy, FileDiff, GitCompareArrows, Ellipsis, Info, PanelBottomClose } from 'lucide-react';
import { AppService, type FileChange, type GitCommitAction, type GitHistoryRequest, type WorkspaceCommit } from '@/mygo';
import { commitMessageBody, commitView, refLabel } from '@/chat/features/source-control/lib/git-review';
import { actionNames, commitTime, validGraphBranch, type GraphAction } from '@/chat/features/git-graph/lib/git-graph';

import { useGitRead } from '@/chat/features/source-control/lib/use-git-read';
import { Button } from '@/chat/ui/button';
import { Input } from '@/chat/ui/input';
import { Popover, PopoverTrigger, PopoverContent } from '@/chat/ui/popover';
import { copyTextToClipboard } from '../../../shared/components/context-menu';
import { GraphFiles, type GraphPreviewLayout } from './git-graph-files';

export type PendingCommitAction = GitCommitAction & { action: GraphAction; subject: string };
export function ConfirmCommitAction({
  pending,
  cancel,
  confirm,
  disabled,
}: {
  pending: PendingCommitAction;
  cancel: () => void;
  confirm: (req: GitCommitAction) => void;
  disabled: boolean;
}) {
  const [name, setName] = useState(pending.name);
  const create = pending.action === 'create-branch';
  const valid = !create || validGraphBranch(name);
  const label = actionNames[pending.action];
  return (
    <form
      className="bg-muted space-y-2 border-b p-3 text-xs"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.stopPropagation();
          cancel();
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !disabled) confirm({ ...pending, name });
      }}
    >
      <p>
        对{pending.action === 'checkout-branch' ? refLabel(pending.name) : pending.hash.slice(0, 8)}执行{label}？
      </p>
      <p className="text-muted-foreground truncate">{pending.subject}</p>
      {create && (
        <>
          <Input
            surface="plain"
            autoFocus
            aria-label="分支名称"
            aria-invalid={!!name && !valid}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="border-input focus-visible:ring-ring/50 focus-visible:border-ring text-form h-8 w-full min-w-0 rounded-md border bg-transparent px-3 py-1 shadow-xs outline-none focus-visible:ring-[3px]"
          />
          {name && !valid && (
            <p role="status" className="text-muted-foreground">
              此分支名称无效。请选择其他名称
            </p>
          )}
        </>
      )}
      <div className="flex gap-2">
        <Button size="xs" type="submit" disabled={disabled || !valid}>
          {label}
        </Button>
        <Button type="button" size="xs" variant="ghost" onClick={cancel}>
          取消
        </Button>
      </div>
    </form>
  );
}

type DetailsProps = {
  item: WorkspaceCommit;
  head: string;
  path: string;
  groupId: string;
  view: (files?: FileChange[]) => void;
  more: (event: MouseEvent) => void;
  reveal: (hash: string) => void;
  compare: (left: string, right?: string) => void;
  close: () => void;
  previewLayout: GraphPreviewLayout | undefined;
  legacy: boolean;
  request: GitHistoryRequest;
};
export function GraphDetails({
  item,
  head,
  path,
  groupId,
  view,
  more,
  reveal,
  compare,
  close,
  legacy,
  request,
  previewLayout,
}: DetailsProps) {
  const [info, showInfo] = useState(false);
  const [attempt, retry] = useState(0);
  const { hash } = item;
  const files = useGitRead(
    true,
    useCallback((signal: AbortSignal) => AppService.commitFiles.with({ signal })(path, hash), [path, hash]),
    attempt,
  );
  const references = useGitRead(
    info && !legacy,
    useCallback((signal: AbortSignal) => AppService.gitCommitReferences.with({ signal })(path, hash), [path, hash]),
    hash,
  );
  const children = useGitRead(
    info && !legacy,
    useCallback((signal: AbortSignal) => AppService.locateGitCommit.with({ signal })(path, request, hash), [path, request, hash]),
    hash,
  );
  const body = commitMessageBody(item.subject, item.message);
  const jump = (id: string) => {
    showInfo(false);
    reveal(id);
  };
  const labels = [head === hash ? 'HEAD' : '', ...item.refs.map((ref) => ref.name)].filter(Boolean).join('  ');
  const author = item.authorEmail ? item.author + ' <' + item.authorEmail + '>' : item.author;
  const toolbar = (
    <>
      <Button size="icon-xs" variant="ghost-muted" aria-label="打开差异" tooltip onClick={() => view(files.value)}>
        <FileDiff />
      </Button>
      {!legacy && (
        <Button size="icon-xs" variant="ghost-muted" aria-label="比较" tooltip onClick={() => compare(hash)}>
          <GitCompareArrows />
        </Button>
      )}
      <Button size="icon-xs" variant="ghost-muted" tooltip aria-label="更多提交操作" onClick={more}>
        <Ellipsis />
      </Button>
    </>
  );
  const summary = (
    <section
      data-graph-summary=""
      aria-label="提交信息"
      className="scrollbar-sleek max-h-[54%] shrink-0 overflow-auto border-t px-2 py-1.5 text-xs @min-[380px]/list:px-3"
    >
      <div className="flex min-w-0 items-center gap-1">
        <span
          aria-hidden="true"
          className="mr-1 flex size-7 shrink-0 items-center justify-center rounded-full bg-(--git-graph-ref)/15 text-sm font-semibold text-(--git-graph-ref)"
        >
          {Array.from(item.author)[0]?.toUpperCase() || '?'}
        </span>
        <h2 className="mr-auto min-w-0 truncate font-semibold" title={item.message}>
          {item.subject}
        </h2>
        <Popover open={info} onOpenChange={showInfo}>
          <PopoverTrigger asChild>
            <Button variant="ghost-muted" size="icon-xs" tooltip aria-label="完整提交信息和引用">
              <Info />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            aria-label="完整提交信息和引用"
            align="end"
            className="scrollbar-sleek flex max-h-[min(30rem,var(--radix-popover-content-available-height))] w-80 flex-col gap-2 overflow-auto p-3 text-xs wrap-anywhere"
          >
            <strong>{item.subject}</strong>
            <span className="text-muted-foreground">
              {item.author} &lt;{item.authorEmail}&gt; · {commitTime(item)}
            </span>
            {body && <p className="whitespace-pre-wrap">{body}</p>}
            {item.parents.map((id, index) => (
              <div key={id} className="flex items-center gap-1">
                <Button variant="outline" size="xs" onClick={() => jump(id)}>
                  父提交 {index + 1} · {id.slice(0, 8)}
                </Button>
                {!legacy && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      showInfo(false);
                      compare(id, hash);
                    }}
                  >
                    与父提交比较
                  </Button>
                )}
              </div>
            ))}
            {!legacy && (
              <>
                <span className="font-medium">当前范围中的子提交</span>
                <div className="flex flex-wrap gap-1">
                  {children.loading
                    ? '正在查询…'
                    : (children.error ??
                      (children.value?.historyChanged
                        ? '快照已过期'
                        : children.value?.children.length
                          ? children.value.children.map((id) => (
                              <Button key={id} size="xs" variant="outline" onClick={() => jump(id)}>
                                {id.slice(0, 8)}
                              </Button>
                            ))
                          : '无'))}
                </div>
                <span className="font-medium">包含此提交的分支和标签</span>
                {references.loading
                  ? '正在查询…'
                  : (references.error ??
                    (references.value?.length
                      ? references.value.map((ref) => (
                          <Button
                            variant="ghost"
                            size="xs"
                            className="max-w-full justify-start"
                            title={ref.id}
                            key={ref.id}
                            onClick={() => jump(ref.revision)}
                          >
                            <span className="truncate">{ref.id}</span>
                          </Button>
                        ))
                      : '无'))}
              </>
            )}
          </PopoverContent>
        </Popover>
        <Button variant="ghost-muted" size="icon-xs" tooltip aria-label="收起提交详情" onClick={close}>
          <PanelBottomClose />
        </Button>
      </div>
      <dl className="[&>dt]:text-muted-foreground mt-1 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 text-[11px] leading-relaxed @min-[380px]/list:ml-9 @min-[380px]/list:text-xs [&>dt]:text-right">
        <dt>提交</dt>
        <dd className="flex min-w-0 items-center gap-1">
          <code className="min-w-0 truncate" title={hash}>
            {hash}
          </code>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            className="size-4"
            tooltip
            aria-label="复制提交哈希"
            onClick={() => copyTextToClipboard(hash)}
          >
            <Copy />
          </Button>
        </dd>
        {!!item.parents.length && (
          <>
            <dt>父级</dt>
            <dd className="flex flex-wrap gap-x-2">
              {item.parents.map((id) => (
                <Button
                  key={id}
                  variant="plain"
                  className="font-mono text-(--git-graph-ref) hover:underline"
                  title={'父提交 ' + id}
                  aria-label={'父提交 ' + id.slice(0, 8)}
                  onClick={() => jump(id)}
                >
                  {id.slice(0, 8)}
                </Button>
              ))}
            </dd>
          </>
        )}
        <dt>作者</dt>
        <dd className="truncate" title={author}>
          {author}
        </dd>
        <dt>日期</dt>
        <dd className="truncate" title={commitTime(item)}>
          {commitTime(item)}
        </dd>
        {labels && (
          <>
            <dt>标签</dt>
            <dd className="truncate whitespace-pre" title={labels}>
              {labels}
            </dd>
          </>
        )}
      </dl>
      {body && <p className="mt-1 wrap-anywhere whitespace-pre-wrap">{body}</p>}
    </section>
  );
  if (files.value)
    return (
      <GraphFiles
        summary={summary}
        toolbar={toolbar}
        previewLayout={previewLayout}
        groupId={groupId}
        root={path}
        legacy={legacy}
        view={commitView(item)}
        entries={files.value}
        base={item.parents[0] ?? ''}
      />
    );
  return (
    <>
      {files.error ? (
        <div role="alert" className="text-destructive flex-1 px-2 py-1 text-xs">
          {files.error}
          <Button size="xs" variant="ghost" onClick={() => retry((n) => n + 1)}>
            重试
          </Button>
        </div>
      ) : (
        <div className="text-muted-foreground flex-1 p-3 text-xs" role="status">
          正在加载文件…
        </div>
      )}
      <div className="flex shrink-0 items-center justify-end px-2">{toolbar}</div>
      {summary}
    </>
  );
}
