import { Input } from '@/chat/ui/input';
import { Textarea } from '@/chat/ui/textarea';
import { useState, useRef, type Dispatch, type SetStateAction, type ReactNode } from 'react';
import * as Dialog from 'radix-ui/dialog';
import { GitBranch, Plus, X } from 'lucide-react';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';
import { Command, CommandInput, CommandItem, CommandList, CommandEmpty } from '@/chat/ui/command';
import { Popover, PopoverAnchor, PopoverContent } from '@/chat/ui/popover';
import type { BoardProject } from '@/chat/lib/workspace-board';
import type { SidebarRow, sidebarPreferences } from '@/chat/lib/sidebar-projects';
import type { WorktreeCatalog } from '@/chat/lib/use-worktree-catalog';
import { canParent, setParent } from '@/chat/lib/sidebar-worktrees';
import type { MenuPoint } from './sidebar-workspace-card';
import { SystemConfirmation } from './system-confirmation';
import { WorktreeVisibilityDialog } from './worktree-visibility';

export type SidebarDialogState =
  | { kind: 'group'; project: BoardProject }
  | { kind: 'remove'; project: BoardProject }
  | { kind: 'visibility'; project: BoardProject }
  | { kind: 'rename'; name: string }
  | { kind: 'delete-group'; name: string; projects: BoardProject[] }
  | { kind: 'details'; row: SidebarRow }
  | { kind: 'parent'; row: SidebarRow; point: MenuPoint };
type Layout = ReturnType<typeof sidebarPreferences>;
type Props = {
  dialog: SidebarDialogState;
  rows: SidebarRow[];
  catalog: WorktreeCatalog;
  labelFor: (row: SidebarRow) => string;
  layout: Layout;
  setLayout: Dispatch<SetStateAction<Layout>>;
  close: () => void;
};
const field =
  'border-input bg-background focus-visible:ring-ring flex w-full rounded-md border px-3 py-2 text-sm outline-none focus-visible:ring-1';

function FormDialog({
  title,
  description,
  close,
  save,
  children,
  button,
  wide = false,
}: {
  title: string;
  description: string;
  close: () => void;
  save: () => void;
  children: ReactNode;
  button: string;
  wide?: boolean;
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/35" />
        <Dialog.Content
          className={
            'work-dialog fixed top-1/2 left-1/2 z-[101] flex max-h-[calc(100vh-3rem)] w-[calc(100%-2rem)] -translate-1/2 flex-col gap-4 p-4 ' +
            (wide ? 'max-w-[640px]' : 'max-w-sm')
          }
          onOpenAutoFocus={(event) => {
            const input = (event.target as HTMLElement).querySelector('input');
            if (input) {
              event.preventDefault();
              input.focus();
              input.select();
            }
          }}
          onEscapeKeyDown={(event) => {
            if (event.isComposing || event.keyCode === 229) event.preventDefault();
          }}
        >
          <header className="space-y-1.5 pr-4">
            <Dialog.Title className={wide ? 'text-base font-semibold' : 'text-sm font-semibold'}>{title}</Dialog.Title>
            <Dialog.Description className="text-muted-foreground text-xs">{description}</Dialog.Description>
          </header>
          <form
            className="flex min-h-0 flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
            onKeyDown={(event) => {
              if (
                event.key !== 'Enter' ||
                event.nativeEvent.isComposing ||
                event.keyCode === 229 ||
                event.altKey ||
                event.shiftKey
              )
                return;
              if (event.metaKey || event.ctrlKey || event.target instanceof HTMLTextAreaElement) {
                event.preventDefault();
                event.stopPropagation();
                save();
              }
            }}
          >
            <div className="scrollbar-sleek -mx-1 min-h-0 space-y-4 overflow-y-auto px-1 py-1">{children}</div>
            <footer className="flex justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={close}>
                取消
              </Button>
              <Button type="submit" size="sm">
                {button}
              </Button>
            </footer>
          </form>
          <Dialog.Close
            aria-label="关闭"
            className="text-muted-foreground hover:text-foreground absolute top-4 right-4 cursor-pointer rounded-sm"
          >
            <X className="size-4" />
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function WorkspaceDetails({
  row,
  catalog,
  layout,
  setLayout,
  close,
}: Pick<Props, 'catalog' | 'layout' | 'setLayout' | 'close'> & { row: SidebarRow }) {
  const [name, setName] = useState(layout.names[row.id] ?? '');
  const [notes, setNotes] = useState(catalog.details[row.id]?.notes ?? '');
  const [expanded, setExpanded] = useState(!!notes);
  const save = () => {
    if (name.trim() !== (layout.names[row.id] ?? ''))
      setLayout((current) => {
        const names = { ...current.names };
        if (name.trim()) names[row.id] = name.trim();
        else delete names[row.id];
        return { ...current, names };
      });
    if (notes.trim() !== (catalog.details[row.id]?.notes ?? ''))
      catalog.updateDetails((current) => {
        const detail = { ...current[row.id] };
        if (notes.trim()) detail.notes = notes.trim();
        else delete detail.notes;
        return { ...current, [row.id]: detail };
      });
    close();
  };
  return (
    <FormDialog title="工作区详情" description="为此工作区设置显示名称并记录备注。" wide close={close} save={save} button="保存">
      <label className="block space-y-2 text-sm font-medium">
        显示名称
        <Input surface="plain"
          className={field}
          placeholder="自定义显示名称..."
          maxLength={120}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          {expanded ? (
            <label htmlFor="workspace-comment" className="text-sm font-medium">
              备注
            </label>
          ) : (
            <Button size="xs" variant="ghost" type="button" onClick={() => setExpanded(true)}>
              <Plus />
              添加备注
            </Button>
          )}
          <span className="text-muted-foreground text-xs">可选 · Markdown</span>
        </div>
        {expanded ? (
          <>
            <Textarea variant="plain"
              id="workspace-comment"
              placeholder="关于此工作树的注释..."
              className={field + ' max-h-60 resize-none'}
              rows={3}
              autoFocus
              value={notes}
              onChange={(event) => {
                setNotes(event.target.value);
                event.target.style.height = 'auto';
                event.target.style.height = event.target.scrollHeight + 2 + 'px';
              }}
            />
            <p className="text-muted-foreground text-[11px]">
              支持 Markdown，按 Enter 或 {/Mac/.test(navigator.platform) ? '⌘Enter' : 'Ctrl+Enter'} 保存 · Shift+Enter 换行
            </p>
          </>
        ) : null}
      </div>
    </FormDialog>
  );
}
function ParentPicker({
  catalog,
  rows,
  close,
  labelFor,
  child,
  point,
  setLayout,
}: Pick<Props, 'catalog' | 'rows' | 'close' | 'labelFor' | 'setLayout'> & { child: SidebarRow; point: MenuPoint }) {
  const [query, setQuery] = useState('');
  const anchor = useRef(point.trigger ?? null);
  const tokens = query.trim().toLowerCase().split(/\s+/);
  const candidates = rows.filter(
    (row) =>
      !catalog.projectMeta[row.project.path]?.hidden &&
      canParent(catalog.details, child.id, row.id) &&
      tokens.every((token) => [labelFor(row), row.branch, row.project.name, row.path].join(' ').toLowerCase().includes(token)),
  );
  const choose = (row: SidebarRow) => {
    catalog.updateDetails((prev) => setParent(prev, [child.id], row.id));
    setLayout((prev) => ({ ...prev, collapsed: prev.collapsed.filter((key) => key !== 'children:' + row.id) }));
    close();
  };
  return (
    <Popover
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        side="right"
        sideOffset={8}
        align="start"
        tone="menu"
        collisionPadding={8}
        className="flex max-h-(--radix-popover-content-available-height) w-80 flex-col p-0"
        aria-label="设置父工作树"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          anchor.current?.focus({ preventScroll: true });
        }}
      >
        <div className="border-border bg-muted/30 text-muted-foreground min-w-0 shrink-0 truncate border-b px-3 py-2 text-[11px] leading-none">
          为 <span className="text-foreground font-medium">{labelFor(child)}</span> 设置父级
        </div>
        <Command shouldFilter={false} className="min-h-0">
          <CommandInput value={query} onValueChange={setQuery} wrapperClassName="shrink-0" placeholder="搜索工作树..." />
          <CommandList className="max-h-72 min-h-0 flex-1">
            <CommandEmpty>没有匹配的可用工作树。</CommandEmpty>
            {candidates.map((row) => (
              <CommandItem value={row.id} key={row.id} onSelect={() => choose(row)} className="py-2">
                <GitBranch className="text-muted-foreground size-3.5" />
                <span className="min-w-0">
                  <span className="block truncate">{labelFor(row)}</span>
                  <span className="text-muted-foreground block truncate text-xs">
                    {[row.project.name, row.branch].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function SidebarDialog({ dialog, rows, catalog, labelFor, layout, setLayout, close }: Props) {
  const { actions } = useShell();
  const [groupName, setGroupName] = useState(() =>
    dialog.kind === 'group' ? (dialog.project.name + ' 分组').slice(0, 120) : dialog.kind === 'rename' ? dialog.name : '',
  );
  const [error, setError] = useState('');
  const [removeMembers, setRemoveMembers] = useState(false);
  // Freeze the set being confirmed. The service checks it against the current
  // project registry just before removing a project, including linked checkouts.
  const [registrations] = useState(() => {
    const projects = dialog.kind === 'remove' ? [dialog.project] : dialog.kind === 'delete-group' ? dialog.projects : [];
    return projects.map((project) => {
      const cards = catalog.allCards.filter((card) => card.repository.path === project.path);
      const paths = [...new Set([project.path, ...cards.flatMap((card) => (card.registeredPath ? [card.registeredPath] : []))])];
      return { project, paths, ids: cards.map((card) => card.id) };
    });
  });
  const changeGroup = (from: string, to?: string) => {
    catalog.updateProjectMeta((current) =>
      Object.fromEntries(
        Object.entries(current).map(([path, meta]) => [path, meta.group === from ? { ...meta, group: to } : meta]),
      ),
    );
    setLayout((current) => ({
      ...current,
      collapsed: current.collapsed.flatMap((id) => (id === 'group:' + from ? (to ? ['group:' + to] : []) : [id])),
    }));
  };
  async function removeProjects() {
    for (const { paths } of registrations)
      for (const path of paths) {
        const blocked = actions.worktreeRemovalBlock(path);
        if (blocked) throw new Error(blocked);
      }
    for (const { project, paths, ids } of registrations) {
      await actions.removeProject(project.path, paths);
      const removed = new Set([...paths, ...ids]);
      catalog.updateProjectMeta((current) => {
        const next = { ...current };
        for (const path of paths) delete next[path];
        return next;
      });
      catalog.updateDetails((current) => {
        const next = { ...current };
        for (const id of removed) delete next[id];
        return setParent(
          next,
          Object.keys(next).filter((id) => removed.has(next[id]?.parent ?? '')),
        );
      });
      setLayout((current) => ({
        ...current,
        order: current.order.filter((id) => !removed.has(id)),
        collapsed: current.collapsed.filter((id) => !removed.has(id) && !removed.has(id.replace(/^children:/, ''))),
        names: Object.fromEntries(Object.entries(current.names).filter(([id]) => !removed.has(id))),
        unread: current.unread.filter((id) => !removed.has(id)),
        view: {
          ...current.view,
          projects: current.view.projects.filter((path) => !removed.has(path)),
          order: current.view.order.filter((id) => !removed.has(id)),
        },
      }));
    }
    const removed = new Set(registrations.flatMap((entry) => [...entry.paths, ...entry.ids]));
    catalog.save({
      pinned: catalog.preferences.pinned.filter((id) => !removed.has(id)),
      order: catalog.preferences.order.filter((id) => !removed.has(id)),
    });
  }
  switch (dialog.kind) {
    case 'group':
    case 'rename': {
      const create = dialog.kind === 'group';
      const save = () => {
        const name = groupName.trim();
        if (!name) {
          setError('请输入分组名称');
          return;
        }
        if ((create || dialog.name !== name) && Object.values(catalog.projectMeta).some((meta) => meta.group === name)) {
          setError('该分组名称已存在');
          return;
        }
        if (create) {
          const { path } = dialog.project;
          catalog.updateProjectMeta((prev) => ({ ...prev, [path]: { ...prev[path], group: name } }));
        } else changeGroup(dialog.name, name);
        close();
      };
      return (
        <FormDialog
          title={create ? '新建分组' : '重命名分组'}
          description={create ? '新建分组并将当前项目移入其中' : '更新侧边栏中显示的分组名称'}
          button={create ? '创建' : '重命名'}
          save={save}
          close={close}
        >
          <label className="text-muted-foreground block space-y-1 text-[11px]">
            分组名称
            <Input surface="plain"
              className={field + ' text-foreground'}
              value={groupName}
              maxLength={120}
              onChange={(event) => {
                setGroupName(event.target.value);
                setError('');
              }}
              aria-invalid={!!error}
            />
          </label>
          {error ? (
            <p role="alert" className="text-destructive text-xs">
              {error}
            </p>
          ) : null}
        </FormDialog>
      );
    }
    case 'delete-group':
      return (
        <SystemConfirmation
          close={close}
          request={{
            title: '删除分组',
            description: '删除 ' + dialog.name,
            confirm: '删除分组',
            details: (
              <div className="space-y-2 text-xs">
                <label className="flex items-center gap-2">
                  <Checkbox checked={removeMembers} onCheckedChange={(checked) => setRemoveMembers(checked === true)} />
                  移除包含的 {registrations.length} 个项目
                </label>
                {removeMembers ? (
                  <div className="bg-muted/50 space-y-1 rounded-md p-2">
                    <h4>包含的项目</h4>
                    {registrations.slice(0, 4).map(({ project }) => (
                      <div key={project.path} className="truncate" aria-description={project.path}>
                        {project.name}
                      </div>
                    ))}
                    {registrations.length > 4 ? <div>另有 {registrations.length - 4} 个</div> : null}
                    <p className="text-muted-foreground">不会删除磁盘上的项目文件夹</p>
                  </div>
                ) : null}
              </div>
            ),
            run: async () => {
              if (removeMembers) await removeProjects();
              changeGroup(dialog.name);
            },
          }}
        />
      );
    case 'remove':
      return (
        <SystemConfirmation
          close={close}
          request={{
            title: '删除项目',
            description: '从 Work 中移除“' + dialog.project.name + '”及其工作区。不会删除磁盘上的项目文件夹。',
            confirm: '删除项目',
            details: (
              <ul className="text-muted-foreground max-h-48 overflow-auto text-xs">
                {registrations[0]?.paths.map((path) => (
                  <li key={path} className="break-all">
                    {path}
                  </li>
                ))}
              </ul>
            ),
            run: removeProjects,
          }}
        />
      );
    case 'visibility':
      return <WorktreeVisibilityDialog project={dialog.project} catalog={catalog} close={close} />;
    case 'details':
      return <WorkspaceDetails row={dialog.row} catalog={catalog} layout={layout} setLayout={setLayout} close={close} />;
    case 'parent':
      return (
        <ParentPicker
          catalog={catalog}
          rows={rows}
          child={dialog.row}
          point={dialog.point}
          close={close}
          labelFor={labelFor}
          setLayout={setLayout}
        />
      );
  }
}
