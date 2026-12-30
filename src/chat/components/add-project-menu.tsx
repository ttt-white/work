import { retryableAction } from './retryable-lazy';
import { ActionPopover } from './action-popover';
import { actionPopoverAnchor, type ActionPopoverAnchor } from '@/chat/lib/action-popover';
import { hostName, isRemote, windowsHost } from '../lib/remote-window';
import { Input } from '../ui/input';
import { Button } from '../ui/button';
import { createContext, useContext, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { FolderOpen, Globe, Plus } from 'lucide-react';
import * as Slot from 'radix-ui/slot';
import type { WorktreeCatalog } from '@/chat/lib/use-worktree-catalog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/chat/ui/dropdown-menu';
import { AppService } from '@/mygo';
import { useShell } from '@/chat/store';
import { reviewProjects } from '@/chat/lib/project-admission';
import { RemoteDirectoryBrowser } from './remote-directory-browser';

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
function RemoteProject({ children, selected }: { children: ReactElement; selected: ((path: string) => void) | undefined }) {
  const { shell, actions } = useShell();
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<ActionPopoverAnchor>();
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const choose = async (recent?: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      let target = recent;
      if (target) {
        if (!(await actions.openProject(target))) throw new Error('无法打开该项目，请检查主机目录或稍后重试');
      } else {
        const result = await actions.admitProjects(
          { kind: 'browse', paths: [path.trim()], name: '', url: '', parent: '' },
          new AbortController().signal,
          () => {},
        );
        target = result.workspace.path;
      }
      if (selected) selected(target);
      else actions.revealActiveWorkspace();
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Slot.Root
        onClick={(event) => {
          if (event.defaultPrevented) return;
          setAnchor(actionPopoverAnchor(event.currentTarget));
          setPath('');
          setError('');
          setOpen(true);
        }}
      >
        {children}
      </Slot.Root>
      {open && (
        <ActionPopover
          anchor={anchor}
          title="打开远程项目"
          busy={busy}
          wide
          onClose={() => {
            setOpen(false);
            setPath('');
            setError('');
          }}
        >
          <header className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold">打开远程项目</h2>
            <p className="text-muted-foreground text-sm">
              浏览「{hostName}」上当前账户可访问的磁盘与目录，或填写绝对路径。添加后会记入主机的最近项目。
            </p>
          </header>
          <RemoteDirectoryBrowser onSelect={setPath} disabled={busy} />
          {shell.workspace.recent.length > 0 && (
            <div className="max-h-52 overflow-auto">
              {shell.workspace.recent.map((p) => (
                <Button
                  className="w-full justify-start"
                  variant="ghost"
                  disabled={busy}
                  key={p.path}
                  onClick={() => void choose(p.path)}
                >
                  <FolderOpen />
                  <span className="truncate">{p.name}</span>
                  <span className="text-muted-foreground truncate text-xs">{p.path}</span>
                </Button>
              ))}
            </div>
          )}
          <form
            className="flex flex-col gap-3"
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
            }}
            onSubmit={(e) => {
              e.preventDefault();
              if (path.trim()) void choose();
            }}
          >
            <Input
              aria-label="主机文件夹路径"
              autoComplete="off"
              placeholder={windowsHost ? 'D:\\项目\\应用' : '/home/me/project'}
              value={path}
              disabled={busy}
              onChange={(e) => setPath(e.target.value)}
            />
            {error && (
              <p role="alert" className="text-destructive text-xs">
                {error}
              </p>
            )}
            <footer className="flex justify-end">
              <Button type="submit" disabled={busy || !path.trim()}>
                添加并打开
              </Button>
            </footer>
          </form>
        </ActionPopover>
      )}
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
