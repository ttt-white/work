import {
  Bell,
  BellMinus,
  BellOff,
  BellRing,
  Copy,
  Folder,
  FolderTree,
  GitBranchPlus,
  GitFork,
  Kanban,
  Moon,
  Network,
  Pencil,
  Pin,
  PinOff,
  SquareArrowOutUpRight,
  Trash2,
  Unlink,
  Workflow,
} from 'lucide-react';
import { useShell } from '@/chat/store';
import type { SidebarRow } from '@/chat/features/sidebar/lib/sidebar-projects';
import type { BoardCard } from '@/chat/features/workspace/lib/workspace-board';
import { canParent, descendants, setParent } from '@/chat/features/sidebar/lib/sidebar-worktrees';
import type { WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/chat/ui/dropdown-menu';
import { columnVisual } from '../../workspace/components/workspace-column-appearance';
import {
  OpenWindowItem,
  ProjectGroupSubmenu,
  SidebarPopup,
  type ProjectActions,
  type SidebarMenuTarget,
} from './sidebar-project-menu';
import { WorkspaceOpenIn } from '../../workspace/components/workspace-open-in';

type Props = {
  target: Extract<SidebarMenuTarget, { kind: 'workspace' }>;
  catalog: WorktreeCatalog;
  rows: SidebarRow[];
  commands: ProjectActions;
  close: () => void;
  labelFor: (row: SidebarRow) => string;
  unread: ReadonlySet<string>;
  markRead: (ids: string[], read: boolean) => void;
  edit: (row: SidebarRow) => void;
  open: (row: SidebarRow, agent?: { groupId: string; tabId: string }) => void;
  chooseParent: (row: SidebarRow) => void;
  remove: (targets: BoardCard[], children: BoardCard[]) => void;
  pin: (row: SidebarRow, pinned: boolean) => void;
};
import { shortcutAction } from '@/chat/shared/lib/keyboard-bindings';
import { useKeyboardBindings } from '@/chat/shared/lib/use-keyboard-bindings';
export function WorktreeMenu({
  target,
  catalog,
  rows,
  commands,
  close,
  labelFor,
  unread,
  markRead,
  edit,
  open,
  chooseParent,
  remove,
  pin,
}: Props) {
  const { actions, shell } = useShell();
  const {labels} = useKeyboardBindings();
  const row = rows.find((item) => item.id === target.id);
  if (!row) return null;
  const { id, tree, project } = row;
  const label = labelFor(row);
  const selected = rows.filter((item) => target.ids.includes(item.id));
  const multi = target.ids.length > 1;
  const stale = selected.length !== target.ids.length;
  const agent = target.agent ? shell.workspaceActivity.get(row.path)?.agents.find((a) => a.tabId === target.agent) : null;
  if (target.agent && !agent) return null;
  const { details, projectMeta } = catalog;
  const info = details[id];
  const pinned = catalog.preferences.pinned.includes(id);
  const parent = rows.find((item) => item.id === info?.parent);
  const childIds = new Set(descendants(details, id, new Set(rows.map((item) => item.id))));
  const children = rows.filter((item) => childIds.has(item.id));
  const sleepable = (item: SidebarRow) => {
    const data = shell.workspaceActivity.get(item.path);
    return data && !data.sleeping && (data.ptyIds.length || data.agents.length);
  };
  const sleepRows = selected.filter(sleepable);
  const sleepAll = [row, ...children].filter(sleepable);
  const sleep = (targets: SidebarRow[]) => {
    for (const item of targets) actions.sleepWorkspace(item.path);
  };
  const sleepLabel = multi && sleepRows.length ? '休眠 ' + sleepRows.length + ' 个工作区' : '休眠';
  const primary = tree?.primary ?? true;
  const git = !!tree || !!row.branch;
  const removable = selected.flatMap((item) => (item.tree && !item.tree.primary ? [item.tree] : []));
  const isLinked = multi ? removable.length > 0 : !primary;
  const removeDisabled = stale || catalog.writing || (multi && !removable.length) || (!primary && catalog.loading);
  const requestRemove = () => {
    if (multi || !primary)
      remove(removable, multi ? [] : children.flatMap((item) => (item.tree && !item.tree.primary ? [item.tree] : [])));
    else commands.remove(project);
  };
  const deleteLabel = multi
    ? removable.length
      ? '删除 ' + removable.length + ' 个工作区'
      : '删除所选'
    : primary
      ? '从 Work 中删除项目'
      : children.length
        ? '连同后代一起删除…'
        : '删除';
  const statusOf = (item: SidebarRow) => item.tree?.status ?? projectMeta[item.path]?.status ?? catalog.columns[0]?.id;
  const status = selected.every((item) => statusOf(item) === statusOf(row)) ? statusOf(row) : '';
  const move = (lane: string) => {
    const cards = selected.flatMap((item) => (item.tree ? [item.tree] : []));
    if (cards.length) void catalog.move(cards, lane);
    for (const item of selected) if (!item.tree) commands.patch(item.path, { status: lane });
  };
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      actions.notifyToast('无法复制');
    }
  };
  const unlink = () => catalog.updateDetails((current) => setParent(current, target.ids));
  const read = unread.has(id);
  const items = (
    <>
      {multi ? <DropdownMenuLabel>工作区</DropdownMenuLabel> : null}
      {!multi && children.length ? (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger disabled={!sleepAll.length}>
            <Moon className="size-3.5" />
            休眠
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent aria-label="休眠">
            <DropdownMenuItem disabled={!sleepRows.length} onSelect={() => sleep(sleepRows)}>
              <Moon className="size-3.5" />
              当前工作区
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!sleepAll.length} onSelect={() => sleep(sleepAll)}>
              <Network className="size-3.5" />
              包括后代 ({children.length})
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      ) : (
        <DropdownMenuItem aria-description={multi ? '关闭选定工作区中的所有活动面板以释放内存和 CPU' : '关闭此工作区中的所有活动面板以释放内存和 CPU'} disabled={stale || !sleepRows.length} onSelect={() => sleep(sleepRows)}>
              <Moon className="size-3.5" />
              {sleepLabel}
            </DropdownMenuItem>
      )}
      {!multi ? (
        <>
          <DropdownMenuItem onSelect={() => markRead([id], read)}>
            {read ? <BellOff className="size-3.5" /> : <Bell className="size-3.5" />}
            {read ? '标记为已读' : '标记为未读'}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => catalog.updateDetails((prev) => ({ ...prev, [id]: { ...prev[id], muted: !prev[id]?.muted } }))}
          >
            {info?.muted ? <BellRing className="size-3.5" /> : <BellMinus className="size-3.5" />}
            {info?.muted ? '取消静音通知' : '静音通知'}
          </DropdownMenuItem>
        </>
      ) : null}
      {!target.agent ? (
        <>
          {!multi && primary && git ? (
            <DropdownMenuItem aria-description="主工作树不能删除，请改为移除项目" disabled variant="destructive">
                  <Trash2 className="size-3.5" />
                  删除工作树
                </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem variant="destructive" disabled={removeDisabled} onSelect={requestRemove}>
            <Trash2 className="size-3.5" />
            {deleteLabel}
            {isLinked ? <DropdownMenuShortcut>{labels['remove-workspace']}</DropdownMenuShortcut> : null}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      ) : null}
      {!multi ? (
        <>
          <DropdownMenuItem onSelect={() => edit(row)}>
            <Pencil className="size-3.5" />
            编辑详情…
            <DropdownMenuShortcut>{labels['rename-workspace']}</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => pin(row, !pinned)}>
            {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
            {pinned ? '取消置顶' : '置顶'}
          </DropdownMenuItem>
        </>
      ) : null}
      <DropdownMenuSub>
        <DropdownMenuSubTrigger disabled={stale || !catalog.columns.length || catalog.locked || catalog.loading}>
          <Kanban className="size-3.5" />
          {multi ? '将状态移至' : '移至状态'}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent
          aria-label="移至状态"
          className="max-h-(--radix-dropdown-menu-content-available-height) w-44 overflow-y-auto"
          collisionPadding={8}
        >
          <DropdownMenuRadioGroup value={status ?? ''}>
            {catalog.columns.map((column) => {
              const { icon: Icon, color } = columnVisual(column);
              return (
                <DropdownMenuRadioItem key={column.id} value={column.id} onSelect={() => move(column.id)}>
                  <span style={{ color }}>
                    <Icon className="size-3.5" />
                  </span>
                  <span className="truncate">{column.label}</span>
                </DropdownMenuRadioItem>
              );
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      {!multi ? (
        <>
          <DropdownMenuSeparator />
          <OpenWindowItem project={project} row={row} label={label} />
          <WorkspaceOpenIn row={row} />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Copy className="size-3.5" />
              复制
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent aria-label="复制" collisionPadding={8}>
              <DropdownMenuItem onSelect={() => void copy(tree?.path ?? row.path)}>
                <Copy className="size-3.5" />
                路径
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void copy(label)}>
                <Copy className="size-3.5" />
                工作树名称
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {git ? (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <GitFork className="size-3.5" />
                父级与子级
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent aria-label="父级与子级" collisionPadding={8}>
                <DropdownMenuItem
                  disabled={!tree || catalog.locked || catalog.loading}
                  onSelect={() => catalog.requestCreation(project.path, undefined, tree)}
                >
                  <GitBranchPlus className="size-3.5" />
                  新建子工作树…
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={
                    !tree ||
                    !rows.some(
                      (candidate) => !projectMeta[candidate.project.path]?.hidden && canParent(details, id, candidate.id),
                    )
                  }
                  onSelect={() => chooseParent(row)}
                >
                  <FolderTree className="size-3.5" />
                  {parent ? '更改父工作树…' : '设置父工作树…'}
                </DropdownMenuItem>
                {parent ? (
                  <DropdownMenuItem onSelect={() => open(parent)}>
                    <Workflow className="size-3.5" />
                    打开父工作树
                  </DropdownMenuItem>
                ) : null}
                {info?.parent ? (
                  <DropdownMenuItem onSelect={unlink}>
                    <Unlink className="size-3.5" />
                    从父级中删除
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : null}
          <ProjectGroupSubmenu project={project} group={projectMeta[project.path]?.group} commands={commands} />
        </>
      ) : selected.some((item) => details[item.id]?.parent) ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={stale} onSelect={unlink}>
            <Unlink className="size-3.5" />
            从父级中删除
          </DropdownMenuItem>
        </>
      ) : null}
    </>
  );
  return (
    <SidebarPopup
      target={target}
      close={close}
      label={multi ? '所选 ' + selected.length + ' 个工作区操作' : label + ' 工作区操作'}
      onKeyDown={(event) => {
        if (
          !target.agent &&
          isLinked &&
          !removeDisabled &&
          shortcutAction(event.nativeEvent) === 'remove-workspace'
        ) {
          event.preventDefault();
          close();
          requestRemove();
        }
      }}
    >
      {agent ? (
        <>
          <DropdownMenuItem onSelect={() => open(row, agent)}>
            <SquareArrowOutUpRight className="size-3.5" />
            打开
          </DropdownMenuItem>
          {agent.hasTurn ? (
            <DropdownMenuItem onSelect={() => actions.markAgentRead(agent.tabId, !!agent.unread)}>
              {agent.unread ? <BellOff className="size-3.5" /> : <Bell className="size-3.5" />}
              {agent.unread ? '标记为已读' : '标记为未读'}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={() => void copy(agent.tabId)}>
            <Copy className="size-3.5" />
            复制 ID
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Folder className="size-3.5" />
              工作区
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent
              className="max-h-(--radix-dropdown-menu-content-available-height) min-w-52 overflow-y-auto"
              collisionPadding={8}
            >
              {items}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </>
      ) : (
        items
      )}
    </SidebarPopup>
  );
}
