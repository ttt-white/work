import { titleOnOverflow } from '@/chat/lib/title-on-overflow';
import { Input } from '@/chat/ui/input';
import { useEffect, useState, type MouseEvent } from 'react';
import { Copy, FileDiff } from 'lucide-react';
import { AppService, type FileChange, type GitCommitAction, type WorkspaceCommit } from '@/mygo';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { fileName, fileParent } from '@/chat/lib/workspace-files';
import { commitMessageBody, refLabel } from '@/chat/lib/git-review';
import {
  commitTime,
  actionNames,
  commitActions,
  canApplyToCommit,
  validGraphBranch,
  type GraphAction,
} from '@/chat/lib/git-graph';
import { copyTextToClipboard } from './context-menu';
import { FileTypeIcon } from './file-type-icon';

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
        对{pending.action === 'checkout-branch' ? refLabel(pending.name) : pending.hash.slice(0, 7)}执行{label}？
      </p>
      <p className="text-muted-foreground truncate">{pending.subject}</p>
      {create && (
        <>
          <Input surface="plain"
            autoFocus
            aria-label="分支名称"
            aria-invalid={!!name && !valid}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="border-input focus-visible:ring-ring/50 focus-visible:border-ring h-9 w-full min-w-0 rounded-md border bg-transparent px-3 py-1 text-sm shadow-xs outline-none focus-visible:ring-[3px]"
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

const labels: Record<string, string> = {
  added: 'A',
  deleted: 'D',
  modified: 'M',
  renamed: 'R',
  copied: 'C',
  'type-changed': 'M',
};
function CommitFiles({
  item,
  groupId,
  files,
}: {
  item: WorkspaceCommit;
  groupId: string;
  files: FileChange[] | string | undefined;
}) {
  const { actions } = useShell();
  function open(entry: FileChange, e: MouseEvent) {
    actions.openGitView(
      { kind: 'commit', hash: item.hash, path: entry.path, ...(entry.oldPath ? { oldPath: entry.oldPath } : {}) },
      e.altKey || e.shiftKey || (/Mac|iPhone|iPad/.test(navigator.platform) ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)
        ? 'split'
        : e.detail > 1
          ? 'permanent'
          : 'preview',
      groupId,
    );
  }
  if (!files) return <div className="h-6" />;
  if (typeof files === 'string')
    return (
      <div role="alert" className="text-destructive py-1 pr-3 pl-9 text-[11px] wrap-anywhere">
        {files}
      </div>
    );
  if (!files.length) return <div className="text-muted-foreground py-1 pr-3 pl-9 text-[11px]">此提交没有文件更改</div>;
  return files.map((entry) => {
    const parent = fileParent(entry.path);
    const color = 'var(--git-decoration-' + (entry.status === 'type-changed' ? 'modified' : entry.status) + ')';
    return (
      <Button variant="plain"
        type="button"
        key={entry.path}
        data-testid="git-history-commit-file"
        onClick={(e) => open(entry, e)}
        onDoubleClick={(e) => open(entry, e)}
        className="hover:bg-accent/40 flex w-full min-w-0 cursor-pointer items-center gap-1 py-1 pr-3 pl-9 text-left text-xs transition-colors"
      >
        <FileTypeIcon path={entry.path} className="size-3.5 shrink-0" style={{ color }} />
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="text-foreground min-w-0 truncate text-left" dir="rtl" ref={titleOnOverflow(entry.path)}>
            <bdi>{fileName(entry.path)}</bdi>
          </span>
          {parent && (
            <span
              className="text-muted-foreground min-w-0 flex-1 truncate text-left text-[11px]"
              dir="rtl"
              ref={titleOnOverflow(entry.path)}
            >
              <bdi>{parent}</bdi>
            </span>
          )}
        </span>
        <span className="shrink-0 font-mono text-[11px] text-(--git-decoration-added)">+{entry.added}</span>
        <span className="shrink-0 font-mono text-[11px] text-(--git-decoration-deleted)">−{entry.removed}</span>
        <span className="w-4 shrink-0 text-center text-[10px] font-bold" style={{ color }}>
          {labels[entry.status]}
        </span>
      </Button>
    );
  });
}

export function GraphDetails({
  item,
  path,
  groupId,
  view,
  request,
  reveal,
  disabled,
}: {
  item: WorkspaceCommit;
  path: string;
  groupId: string;
  view: (files?: FileChange[]) => void;
  request: (action: GraphAction) => void;
  reveal: (hash: string) => void;
  disabled: boolean;
}) {
  const [files, setFiles] = useState<FileChange[] | string>();
  useEffect(() => {
    const ctrl = new AbortController();
    void AppService.commitFiles
      .with({ signal: ctrl.signal })(path, item.hash)
      .then(
        (entries) => {
          if (!ctrl.signal.aborted) setFiles(entries);
        },
        (e: unknown) => {
          if (!ctrl.signal.aborted) setFiles(e instanceof Error ? e.message : String(e));
        },
      );
    return () => ctrl.abort();
  }, [path, item.hash]);
  const body = commitMessageBody(item.subject, item.message);
  return (
    <div>
      <div className="space-y-3 p-4">
        <h2 className="text-sm font-semibold break-words">{item.subject}</h2>
        <div className="flex flex-wrap gap-1">
          <Button variant="outline" size="xs" onClick={() => view(Array.isArray(files) ? files : undefined)}>
            <FileDiff className="size-3.5" />
            打开差异
          </Button>
          {commitActions.map((action) => (
            <Button
              key={action}
              variant="outline"
              size="xs"
              disabled={disabled || !canApplyToCommit(action, item)}
              onClick={() => request(action)}
            >
              {actionNames[action]}
            </Button>
          ))}
        </div>
        {item.parents.length > 1 && <p className="text-muted-foreground px-2 py-1 text-xs">无法在此处拣选或撤销合并提交</p>}
        {body && <p className="text-xs break-words whitespace-pre-wrap">{body}</p>}
        <div className="text-muted-foreground text-xs">
          <div>
            {item.author}
            {item.authorEmail ? ' <' + item.authorEmail + '>' : ''}
          </div>
          <div>{commitTime(item)}</div>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <span className="font-mono text-[11px] break-all">{item.hash}</span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="复制提交哈希"
            onClick={() => copyTextToClipboard(item.hash)}
          >
            <Copy className="size-3.5" />
          </Button>
        </div>
        {!!item.parents.length && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">父提交</span>
            {item.parents.map((id) => (
              <Button key={id} size="xs" variant="ghost" onClick={() => reveal(id)}>
                <span className="font-mono text-[11px]">{id.slice(0, 7)}</span>
              </Button>
            ))}
          </div>
        )}
      </div>
      <div className="text-muted-foreground border-t px-4 py-2 text-[11px] font-semibold tracking-wider uppercase">文件</div>
      <div className="border-border/60 bg-muted/20 border-l">
        <CommitFiles item={item} groupId={groupId} files={files} />
      </div>
    </div>
  );
}
