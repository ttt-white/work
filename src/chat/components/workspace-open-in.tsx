import { Input } from '@/chat/ui/input';
import { useEffect, useState, useRef } from 'react';
import { AppWindow, Check, ChevronDown, FolderOpen, Pencil, Trash2 } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { AppService, events, type OpenInApplication } from '@/mygo';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuSeparator,
  DropdownMenuItem,
} from '@/chat/ui/dropdown-menu';
import { applicationPresets as presets } from '@/chat/lib/open-in-applications';
import { useScopedRead } from '@/chat/lib/use-scoped-read';
import { ApplicationIcon, ApplicationIconPicker } from './open-in-icon';
import type { ContextMenuSubmenuItem } from './context-menu';
import type { SidebarRow } from '@/chat/lib/sidebar-projects';

const fallback: OpenInApplication[] = [{ id: 'vscode', label: 'VS Code', command: 'code' }];
const manager = /Mac/.test(navigator.userAgent)
  ? 'Finder'
  : /Windows/.test(navigator.userAgent)
    ? '文件资源管理器'
    : '文件管理器';
const readApplications = (signal: AbortSignal) => AppService.openInApplications.with({ signal })();

function useApplications() {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (isMyGo()) return events.openInApplicationsChanged.on(() => setVersion((current) => current + 1));
    return undefined;
  }, []);
  const { value, error } = useScopedRead(isMyGo(), readApplications, version, 'open-in');
  return { apps: isMyGo() ? value : fallback, error };
}

export function useFileOpenIn() {
  const { apps, error } = useApplications();
  const { shell, actions } = useShell();
  return (relative: string, available: boolean): ContextMenuSubmenuItem => {
    const launch = (id: string) => {
      void AppService.openWorkspaceFileIn(shell.workspace.path, relative, id).catch((e) =>
        actions.notifyToast(e instanceof Error ? e.message : '无法打开文件'),
      );
    };
    return {
      id: 'open-in',
      kind: 'submenu',
      label: '打开于',
      icon: <FolderOpen />,
      disabled: !available || !isMyGo(),
      items: [
        ...(error
          ? [{ id: 'error', label: error, disabled: true, onSelect: () => {} }]
          : (apps ?? []).map((app) => ({
              id: app.id,
              label: app.label,
              icon: <ApplicationIcon {...app} />,
              onSelect: () => launch(app.id),
            }))),
        { id: 'file-manager', icon: <FolderOpen />, label: manager, onSelect: () => launch('file-manager') },
        { kind: 'separator', id: 'custom-sep' },
        {
          id: 'custom-apps',
          label: '自定义应用程序…',
          onSelect: () => actions.openSettings('general', null, 'general-open-in-apps'),
        },
      ],
    };
  };
}

export function WorkspaceOpenInItems({
  project,
  treeID = '',
  fullLabels = false,
}: {
  project: string;
  treeID?: string;
  fullLabels?: boolean;
}) {
  const { apps, error } = useApplications();
  const { actions } = useShell();
  function launch(id: string) {
    if (!isMyGo()) return;
    void AppService.openWorkspaceIn(project, treeID, id).catch((e) =>
      actions.notifyToast(e instanceof Error ? e.message : '无法打开工作区文件夹'),
    );
  }
  const label = (name: string) => (fullLabels ? '在 ' + name + ' 中打开' : name);
  return (
    <DropdownMenuGroup>
      {error ? (
        <DropdownMenuItem disabled>{error}</DropdownMenuItem>
      ) : (
        apps?.map((app) => (
          <DropdownMenuItem key={app.id} onSelect={() => launch(app.id)}>
            <ApplicationIcon {...app} />
            <span className="min-w-0 truncate">{label(app.label)}</span>
          </DropdownMenuItem>
        ))
      )}
      <DropdownMenuItem onSelect={() => launch('file-manager')}>
        <FolderOpen className="size-3.5" />
        {label(manager)}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => actions.openSettings('general', null, 'general-open-in-apps')}>
        自定义应用程序…
      </DropdownMenuItem>
    </DropdownMenuGroup>
  );
}
export function WorkspaceOpenIn({ row }: { row: SidebarRow }) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <FolderOpen className="size-3.5" />
        打开于
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-52" aria-label="打开于" collisionPadding={8}>
        <WorkspaceOpenInItems project={row.project.path} treeID={row.tree?.id ?? ''} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
export function OpenInSettings() {
  const { apps, error } = useApplications();
  return (
    <section
      className="border-border bg-background flex scroll-m-4 flex-col gap-3 rounded-xl border p-4"
      id="general-open-in-apps"
      tabIndex={-1}
    >
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : apps ? (
        <ApplicationList initial={apps} />
      ) : null}
    </section>
  );
}
function ApplicationList({ initial }: { initial: OpenInApplication[] }) {
  const [draft, renderDraft] = useState(initial);
  // An upload may finish after another field was edited or another row was removed.
  const currentDraft = useRef(initial);
  const setDraft = (next: OpenInApplication[]) => {
    currentDraft.current = next;
    renderDraft(next);
  };
  const [editing, setEditing] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const latest = useRef(initial);
  const confirmed = useRef(initial);
  const pending = useRef(Promise.resolve());
  const focus = useRef('');
  const commit = (next: OpenInApplication[]) => {
    const saved = next.flatMap((row) => {
      if (row.command.trim() && row.label.trim()) return [{ ...row, label: row.label.trim(), command: row.command.trim() }];
      return latest.current.filter((item) => item.id === row.id);
    });
    if (JSON.stringify(saved) === JSON.stringify(latest.current)) return;
    latest.current = saved;
    if (!isMyGo()) return;
    pending.current = pending.current.then(async () => {
      try {
        confirmed.current = await AppService.setOpenInApplications(saved);
        if (latest.current === saved) setError('');
      } catch (e) {
        if (latest.current !== saved) return;
        latest.current = confirmed.current;
        setError(e instanceof Error ? e.message : '无法保存打开方式设置');
      }
    });
  };
  const change = (next: OpenInApplication[]) => {
    setDraft(next);
    commit(next);
  };
  const changeIcon = (id: string, icon: string) => {
    change(
      currentDraft.current.map((app) => {
        if (app.id !== id) return app;
        const updated = { ...app };
        if (icon) updated.icon = icon;
        else delete updated.icon;
        return updated;
      }),
    );
  };
  const toggle = (id: string) =>
    setEditing((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const add = (preset?: (typeof presets)[number]) => {
    if (draft.length >= 8) return;
    const id = preset && !draft.some((r) => r.id === preset.id) ? preset.id : crypto.randomUUID();
    const next = [...draft, { id, label: preset?.label ?? '', command: preset?.command ?? '' }];
    if (preset) change(next);
    else {
      focus.current = id;
      setDraft(next);
      toggle(id);
    }
  };
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 grow basis-40 flex-col gap-1">
          <h3 className="text-sm font-medium">在应用程序中打开</h3>
          <p className="text-muted-foreground text-xs">选择文件和工作区“打开于”菜单中的应用。</p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="outline" disabled={draft.length >= 8}>
              添加应用程序
              <ChevronDown data-icon="inline-end" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-64"
            align="end"
            onCloseAutoFocus={(event) => {
              if (!focus.current) return;
              event.preventDefault();
              document.getElementById('app-label-' + focus.current)?.focus();
              focus.current = '';
            }}
          >
            <DropdownMenuGroup>
              {presets.map((p) => {
                const added = draft.some((row) => row.command.trim().toLowerCase() === p.command);
                return (
                  <DropdownMenuItem key={p.id} disabled={added} onSelect={() => add(p)}>
                    <ApplicationIcon command={p.command} />
                    {p.label}
                    {added ? (
                      <span className="text-muted-foreground ml-auto flex items-center gap-1 text-xs">
                        <Check className="size-3" />
                        已添加
                      </span>
                    ) : null}
                  </DropdownMenuItem>
                );
              })}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => add()}>
                <AppWindow className="size-3.5" />
                定制应用程序
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {draft.map((row) => {
        const edit = editing.has(row.id);
        const input = (field: 'label' | 'command', label: string) => (
          <label className="flex min-w-0 flex-col gap-1 text-xs">
            {label}
            <Input
              surface="plain"
              id={'app-' + field + '-' + row.id}
              aria-label={label}
              className="border-input bg-background focus-visible:ring-ring block h-8 w-full rounded-md border px-2 text-xs outline-none focus-visible:ring-1"
              value={row[field]}
              placeholder={field === 'label' ? '应用名称' : 'cursor'}
              spellCheck={false}
              onChange={(event) =>
                setDraft(draft.map((item) => (item.id === row.id ? { ...item, [field]: event.target.value } : item)))
              }
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              }}
            />
            {field === 'command' ? (
              <span className="text-muted-foreground block text-[11px]">可填写命令或可执行文件的绝对路径。</span>
            ) : null}
          </label>
        );
        return (
          <div key={row.id} className="border-border rounded-lg border p-3">
            <div className="flex items-center gap-2">
              <ApplicationIcon {...row} size={16} />
              <div className="min-w-0 flex-1 text-xs">
                <p className="truncate font-medium">{row.label || '新应用程序'}</p>
                <p className="text-muted-foreground truncate font-mono">{row.command || '设置命令'}</p>
              </div>
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={edit ? '折叠应用程序详细信息' : '编辑应用程序'}
                aria-expanded={edit}
                onClick={() => toggle(row.id)}
              >
                <Pencil className="size-3.5" />
              </Button>
              <Button
                variant="ghost-muted"
                size="icon-xs"
                className="hover:text-destructive"
                aria-label="删除应用程序"
                onClick={() => change(draft.filter((item) => item.id !== row.id))}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </div>
            {edit ? (
              <div className="mt-3 flex flex-col gap-3">
                <div
                  className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-3"
                  onBlur={(event) => {
                    if (event.currentTarget.contains(event.relatedTarget)) return;
                    commit(currentDraft.current);
                    setError(
                      !row.label.trim()
                        ? '请输入菜单标签以保存此应用。'
                        : !row.command.trim()
                          ? '请输入终端命令以保存此应用。'
                          : '',
                    );
                  }}
                >
                  {input('label', '菜单标签')}
                  {input('command', '终端命令')}
                </div>
                <ApplicationIconPicker app={row} onChange={(icon) => changeIcon(row.id, icon)} />
              </div>
            ) : null}
          </div>
        );
      })}
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </>
  );
}
