import { titleOnOverflow } from '@/chat/lib/title-on-overflow';
import { hostName, isRemote } from '../lib/remote-window';
import { Folder, GitBranch, Server } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { retryableLazy } from './retryable-lazy';
import { useChat } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { PanelLoading } from '@/chat/ui/panel-loading';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';

type Menu = 'project' | 'branch';
type MenuProps = { close: () => void };
const panelWidth = 'w-[min(23rem,var(--radix-popover-content-available-width))]';

const BranchMenu = workspaceMenu('分支', async () => (await import('./source-control-branch')).BranchMenu);
const ProjectMenu = workspaceMenu('项目', async () => (await import('./recent-project-menu')).default);

function preloadMenus() {
  ProjectMenu.preload();
  BranchMenu.preload();
}

function workspaceMenu(label: string, load: () => Promise<ComponentType<MenuProps>>) {
  const panel = (children: ReactNode, groupId?: string) => (
    <PopoverContent
      aria-label={label + '菜单'}
      tone="panel"
      side="top"
      align="start"
      collisionPadding={8}
      className={panelWidth}
      onCloseAutoFocus={(event) => {
        // Restoring focus in the old pane would select its project again.
        const active = document.querySelector<HTMLElement>('[data-active-group]')?.dataset['tabGroupId'];
        if (document.activeElement !== document.body || (groupId && groupId !== active)) event.preventDefault();
      }}
    >
      {children}
    </PopoverContent>
  );
  // Mount the loaded popover at its own measured height. Expanding a short
  // loading panel in place would cover the triggers until the next frame.
  return retryableLazy<MenuProps>(
    label + '菜单',
    async () => {
      const Contents = await load();
      return {
        default: function LoadedMenu(props) {
          const { state } = useChat();
          return panel(<Contents {...props} />, state.groupId);
        },
      };
    },
    { wrapError: (alert) => panel(alert) },
  );
}

function MenuLoading({ label }: { label: string }) {
  return (
    <PopoverContent
      aria-label="菜单加载中"
      side="top"
      align="start"
      tone="panel"
      collisionPadding={8}
      className={panelWidth}
      onCloseAutoFocus={(event) => event.preventDefault()}
    >
      <PanelLoading label={label} />
    </PopoverContent>
  );
}

export function WorkspaceBar() {
  const { state } = useChat();
  const { workspace, workspaceBusy } = state;
  const [menu, setMenu] = useState<Menu | null>(null);
  useEffect(() => {
    if (!workspace.path || !('requestIdleCallback' in window)) return;
    const task = window.requestIdleCallback(preloadMenus);
    return () => window.cancelIdleCallback(task);
  }, [workspace.path]);
  function changeMenu(name: Menu, open: boolean) {
    setMenu((active) => (open ? name : active === name ? null : active));
  }
  const locked = state.workspaceLocked;
  const project =
    workspace.recent.find((row) => row.path === workspace.path)?.name ||
    workspace.path.split(/[\\/]/).filter(Boolean).pop() ||
    '选择项目';
  const branch = workspace.gitWarning || (workspace.detached ? `分离头指针 · ${workspace.branch}` : workspace.branch);
  if (!isMyGo() && !workspace.path)
    return (
      <p
        data-native-chat-workspace=""
        className="text-chat-foreground-faint text-2xs @container mt-1 flex min-h-5.5 min-w-0 shrink-0 items-center px-3"
      >
        浏览器仅供预览。请运行 pnpm dev，在桌面应用中选择项目、分支和本机模型。
      </p>
    );
  return (
    <div
      data-native-chat-workspace=""
      className="text-chat-foreground-faint text-2xs @container mt-1 flex h-5.5 min-w-0 shrink-0 items-center gap-1.5 px-3"
    >
      <span className="text-2xs text-chat-foreground-faint inline-flex h-5.5 shrink-0 items-center gap-1 px-1">
        <Server className="size-3" aria-hidden />
        {isRemote && (
          <span className="max-w-28 truncate" ref={titleOnOverflow(hostName)}>
            {hostName}
          </span>
        )}
      </span>
      <Popover open={menu === 'project'} onOpenChange={(open) => changeMenu('project', open)}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onPointerEnter={preloadMenus}
            onFocus={preloadMenus}
            disabled={workspaceBusy}
            className="aria-expanded:bg-accent aria-expanded:text-foreground h-5.5 max-w-56 min-w-0 shrink justify-start"
            aria-label={`选择项目：${project}`}
            title={workspace.path || undefined}
          >
            <Folder className="size-3" aria-hidden />
            <span className="text-2xs min-w-0 overflow-x-clip text-ellipsis whitespace-nowrap [text-box:trim-both_cap_alphabetic]">
              {project}
            </span>
          </Button>
        </PopoverTrigger>
        {menu === 'project' && (
          <ProjectMenu loadingFallback={<MenuLoading label="项目" />} close={() => changeMenu('project', false)} />
        )}
      </Popover>
      {workspace.path && (
        <Popover open={menu === 'branch'} onOpenChange={(open) => changeMenu('branch', open)}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onPointerEnter={preloadMenus}
              onFocus={preloadMenus}
              disabled={locked || workspaceBusy || !!workspace.gitWarning}
              tooltip={locked ? '请等此工作区的对话完成后再切换分支' : workspace.gitWarning || false}
              className="aria-expanded:bg-accent aria-expanded:text-foreground h-5.5 max-w-full min-w-0 shrink justify-start"
              aria-label={`切换分支：${branch}`}
            >
              <GitBranch className="size-3" aria-hidden />
              <span
                ref={titleOnOverflow(locked || workspace.gitWarning ? undefined : branch)}
                className="text-2xs min-w-0 overflow-x-clip font-mono text-ellipsis whitespace-nowrap [text-box:trim-both_cap_alphabetic]"
              >
                {branch}
              </span>
            </Button>
          </PopoverTrigger>
          {menu === 'branch' && (
            <BranchMenu
              key={workspace.path}
              loadingFallback={<MenuLoading label="分支" />}
              close={() => changeMenu('branch', false)}
            />
          )}
        </Popover>
      )}
    </div>
  );
}
