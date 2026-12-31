import { retryableAction } from '../../../shared/components/retryable-lazy';
import { actionPopoverAnchor, type ActionPopoverAnchor } from '@/chat/shared/lib/action-popover';
import { isRemote } from '../../../shared/lib/remote-window';
import { createContext, useContext, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { FolderOpen, Globe, Plus } from 'lucide-react';
import * as Slot from 'radix-ui/slot';
import type { WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/chat/ui/dropdown-menu';
import { AppService } from '@/mygo';
import { useShell } from '@/chat/store';
import { reviewProjects } from '@/chat/features/workspace/lib/project-admission';

export type ProjectEntry = { kind: 'create' | 'clone' } | ({ kind: 'browse' } & ReturnType<typeof reviewProjects>);
type EntryAction = ProjectEntry['kind'];
type Launch = (action: EntryAction, selected?: (path: string) => void, anchor?: ActionPopoverAnchor) => void;
const AdmissionContext = createContext<Launch | null>(null);
const AdmissionDialog = retryableAction('添加项目', () => import('./project-admission-dialog'), {
  dismiss: ({ close }) => close(),
  anchor: ({ anchor }) => anchor,
  modal: ({ entry }) => entry.kind === 'clone' || (entry.kind === 'browse' && !!entry.folder && entry.paths.length > 0),
});

export function ProjectAdmissionProvider({ catalog, children }: { catalog: WorktreeCatalog; children: ReactNode }) {
  const { actions, shell } = useShell();
  const [pending, setPending] = useState<{
    entry: ProjectEntry;
    anchor: ActionPopoverAnchor;
    selected: ((path: string) => void) | undefined;
  } | null>(null);
  const picking = useRef(false);
  const launch: Launch = async (action, selected, anchor = actionPopoverAnchor()) => {
    if (pending || picking.current || shell.workspaceBusy || shell.gitBusy) return;
    try {
      if (action !== 'browse') {
        setPending({ entry: { kind: action }, selected, anchor });
        return;
      }
      picking.current = true;
      const candidates = await AppService.pickProjectFolders();
      if (!candidates.length) return;
      const review = reviewProjects(candidates);
      if (!review.folder && !review.paths.length) {
        actions.notifyToast('所选文件夹中没有 Git 仓库。请单独选择普通文件夹。');
        return;
      }
      setPending({ entry: { kind: 'browse', ...review }, selected, anchor });
    } catch (e) {
      actions.notifyToast(String(e));
    } finally {
      picking.current = false;
    }
  };
  return (
    <AdmissionContext value={launch}>
      {children}
      {pending && (
        <AdmissionDialog
          anchor={pending.anchor}
          entry={pending.entry}
          close={() => setPending(null)}
          done={(workspace, paths, group) => {
            setPending(null);
            catalog.updateProjectMeta((meta) => {
              const next = { ...meta };
              for (const path of paths)
                next[path] = { ...meta[path], hidden: false, hiddenAt: undefined, ...(group ? { group } : {}) };
              return next;
            });
            catalog.refresh();
            if (pending.selected) pending.selected(workspace.path);
            else {
              if (catalog.open) catalog.close();
              actions.revealActiveWorkspace();
            }
          }}
        />
      )}
    </AdmissionContext>
  );
}
const RemoteProjectPopover = retryableAction('打开远程项目', () => import('../../remote/components/remote-project-popover'), {
  dismiss: ({ close }) => close(),
  anchor: ({ anchor }) => anchor,
});
function RemoteProject({ children, selected }: { children: ReactElement; selected: ((path: string) => void) | undefined }) {
  const [anchor, setAnchor] = useState<ActionPopoverAnchor>();
  return (
    <>
      <Slot.Root
        onPointerEnter={RemoteProjectPopover.preload}
        onFocus={RemoteProjectPopover.preload}
        onClick={(event) => {
          if (!event.defaultPrevented) setAnchor(actionPopoverAnchor(event.currentTarget));
        }}
      >
        {children}
      </Slot.Root>
      {anchor && <RemoteProjectPopover anchor={anchor} selected={selected} close={() => setAnchor(undefined)} />}
    </>
  );
}
export function AddProjectMenu({
  children,
  selected,
  align = 'start',
}: {
  children: ReactElement;
  selected?: (path: string) => void;
  align?: 'start' | 'end';
}) {
  const launch = useContext(AdmissionContext);
  const trigger = useRef<HTMLButtonElement>(null);
  const choosing = useRef(false);
  if (isRemote) return <RemoteProject selected={selected}>{children}</RemoteProject>;
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) choosing.current = false;
      }}
    >
      <DropdownMenuTrigger asChild ref={trigger}>
        {children}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        side="bottom"
        sideOffset={4}
        collisionPadding={8}
        data-add-project-menu=""
        className="w-60 max-w-[calc(100vw-16px)]"
        onCloseAutoFocus={(event) => {
          if (choosing.current) event.preventDefault();
        }}
      >
        <div className="text-muted-foreground flex min-h-[26px] items-center justify-between gap-2 py-0.5 pr-2 pl-2.5 text-[11px] select-none">
          <span className="font-semibold">添加项目</span>
          <span>本机</span>
        </div>
        {(
          [
            ['browse', FolderOpen, '浏览文件夹…'],
            ['clone', Globe, '从 URL 克隆…'],
            ['create', Plus, '创建新项目…'],
          ] as const
        ).map(([action, Icon, label]) => (
          <DropdownMenuItem
            key={action}
            onSelect={() => {
              choosing.current = action !== 'browse';
              launch?.(action, selected, actionPopoverAnchor(trigger.current));
            }}
          >
            <Icon className="size-3.5" />
            <span className="truncate">{label}</span>
            {action === 'browse' && <DropdownMenuShortcut>↵</DropdownMenuShortcut>}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
