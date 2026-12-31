import { splitOptions } from '@/chat/shared/lib/pane-grid';
import { Input } from '@/chat/ui/input';
import { useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import * as Dialog from '@/chat/ui/dialog-base';
import * as Popover from 'radix-ui/popover';
import {
  Check,
  Columns2,
  FileText,
  Folder,
  Folders,
  GitBranchPlus,
  ListFilter,
  MessageSquare,
  Plus,
  Rows2,
  Search,
  Settings,
  SquareTerminal,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useShell, type WorkspaceTabSummary } from '@/chat/store';
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '@/chat/ui/command';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';
import { jumpResults, jumpQueryTooLong, type JumpAction, type JumpResult } from '@/chat/features/workspace/lib/workspace-jump';
import { useKeyboardBindings } from '@/chat/shared/lib/use-keyboard-bindings';
import { NAV_GROUPS, TOP_ITEMS } from '@/chat/features/settings/lib/settings-navigation';
import { resolveProjectMarks } from '@/chat/shared/lib/repo-mark';
import { formatCompactTime, type SidebarRow } from '@/chat/features/sidebar/lib/sidebar-projects';
import type { SidebarSession } from '@/chat/features/sidebar/lib/sidebar-sessions';
import { sidebarSections, type SidebarEntry, type SidebarView } from '@/chat/features/sidebar/lib/sidebar-sections';
import { useTerminalPorts } from '@/chat/features/terminal/lib/use-terminal-ports';
import type { BoardProject, BoardCard } from '@/chat/features/workspace/lib/workspace-board';
import type { WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';
import { AgentIcon } from '../../agents/components/agent-icon';
import { ProjectBadge } from './project-icon';
import { requestMarkdown } from '../../markdown/components/markdown-commands';

const actionIcon: Record<string, LucideIcon> = {
  terminal: SquareTerminal,
  create: GitBranchPlus,
  remove: Trash2,
  markdown: FileText,
  command: Plus,
  right: Columns2,
  down: Rows2,
};
type Props = {
  sessions: ReadonlyMap<string, readonly SidebarSession[]>;
  archived: ReadonlySet<string>;
  openSession: (item: SidebarSession) => Promise<void>;
  entries: SidebarEntry[];
  projects: BoardProject[];
  catalog: WorktreeCatalog;
  view: SidebarView;
  close: () => void;
  activate: (row: SidebarRow, tab?: Pick<WorkspaceTabSummary, 'groupId' | 'tabId'>) => Promise<void>;
  reveal: (path: string, group?: string) => void;
  remove: (tree: BoardCard) => void;
};

function Filter({
  projects,
  entries,
  selected,
  change,
  input,
  open,
  setOpen,
}: {
  projects: BoardProject[];
  entries: SidebarEntry[];
  selected: string[];
  change: (next: string[]) => void;
  input: RefObject<HTMLInputElement | null>;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const counts = new Map<string, number>();
  for (const { row } of entries) counts.set(row.project.path, (counts.get(row.project.path) ?? 0) + 1);
  const sorted = [...projects].sort(
    (a, b) => (counts.get(b.path) ?? 0) - (counts.get(a.path) ?? 0) || a.name.localeCompare(b.name),
  );
  const pinned = sorted.filter((p) => selected.includes(p.path));
  const collapsed = pinned.length > 12;
  const matches = sorted.filter(
    (p) =>
      !selected.includes(p.path) &&
      (p.name + ' ' + p.path).normalize().toLowerCase().includes(query.normalize().trim().toLowerCase()),
  );
  const rows = collapsed ? matches : [...pinned, ...matches];
  const active = Math.max(
    0,
    rows.findIndex((p) => p.path === highlight),
  );
  const toggle = (path: string) => {
    setHighlight(path);
    change(selected.includes(path) ? selected.filter((p) => p !== path) : [...selected, path]);
  };
  const navigate = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || !rows.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const index = Math.min(rows.length - 1, Math.max(0, active + (event.key === 'ArrowDown' ? 1 : -1)));
      setHighlight(rows[index]!.path);
      list.current?.children[index]?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' || (event.key === ' ' && !(event.target instanceof HTMLInputElement))) {
      event.preventDefault();
      if (!event.repeat) toggle(rows[active]!.path);
    }
  };
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setQuery('');
          setHighlight('');
        }
      }}
    >
      <Popover.Trigger asChild>
        <Button
          type="button"
          variant={selected.length ? 'secondary' : 'outline'}
          size="sm"
          tooltip
          aria-label="筛选结果"
          className="relative shrink-0 max-[480px]:size-10 max-[480px]:px-0"
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) {
              event.stopPropagation();
              if (event.key === 'Enter') event.preventDefault();
              return;
            }
            if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
          }}
        >
          <ListFilter className="size-3.5" />
          <span className="max-[480px]:sr-only">筛选</span>
          {selected.length ? (
            <span className="bg-primary/85 text-primary-foreground rounded-full px-1.5 text-[10px] font-semibold tabular-nums max-[480px]:absolute max-[480px]:-top-1 max-[480px]:-right-1">
              {selected.length}
            </span>
          ) : null}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label="筛选项目"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          data-slot="popover-content"
          className="work-menu scrollbar-sleek z-[85] max-h-[min(calc(100dvh-1rem),var(--radix-popover-content-available-height))] w-[290px] max-w-[90vw] overflow-y-auto overscroll-contain outline-none"
          onEscapeKeyDown={(event) => {
            if (event.isComposing || event.keyCode === 229) event.preventDefault();
          }}
          onKeyDown={(e) => e.stopPropagation()}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            input.current?.focus();
          }}
        >
          {/* A second cmdk input would let a results update return focus to the outer search. */}
          <div className="border-border/55 bg-muted/30 flex items-center border-b px-3">
            <Search className="text-muted-foreground mr-2 size-3.5 shrink-0 opacity-60" />
            <Input
              surface="plain"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setHighlight('');
              }}
              onKeyDown={navigate}
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={rows.length ? listId + '-' + active : undefined}
              aria-label="筛选项目..."
              placeholder="筛选项目..."
              className="placeholder:text-muted-foreground h-8 w-full bg-transparent text-[13px] outline-none"
            />
          </div>
          {collapsed && (
            <div className="text-muted-foreground border-b px-2.5 py-1.5 text-[11px]">
              {pinned.length} 已选 — 可通过筛选标签或“清除”移除
            </div>
          )}
          <div
            ref={list}
            role="listbox"
            aria-multiselectable="true"
            aria-label="项目"
            id={listId}
            tabIndex={-1}
            className="scrollbar-sleek max-h-[min(280px,36vh)] overflow-y-auto py-1"
            onKeyDown={navigate}
          >
            {rows.length ? (
              rows.map((p, index) => {
                const checked = selected.includes(p.path);
                return (
                  <Button
                    variant="plain"
                    type="button"
                    key={p.path}
                    role="option"
                    id={listId + '-' + index}
                    aria-selected={checked}
                    data-active={index === active || undefined}
                    onClick={() => toggle(p.path)}
                    onFocus={() => setHighlight(p.path)}
                    className={cn(
                      'flex h-8 w-full cursor-pointer items-center gap-2.5 px-2.5 text-left text-[13px] outline-none',
                      index === active ? 'bg-accent' : 'hover:bg-accent/70',
                    )}
                  >
                    <span
                      className={cn(
                        'flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors',
                        checked ? 'border-primary bg-primary text-primary-foreground' : 'border-border/70',
                      )}
                    >
                      {checked && <Check className="size-3" />}
                    </span>
                    <span className="text-foreground min-w-0 flex-1 truncate" aria-description={p.path}>
                      {p.name}
                    </span>
                    <span className="text-muted-foreground/70 shrink-0 text-[11px] tabular-nums">{counts.get(p.path) ?? 0}</span>
                  </Button>
                );
              })
            ) : (
              <div className="text-muted-foreground px-3 py-4 text-center text-xs">没有匹配的项目</div>
            )}
          </div>
          {matches.length || pinned.length ? (
            <div className="border-border/55 text-muted-foreground flex items-center justify-between gap-2 border-t px-2 py-1.5 text-[11px]">
              {matches.length ? (
                <Button
                  variant="plain"
                  type="button"
                  onClick={() => change([...selected, ...matches.map((p) => p.path)])}
                  className="hover:bg-accent hover:text-foreground rounded-md px-1.5 py-0.5"
                >
                  全选匹配项 ({matches.length})
                </Button>
              ) : (
                <span />
              )}
              {pinned.length ? (
                <Button
                  variant="plain"
                  type="button"
                  onClick={() => change([])}
                  className="hover:bg-accent hover:text-foreground rounded-md px-1.5 py-0.5"
                >
                  清除项目
                </Button>
              ) : null}
            </div>
          ) : null}
          {pinned.length ? (
            <div className="border-border/55 text-muted-foreground flex items-center justify-between border-t px-3 py-2 text-[11px]">
              <span>{pinned.length} 个活跃</span>
              <Button
                variant="plain"
                type="button"
                className="hover:bg-accent hover:text-foreground flex items-center gap-1 rounded-md px-1.5 py-0.5"
                onClick={() => change([])}
              >
                <X className="size-3" />
                全部清除
              </Button>
            </div>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Highlight({ text, query }: { text: string; query: string }) {
  const index = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (index < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <mark className="rounded-sm bg-(--work-active) text-inherit">{text.slice(index, index + query.length)}</mark>
      {text.slice(index + query.length)}
    </>
  );
}
function JumpIcon({ item }: { item: JumpResult }) {
  if (item.kind === 'session') return <MessageSquare className="size-4" />;
  if (item.kind === 'workspace')
    return (
      <span
        className={cn(
          'size-2 rounded-full',
          item.entry.failed
            ? 'bg-destructive'
            : item.entry.working
              ? 'bg-amber-500'
              : item.entry.unread
                ? 'bg-foreground'
                : 'bg-muted-foreground/35',
        )}
      />
    );
  if (item.kind === 'tab' && item.tab.agent) return <AgentIcon agent={item.tab.agent} size={16} />;
  const Icon =
    item.kind === 'command'
      ? (actionIcon[item.action.id] ?? Settings)
      : item.kind === 'project'
        ? Folder
        : item.kind === 'group'
          ? Folders
          : item.tab.kind === 'file'
            ? FileText
            : SquareTerminal;
  return <Icon className="size-4" />;
}
const badge =
  'shrink-0 rounded-md border border-border/60 bg-background/45 px-1.5 py-px text-[0.625rem] leading-normal font-medium text-muted-foreground';
export default function WorkspaceJump({
  entries,
  sessions,
  archived,
  openSession,
  projects,
  view,
  catalog,
  close,
  activate,
  reveal,
  remove,
}: Props) {
  const { shell, actions } = useShell();
  const { labels } = useKeyboardBindings();
  const shortcuts: Record<string, string> = {
    terminal: labels['new-tab'],
    create: labels.create,
    remove: labels['remove-workspace'],
    right: labels['split-right'],
    down: labels['split-down'],
    markdown: labels['new-markdown'],
  };
  const ports = useTerminalPorts(true);
  const input = useRef<HTMLInputElement>(null);
  const [previous] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [filterOpen, setFilterOpen] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, number>>({});
  const navigated = useRef(false);
  const applying = useRef(false);
  const text = query.trim();
  const projectMarks = resolveProjectMarks(projects);
  const { workspace } = shell;
  const active = entries.find((entry) => entry.row.path === workspace.path);
  const currentTab = shell.workspaceActivity.get(workspace.path)?.tabs.find((t) => t.current);
  const changeFilter = (paths: string[]) => {
    setSelected(paths);
    setExpanded({});
    navigated.current = false;
  };
  const create = (name?: string) =>
    catalog.requestCreation(selected.length === 1 ? selected[0] : workspace.path, undefined, undefined, name);
  const commands: JumpAction[] = [...TOP_ITEMS, ...NAV_GROUPS.flatMap((group) => group.items)].map(({ id, label, keywords }) => ({
    id,
    kind: 'settings',
    label,
    keywords: '设置 settings ' + keywords,
    perform: () => actions.openSettings(id),
  }));
  for (const project of projects)
    commands.push({
      id: 'project:' + project.path,
      kind: 'settings',
      project,
      label: '项目设置',
      keywords: 'project settings',
      perform: () => actions.openSettings('project', project.path),
    });
  const add = (id: string, label: string, keywords: string, perform: () => void) =>
    commands.push({ kind: 'action', id, label, keywords, perform });
  if (!catalog.locked) add('create', '创建工作树', '新建工作区 create worktree new workspace', () => create());
  if (active?.row.tree && !active.row.tree.primary && !catalog.locked) {
    const tree = active.row.tree;
    add('remove', '删除工作树', 'delete workspace remove worktree', () => remove(tree));
  }
  if (workspace.path) {
    add('terminal', '新终端选项卡', '新建终端标签页 new terminal tab shell', () => actions.openTerminalTab());
    add('markdown', '新的 Markdown 文件', 'new markdown file 新建文档', () => requestMarkdown('new', shell.activeGroupId));
    if (currentTab?.kind === 'chat') {
      const allowed = splitOptions(shell.grid, shell.activeGroupId);
      if (allowed.row)
        add('right', '向右拆分', 'split chat right 向右拆分对话', () => actions.splitGroup(shell.activeGroupId, 'row'));
      if (allowed.column)
        add('down', '向下拆分', 'split chat down 向下拆分对话', () => actions.splitGroup(shell.activeGroupId, 'column'));
    }
  }
  add('command', '添加快捷命令', 'add quick command', () => actions.openSettings('workspace', null, 'add-quick-command'));
  const visible = new Set(sidebarSections(entries, catalog.columns, view).flatMap((s) => s.entries.map((e) => e.row.id)));
  const sections = jumpResults({
    entries,
    visible,
    activity: shell.workspaceActivity,
    sessions,
    archived,
    current: workspace.path,
    filter: selected,
    commands,
    query: text,
    meta: catalog.projectMeta,
    notes: catalog.details,
    ports,
    expanded,
  });
  const canCreate = !!text && !catalog.locked && !jumpQueryTooLong(text);
  const choose = (run: () => void) => {
    if (applying.current) return;
    applying.current = true;
    close();
    queueMicrotask(run);
  };
  const run = (item: JumpResult) => {
    switch (item.kind) {
      case 'session':
        void openSession(item.session);
        break;
      case 'workspace':
      case 'tab':
        void activate(item.entry.row, item.kind === 'tab' ? item.tab : undefined);
        break;
      case 'group':
      case 'project':
        reveal(item.project.path, item.kind === 'group' ? item.group : undefined);
        break;
      case 'command':
        item.action.perform();
        break;
    }
  };
  const render = (item: JumpResult) => {
    const project = item.project;
    const entry = 'entry' in item ? item.entry : undefined;
    const time = entry ? formatCompactTime(item.kind === 'session' ? item.session.time : entry.activity) : '';
    const disabled = !!entry && catalog.locked && (item.kind === 'session' || entry.row.path !== workspace.path);
    const tag =
      item.kind === 'tab'
        ? item.tab.current
          ? '当前选项卡'
          : item.entry.row.path === workspace.path
            ? '当前工作树'
            : ''
        : item.kind === 'workspace'
          ? item.entry.row.path === workspace.path
            ? '当前'
            : ''
          : item.kind === 'group'
            ? '仓库组'
            : item.kind === 'project'
              ? '项目'
              : item.kind === 'session'
                ? '会话'
                : item.action.kind === 'settings'
                  ? '设置'
                  : '操作';
    const key = item.kind === 'command' && item.action.kind === 'action' ? shortcuts[item.action.id] : undefined;
    return (
      <CommandItem
        selection="palette"
        key={item.id}
        value={item.id}
        data-jump-kind={item.kind}
        disabled={disabled}
        onSelect={() => choose(() => run(item))}
        className="gap-2 rounded-md px-2 py-2"
      >
        <span className="text-muted-foreground flex size-4 shrink-0 items-center justify-center">
          <JumpIcon item={item} />
        </span>
        <div className="min-w-0 flex-1 overflow-hidden">
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-foreground truncate text-[14px] font-semibold">
              <Highlight text={item.title} query={text} />
            </span>
            {time ? <span className="text-muted-foreground/70 shrink-0 text-[11px] font-medium tabular-nums">{time}</span> : null}
            {tag ? <span className={badge}>{tag}</span> : null}
            {item.kind === 'workspace' && item.entry.row.tree?.primary ? <span className={badge}>主要</span> : null}
            {item.secondary ? (
              <>
                <span className="text-muted-foreground/45">·</span>
                <span className="text-muted-foreground min-w-0 truncate text-xs">
                  <Highlight text={item.secondary} query={text} />
                </span>
              </>
            ) : null}
          </div>
          {item.kind === 'workspace' && item.match ? (
            <div className="text-muted-foreground mt-1.5 truncate text-xs">
              <Highlight text={item.match} query={text} />
            </div>
          ) : null}
        </div>
        {key ? <span className="text-muted-foreground shrink-0 text-[11px]">{key}</span> : null}
        {entry && project ? (
          <span className="bg-muted text-foreground inline-flex max-w-[min(180px,28%)] items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] leading-none font-semibold">
            <ProjectBadge meta={catalog.projectMeta[project.path]} mark={projectMarks.get(project.path)} size={13} />
            <span className="truncate">
              <Highlight text={project.name} query={text} />
            </span>
          </span>
        ) : null}
      </CommandItem>
    );
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[75] bg-black/40" />
        <Dialog.Content
          data-workspace-jump=""
          className="work-dialog fixed top-1/2 left-1/2 z-[76] flex max-h-[calc(100dvh-2rem)] w-[42rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden outline-none"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            input.current?.focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (!applying.current && previous?.isConnected) previous.focus({ preventScroll: true });
          }}
          onEscapeKeyDown={(e) => {
            if (filterOpen || e.isComposing || e.keyCode === 229) e.preventDefault();
          }}
        >
          <Dialog.Title className="sr-only">跳转到...</Dialog.Title>
          <Dialog.Description className="sr-only">搜索聊天、终端、工作区、设置和操作</Dialog.Description>
          <Command
            loop
            shouldFilter={false}
            className="jump-palette-command h-auto max-h-[calc(100dvh-2rem)] min-h-0 bg-transparent"
            onKeyDownCapture={(event) => {
              if (filterOpen || event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === 'Enter' && event.repeat) {
                event.preventDefault();
                event.stopPropagation();
                return;
              }
              if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) navigated.current = true;
            }}
          >
            <CommandInput
              ref={input}
              value={query}
              onValueChange={(value) => {
                setQuery(value);
                setExpanded({});
                navigated.current = false;
              }}
              placeholder="跳转到..."
              aria-label="跳转到..."
              variant="palette"
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) {
                  event.stopPropagation();
                  return;
                }
                if (
                  event.key === 'Tab' &&
                  !event.ctrlKey &&
                  !event.metaKey &&
                  !event.shiftKey &&
                  !event.altKey &&
                  projects.length > 1
                ) {
                  event.preventDefault();
                  event.stopPropagation();
                  setFilterOpen(true);
                }
              }}
              trailing={
                projects.length > 1 ? (
                  <Filter
                    open={filterOpen}
                    setOpen={setFilterOpen}
                    projects={projects}
                    entries={entries}
                    selected={selected}
                    change={changeFilter}
                    input={input}
                  />
                ) : null
              }
            />
            {selected.length ? (
              <div
                className="text-muted-foreground mx-4 mt-2 flex shrink-0 flex-wrap items-center gap-1.5 text-[11px]"
                data-slot="palette-filter-chips"
              >
                <ListFilter className="size-3" />
                范围：
                {projects
                  .filter((p) => selected.includes(p.path))
                  .map((p) => (
                    <Button
                      variant="plain"
                      type="button"
                      className="bg-muted inline-flex max-w-48 items-center gap-1 rounded-md border px-1.5 py-0.5"
                      key={p.path}
                      aria-label={'移除筛选 ' + p.name}
                      onClick={() => {
                        changeFilter(selected.filter((path) => path !== p.path));
                        input.current?.focus();
                      }}
                    >
                      <span className="truncate">{p.name}</span>
                      <X className="size-3" />
                    </Button>
                  ))}
                <Button
                  variant="plain"
                  type="button"
                  className="hover:text-foreground ml-auto"
                  onClick={() => {
                    changeFilter([]);
                    input.current?.focus();
                  }}
                >
                  全部清除
                </Button>
              </div>
            ) : null}
            <CommandList className="h-[min(calc(var(--cmdk-list-height,388px)+18px),26rem)] max-h-[min(26rem,calc(100dvh-10rem))] min-h-0 px-2 py-2">
              {sections.map((section) => (
                <CommandGroup
                  key={section.title}
                  heading={section.title}
                  className="p-0 [&_[cmdk-group-heading]]:mx-0.5 [&_[cmdk-group-heading]]:mt-2 [&_[cmdk-group-heading]]:px-3"
                >
                  {section.rows.map(render)}
                  {section.remaining ? (
                    <CommandItem
                      value={'more:' + section.title}
                      className="text-muted-foreground px-3 text-xs"
                      onSelect={() => setExpanded((prev) => ({ ...prev, [section.title]: (prev[section.title] ?? 0) + 20 }))}
                    >
                      还有 {section.remaining} 项 — 滚动或继续输入以缩小范围<span className="ml-auto">查看更多</span>
                    </CommandItem>
                  ) : null}
                </CommandGroup>
              ))}
              {!sections.length && !canCreate ? (
                <div className="text-muted-foreground px-3 py-8 text-center text-sm">
                  {selected.length ? '没有结果匹配当前筛选' : text ? '没有匹配项' : '没有其他工作树可供切换'}
                  {!text ? <p className="mt-1 text-xs">键入以搜索工作树、设置、选项卡和操作</p> : null}
                </div>
              ) : null}
              {canCreate ? (
                <CommandItem
                  selection="palette"
                  value="__create_worktree__"
                  data-jump-kind="create"
                  className="mt-2 px-3 py-2.5"
                  onPointerDown={() => {
                    navigated.current = true;
                  }}
                  onSelect={() => {
                    if (navigated.current) choose(() => create(text));
                  }}
                >
                  <GitBranchPlus />
                  <span className="truncate">创建工作树“{text}”</span>
                </CommandItem>
              ) : null}
            </CommandList>
            <div
              data-slot="palette-footer"
              className="border-border/60 text-muted-foreground/82 flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-4 py-2.5 text-[10px]"
            >
              {[['Enter', '打开'], ['Esc', '关闭'], ['↑↓', '移动'], ...(projects.length > 1 ? [['Tab', '筛选']] : [])].map(
                ([key, label]) => (
                  <span key={key} className="inline-flex items-center gap-[3px] whitespace-nowrap">
                    <kbd className="bg-muted rounded border px-1 py-px font-sans">{key}</kbd>
                    {label}
                  </span>
                ),
              )}
            </div>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
