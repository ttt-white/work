import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  AppService,
  type GitGraphAction,
  type GitGraphPreview,
  type WorkspaceCommit,
  type GitHistoryRef,
  type GitReferenceRecord,
} from '@/mygo';
import { useShell } from '@/chat/store';
import { useGitRead } from '@/chat/features/source-control/lib/use-git-read';
import { WorktreeCatalogContext } from '@/chat/features/workspace/lib/use-worktree-catalog';
import { shortDate } from '@/chat/features/git-graph/lib/git-graph-tools';
import { Button } from '@/chat/ui/button';
import { Input } from '@/chat/ui/input';
import { Textarea } from '@/chat/ui/textarea';
import { SearchPicker } from '@/chat/ui/search-picker';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/chat/ui/dialog';
import { GraphSteps } from './git-graph-steps';

const sections = ['标签', '工作树', '储藏', 'Reflog', '分支', '批量拣选', '交互式变基', '二分定位'] as const;
type Section = (typeof sections)[number];
type Props = {
  root: string;
  repository: string;
  groupId: string;
  item: WorkspaceCommit | null;
  head: string;
  items: WorkspaceCommit[];
  disabled: boolean;
  close: () => void;
  refresh: () => void;
};
type Request = Pick<GitGraphAction, 'action'> & Partial<Pick<GitGraphAction, 'hash' | 'ref' | 'name' | 'message' | 'steps'>>;
type Controls = {
  root: string;
  disabled: boolean;
  preview: (input: Request) => void;
  open: (hash: string, base?: string) => void;
};
function Records({ root, stash, disabled, preview, open, refs }: { stash: boolean; refs: GitHistoryRef[] } & Controls) {
  const [ref, setRef] = useState('HEAD');
  const [offset, setOffset] = useState(0);
  const [message, setMessage] = useState('');
  const load = useCallback(
    (signal: AbortSignal) =>
      stash ? AppService.gitStashes.with({ signal })(root, offset) : AppService.gitReflog.with({ signal })(root, ref, offset),
    [root, offset, ref, stash],
  );
  const read = useGitRead(true, load, offset);
  const [recover, setRecover] = useState<GitReferenceRecord>();
  const [name, setName] = useState('');
  return (
    <>
      {stash ? (
        <div className="flex items-center gap-2">
          <Input
            density="compact"
            placeholder="储藏说明（可选）"
            aria-label="储藏说明"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
          <Button size="toolbar" disabled={disabled} onClick={() => preview({ action: 'stash-push', message, hash: '' })}>
            储藏已跟踪更改
          </Button>
        </div>
      ) : (
        <SearchPicker
          label="引用记录"
          value={ref}
          items={[
            { id: 'HEAD', label: 'HEAD' },
            ...refs.filter((r) => r.id.startsWith('refs/heads/')).map((r) => ({ id: r.id, label: r.name })),
          ]}
          change={(value) => {
            setRef(value);
            setOffset(0);
            setRecover(undefined);
          }}
          placeholder="搜索分支"
          empty="没有匹配的分支"
        />
      )}
      {read.error && (
        <p role="alert" className="text-destructive">
          {read.error}
        </p>
      )}
      <div className="scrollbar-sleek max-h-72 overflow-y-auto rounded-md border">
        {!read.value?.items.length && (
          <p role="status" className="text-muted-foreground p-3">
            {read.loading ? '正在读取…' : '暂无记录'}
          </p>
        )}
        {read.value?.items.map((record) => (
          <div key={record.selector} className="flex flex-wrap items-center gap-1 border-b p-2 last:border-none">
            <div className="min-w-0 flex-[1_1_12rem]">
              <p className="truncate" title={record.message}>
                {record.message}
              </p>
              <p className="text-muted-foreground mt-1 truncate text-[11px]">
                {record.selector} · {record.hash.slice(0, 8)} · {shortDate(record.time)}
              </p>
            </div>
            <Button size="xs" variant="outline" onClick={() => open(record.hash, stash ? record.parents[0] : undefined)}>
              {stash ? '比较' : '查看提交'}
            </Button>
            {stash ? (
              <>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => preview({ action: 'stash-apply', hash: record.hash, ref: record.selector })}
                >
                  应用
                </Button>
                <Button
                  size="xs"
                  className="text-destructive"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => preview({ action: 'stash-drop', hash: record.hash, ref: record.selector })}
                >
                  删除
                </Button>
              </>
            ) : (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  setRecover(record);
                  setName('recover/' + record.hash.slice(0, 8));
                }}
              >
                恢复为分支
              </Button>
            )}
          </div>
        ))}
      </div>
      <div className="flex items-center justify-end gap-2">
        <Button size="xs" variant="outline" disabled={!offset || read.loading} onClick={() => setOffset(offset - 50)}>
          上一页
        </Button>
        {1 + offset / 50}
        <Button size="xs" variant="outline" disabled={!read.value?.more} onClick={() => setOffset(offset + 50)}>
          下一页
        </Button>
      </div>
      {recover && (
        <div className="flex items-center gap-2">
          <code>{recover.hash.slice(0, 8)}</code>
          <Input density="compact" aria-label="恢复分支名称" value={name} onChange={(e) => setName(e.target.value)} />
          <Button
            size="toolbar"
            disabled={disabled || !name}
            onClick={() => preview({ action: 'recover-branch', hash: recover.hash, name })}
          >
            预览创建恢复分支
          </Button>
        </div>
      )}
    </>
  );
}
function Bisect({ root, disabled, preview, open, base, head }: { base: string; head: string } & Controls) {
  const read = useGitRead(
    true,
    useCallback((signal: AbortSignal) => AppService.gitBisectStatus.with({ signal })(root), [root]),
    head,
  );
  const state = read.value;
  if (read.error)
    return (
      <p role="alert" className="text-destructive">
        {read.error}
      </p>
    );
  if (!state) return <p role="status">正在读取定位状态…</p>;
  if (!state.active)
    return (
      <>
        <p className="text-muted-foreground leading-5">
          把 {base.slice(0, 8)} 视为正常版本，当前 HEAD {head.slice(0, 8)}{' '}
          视为异常版本。检查每次选出的提交，标记结果，逐步缩小范围。当前工作区不会切换版本。
        </p>
        <Button
          size="toolbar"
          className="self-end"
          disabled={disabled || !base || base === head}
          onClick={() => preview({ action: 'bisect-start', hash: base })}
        >
          预览二分定位
        </Button>
      </>
    );
  if (!state.current) return <p role="status">检测到外部二分定位，请在发起操作的终端中完成。</p>;
  const hash = state.firstBad || state.current;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <strong>
          {state.firstBad ? '首个异常提交' : '当前候选'} {hash.slice(0, 8)}
        </strong>
        <Button size="xs" variant="outline" onClick={() => open(hash)}>
          查看提交
        </Button>
      </div>
      <pre className="scrollbar-sleek bg-muted max-h-52 overflow-auto rounded-md p-2 text-[11px] whitespace-pre-wrap">
        {state.log}
      </pre>
      <div className="flex flex-wrap gap-1">
        {(['good', 'bad', 'skip', 'reset'] as const).map(
          (op) =>
            (op === 'reset' || !state.firstBad) && (
              <Button
                key={op}
                size="toolbar"
                variant="outline"
                disabled={disabled}
                onClick={() => preview({ action: 'bisect-' + op, hash: state.current })}
              >
                {{ good: '正常', bad: '异常', skip: '跳过', reset: '结束定位' }[op]}
              </Button>
            ),
        )}
      </div>
    </>
  );
}
function TagDetails({ root, refs }: { root: string; refs: GitHistoryRef[] }) {
  const [id, select] = useState('');
  const tag = useGitRead(
    !!id,
    useCallback((signal: AbortSignal) => AppService.gitTagDetails.with({ signal })(root, id), [root, id]),
    id,
  );
  const tags = refs.filter((ref) => ref.id.startsWith('refs/tags/'));
  if (!tags.length) return null;
  return (
    <div className="flex flex-col gap-2 border-t pt-3">
      <SearchPicker
        label="查看标签详情"
        value={id}
        change={select}
        items={tags.map((ref) => ({ id: ref.id, label: ref.name, detail: ref.revision.slice(0, 8) }))}
        empty="没有匹配的标签"
        placeholder="搜索标签"
      />
      {tag.error && (
        <p role="alert" className="text-destructive">
          {tag.error}
        </p>
      )}
      {tag.value && (
        <div className="bg-muted scrollbar-sleek max-h-44 overflow-y-auto rounded p-2 wrap-anywhere whitespace-pre-wrap">
          {tag.value.annotated ? '附注标签 · ' + tag.value.author + ' · ' + shortDate(tag.value.time) : '轻量标签'} ·{' '}
          {tag.value.hash.slice(0, 8)}
          <p>{tag.value.message}</p>
        </div>
      )}
    </div>
  );
}

export function GraphManagement({ root, repository, groupId, item, head, items, disabled, close, refresh }: Props) {
  const { shell, actions } = useShell();
  const catalog = useContext(WorktreeCatalogContext);
  const [section, setSection] = useState<Section>('标签');
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [ref, setRef] = useState('');
  const [base, setBase] = useState(item?.hash ?? head);
  const [revision, update] = useState(0);
  const [plan, setPlan] = useState<{ result: GitGraphPreview; request: GitGraphAction }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  const read = useGitRead(
    true,
    useCallback((signal: AbortSignal) => AppService.gitHistoryRefs.with({ signal })(root, ''), [root]),
    revision,
  );
  const refs = read.value ?? [];
  const branch = refs.find((row) => row.id === ref);
  const selected = items.find((it) => it.hash === base);
  const locked = disabled || busy || !head || shell.workspace.path !== root;
  async function preview(input: Request) {
    if (locked) return;
    const req: GitGraphAction = {
      hash: base,
      name: '',
      message: '',
      ref: '',
      steps: [],
      head,
      branch: shell.workspace.branch,
      detached: shell.workspace.detached,
      repository,
      ...input,
    };
    current.current?.abort();
    const ctrl = new AbortController();
    current.current = ctrl;
    setBusy(true);
    setError('');
    try {
      const result = await AppService.previewGitGraphAction.with({ signal: ctrl.signal })(root, req);
      if (!ctrl.signal.aborted) setPlan({ request: req, result });
    } catch (e) {
      if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }
  async function apply() {
    if (!plan || locked) return;
    setBusy(true);
    setError('');
    const ok = await actions.applyGitGraphAction(root, plan.result.token);
    setBusy(false);
    setPlan(undefined);
    update((value) => value + 1);
    catalog?.refresh();
    refresh();
    if (!ok) {
      setError('操作未完成，请检查仓库状态并重新预览。');
      return;
    }
    if (!plan.request.action.startsWith('bisect-') || plan.request.action === 'bisect-reset') close();
  }
  const open = (hash: string, left?: string) => {
    close();
    actions.openGitView(
      left ? { kind: 'compare', left, base: left, hash, common: false, mergeBase: left } : { kind: 'commit', hash },
      'permanent',
      groupId,
    );
  };
  const controls = { root, disabled: locked, preview, open };
  const stale =
    plan &&
    (head !== plan.request.head ||
      shell.workspace.branch !== plan.request.branch ||
      shell.workspace.detached !== plan.request.detached);
  const target = ['标签', '工作树', '交互式变基', '二分定位'].includes(section);
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value && !busy) close();
      }}
    >
      <DialogContent className="max-w-2xl gap-3 text-xs" showClose={!busy}>
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold">{plan ? '确认 Git 操作' : '高级 Git 管理'}</DialogTitle>
          <DialogDescription className="text-muted-foreground truncate text-xs" title={root}>
            {shell.workspace.detached ? '分离的 HEAD' : shell.workspace.branch} · {head.slice(0, 8)} · {root}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p className="text-destructive" role="alert">
            {error}
          </p>
        )}
        {plan ? (
          <>
            <p className="font-semibold wrap-anywhere">{plan.result.summary}</p>
            {plan.request.hash && <code className="bg-muted rounded-md p-2 break-all">{plan.request.hash}</code>}
            {!!plan.result.details.length && (
              <ol className="scrollbar-sleek max-h-60 overflow-y-auto rounded-md border p-2">
                {plan.result.details.map((line, i) => (
                  <li key={i} className="py-0.5 wrap-anywhere whitespace-pre-wrap">
                    {line}
                  </li>
                ))}
              </ol>
            )}
            {plan.result.recovery && (
              <p className="text-muted-foreground leading-5">
                操作前将保留恢复分支 <code>{plan.result.recovery}</code>。需要恢复时，在图谱的分支列表中切换到该分支。
              </p>
            )}
            {stale && (
              <p className="text-destructive" role="alert">
                HEAD 或分支已变化，请重新预览。
              </p>
            )}
            <DialogFooter>
              <Button size="toolbar" disabled={busy} variant="outline" onClick={() => setPlan(undefined)}>
                返回修改
              </Button>
              <Button
                size="toolbar"
                variant={
                  ['branch-delete', 'stash-drop', 'rebase', 'rebase-edit'].includes(plan.request.action)
                    ? 'destructive'
                    : 'default'
                }
                disabled={locked || !!stale}
                onClick={() => void apply()}
              >
                {busy ? '正在执行…' : '确认执行'}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <div className="flex flex-wrap gap-1 border-b pb-2">
              {sections.map((key) => (
                <Button
                  key={key}
                  size="toolbar"
                  variant={section === key ? 'secondary' : 'ghost-muted'}
                  aria-pressed={section === key}
                  disabled={busy}
                  onClick={() => {
                    setSection(key);
                    setError('');
                    setName('');
                    setMessage('');
                    setBase(
                      key === '交互式变基' || key === '二分定位'
                        ? item?.hash !== head
                          ? (item?.hash ?? '')
                          : (item.parents[0] ?? '')
                        : (item?.hash ?? head),
                    );
                  }}
                >
                  {key}
                </Button>
              ))}
            </div>
            {read.error && (
              <p role="alert" className="text-destructive">
                {read.error}
              </p>
            )}
            <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
              {target && (
                <label className="flex flex-col gap-1">
                  {section === '交互式变基' ? '基础提交（不包含）' : section === '二分定位' ? '已知正常提交' : '目标提交'}
                  <SearchPicker
                    label="选择提交"
                    value={base}
                    missing={base.slice(0, 8)}
                    change={setBase}
                    placeholder="按标题或哈希搜索"
                    empty="没有匹配的提交"
                    items={items.map((row) => ({ id: row.hash, label: row.hash.slice(0, 8) + ' · ' + row.subject }))}
                  />
                </label>
              )}
              {(section === '标签' || section === '工作树') && (
                <>
                  <Input
                    density="compact"
                    aria-label={section === '标签' ? '标签名称' : '新工作树分支名称'}
                    placeholder={section === '标签' ? '标签名称' : '新工作树分支名称'}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                  {section === '标签' ? (
                    <Textarea
                      aria-label="标签说明"
                      placeholder="标签说明（留空将创建轻量标签）"
                      value={message}
                      onChange={(e) => setMessage(e.target.value)}
                    />
                  ) : (
                    <p className="text-muted-foreground">
                      在仓库旁建立独立工作树，起点为 {selected?.subject ?? base.slice(0, 8)}。当前工作区保持原样。
                    </p>
                  )}
                  <Button
                    className="self-end"
                    size="toolbar"
                    disabled={locked || !base || !name.trim()}
                    onClick={() => void preview({ action: section === '标签' ? 'tag' : 'worktree', name, message })}
                  >
                    预览创建{section}
                  </Button>
                  {section === '标签' && <TagDetails root={root} refs={refs} />}
                </>
              )}
              {(section === '储藏' || section === 'Reflog') && (
                <Records key={section} {...controls} refs={refs} stash={section === '储藏'} />
              )}
              {section === '分支' && (
                <>
                  <SearchPicker
                    label="选择分支"
                    value={ref}
                    change={setRef}
                    placeholder="查找本地或远程分支"
                    empty="没有匹配的分支"
                    items={refs
                      .filter((row) => !row.id.startsWith('refs/tags/'))
                      .map((row) => ({
                        id: row.id,
                        label: row.name,
                        detail: (row.id.startsWith('refs/heads/') ? '本地' : '远程') + ' · ' + row.revision.slice(0, 8),
                      }))}
                  />
                  {branch && (
                    <>
                      <div className="flex flex-wrap gap-2">
                        {(['merge', 'rebase'] as const).map((action) => (
                          <Button
                            key={action}
                            size="toolbar"
                            variant="outline"
                            disabled={locked || ref === 'refs/heads/' + shell.workspace.branch}
                            onClick={() => void preview({ action, ref, hash: branch.revision })}
                          >
                            {action === 'merge' ? '合入当前分支' : '将当前分支变基至此'}
                          </Button>
                        ))}
                        <Button variant="ghost-muted" size="toolbar" onClick={() => open(head, branch.revision)}>
                          查看分支差异
                        </Button>
                      </div>
                      {ref.startsWith('refs/heads/') && (
                        <div className="flex items-center gap-2">
                          <Input
                            density="compact"
                            aria-label="新分支名称"
                            placeholder="新分支名称"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                          />
                          <Button
                            variant="outline"
                            size="toolbar"
                            disabled={locked || !name}
                            onClick={() => void preview({ action: 'branch-rename', ref, hash: branch.revision, name })}
                          >
                            重命名
                          </Button>
                          <Button
                            size="toolbar"
                            variant="ghost"
                            className="text-destructive"
                            disabled={locked || ref === 'refs/heads/' + shell.workspace.branch}
                            onClick={() => void preview({ action: 'branch-delete', ref, hash: branch.revision })}
                          >
                            删除已合并分支
                          </Button>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}
              {(section === '交互式变基' || section === '批量拣选') && (
                <GraphSteps
                  key={section + base + head}
                  root={root}
                  base={base}
                  head={head}
                  disabled={locked}
                  items={items}
                  edit={section === '交互式变基'}
                  preview={(steps) =>
                    void preview({
                      action: section === '交互式变基' ? 'rebase-edit' : 'pick-many',
                      hash: section === '交互式变基' ? base : '',
                      steps,
                    })
                  }
                />
              )}
              {section === '二分定位' && <Bisect key={revision} {...controls} base={base} head={head} />}
            </fieldset>
            {busy && (
              <p role="status" className="text-muted-foreground">
                正在核对工作区与操作范围…
              </p>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
