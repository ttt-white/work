import { useCallback, useContext, useRef, useState } from 'react';
import { AppService, type GitHistoryRef, type GitGraphAction } from '@/mygo';
import { useShell } from '@/chat/store';
import { useGitRead } from '@/chat/features/source-control/lib/use-git-read';
import { WorktreeCatalogContext } from '@/chat/features/workspace/lib/use-worktree-catalog';
import { Button } from '@/chat/ui/button';
import { Input } from '@/chat/ui/input';
import { Checkbox } from '@/chat/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/chat/ui/dialog';

export type BranchDeletionProps = {
  path: string;
  head: string;
  current: string;
  workspaces: ReadonlyMap<string, unknown>;
  disabled: boolean;
  allowForce: boolean;
  refresh: () => void;
};
export function branchProtection(id: string, current: string, workspaces: ReadonlyMap<string, unknown>) {
  if (id.startsWith('refs/remotes/')) {
    const branch = id.slice('refs/remotes/'.length).split('/').slice(1).join('/');
    if (branch === 'main' || branch === 'master') return '主分支';
    if ('refs/heads/' + branch === current) return '当前分支';
    return '';
  }
  return id === current ? '当前分支' : workspaces.has(id) ? '工作树占用' : '';
}
const limit = 100;
export function BranchDeletion({
  path,
  head,
  current,
  workspaces,
  disabled,
  refresh,
  initial,
  remote,
  allowForce,
  query,
  close,
  deleted,
}: BranchDeletionProps & {
  initial: GitHistoryRef | null;
  remote: boolean;
  query: string;
  close: () => void;
  deleted: (ids: Set<string>) => void;
}) {
  const { actions, shell } = useShell();
  const kind = remote ? '远程分支' : '本地分支';
  const catalog = useContext(WorktreeCatalogContext);
  const [term, setTerm] = useState(query);
  const [selection, select] = useState(() => new Map(initial ? [[initial.id, initial]] : []));
  const [confirm, setConfirm] = useState(!!initial);
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const applying = useRef(false);
  const [failure, setFailure] = useState('');
  const [retry, reload] = useState(0);
  const [identity] = useState(() => ({ head, branch: shell.workspace.branch, detached: shell.workspace.detached }));
  const stale =
    path !== shell.workspace.path ||
    head !== identity.head ||
    identity.branch !== shell.workspace.branch ||
    identity.detached !== shell.workspace.detached;
  const locked = disabled || busy || stale;
  const refs = useGitRead(
    !initial && !confirm,
    useCallback(
      (signal: AbortSignal) =>
        AppService.gitHistoryRefs
          .with({ signal })(path, '')
          .then((rows) => rows.filter((r) => r.id.startsWith(remote ? 'refs/remotes/' : 'refs/heads/'))),
      [path, remote],
    ),
    retry,
  );
  const keyword = term.trim().toLowerCase();
  const rows = (refs.value ?? []).filter((r) => r.name.toLowerCase().includes(keyword));
  const available = rows.filter((r) => !branchProtection(r.id, current, workspaces));
  const picked = available.filter((r) => selection.has(r.id)).length;
  const all = available.length > 0 && picked === available.length;
  const tooMany = selection.size + available.length - picked > limit;
  function toggle(items: GitHistoryRef[], checked: boolean) {
    const next = new Map(selection);
    for (const ref of items)
      if (checked) next.set(ref.id, ref);
      else next.delete(ref.id);
    if (next.size <= limit) select(next);
  }
  const preview = useGitRead(
    confirm && !stale,
    useCallback(
      (signal: AbortSignal) => {
        const branches = [...selection.values()];
        const single = !remote && branches.length === 1 ? branches[0] : undefined;
        const request: GitGraphAction = {
          ...identity,
          action: remote
            ? force
              ? 'remote-branches-force-delete'
              : 'remote-branches-delete'
            : single
              ? 'branch-delete'
              : 'branches-delete',
          hash: single?.revision ?? '',
          ref: single?.id ?? '',
          ...(single ? {} : { branches }),
          name: '',
          message: '',
          repository: '',
          steps: [],
        };
        return AppService.previewGitGraphAction.with({ signal })(path, request);
      },
      [identity, path, selection, remote, force],
    ),
    retry,
  );
  async function apply() {
    if (!preview.value || locked || applying.current || failure) return;
    applying.current = true;
    setBusy(true);
    try {
      const ok = await actions.applyGitGraphAction(path, preview.value.token);
      catalog?.refresh();
      if (ok) {
        deleted(new Set(selection.keys()));
        close();
      } else {
        setFailure('操作未完成，请核对分支列表并重新预览。');
        refresh();
      }
    } finally {
      applying.current = false;
      setBusy(false);
    }
  }
  const error = stale ? '工作树或 HEAD 已变化，请关闭后重新选择。' : failure || (confirm ? preview.error : refs.error);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !applying.current) close();
      }}
    >
      <DialogContent className="max-w-md gap-3" showClose={!busy}>
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold">{(confirm ? '确认删除' : '批量删除') + kind}</DialogTitle>
          <DialogDescription className="text-muted-foreground text-xs leading-5">
            {remote
              ? '将从服务器删除分支，影响所有协作者。每次限同一远程仓库，默认仅删除已合入当前 HEAD 的分支。本地分支和标签会保留。'
              : '只删除已合入当前 HEAD 的本地分支，不影响远程分支和标签。'}
            {!confirm && '每次最多选择 100 个。'}
          </DialogDescription>
        </DialogHeader>
        {confirm ? (
          <>
            {remote && preview.value && (
              <p className="text-destructive text-xs font-medium wrap-anywhere">{preview.value.summary}</p>
            )}
            <ul className="scrollbar-sleek max-h-60 overflow-y-auto rounded-md border p-2 text-xs">
              {[...selection.values()].map((ref) => (
                <li key={ref.id} className="flex items-start gap-2 px-1 py-1">
                  <span className="min-w-0 flex-1 wrap-anywhere">{ref.name}</span>
                  <code className="text-muted-foreground" title={ref.revision}>
                    {ref.revision.slice(0, 8)}
                  </code>
                </li>
              ))}
            </ul>
            {remote && allowForce && (
              <div className="space-y-1 text-xs">
                <label className="flex items-center gap-2 font-medium">
                  <Checkbox
                    checked={force}
                    disabled={locked || !!failure}
                    onCheckedChange={(checked) => setForce(checked === true)}
                  />
                  强制删除未合并的远程分支
                </label>
                {force && (
                  <p className="text-destructive pl-6 leading-5">分支独有的提交可能丢失。仍会保护默认分支并核对远程提交。</p>
                )}
              </div>
            )}
            {preview.loading && (
              <p className="text-muted-foreground text-xs" role="status">
                正在检查合并状态和工作树…
              </p>
            )}
            {preview.value?.recovery && (
              <p className="text-muted-foreground text-xs leading-5 wrap-anywhere">
                删除前将为{selection.size === 1 ? '该分支' : '当前 HEAD'}创建恢复分支 <code>{preview.value.recovery}</code>。
                {selection.size > 1 && '恢复分支保留提交历史，不保留各分支名称。'}
              </p>
            )}
          </>
        ) : (
          <>
            <Input
              density="compact"
              aria-label={'搜索' + kind}
              placeholder={'搜索' + kind}
              value={term}
              onChange={(e) => setTerm(e.target.value)}
            />
            <div className="flex items-center justify-between gap-2 text-xs">
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={all ? true : picked ? 'indeterminate' : false}
                  disabled={!available.length || tooMany}
                  onCheckedChange={(v) => toggle(available, v === true)}
                />
                全选当前结果
              </label>
              <Button size="xs" variant="ghost-muted" disabled={!selection.size} onClick={() => select(new Map())}>
                清空已选 ({selection.size})
              </Button>
            </div>
            {tooMany && <p className="text-muted-foreground text-xs">超过 100 个分支，请缩小搜索范围或逐项选择。</p>}
            <div className="scrollbar-sleek max-h-[min(42vh,20rem)] min-h-12 overflow-y-auto rounded-md border p-1 text-xs">
              {rows.map((ref) => {
                const reason = branchProtection(ref.id, current, workspaces);
                const checked = selection.has(ref.id);
                return (
                  <label key={ref.id} className="hover:bg-accent flex items-center gap-2 rounded px-2 py-2">
                    <Checkbox
                      aria-label={'选择分支 ' + ref.name}
                      checked={checked}
                      disabled={!checked && (!!reason || selection.size >= limit)}
                      onCheckedChange={(v) => toggle([ref], v === true)}
                    />
                    <span title={ref.name} className="min-w-0 flex-1 truncate">
                      {ref.name}
                    </span>
                    <span className="text-muted-foreground shrink-0 whitespace-nowrap">{reason || ref.revision.slice(0, 8)}</span>
                  </label>
                );
              })}
              {!rows.length && (
                <p className="text-muted-foreground p-3 text-center">{refs.loading ? '正在加载…' : '没有匹配的' + kind}</p>
              )}
            </div>
          </>
        )}
        {error && (
          <p role="alert" className="text-destructive text-xs leading-5 wrap-anywhere">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button size="sm" variant="outline" disabled={busy} onClick={close}>
            取消
          </Button>
          {confirm && !initial && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || stale}
              onClick={() => {
                if (failure || preview.error) select(new Map());
                setFailure('');
                setForce(false);
                setConfirm(false);
              }}
            >
              返回选择
            </Button>
          )}
          {error && !stale && !failure ? (
            <Button size="sm" variant="outline" onClick={() => reload((v) => v + 1)}>
              重试
            </Button>
          ) : confirm ? (
            <Button
              size="sm"
              variant="destructive"
              disabled={locked || !preview.value?.token || !!failure}
              onClick={() => void apply()}
            >
              {busy
                ? '正在删除…'
                : (force ? '确认强制删除 (' : remote ? '确认删除远程分支 (' : '确认删除 (') + selection.size + ')'}
            </Button>
          ) : (
            <Button size="sm" disabled={locked || !selection.size || refs.loading} onClick={() => setConfirm(true)}>
              预览删除 ({selection.size})
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
