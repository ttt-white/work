import { useId, useState } from 'react';
import { ChevronDown, ChevronRight, Ellipsis, FolderTree } from 'lucide-react';
import type { BoardProject } from '@/chat/lib/workspace-board';
import type { ProjectMark } from '@/chat/lib/repo-mark';
import type { SidebarProjectMetaMap } from '@/chat/lib/sidebar-projects';
import { Button } from '@/chat/ui/button';
import { DropdownMenuItem } from '@/chat/ui/dropdown-menu';
import { cn } from '@/lib/class-names';
import { SidebarPopup, type SidebarMenuTarget } from './sidebar-project-menu';
import { isMenuKey, menuPoint, type MenuPoint } from './sidebar-workspace-card';
import { ProjectBadge } from './project-icon';

export function ProjectGroupHeader({
  name,
  expanded,
  menuOpen,
  toggle,
  onMenu,
}: {
  name: string;
  expanded: boolean;
  menuOpen: boolean;
  toggle: () => void;
  onMenu: (point: MenuPoint) => void;
}) {
  return (
    <div className="app-project-header-wrap">
      <Button variant="plain"
        className="app-project-header"
        type="button"
        aria-expanded={expanded}
        onClick={toggle}
        onContextMenu={(event) => onMenu(menuPoint(event))}
        onKeyDown={(event) => {
          if (isMenuKey(event)) onMenu(menuPoint(event));
          if ((event.key === 'ArrowLeft' && expanded) || (event.key === 'ArrowRight' && !expanded)) {
            event.preventDefault();
            toggle();
          }
        }}
      >
        <FolderTree className="text-muted-foreground size-4 shrink-0" />
        <span className="app-project-name">{name}</span>
        {!expanded ? <ChevronRight className="text-muted-foreground size-3 shrink-0" /> : null}
      </Button>
      <div className="app-project-header-controls">
        <Button variant="plain"
          type="button"
          className="app-sidebar-icon-btn"
          onClick={toggle}
          tooltip
          aria-label={(expanded ? '折叠 ' : '展开 ') + name}
        >
          <ChevronDown className={expanded ? '' : '-rotate-90'} />
        </Button>
        <Button variant="plain"
          type="button"
          className="app-sidebar-icon-btn"
          aria-haspopup="menu"
          tooltip
          aria-label={name + ' 的分组操作'}
          aria-expanded={menuOpen}
          onClick={(event) => onMenu(menuPoint(event))}
        >
          <Ellipsis />
        </Button>
      </div>
    </div>
  );
}
export function ProjectGroupMenu({
  target,
  close,
  rename,
  remove,
}: {
  target: Extract<SidebarMenuTarget, { kind: 'group' }>;
  close: () => void;
  rename: () => void;
  remove: () => void;
}) {
  return (
    <SidebarPopup target={target} close={close} label={target.name + ' 的分组操作'}>
      <DropdownMenuItem onSelect={rename}>重命名分组</DropdownMenuItem>
      <DropdownMenuItem variant="destructive" onSelect={remove}>
        删除分组
      </DropdownMenuItem>
    </SidebarPopup>
  );
}

export function HiddenProjects({
  projects,
  meta,
  marks,
  show,
}: {
  projects: BoardProject[];
  meta: SidebarProjectMetaMap;
  marks: Map<string, ProjectMark>;
  show: (path: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const sorted = projects
    .slice()
    .sort((a, b) => (meta[b.path]?.hiddenAt ?? 0) - (meta[a.path]?.hiddenAt ?? 0) || a.name.localeCompare(b.name));
  return (
    <section
      data-testid="hidden-projects"
      className="scrollbar-sleek border-worktree-sidebar-border max-h-[40%] shrink-0 overflow-y-auto border-t px-2 py-1"
    >
      <Button variant="plain"
        type="button"
        className="text-muted-foreground hover:bg-worktree-sidebar-accent hover:text-foreground focus-visible:ring-sidebar-ring flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-[11px] leading-none transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset"
        aria-controls={listId}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <span className="min-w-0 truncate">已隐藏的项目（{projects.length}）</span>
        <ChevronRight
          className={cn('size-3 shrink-0 transition-transform motion-reduce:transition-none', expanded && 'rotate-90')}
        />
      </Button>
      <ul id={listId} hidden={!expanded} className="flex flex-col pb-1" aria-label="已隐藏的项目">
        {sorted.map((project) => (
          <li
            key={project.path}
            data-testid="hidden-project"
            className="group/hidden-project hover:bg-worktree-sidebar-accent focus-within:bg-worktree-sidebar-accent flex h-7 min-w-0 items-center gap-1.5 rounded-md pr-0.5 pl-1.5 transition-colors"
          >
            <ProjectBadge mark={marks.get(project.path)} meta={meta[project.path]} />
            <span className="min-w-0 flex-1 truncate text-[13px] leading-4" aria-description={project.path}>
              {project.name}
            </span>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="shrink-0 group-hover/hidden-project:opacity-100 focus-visible:opacity-100 [@media(hover:hover)]:opacity-0"
              aria-label={'在侧边栏中显示 ' + project.name}
              onClick={() => show(project.path)}
            >
              显示
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
