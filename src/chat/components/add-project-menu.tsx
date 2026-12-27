import { retryableDialog } from './retryable-lazy';
import { hostName, isRemote, windowsHost } from '../lib/remote-window';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '../ui/dialog';
import { Input } from '../ui/input';
import { Button } from '../ui/button';
import { createContext, useContext, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { FolderOpen, Globe, Plus } from 'lucide-react';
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

export type ProjectEntry = { kind: 'create' | 'clone' } | ({ kind: 'browse' } & ReturnType<typeof reviewProjects>);
type EntryAction = ProjectEntry['kind'];
type Launch = (action: EntryAction, selected?: (path: string) => void) => void;
const AdmissionContext = createContext<Launch | null>(null);
const AdmissionDialog = retryableDialog('添加项目', () => import('./project-admission-dialog'), ({ close }) => close());

export function ProjectAdmissionProvider({ catalog, children }: { catalog: WorktreeCatalog; children: ReactNode }) {
  const { actions, shell } = useShell();
  const [pending, setPending] = useState<{ entry: ProjectEntry; selected: ((path: string) => void) | undefined } | null>(null);
  const picking = useRef(false);
  const launch: Launch = async (action, selected) => {
    if (pending || picking.current || shell.workspaceBusy || shell.gitBusy) return;
    try {
      if (action !== 'browse') {
        setPending({ entry: { kind: action }, selected });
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
      setPending({ entry: { kind: 'browse', ...review }, selected });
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
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!busy) {
          setOpen(value);
          setError('');
          setPath('');
        }
      }}
    >
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>打开远程项目</DialogTitle>
          <DialogDescription className="text-muted-foreground text-sm">
            选择「{hostName}」上的项目，或输入该主机上的文件夹绝对路径。添加后会记入主机的最近项目。
          </DialogDescription>
        </DialogHeader>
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
          className="space-y-4"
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
          <DialogFooter>
            <Button type="submit" disabled={busy || !path.trim()}>
              添加并打开
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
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
  const choosing = useRef(false);
  if (isRemote) return <RemoteProject selected={selected}>{children}</RemoteProject>;
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) choosing.current = false;
      }}
    >
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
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
              launch?.(action, selected);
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
