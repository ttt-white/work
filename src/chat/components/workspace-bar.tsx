import { titleOnOverflow } from '@/chat/lib/title-on-overflow';
import { hostName, isRemote } from '../lib/remote-window';
import { Folder, GitBranch, Server } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { useState } from 'react';
import { retryableLazy } from './retryable-lazy';
import { useChat } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';

const BranchMenu = retryableLazy('分支菜单', async () => ({ default: (await import('./source-control-branch')).BranchMenu }));

const loadProjects = () => import('./recent-project-menu');
const ProjectMenu = retryableLazy('项目菜单', loadProjects);
const preloadProjects = () => void loadProjects().catch(() => {});

export function WorkspaceBar() {
  const { state } = useChat();
  const { workspace, workspaceBusy } = state;
  const [menu, setMenu] = useState<'project' | 'branch' | null>(null);
  const close = () => setMenu(null);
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
      <Popover open={menu === 'project'} onOpenChange={(open) => setMenu(open ? 'project' : null)}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onPointerEnter={preloadProjects}
            onFocus={preloadProjects}
            disabled={workspaceBusy}
            className="h-5.5 max-w-56 min-w-0 shrink justify-start"
            aria-label={`选择项目：${project}`}
            title={workspace.path || undefined}
          >
            <Folder className="size-3" aria-hidden />
            <span className="text-2xs min-w-0 overflow-x-clip text-ellipsis whitespace-nowrap [text-box:trim-both_cap_alphabetic]">
              {project}
            </span>
          </Button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          collisionPadding={8}
          className="w-[min(22rem,var(--radix-popover-content-available-width))]"
        >
          <ProjectMenu close={close} />
        </PopoverContent>
      </Popover>
      {workspace.path && (
        <Popover open={menu === 'branch'} onOpenChange={(open) => setMenu(open ? 'branch' : null)}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={locked || workspaceBusy || !!workspace.gitWarning}
              tooltip={locked ? '请等此工作区的对话完成后再切换分支' : workspace.gitWarning || false}
              className="h-5.5 max-w-full min-w-0 shrink justify-start"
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
          <PopoverContent
            side="top"
            align="start"
            collisionPadding={8}
            className="w-[min(21rem,var(--radix-popover-content-available-width))]"
          >
            <BranchMenu key={workspace.path} close={close} />
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}
