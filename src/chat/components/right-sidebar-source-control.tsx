import { titleOnOverflow } from '@/chat/lib/title-on-overflow';
import { NotesShelf } from './source-control-notes';
import { useReviewNotes } from '@/chat/lib/use-review-notes';
import { MessageSquare } from 'lucide-react';
import { ResolveConflicts } from './source-control-recovery';
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  ChevronDown,
  CircleAlert,
  Copy,
  ExternalLink,
  Eye,
  FileCheck,
  FileText,
  FileX,
  FolderOpen,
  Loader2,
} from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { AppService, type FileChange, type GitChangeAction } from '@/mygo';
import { useShell, type WorkbenchNode } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';
import {
  changeRows,
  commitView,
  fileChangeKey,
  groupChanges,
  gitViewKey,
  refLabel,
  selectedChangeRange,
  type GitView,
  type ChangeArea,
} from '@/chat/lib/git-review';
import { conflictActions, type ChangeScope } from '@/chat/lib/source-control';
import { useSourceControlOrder } from '@/chat/lib/use-source-control-settings';
import { fileName, fileParent, isMarkdown } from '@/chat/lib/workspace-files';
import { IS_MAC } from '@/chat/lib/workbench-shortcuts';
import { shortcutAction } from '@/chat/lib/keyboard-bindings';
import { ContextMenu, copyTextToClipboard, type ContextMenuState, type ContextMenuItem } from './context-menu';
import { FileTypeIcon } from './file-type-icon';
import { useFileOpenIn } from './workspace-open-in';
import { GitChangeDialog } from './git-change-dialog';
import { OperationRow } from './source-control-operation';
import { SourceBranchHeader } from './source-control-branch';
import { GitHubSourceBar } from './github-pulls';
import { ScopeBar, useChangeList } from './source-control-scope';
import { CommitArea } from './source-control-commit';
import { BatchActions, EntryActions, SelectionBar, overlay } from './source-control-actions';

const revealLabel = IS_MAC
  ? '在 Finder 中显示'
  : /Windows/.test(navigator.userAgent)
    ? '在文件资源管理器中显示'
    : '在文件管理器中显示';
const statusCodes: Record<string, string> = {
  untracked: 'U',
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  'type-changed': 'M',
};
const conflicts: Record<string, string> = {
  UU: '双方均已修改',
  AA: '双方均已添加',
  DD: '双方均已删除',
  DU: '我方已删除',
  UD: '对方已删除',
  AU: '我方已添加',
  UA: '对方已添加',
};
type Area = ChangeArea | 'committed' | 'commit';
const labels: Record<Area, string> = {
  changes: '更改',
  staged: '已暂存',
  conflicts: '冲突',
  committed: '已提交',
  commit: '文件',
};
const fullPath = (root: string, path: string) =>
  root.replace(/[\\/]+$/, '') + (root.includes('\\') ? '\\' + path.replaceAll('/', '\\') : '/' + path);

export function DiffLineCounts({ added = 0, removed = 0 }: { added?: number; removed?: number }) {
  if (!added && !removed) return null;
  return (
    <span className="inline-flex shrink-0 gap-1 text-[11px] tabular-nums" aria-label={`新增 ${added} 行，删除 ${removed} 行`}>
      {added > 0 && <span className="text-[color:var(--git-decoration-added)]">+{added}</span>}
      {removed > 0 && <span className="text-[color:var(--git-decoration-deleted)]">-{removed}</span>}
    </span>
  );
}
function activeChange(node: WorkbenchNode, id: string): string | undefined {
  if (node.kind === 'split') return activeChange(node.first, id) ?? activeChange(node.second, id);
  if (node.group.id !== id) return;
  const tab = node.group.tabs.find((row) => row.id === node.group.activeTabId);
  if (tab?.kind === 'file') return tab.gitView ? gitViewKey(tab.gitView) : tab.path;
  return;
}
function Empty({ heading, detail }: { heading: string; detail?: string }) {
  return (
    <div role="status" className="px-4 py-6 wrap-anywhere">
      <div className="text-foreground text-sm font-medium">{heading}</div>
      {detail && <div className="text-muted-foreground mt-1 text-xs">{detail}</div>}
    </div>
  );
}

export function RightSourceControlPanel({
  repository,
  scope,
  setScope,
  reveal,
}: {
  repository: string;
  scope: ChangeScope;
  setScope: (scope: ChangeScope) => void;
  reveal: (file: string) => void;
}) {
  const { shell, actions } = useShell();
  const { workspace } = shell;
  const git = !!(workspace.path && workspace.branch && !workspace.gitWarning);
  const model = useChangeList(scope, git, repository);
  const { groups: noteGroups } = useReviewNotes();
  const { comparison, tree, entries } = model;
  const [{ stagedFirst }] = useSourceControlOrder();
  const openIn = useFileOpenIn();
  const root = useRef<HTMLDivElement>(null);
  const [query, filter] = useState('');
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [selected, setSelected] = useState<string[]>([]);
  const [anchor, setAnchor] = useState('');
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [pending, setPending] = useState<GitChangeAction | null>(null);
  const current = activeChange(shell.root, shell.activeGroupId);
  const disabled = !isMyGo() || !git || shell.workspaceBusy || shell.workspaceDetailsBusy || shell.gitBusy;
  const changes = workspace.changes;
  const tooLong = query.length > 2048 || new TextEncoder().encode(query).length > 2048;
  const term = tooLong ? '' : query.trim().toLowerCase().normalize('NFC');
  const filtering = !!term || tooLong;
  const conflict = changes.some((entry) => entry.status === 'conflicted');
  const files = useMemo(() => new Set(workspace.files), [workspace.files]);
  const deleted = useMemo(
    () => new Set(changes.filter((c) => !c.staged && c.status === 'deleted').map((c) => c.path)),
    [changes],
  );
  const sections = useMemo(() => {
    const groups: { area: Area; items: FileChange[] }[] =
      typeof scope === 'object' || tooLong ? [] : groupChanges(changes, term, stagedFirst);
    const history = tooLong ? [] : entries.filter((entry) => entry.path.toLowerCase().normalize('NFC').includes(term));
    if (history.length || (typeof scope === 'object' && !filtering))
      groups.push({ area: typeof scope === 'object' ? 'commit' : 'committed', items: history });
    return groups.map((group) => ({
      ...group,
      rows: collapsed.has(group.area) ? [] : changeRows(group.area, group.items, tree, collapsed),
    }));
  }, [changes, scope, term, stagedFirst, entries, tooLong, filtering, collapsed, tree]);
  const visible = useMemo(
    () =>
      sections.flatMap(({ rows, area }) =>
        area === 'committed' || area === 'commit' ? [] : rows.flatMap((row) => (row.kind === 'file' ? [row.change] : [])),
      ),
    [sections],
  );
  const selection = useMemo(() => visible.filter((entry) => selected.includes(fileChangeKey(entry))), [selected, visible]);
  if (selection.length !== selected.length) setSelected(selection.map(fileChangeKey));
  const clear = () => {
    setSelected([]);
    setAnchor('');
  };
  useEffect(() => {
    if (!selected.length || pending || menu) return;
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !root.current?.contains(e.target)) clear();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) clear();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }, [selected.length, pending, menu]);
  function toggle(key: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }
  async function stage(items: FileChange[], next: boolean) {
    if (disabled || !items.length) return;
    if (await actions.stageSelectedChanges(items, next)) clear();
  }
  const controls = { disabled, confirm: setPending, stage };
  function viewFor(area: Area, entry?: FileChange): GitView {
    const path = entry ? { path: entry.path, ...(entry.oldPath ? { oldPath: entry.oldPath } : {}) } : {};
    if (area === 'committed') return { kind: 'branch', base: comparison?.base ?? '', ...path };
    if (area === 'commit' && typeof scope === 'object') return { ...commitView(scope, entry ? undefined : entries), ...path };
    if (entry) return { kind: 'file', path: entry.path, staged: entry.staged };
    return area === 'conflicts' ? { kind: 'changes', conflicts: true } : { kind: 'changes', staged: area === 'staged' };
  }
  function select(e: MouseEvent, view: GitView) {
    const key = gitViewKey(view);
    if (e.altKey) {
      clear();
      actions.openGitView(view, 'split');
      return;
    }
    if (view.kind === 'file') {
      if (e.shiftKey) {
        const range = selectedChangeRange(visible.map(fileChangeKey), anchor, key);
        if (range.length) {
          setSelected(range);
          return;
        }
      } else if (IS_MAC ? e.metaKey : e.ctrlKey) {
        if (!selected.includes(key)) setAnchor(key);
        setSelected((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
        return;
      }
      setSelected([]);
      setAnchor(key);
    }
    actions.openGitView(view, e.detail > 1 ? 'permanent' : 'preview');
  }
  function context(e: MouseEvent, entry: FileChange, view: GitView, available: boolean) {
    e.preventDefault();
    e.stopPropagation();
    const key = gitViewKey(view);
    if (view.kind === 'file' && !selected.includes(key)) {
      setSelected([key]);
      setAnchor(key);
    }
    const path = entry.path;
    const resolutions = conflictActions(entry, available);
    const items: ContextMenuItem[] = [
      { id: 'view', label: '查看', icon: <Eye />, onSelect: () => actions.openGitView(view, 'preview') },
    ];
    if (available && isMarkdown(path))
      items.push({
        id: 'markdown',
        label: '打开 Markdown 预览',
        icon: <FileText />,
        onSelect: () => actions.openMarkdownPreview(path),
      });
    if (resolutions.length) {
      items.push({ id: 'resolve-sep', kind: 'separator' });
      for (const { operation, label } of resolutions)
        items.push({
          id: operation,
          label,
          icon: operation === 'keep-deletion' ? <FileX /> : <FileCheck />,
          disabled: disabled || shell.workspaceLocked,
          onSelect: () => setPending({ operation, entries: [entry] }),
        });
    }
    items.push(
      { id: 'copy-sep', kind: 'separator' },
      { id: 'copy-path', icon: <Copy />, label: '复制路径', onSelect: () => copyTextToClipboard(fullPath(workspace.path, path)) },
      { id: 'relative', icon: <Copy />, label: '复制相对路径', onSelect: () => copyTextToClipboard(path) },
      { id: 'open-sep', kind: 'separator' },
      openIn(path, available),
      {
        id: 'reveal',
        label: revealLabel,
        icon: <ExternalLink />,
        disabled: !available || !isMyGo(),
        onSelect: () =>
          void AppService.revealWorkspaceItem(workspace.path, path).catch((e) =>
            actions.notifyToast(e instanceof Error ? e.message : '无法显示文件'),
          ),
      },
      { id: 'explorer-sep', kind: 'separator' },
      { id: 'explorer', label: '在文件资源管理器中打开', icon: <FolderOpen />, onSelect: () => reveal(path) },
    );
    setMenu({ x: e.clientX, y: e.clientY, width: 208, label: path + ' 更改菜单', items });
  }
  function renderEntry(area: Area, entry: FileChange, depth: number) {
    const view = viewFor(area, entry),
      key = gitViewKey(view);
    const path = entry.path,
      dir = fileParent(path);
    const pathHint = entry.oldPath ? entry.oldPath + ' → ' + path : tree && dir ? path : undefined;
    const available = entry.status !== 'deleted' && !deleted.has(path) && files.has(path);
    const active = current === key || current === path;
    const count = noteGroups.get(path)?.length ?? 0;
    const unresolved = entry.status === 'conflicted';
    const color = unresolved
      ? 'var(--destructive)'
      : `var(--git-decoration-${entry.status === 'type-changed' ? 'modified' : entry.status})`;
    return (
      <div
        key={key}
        className={cn(
          'group relative mx-1 flex min-h-[26px] cursor-pointer items-center gap-1 rounded-sm py-1 pr-2 transition-colors',
          active ? 'bg-(--work-active)' : 'hover:bg-(--work-hover)',
          !active && selected.includes(key) && 'bg-accent/60',
        )}
        data-source-control-path={path}
        data-source-control-area={
          view.kind !== 'file' ? 'branch' : entry.staged ? 'staged' : entry.status === 'untracked' ? 'untracked' : 'unstaged'
        }
        data-current={active || undefined}
        data-selected={selected.includes(key) || undefined}
        style={{ paddingLeft: 16 + depth * 12 }}
        onContextMenu={(e) => context(e, entry, view, available)}
        draggable={!unresolved || available}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'copy';
          e.dataTransfer.setData('text/plain', fullPath(workspace.path, path));
        }}
      >
        <Button
          variant="plain"
          type="button"
          data-source-control-open=""
          className="focus-visible:ring-ring flex min-w-0 flex-1 items-center gap-1 text-left text-[13px] leading-[18px] outline-none focus-visible:ring-1"
          onClick={(e) => select(e, view)}
          title={pathHint}
          aria-pressed={view.kind === 'file' ? selected.includes(key) : undefined}
        >
          <FileTypeIcon path={path} className="size-3.5 shrink-0" style={{ color }} />
          <span className="min-w-0 flex-1">
            <span className="text-foreground block truncate" ref={titleOnOverflow(pathHint ? undefined : path)}>
              {fileName(path)}
              {!tree && dir && <span className="text-muted-foreground ml-1.5 text-[11px]">{dir}</span>}
            </span>
            {unresolved && (
              <span className="text-muted-foreground block truncate text-[11px]">
                {conflicts[entry.conflict ?? ''] ?? '冲突'}
              </span>
            )}
          </span>
        </Button>
        {count > 0 && (
          <span className="text-muted-foreground flex shrink-0 items-center gap-0.5 text-[10px]">
            <MessageSquare className="size-3" />
            <span className="tabular-nums">{count}</span>
          </span>
        )}
        {unresolved ? (
          <CircleAlert className="text-destructive size-3.5 shrink-0" aria-label="冲突" />
        ) : (
          <>
            <DiffLineCounts added={entry.added} removed={entry.removed} />
            <span className="w-4 shrink-0 text-center text-[10px] font-bold" style={{ color }}>
              {statusCodes[entry.status]}
            </span>
          </>
        )}
        {view.kind === 'file' && <EntryActions {...controls} entry={entry} available={available} />}
      </div>
    );
  }
  if (!workspace.path) return <Empty heading="选择一个工作区以查看更改" />;
  if (!git) return <Empty heading={workspace.branch ? workspace.gitWarning : '源代码管理仅适用于 Git 存储库'} />;
  const empty = scope === 'all' && !!comparison && !changes.length && !comparison.entries.length;
  const staged = changes.some((c) => c.staged);
  const canCommit =
    !workspace.operation && !disabled && staged && !!shell.commitDraft.trim() && !conflict && typeof scope === 'string';
  return (
    <div
      ref={root}
      className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      data-source-control-panel=""
      onKeyDown={(e) => {
        if (e.defaultPrevented || e.nativeEvent.isComposing || e.repeat || pending || menu) return;
        if (canCommit && shortcutAction(e.nativeEvent) === 'commit') {
          e.preventDefault();
          e.stopPropagation();
          void actions.commitChanges(shell.commitDraft, workspace);
        }
      }}
    >
      {workspace.operation ? (
        <OperationRow
          key={JSON.stringify([repository, workspace.path, workspace.operation.identity])}
          repository={repository}
          operation={workspace.operation}
          disabled={disabled}
          unresolved={conflict}
        />
      ) : (
        <SourceBranchHeader comparison={comparison} error={model.error} retry={model.retry} loading={!comparison} />
      )}
      <GitHubSourceBar path={repository} branch={workspace.branch} detached={workspace.detached} />
      <NotesShelf comparison={comparison} />
      <div
        className="scrollbar-sleek relative flex min-h-0 flex-1 flex-col overflow-auto pt-1 [overflow-anchor:none] [&>*]:shrink-0 [&>[data-file-list-header]~*_*]:scroll-mt-[38px]"
        data-right-sidebar-panel-card-body=""
      >
        {conflict && !workspace.operation && (
          <ResolveConflicts
            key={JSON.stringify([workspace.path, workspace.indexVersion])}
            summary
            repository={repository}
            disabled={disabled}
          />
        )}
        {empty && !filtering && <Empty heading="没有更改" detail={`没有领先于 ${refLabel(comparison.base) || '基础'} 的更改`} />}
        {typeof scope === 'string' && !workspace.operation && !conflict && (
          <CommitArea
            key={JSON.stringify([repository, workspace.path, workspace.branch])}
            repository={repository}
            disabled={disabled}
            staged={staged}
            canCommit={canCommit}
            comparison={comparison}
            rebaseBase={model.base || comparison?.defaultBase || ''}
            showComposer={!empty}
          />
        )}
        <ScopeBar
          model={model}
          scope={scope}
          setScope={(next) => {
            clear();
            setScope(next);
          }}
          query={query}
          setQuery={(next) => {
            clear();
            filter(next);
          }}
        />
        {tooLong ? (
          <Empty heading="搜索文本过大" detail="使用较短的文件筛选器" />
        ) : filtering && !sections.length && !model.loading && !model.filesError ? (
          <Empty heading="没有匹配的文件" detail={`没有更改的文件匹配“${query}”`} />
        ) : null}
        {!filtering && scope === 'uncommitted' && !changes.length && (
          <div className="text-muted-foreground px-4 py-3 text-xs">没有未提交的更改</div>
        )}
        {model.loading && (
          <div role="status" className="text-muted-foreground flex items-center gap-1 px-4 py-3 text-xs">
            <Loader2 className="size-3 animate-spin" />
            正在加载文件…
          </div>
        )}
        {model.filesError && (
          <div role="alert" className="text-muted-foreground flex items-center gap-2 px-4 py-3 text-xs">
            <span className="min-w-0 flex-1 truncate" title={model.filesError}>
              无法加载文件
            </span>
            <Button size="xs" variant="ghost" onClick={model.retry}>
              重试
            </Button>
          </div>
        )}
        {sections.map(({ area, items, rows }) => {
          const branch = area === 'committed' || area === 'commit';
          const editable = !branch && area !== 'conflicts' && !filtering;
          return (
            <section key={area} data-change-section={area}>
              <div className="pt-3 pr-3 pb-1 pl-1">
                <div className="group/section hover:bg-accent hover:text-accent-foreground flex items-center gap-x-1 rounded-md pr-1">
                  <Button
                    variant="plain"
                    type="button"
                    className="text-foreground/70 group-hover/section:text-accent-foreground flex h-6 min-w-0 flex-1 items-center gap-1 px-2 text-left text-xs font-medium"
                    aria-expanded={!collapsed.has(area)}
                    onClick={() => toggle(area)}
                  >
                    <span className="min-w-0 truncate">{labels[area]}</span>
                    <span className="shrink-0 text-[11px] font-medium tabular-nums">{items.length}</span>
                    <ChevronDown className={cn('size-3.5 shrink-0 transition-transform', collapsed.has(area) && '-rotate-90')} />
                  </Button>
                  <div className="ml-auto flex shrink-0 items-center">
                    {editable && <BatchActions {...controls} entries={items} />}
                    {items.length > 0 && (
                      <Button
                        type="button"
                        variant="ghost-muted"
                        size="xs"
                        className="px-1.5"
                        onClick={() => actions.openGitView(viewFor(area))}
                      >
                        查看全部
                      </Button>
                    )}
                  </div>
                </div>
              </div>
              {rows.map((row) =>
                row.kind === 'file' ? (
                  renderEntry(area, row.change, row.depth)
                ) : (
                  <div
                    key={row.key}
                    className="group text-muted-foreground hover:bg-accent/40 hover:text-foreground relative flex w-full items-center gap-1 py-1 pr-3 text-xs transition-colors"
                    style={{ paddingLeft: 8 + row.depth * 12 }}
                  >
                    <Button
                      variant="plain"
                      type="button"
                      className="flex min-w-0 flex-1 items-center gap-1 text-left"
                      aria-expanded={!row.collapsed}
                      onClick={() => toggle(row.key)}
                    >
                      <ChevronDown className={cn('size-3 shrink-0 transition-transform', row.collapsed && '-rotate-90')} />
                      <FileTypeIcon path={row.name} directory open={!row.collapsed} className="size-3" />
                      <span className="min-w-0 flex-1 truncate">{row.name}</span>
                    </Button>
                    <span className="text-muted-foreground/80 w-4 shrink-0 text-center text-[10px] font-bold tabular-nums">
                      {row.items.length}
                    </span>
                    {editable && (
                      <div className={overlay}>
                        <BatchActions {...controls} directory entries={row.items} />
                      </div>
                    )}
                  </div>
                ),
              )}
            </section>
          );
        })}
      </div>
      {selection.length > 0 && (
        <SelectionBar entries={selection} disabled={disabled} clear={clear} stage={(items, next) => void stage(items, next)} />
      )}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      {pending && (
        <GitChangeDialog
          action={pending}
          close={() => {
            setPending(null);
            clear();
          }}
        />
      )}
    </div>
  );
}
