import { Button } from '@/chat/ui/button';
import { createPortal } from 'react-dom';
import { useEffect, type ReactNode, type KeyboardEvent } from 'react';
import {
  CircleX,
  Eye,
  EyeOff,
  FolderInput,
  FolderOpen,
  GitBranchPlus,
  Settings2,
  FolderPlus,
  FolderTree,
  Folders,
  GitPullRequest,
  Shapes,
  SlidersHorizontal,
  SquareArrowOutUpRight,
  Trash2,
} from 'lucide-react';
import { AppService } from '@/mygo';
import { useShell } from '@/chat/store';
import { useGitHub } from '@/chat/features/github/lib/use-github';
import type { BoardProject } from '@/chat/features/workspace/lib/workspace-board';
import type { MenuPoint } from './sidebar-workspace-card';
import type { SidebarProjectMeta, SidebarRow } from '@/chat/features/sidebar/lib/sidebar-projects';
import type { WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';
import { sourceVisible, visibilityOptions } from '@/chat/features/sidebar/lib/sidebar-worktrees';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/chat/ui/dropdown-menu';

export type SidebarMenuTarget =
  | { kind: 'project'; point: MenuPoint; project: BoardProject }
  | { kind: 'group'; point: MenuPoint; name: string }
  | { kind: 'workspace'; point: MenuPoint; id: string; ids: string[]; agent?: string };

export function SidebarPopup({
  target,
  label,
  close,
  children,
  onKeyDown,
}: {
  target: SidebarMenuTarget | { kind: 'session'; point: MenuPoint };
  label: string;
  close: () => void;
  children: ReactNode;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
}) {
  const { point } = target;
  useEffect(() => {
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
    };
  }, [close]);
  return (
    <DropdownMenu
      modal={false}
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      {createPortal(
        <DropdownMenuTrigger asChild>
          <Button
            variant="plain"
            aria-hidden
            tabIndex={-1}
            className="pointer-events-none fixed size-px opacity-0"
            style={{ left: point.clientX, top: point.clientY }}
          />
        </DropdownMenuTrigger>,
        document.body,
      )}
      <DropdownMenuContent
        data-sidebar-menu={target.kind}
        aria-label={label}
        className={target.kind === 'workspace' ? 'min-w-52' : ''}
        align={point.align ?? 'start'}
        side="bottom"
        sideOffset={point.align === 'end' ? 6 : 0}
        collisionPadding={8}
        onOpenAutoFocus={(event) => {
          if (point.keyboard && event.currentTarget instanceof HTMLElement) {
            const first = event.currentTarget.querySelector<HTMLElement>('[role="menuitem"]:not([data-disabled])');
            if (first) {
              event.preventDefault();
              first.focus({ preventScroll: true });
            }
          }
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          // Keep dismissals in a submenu with that submenu.
          if (
            event.key === 'Escape' &&
            !event.nativeEvent.isComposing &&
            event.keyCode !== 229 &&
            event.target instanceof Element &&
            event.target.closest('[role=menu]') === event.currentTarget &&
            !event.currentTarget.querySelector('[aria-expanded="true"]')
          ) {
            event.preventDefault();
            close();
            return;
          }
          onKeyDown?.(event);
        }}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (
            point.keyboard &&
            point.trigger?.isConnected &&
            !document.querySelector(
              '[role=dialog],[role=alertdialog],dialog[open],[data-sidebar-menu],[data-slot=popover-content]',
            )
          )
            point.trigger.focus({ preventScroll: true });
        }}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export type ProjectActions = {
  groups: string[];
  open: (project: BoardProject) => void;
  workspaceMenu: (project: BoardProject, point: MenuPoint) => void;
  group: (project: BoardProject) => void;
  patch: (path: string, value: SidebarProjectMeta) => void;
  hide: (project: BoardProject, hiddenAt: number) => void;
  remove: (project: BoardProject) => void;
  visibility: (project: BoardProject) => void;
};
export function OpenWindowItem({ project, row, label }: { project: BoardProject; row?: SidebarRow; label?: string }) {
  const { actions } = useShell();
  const open = () => {
    const name = 'Work · ' + (label ?? project.name);
    const task = row?.tree
      ? AppService.openWorktreeWindow(project.path, row.tree.id, name)
      : AppService.openWindow(name, '?project=' + encodeURIComponent(project.path));
    void task.catch((e) => actions.notifyToast(e instanceof Error ? e.message : '无法在新窗口中打开项目'));
  };
  return (
    <DropdownMenuItem onSelect={open}>
      <SquareArrowOutUpRight className="size-3.5" />
      {row ? '在新窗口中打开' : '在新窗口中打开项目'}
    </DropdownMenuItem>
  );
}
export function ProjectGroupSubmenu({
  project,
  group,
  commands,
}: {
  project: BoardProject;
  group: string | undefined;
  commands: ProjectActions;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Folders className="size-3.5" />
        项目组
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        className="max-h-(--radix-dropdown-menu-content-available-height) max-w-72 overflow-y-auto"
        aria-label="项目组"
        collisionPadding={8}
      >
        <DropdownMenuItem onSelect={() => commands.group(project)}>
          <FolderPlus className="size-3.5" />
          来自项目的新组
        </DropdownMenuItem>
        {group ? (
          <DropdownMenuItem onSelect={() => commands.patch(project.path, { group: undefined })}>
            <CircleX className="size-3.5" />
            移出分组
          </DropdownMenuItem>
        ) : null}
        {commands.groups.length ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>移至分组</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={group ?? ''} onValueChange={(name) => commands.patch(project.path, { group: name })}>
              {commands.groups.map((name) => (
                <DropdownMenuRadioItem value={name} key={name} textValue={name} disabled={name === group}>
                  <span className="truncate">{name}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        ) : null}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
export function ProjectMenu({
  target,
  commands,
  catalog,
  close,
}: {
  target: Extract<SidebarMenuTarget, { kind: 'project' }>;
  commands: ProjectActions;
  catalog: WorktreeCatalog;
  close: () => void;
}) {
  const { project } = target;
  const { path } = project;
  const meta = catalog.projectMeta[path];
  const { actions } = useShell();
  const github = useGitHub();
  const shown = sourceVisible('other', meta?.visibility ?? visibilityOptions(null), catalog.globalVisibility);
  return (
    <SidebarPopup target={target} label={project.name + ' 项目操作'} close={close}>
      <DropdownMenuItem disabled={catalog.locked} onSelect={() => commands.open(project)}>
        <FolderOpen />
        打开工作区
      </DropdownMenuItem>
      {project.branch && (
        <DropdownMenuItem disabled={catalog.locked} onSelect={() => catalog.requestCreation(path)}>
          <GitBranchPlus />
          创建工作树…
        </DropdownMenuItem>
      )}
      <DropdownMenuItem
        onSelect={(event) => {
          event.preventDefault();
          commands.workspaceMenu(project, target.point);
        }}
      >
        <Settings2 />
        工作区操作…
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => actions.openSettings('project', path)}>
        <SlidersHorizontal className="size-3.5" />
        项目设置
      </DropdownMenuItem>
      {github.enabled && (
        <DropdownMenuItem onSelect={() => github.open(path)}>
          <GitPullRequest />
          {github.projects.has(path) ? '查看 GitHub PR' : '连接 GitHub'}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onSelect={() => actions.openSettings('project', path, 'project-icon')}>
        <Shapes className="size-3.5" />
        更改项目图标
      </DropdownMenuItem>
      {project.branch ? (
        <DropdownMenuItem onSelect={() => commands.visibility(project)}>
          <Eye className="size-3.5" />
          {shown ? '隐藏非 Work 工作树' : '显示隐藏的工作树'}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem onSelect={() => commands.group(project)}>
        <FolderTree className="size-3.5" />
        来自项目的新组
      </DropdownMenuItem>
      {commands.groups.length > 0 ? (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <FolderInput className="size-3.5" />
            移至分组
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent
            className="max-h-(--radix-dropdown-menu-content-available-height) max-w-72 overflow-y-auto"
            aria-label="移至分组"
            collisionPadding={8}
          >
            {commands.groups.map((group) => (
              <DropdownMenuItem key={group} disabled={meta?.group === group} onSelect={() => commands.patch(path, { group })}>
                <span className="truncate">{group}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      ) : null}
      {meta?.group ? (
        <DropdownMenuItem onSelect={() => commands.patch(path, { group: undefined })}>
          <CircleX className="size-3.5" />
          移出分组
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuSeparator />
      <OpenWindowItem project={project} />
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => commands.hide(project, Date.now())}>
        <EyeOff className="size-3.5" />
        在侧边栏中隐藏
      </DropdownMenuItem>
      <DropdownMenuItem variant="destructive" onSelect={() => commands.remove(project)}>
        <Trash2 className="size-3.5" />
        删除项目
      </DropdownMenuItem>
    </SidebarPopup>
  );
}
