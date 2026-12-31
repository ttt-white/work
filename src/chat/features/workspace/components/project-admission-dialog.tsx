import { ActionPopover } from '../../../shared/components/action-popover';
import type { ActionPopoverAnchor } from '@/chat/shared/lib/action-popover';
import type { ReactNode } from 'react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { ChevronDown, Folder, FolderOpen, GitBranch, LoaderCircle } from 'lucide-react';
import { AppService, type Workspace, type ProjectAdmission, type ProjectCloneProgress, type ProjectLocation } from '@/mygo';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';
import { Dialog, DialogContent, DialogTitle } from '@/chat/ui/dialog';
import { Input } from '@/chat/ui/input';
import { Progress } from '@/chat/ui/progress';
import { ToggleGroup, ToggleGroupItem } from '@/chat/ui/toggle-group';
import { cloneFolderName, projectFolderName, projectPreviewPath } from '@/chat/features/workspace/lib/project-admission';
import { cn } from '@/lib/class-names';
import type { ProjectEntry } from './add-project-menu';

const phases: Record<string, string> = {
  'Counting objects': '统计对象',
  'Compressing objects': '压缩对象',
  'Receiving objects': '接收对象',
  'Resolving deltas': '解析差异',
  'Updating files': '更新文件',
};
const blank: ProjectAdmission = { kind: 'browse', name: '', url: '', parent: '', paths: [] };
const caption = 'mb-1 block text-[11px] font-medium text-muted-foreground';
type Props = {
  anchor: ActionPopoverAnchor;
  entry: ProjectEntry;
  close: () => void;
  done: (workspace: Workspace, paths: string[], group?: string) => void;
};
function AdmissionFrame({
  entry,
  anchor,
  busy,
  close,
  children,
}: Pick<Props, 'entry' | 'anchor' | 'close'> & { busy: boolean; children: ReactNode }) {
  const modal = entry.kind === 'clone' || (entry.kind === 'browse' && !!entry.folder && entry.paths.length > 0);
  const title = entry.kind === 'create' ? '创建新项目' : entry.kind === 'clone' ? '从 URL 克隆' : '添加项目';
  const focus = (event: Event) => {
    const input = event.target instanceof HTMLElement && event.target.querySelector<HTMLInputElement>('[data-entry-start]');
    if (input) {
      event.preventDefault();
      input.focus();
    }
  };
  if (!modal)
    return (
      <ActionPopover
        anchor={anchor}
        title={title}
        busy={busy}
        onClose={close}
        onOpenAutoFocus={focus}
        data-project-admission={entry.kind}
      >
        {children}
      </ActionPopover>
    );
  return (
    <Dialog open onOpenChange={(open) => !busy && !open && close()}>
      <DialogContent
        data-project-admission={entry.kind}
        showClose={!busy}
        aria-describedby={undefined}
        className="min-w-0 [&>*]:min-w-0"
        onOpenAutoFocus={focus}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}
export default function ProjectAdmissionDialog({ entry, close, done, anchor }: Props) {
  const { actions } = useShell();
  const [operation, setOperation] = useState<'location' | 'submit' | null>(null);
  const [error, fail] = useState('');
  const busy = operation !== null;
  const [progress, report] = useState<ProjectCloneProgress | null>(null);
  const [suggestion, suggest] = useState('');
  const controller = useRef<AbortController | null>(null);
  const [location, setLocation] = useState<ProjectLocation>();
  const [parent, setParent] = useState(''),
    [expanded, expand] = useState(false);
  const [kind, setKind] = useState<'git' | 'folder'>('git');
  const [name, rename] = useState(''),
    [url, updateURL] = useState('');
  const [selected, select] = useState(entry.kind === 'browse' ? entry.paths : []);
  const folder = entry.kind === 'browse' ? entry.folder : '';
  const [group, setGroup] = useState(projectFolderName(folder));
  const [selection, showSelection] = useState(false);
  const clone = entry.kind === 'clone';
  const inferred = cloneFolderName(url);
  const project = name.trim() || (clone ? inferred : '');
  const validName = project && !/^(?:\.{1,2}|\.git)$/i.test(project) && !project.includes('\0') && !/[\\/\n\r]/.test(project);
  const clear = () => {
    suggest('');
    fail('');
  };
  const run = async (request: ProjectAdmission, group?: string) => {
    if (controller.current) return;
    const active = new AbortController();
    controller.current = active;
    setOperation('submit');
    report(null);
    clear();
    try {
      const result = await actions.admitProjects(request, active.signal, (value) => {
        if (controller.current === active) report(value);
      });
      if (result.conflict) {
        suggest(result.suggestedName);
        fail(
          '“' + result.conflict + '”' + (result.otherRepository ? '已用于另一个仓库' : '已存在且不为空') + '，请更改文件夹名称。',
        );
        return;
      }
      if (entry.kind === 'browse' && entry.skipped) actions.notifyToast('已跳过 ' + entry.skipped + ' 个非 Git 文件夹');
      done(result.workspace, request.paths.length ? request.paths : [result.workspace.path], group?.trim());
    } catch (e) {
      fail(active.signal.aborted ? '已取消克隆' : String(e instanceof Error ? e.message : e));
    } finally {
      controller.current = null;
      setOperation(null);
    }
  };
  const browseParent = async () => {
    setOperation('location');
    clear();
    try {
      const next = await AppService.projectLocation(true);
      if (next.createParent) {
        setLocation(next);
        setParent(clone ? next.cloneParent : next.createParent);
      }
    } catch (e) {
      fail(String(e));
    } finally {
      setOperation(null);
    }
  };
  const openSelected = useEffectEvent((paths: string[]) => run({ ...blank, paths }));
  useEffect(() => {
    let stale = false;
    if (entry.kind === 'browse') {
      if (!entry.folder)
        queueMicrotask(() => {
          if (!stale) void openSelected(entry.paths);
        });
    } else
      void AppService.projectLocation(false).then(
        (next) => {
          if (!stale) {
            setLocation(next);
            setParent(clone ? next.cloneParent : next.createParent);
            if (!next.gitAvailable) setKind('folder');
          }
        },
        (e) => {
          if (!stale) fail(String(e));
        },
      );
    return () => {
      stale = true;
      controller.current?.abort();
    };
  }, [entry, clone]);
  const notice = error && (
    <p role="alert" className="text-destructive text-xs wrap-anywhere">
      {error}
    </p>
  );
  const spinner = busy ? <LoaderCircle aria-hidden className="size-3.5 animate-spin" /> : null;
  const cancel = (
    <Button variant="outline" type="button" size="sm" disabled={busy} onClick={close}>
      取消
    </Button>
  );
  const locationField = (
    <div className="min-w-0">
      <label htmlFor="project-parent" className={caption}>
        {clone ? '克隆到' : '父文件夹'}
      </label>
      <div className="flex min-w-0 gap-2">
        <Input
          id="project-parent"
          disabled={busy}
          value={parent}
          readOnly={!clone}
          className="h-8 min-w-0 flex-1 text-xs"
          onChange={(e) => {
            clear();
            setParent(e.target.value);
          }}
        />
        <Button
          size="icon-sm"
          variant="outline"
          type="button"
          aria-label="选择父文件夹"
          className="h-8"
          disabled={busy}
          onClick={() => void browseParent()}
        >
          <FolderOpen />
        </Button>
      </div>
    </div>
  );
  const CardIcon = kind === 'folder' ? Folder : GitBranch;
  const ready =
    !!parent.trim() &&
    validName &&
    !busy &&
    (!clone || (url.trim() && location?.gitAvailable)) &&
    (clone || kind === 'folder' || location?.gitAvailable);
  const nested = entry.kind === 'browse' && entry.folder && entry.paths.length > 0;
  return (
    <AdmissionFrame entry={entry} anchor={anchor} busy={busy} close={close}>
      {entry.kind === 'browse' ? (
        <>
          <header className="flex flex-col gap-2">
            <h2 className="pr-4 text-base font-semibold">
              {nested ? '导入 Git 仓库' : folder ? '打开普通文件夹？' : '添加项目'}
            </h2>
            <p className="text-muted-foreground text-[13px] wrap-anywhere">
              {nested
                ? '在“' +
                  projectFolderName(folder) +
                  '”中找到 ' +
                  entry.paths.length +
                  ' 个仓库。可将仓库添加到项目组，或单独打开父文件夹。'
                : folder
                  ? '此文件夹不是 Git 仓库。可以浏览文件和聊天，工作树等 Git 功能不可用。'
                  : '正在添加 ' + selected.length + ' 个项目…'}
            </p>
          </header>
          {folder && <div className="bg-muted/50 rounded-md px-3 py-2 font-mono text-xs wrap-anywhere">{folder}</div>}
          {nested && (
            <>
              <div>
                <Button
                  variant="plain"
                  type="button"
                  aria-expanded={selection}
                  className="hover:bg-accent flex w-full items-center justify-between rounded-md border px-3 py-2 text-[13px]"
                  onClick={() => showSelection(!selection)}
                >
                  已选择 {selected.length} 个仓库 <ChevronDown className={cn('size-4', selection && 'rotate-180')} />
                </Button>
                {selection && (
                  <div className="scrollbar-sleek mt-2 max-h-48 overflow-y-auto px-1 text-xs">
                    <label className="flex items-center gap-2 py-1.5 font-medium">
                      <Checkbox
                        disabled={busy}
                        checked={selected.length === entry.paths.length || (!!selected.length && 'indeterminate')}
                        onCheckedChange={(on) => select(on ? entry.paths : [])}
                      />
                      全选
                    </label>
                    {entry.paths.map((path) => (
                      <label key={path} className="hover:bg-accent flex cursor-pointer items-center gap-2 rounded px-1 py-1.5">
                        <Checkbox
                          disabled={busy}
                          checked={selected.includes(path)}
                          onCheckedChange={(on) => select(on ? [...selected, path] : selected.filter((p) => p !== path))}
                        />
                        <span className="min-w-0 truncate">{path.slice(folder.length + 1)}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <label htmlFor="project-group" className={caption}>
                  项目组名称
                </label>
                <Input
                  id="project-group"
                  disabled={busy}
                  value={group}
                  maxLength={80}
                  placeholder={projectFolderName(folder)}
                  onChange={(e) => setGroup(e.target.value)}
                />
              </div>
            </>
          )}
          {notice}
          <footer className="flex flex-wrap justify-end gap-2">
            {cancel}
            {folder && (
              <Button
                size="sm"
                variant={nested ? 'outline' : 'default'}
                disabled={busy}
                onClick={() => void run({ ...blank, paths: [folder] })}
              >
                {nested ? '仅打开文件夹' : '打开文件夹'}
              </Button>
            )}
            {(nested || (!folder && error)) && (
              <Button
                size="sm"
                disabled={busy || !selected.length}
                onClick={() => void run({ ...blank, paths: entry.paths.filter((path) => selected.includes(path)) }, group)}
              >
                {spinner}
                {nested ? '导入所选仓库' : '重试'}
              </Button>
            )}
          </footer>
        </>
      ) : (
        <>
          <header className="flex flex-col gap-2">
            <h2 className="text-base font-semibold">{clone ? '从 URL 克隆' : '创建新项目'}</h2>
            <p className="text-muted-foreground text-[13px]">
              {clone ? '输入仓库的 Git 地址并选择克隆位置。' : '输入名称，选择项目类型和保存位置。'}
            </p>
          </header>
          <form
            className="min-w-0 space-y-3.5 pt-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (ready)
                void run({ ...blank, kind: clone ? 'clone' : kind, parent: parent.trim(), name: name.trim(), url: url.trim() });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
            }}
          >
            {clone ? (
              <>
                <div>
                  <label htmlFor="clone-url" className={caption}>
                    仓库 URL
                  </label>
                  <Input
                    id="clone-url"
                    data-entry-start=""
                    autoComplete="off"
                    spellCheck={false}
                    className="h-8 text-xs"
                    disabled={busy}
                    value={url}
                    onChange={(e) => {
                      clear();
                      updateURL(e.target.value);
                    }}
                    placeholder="https://github.com/owner/repo.git"
                  />
                </div>
                {locationField}
                <div>
                  <label htmlFor="clone-folder" className={caption}>
                    文件夹名称
                  </label>
                  <Input
                    id="clone-folder"
                    className="h-8 text-xs"
                    placeholder={inferred || '默认使用仓库名称'}
                    disabled={busy}
                    value={name}
                    onChange={(e) => {
                      clear();
                      rename(e.target.value);
                    }}
                  />
                </div>
                {location && !location.gitAvailable && <p className="text-destructive text-xs">未找到 Git，无法克隆仓库。</p>}
                {suggestion && (
                  <Button
                    size="xs"
                    variant="outline"
                    type="button"
                    onClick={() => {
                      rename(suggestion);
                      clear();
                    }}
                  >
                    使用“{suggestion}”
                  </Button>
                )}
              </>
            ) : (
              <>
                <div>
                  <label htmlFor="create-project-name" className={caption}>
                    名称
                  </label>
                  <Input
                    data-entry-start=""
                    id="create-project-name"
                    placeholder="my-project"
                    spellCheck={false}
                    autoComplete="off"
                    className="text-form h-8 font-mono"
                    disabled={busy}
                    value={name}
                    onChange={(e) => {
                      clear();
                      rename(e.target.value);
                    }}
                  />
                </div>
                <ToggleGroup
                  type="single"
                  variant="segmented-card"
                  size="xs"
                  value={kind}
                  disabled={busy}
                  aria-label="项目类型"
                  onValueChange={(value) => {
                    if (value === 'git' || value === 'folder') {
                      setKind(value);
                      clear();
                    }
                  }}
                >
                  <ToggleGroupItem value="git" disabled={!location?.gitAvailable}>
                    <GitBranch className="size-3.5" />
                    Git 仓库
                  </ToggleGroupItem>
                  <ToggleGroupItem value="folder">
                    <Folder className="size-3.5" />
                    文件夹
                  </ToggleGroupItem>
                </ToggleGroup>
                <div className="border-border bg-muted/30 min-w-0 rounded-md border">
                  <Button
                    variant="plain"
                    type="button"
                    className="hover:bg-accent/50 flex w-full min-w-0 items-start gap-2.5 rounded-md px-3 py-2.5 text-left"
                    onClick={() => expand(!expanded)}
                    aria-expanded={expanded}
                  >
                    <span className="border-border bg-background/60 text-muted-foreground mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md border">
                      <CardIcon className="size-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">
                        {kind === 'folder' ? '文件夹' : 'Git 仓库'} · {projectFolderName(parent) || '选择位置'}
                      </span>
                      <span className="text-muted-foreground mt-0.5 block truncate font-mono text-[11px]">
                        {projectPreviewPath(parent, project || 'my-project')}
                      </span>
                    </span>
                    <ChevronDown className={cn('text-muted-foreground mt-1 size-4 shrink-0', expanded && 'rotate-180')} />
                  </Button>
                  {expanded && <div className="border-border border-t p-3">{locationField}</div>}
                </div>
                {location && !location.gitAvailable && (
                  <p className="text-muted-foreground text-xs">未找到 Git，只能创建普通文件夹。</p>
                )}
                {kind === 'git' && location?.enclosingRepo && (
                  <p role="status" className="text-muted-foreground text-xs wrap-anywhere">
                    此位置位于另一个 Git 仓库中，创建后将形成嵌套仓库。{location.enclosingRepo}
                  </p>
                )}
              </>
            )}
            {project && !validName && (
              <p role="alert" className="text-destructive text-xs">
                请使用有效的单个文件夹名称。
              </p>
            )}
            {notice}
            <Button className="w-full" size={clone ? 'default' : 'lg'} type="submit" disabled={!ready}>
              {spinner}
              {operation === 'submit' ? (clone ? '正在克隆…' : '正在创建…') : clone ? '克隆仓库' : '创建项目'}
            </Button>
            {clone && operation === 'submit' && (
              <div className="space-y-1.5">
                <div className="text-muted-foreground flex items-center justify-between text-[11px]">
                  <span>
                    {progress ? phases[progress.phase] || '正在克隆' : '正在准备…'} {progress?.percent ?? 0}%
                  </span>
                  <Button type="button" variant="ghost-muted" size="xs" onClick={() => controller.current?.abort()}>
                    取消克隆
                  </Button>
                </div>
                <Progress aria-label="克隆进度" value={progress?.percent ?? 0} className="h-1.5" />
              </div>
            )}
          </form>
        </>
      )}
    </AdmissionFrame>
  );
}
