import { useEffect, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { AppService, events, type OpenInApplication } from '@/mygo';
import { useShell } from '@/chat/store';
import {
  DropdownMenuGroup,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuSeparator,
  DropdownMenuItem,
} from '@/chat/ui/dropdown-menu';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import { ApplicationIcon } from './open-in-icon';
import type { ContextMenuSubmenuItem } from '../../../shared/components/context-menu';
import type { SidebarRow } from '@/chat/features/sidebar/lib/sidebar-projects';

const fallback: OpenInApplication[] = [{ id: 'vscode', label: 'VS Code', command: 'code' }];
const manager = /Mac/.test(navigator.userAgent)
  ? 'Finder'
  : /Windows/.test(navigator.userAgent)
    ? '文件资源管理器'
    : '文件管理器';
const readApplications = (signal: AbortSignal) => AppService.openInApplications.with({ signal })();

export function useApplications() {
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
