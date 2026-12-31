import { Input } from '@/chat/ui/input';
import { SelectField } from '@/chat/ui/select';
import { WorkspaceNameField } from './workspace-name-field';
import type { PickedBranch } from '@/chat/features/workspace/lib/worktree-naming';
import { readSidebarPreference } from '@/chat/shared/lib/use-sidebar-preferences';
import { basePreferenceKey, baseSetting } from '@/chat/features/source-control/lib/use-source-control-settings';
import { branchOptions } from '@/chat/features/source-control/lib/source-control';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/chat/ui/dialog';
import { useState } from 'react';
import { ArrowDown, ArrowUp, GitBranch, Plus, Settings, Trash2 } from 'lucide-react';
import type { WorkspaceColumn, WorkspaceStatus } from '@/mygo';
import { newColumn, removalIssue, type BoardCard } from '@/chat/features/workspace/lib/workspace-board';
import { ColumnAppearance } from './workspace-column-picker';
import { columnVisual } from './workspace-column-appearance';
import { Checkbox } from '@/chat/ui/checkbox';
import { Button } from '@/chat/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import type { WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';
import type { WorktreeCreationAnchor } from '@/chat/features/workspace/lib/worktree-creation';
import { WorktreePopover } from './worktree-popover';

export function BoardSettings({ catalog }: { catalog: WorktreeCatalog }) {
  const { columns, updateColumns, columnError } = catalog;
  const disabled = catalog.locked || catalog.loading || !columns.length;
  const patch = (id: string, value: Partial<WorkspaceColumn>) =>
    void updateColumns(columns.map((row) => (row.id === id ? { ...row, ...value } : row)));
  function move(index: number, offset: number) {
    const next = columns.slice();
    const lane = columns[index];
    if (!lane || !columns[index + offset]) return;
    next.splice(index, 1);
    next.splice(index + offset, 0, lane);
    void updateColumns(next);
  }
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="icon-xs" variant="ghost-muted" aria-label="看板设置">
          <Settings />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        tone="menu"
        align="end"
        sideOffset={8}
        className="max-h-[min(80vh,720px)] w-80 overflow-y-auto p-2"
        aria-label="看板设置"
        onInteractOutside={(event) => {
          if (event.target instanceof Element && event.target.closest('[data-workspace-status-appearance-popover]'))
            event.preventDefault();
        }}
      >
        <div className="flex flex-col gap-2 p-1">
          <span className="text-muted-foreground px-1 text-xs font-medium">状态</span>
          {columns.map((column, index) => {
            const { id, label } = column;
            const { icon: Icon, color } = columnVisual(column);
            return (
              <div key={id} className="border-border/70 bg-background/40 flex items-center gap-1 rounded-md border p-1.5">
                <span style={{ color }}>
                  <Icon className="size-3.5 shrink-0" />
                </span>
                <Input
                  surface="plain"
                  key={label}
                  className="border-input bg-background text-foreground focus-visible:ring-ring h-7 min-w-0 flex-1 rounded-md border px-2 text-xs outline-none focus-visible:ring-1"
                  aria-label={`状态名称 ${index + 1}`}
                  defaultValue={label}
                  maxLength={32}
                  readOnly={disabled}
                  onBlur={(event) => {
                    const text = event.currentTarget.value.trim().replace(/\s+/g, ' ');
                    event.currentTarget.value = label;
                    if (text && text !== label && !disabled) patch(id, { label: text });
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === 'Enter') event.currentTarget.blur();
                    if (event.key === 'Escape') event.currentTarget.value = label;
                  }}
                />
                <ColumnAppearance column={column} disabled={disabled} change={(value) => patch(id, value)} />
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={`上移${label}`}
                  disabled={disabled || index === 0}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={`下移${label}`}
                  disabled={disabled || index === columns.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={`移除状态${label}`}
                  disabled={disabled || columns.length <= 1}
                  onClick={() => void updateColumns(columns.filter((row) => row.id !== id))}
                >
                  <Trash2 />
                </Button>
              </div>
            );
          })}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="justify-start"
            disabled={disabled || columns.length >= 100}
            onClick={() => void updateColumns([...columns, newColumn(columns)])}
          >
            <Plus data-icon="inline-start" />
            添加状态
          </Button>
          {columnError ? (
            <p role="alert" className="text-destructive text-xs">
              {columnError}
            </p>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export type BoardDialogAction =
  | { kind: 'remove'; targets: BoardCard[]; children?: BoardCard[] }
  | {
      kind: 'create';
      status: WorkspaceStatus;
      enter?: boolean;
      parent?: BoardCard;
      initialBranch?: string;
      anchor?: WorktreeCreationAnchor;
    };

export function WorktreeDialog({
  catalog,
  action,
  active,
  onClose,
}: {
  catalog: WorktreeCatalog;
  action: BoardDialogAction;
  active: string;
  onClose: () => void;
}) {
  const repositories = [...new Map(catalog.cards.map(({ repository }) => [repository.path, repository])).values()];
  const [chosenPath, setPath] = useState<string>();
  const path = chosenPath ?? catalog.byPath.get(active)?.repository.path ?? repositories[0]?.path ?? '';
  const [pick, setPick] = useState<PickedBranch | null>(null);
  const [branch, setBranch] = useState(action.kind === 'create' ? (action.initialBranch ?? '') : '');
  const [base, setBase] = useState(() =>
    action.kind === 'create' && action.parent && !action.parent.detached ? 'refs/heads/' + action.parent.branch : '',
  );
  const [error, setError] = useState('');
  const board = catalog.data?.boards.find(
    (item) => item.repositoryPath === path || item.worktrees.some((tree) => tree.path === path),
  );
  const branches = branchOptions(board?.branches ?? []);
  const pinned = readSidebarPreference(basePreferenceKey(path), baseSetting).base;
  const existing = pick?.reuse
    ? catalog.allCards.find((tree) => tree.repository.path === path && tree.branch === pick.branch && !tree.detached)
    : undefined;
  const selectedBase = pick?.ref || base || pinned || board?.defaultBase || branches[0]?.ref || '';
  const baseExists = branches.some((row) => row.ref === selectedBase);
  const [includeChildren, setIncludeChildren] = useState(false);
  const children = action.kind === 'remove' ? action.children : undefined;
  const targets =
    action.kind === 'remove' ? (includeChildren && children ? [...action.targets, ...children] : action.targets) : null;
  const label = action.kind === 'create' ? catalog.preferences.labels[action.status] : undefined;
  const title = targets
    ? targets.length > 1
      ? `移除 ${targets.length} 个工作树`
      : '移除工作树'
    : label
      ? `在“${label}”中新建工作树`
      : '新建工作树';
  const issue = targets
    ? removalIssue(targets, catalog.allCards, catalog.block)
    : !label || !repositories.some((repo) => repo.path === path)
      ? '项目或看板状态已变化，请重新选择。'
      : undefined;
  const notice = error || (!catalog.loading && !catalog.writing && issue);
  const disabled = catalog.locked || catalog.loading || !!issue || (targets ? !!error : !baseExists);
  async function submit() {
    if (disabled) return;
    setError('');
    try {
      if (action.kind === 'remove') await catalog.remove(targets ?? action.targets);
      else await catalog.create(path, branch.trim(), selectedBase, action.status, action.enter, action.parent, pick);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }
  const form = (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {targets ? (
        <DialogTitle className="text-sm font-semibold">{title}</DialogTitle>
      ) : (
        <h2 className="text-sm font-semibold">{title}</h2>
      )}
      {targets ? (
        <>
          <DialogDescription className="text-muted-foreground leading-relaxed">
            将从磁盘移除下列工作树目录。保留本地分支，不强制删除。
          </DialogDescription>
          {children?.length ? (
            <label className="flex items-center gap-2">
              <Checkbox
                checked={includeChildren}
                disabled={catalog.writing}
                onCheckedChange={(next) => setIncludeChildren(next === true)}
              />
              包括 {children.length} 个后代工作树
            </label>
          ) : null}
          <ul className="border-border/70 bg-muted/35 max-h-48 overflow-auto rounded-md border px-3 py-2">
            {targets.map((card) => (
              <li key={card.id} className="border-border/50 border-b py-1 break-all last:border-0">
                <div className="font-medium">{card.name}</div>
                <div className="text-muted-foreground mt-0.5">{card.path}</div>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <label className="flex flex-col gap-1">
            项目
            <SelectField
              label="项目"
              disabled={catalog.writing || (action.kind === 'create' && !!action.parent)}
              value={path}
              change={(value) => {
                setPath(value);
                setBase('');
                if (pick) setBranch('');
                setPick(null);
                setError('');
              }}
              options={repositories.map((repo) => ({ value: repo.path, label: repo.name }))}
            />
          </label>
          <WorkspaceNameField
            value={branch}
            onChange={(next) => {
              setBranch(next);
              setError('');
            }}
            pick={pick}
            onPick={(next) => {
              setPick(next);
              setError('');
            }}
            branches={board?.branches ?? []}
            disabled={catalog.writing}
            onOpen={
              existing
                ? () => {
                    void catalog.activate(existing).then((selected) => {
                      if (selected) onClose();
                    });
                  }
                : undefined
            }
          />
          {!pick && (
            <label className="flex flex-col gap-1">
              基础分支
              <SelectField
                label="基础分支"
                disabled={catalog.writing}
                value={selectedBase}
                change={(value) => {
                  setBase(value);
                  setError('');
                }}
                options={[
                  ...(!baseExists && selectedBase ? [{ value: selectedBase, label: selectedBase, disabled: true }] : []),
                  ...branches.map(({ ref, label }) => ({ value: ref, label })),
                ].map((option) => ({ ...option, icon: <GitBranch /> }))}
              />
            </label>
          )}
          {!branches.length ? <p role="status">{catalog.loading ? '正在读取工作树…' : '没有可用的基础分支。'}</p> : null}
        </>
      )}
      {notice ? (
        <p role="alert" className="text-destructive break-words">
          {notice}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" data-cancel="" size="sm" variant="outline" disabled={catalog.writing} onClick={onClose}>
          取消
        </Button>
        <Button type="submit" size="sm" variant={targets ? 'destructive' : 'default'} disabled={disabled}>
          {catalog.writing ? '处理中…' : targets ? '确认移除' : '创建工作树'}
        </Button>
      </div>
    </form>
  );
  if (action.kind === 'create') {
    return (
      <WorktreePopover anchor={action.anchor} title={title} busy={catalog.writing} onClose={onClose}>
        {form}
      </WorktreePopover>
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !catalog.writing) onClose();
      }}
    >
      <DialogContent
        showClose={false}
        data-worktree-dialog={action.kind}
        className="max-h-[min(90dvh,740px)] w-[min(400px,90vw)] p-3 text-xs"
        onOpenAutoFocus={(event) => {
          const target = event.target instanceof HTMLElement && event.target.querySelector<HTMLElement>('[data-cancel]');
          if (target) {
            event.preventDefault();
            target.focus();
          }
        }}
      >
        {form}
      </DialogContent>
    </Dialog>
  );
}
