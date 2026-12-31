import { ActionPopover } from '../../../shared/components/action-popover';
import { menuPopoverAnchor, type ActionPopoverAnchor } from '@/chat/shared/lib/action-popover';
import { requestPlugin, usePlugins } from '../../../plugins/client';
import { contributions, fileEditors, contributionKey } from '../../../plugins/model';
import { isRemote, windowsHost as windows } from '../../../shared/lib/remote-window';
import { useState } from 'react';
import {
  Copy,
  ExternalLink,
  Eye,
  File,
  FilePlus,
  Files,
  FolderPlus,
  ListCollapse,
  Loader2,
  Pencil,
  Search,
  SquareTerminal,
  Trash2,
} from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { AppService, type WorkspaceFolderReview } from '@/mygo';
import { useShell } from '@/chat/store';
import { useKeyboardBindings } from '@/chat/shared/lib/use-keyboard-bindings';
import { Button } from '@/chat/ui/button';
import { isMarkdown, type ExplorerRow } from '@/chat/features/files/lib/workspace-files';
import { absoluteFilePath } from '@/chat/features/workspace/lib/workspace-drag';
import { copyTextToClipboard, type ContextMenuItem, type ContextMenuState } from '../../../shared/components/context-menu';
import { useFileOpenIn } from '../../workspace/components/workspace-open-in';
import type { InlineEdit } from './explorer-tree';

export const macExplorer = /Mac|iPhone|iPad/i.test(navigator.platform);

const revealLabel = macExplorer ? '在 Finder 中显示' : windows ? '在文件资源管理器中显示' : '打开所在文件夹';
export function copyExplorerPaths(project: string, rows: ExplorerRow[], absolute: boolean) {
  copyTextToClipboard(rows.map((row) => (absolute ? absoluteFilePath(project, row.path) : row.path)).join('\n'));
}

export function useExplorerMenu({
  disabled,
  edit,
  activate,
  remove,
  duplicate,
  collapse,
  find,
  add,
  fail,
}: {
  disabled: boolean;
  edit: (kind: InlineEdit['kind'], row?: ExplorerRow) => void;
  activate: (row: ExplorerRow) => void;
  remove: (rows: ExplorerRow[]) => void;
  duplicate: (row: ExplorerRow) => void;
  collapse: (path: string) => void;
  find: (dir: string) => void;
  add: (dir: string) => void;
  fail: (cause: unknown) => void;
}) {
  const {
    shell: { workspace },
    actions,
  } = useShell();
  const openIn = useFileOpenIn();
  const { labels } = useKeyboardBindings();
  const { snapshot } = usePlugins();
  const { path } = workspace;
  return (x: number, y: number, row: ExplorerRow | undefined, chosen: ExplorerRow[]): ContextMenuState => {
    const readOnly = disabled || !!row?.linked || !!row?.symlink;
    const items: ContextMenuItem[] = [
      { id: 'create-file', icon: <FilePlus />, label: '新文件', disabled: readOnly, onSelect: () => edit('create-file', row) },
      {
        id: 'create-folder',
        icon: <FolderPlus />,
        label: '新建文件夹',
        disabled: readOnly,
        onSelect: () => edit('create-folder', row),
      },
    ];
    if (!readOnly && snapshot?.project === path) {
      const directory = row?.directory ? row.path : row?.parent;
      const trigger = row
        ? Array.from(document.querySelectorAll<HTMLElement>('[data-row-path]')).find(
            (node) => node.dataset['rowPath'] === row.path,
          )
        : null;
      const anchor = menuPopoverAnchor({ trigger: trigger ?? null, clientX: x, clientY: y });
      for (const ext of contributions(snapshot, 'newFiles')) {
        items.push({
          id: 'new-plugin:' + contributionKey(ext.manifest, ext.item),
          label: '新建 ' + ext.item.title,
          icon: <FilePlus />,
          onSelect: () => requestPlugin({ kind: 'create', path: directory ? directory + '/' : '', anchor, ...ext }),
        });
      }
      if (row && !row.directory && chosen.length <= 1) {
        for (const ext of fileEditors(snapshot, row.path)) {
          items.push({
            id: 'open-plugin:' + contributionKey(ext.manifest, ext.item),
            label: '使用 ' + ext.item.title + ' 打开',
            icon: <File />,
            onSelect: () => requestPlugin({ kind: 'open', path: row.path, ...ext }),
          });
        }
      }
    }
    if (!row) return { x, y, width: 192, label: '文件管理器菜单', items };
    const protectedItem = readOnly || !row.version;
    items.push({ kind: 'separator', id: 'copy-section' });
    if (chosen.length === 1 && isMyGo() && !isRemote)
      items.push({
        id: 'copy',
        icon: <Copy />,
        label: '复制',
        disabled: row.symlink || row.linked,
        onSelect: () => void AppService.copyWorkspaceItems(path, [row.path]).catch(fail),
      });
    items.push(
      {
        id: 'absolute',
        icon: <Copy />,
        label: '复制路径',
        shortcut: labels['copy-path'],
        onSelect: () => copyExplorerPaths(path, chosen, true),
      },
      {
        id: 'relative',
        icon: <Copy />,
        label: '复制相对路径',
        shortcut: labels['copy-relative'],
        onSelect: () => copyExplorerPaths(path, chosen, false),
      },
    );
    if (row.directory) {
      if (!workspace.branch && !row.linked && !row.symlink)
        items.push({
          id: 'project',
          label: '添加为项目...',
          icon: <FolderPlus />,
          disabled: protectedItem,
          onSelect: () => add(row.path),
        });
      items.push({
        id: 'terminal',
        label: '在终端中打开',
        icon: <SquareTerminal />,
        disabled: row.linked || row.symlink,
        onSelect: () => actions.openTerminalTab({ workspacePath: path, initialDirectory: row.path }),
      });
      if (row.open)
        items.push({ id: 'collapse', label: '折叠文件夹', icon: <ListCollapse />, onSelect: () => collapse(row.path) });
      items.push({
        id: 'search',
        label: '在文件夹中查找',
        icon: <Search />,
        shortcut: labels['show-search'],
        disabled: row.linked || row.symlink,
        onSelect: () => find(row.path),
      });
    } else {
      items.push(
        { id: 'duplicate', label: '创建副本', icon: <Files />, disabled: protectedItem, onSelect: () => duplicate(row) },
        { id: 'view', label: '查看文件', icon: <File />, onSelect: () => activate(row) },
      );
      if (isMarkdown(row.path))
        items.push({
          id: 'preview',
          label: '打开 Markdown 预览',
          icon: <Eye />,
          onSelect: () => actions.openMarkdownPreview(row.path),
        });
    }
    if (workspace.branch && !row.linked && !row.symlink && chosen.length === 1) {
      items.push({
        id: 'git-history',
        label: row.directory ? '查看目录历史' : '查看文件历史',
        onSelect: () => actions.openGitView({ kind: 'file-history', hash: 'HEAD', path: row.path, directory: row.directory }),
      });
    }
    const submenu = openIn(row.path, !row.symlink && !row.linked);
    submenu.items = submenu.items.filter((item) => item.id !== 'file-manager');
    if (submenu.items[0]?.kind === 'separator') submenu.items.shift();
    const deletable = chosen.filter((item) => !item.linked && !item.symlink && item.version);
    if (!isRemote)
      items.push(submenu, {
        id: 'reveal',
        icon: <ExternalLink />,
        label: revealLabel,
        disabled: row.symlink || row.linked,
        onSelect: () => void AppService.revealWorkspaceItem(path, row.path).catch(fail),
      });
    items.push(
      { kind: 'separator', id: 'edit-section' },
      {
        id: 'rename',
        icon: <Pencil />,
        label: '重命名',
        disabled: protectedItem,
        shortcut: macExplorer ? '↩' : 'Enter',
        onSelect: () => edit('rename', row),
      },
      {
        id: 'delete',
        icon: <Trash2 />,
        label: '删除',
        disabled: protectedItem || !deletable.length,
        shortcut: labels['delete-file'],
        destructive: true,
        onSelect: () => remove(deletable),
      },
    );
    return { x, y, width: 256, label: row.label + ' 文件菜单', items };
  };
}

export function AddFolderDialog({ dir, close, anchor }: { dir: string; close: () => void; anchor: ActionPopoverAnchor }) {
  const {
    shell: { workspace },
    actions,
  } = useShell();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [folder, review] = useState<WorkspaceFolderReview>();
  const submit = async () => {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      const next = folder ?? (await AppService.reviewWorkspaceFolder(workspace.path, dir));
      if (!folder && !next.git) {
        review(next);
        return;
      }
      if (await actions.addWorkspaceFolder(next)) close();
      else {
        review(undefined);
        setError('无法添加项目，请检查文件夹或稍后重试。');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending(false);
    }
  };
  const title = folder ? '作为文件夹打开' : '添加项目';
  return (
    <ActionPopover anchor={anchor} title={title} busy={pending} onClose={close}>
      <header className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        <p className="text-muted-foreground text-sm">
          {folder ? (
            <>
              此文件夹不是 Git 仓库。你可以使用编辑器、终端和搜索，基于 Git 的功能将不可用。
              <span className="mt-2 block">已在本机检查此路径。</span>
            </>
          ) : (
            '将此文件夹添加为单独的 Work 项目。'
          )}
        </p>
      </header>
      <div className="border-border/70 bg-muted/35 text-muted-foreground rounded-md border px-3 py-2 font-mono text-xs break-all select-text">
        {absoluteFilePath(workspace.path, dir)}
      </div>
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
      <footer className="flex justify-end gap-2">
        <Button variant="outline" disabled={pending} onClick={close}>
          取消
        </Button>
        <Button disabled={pending} onClick={() => void submit()}>
          {pending ? <Loader2 className="size-4 animate-spin" /> : !folder ? <FolderPlus /> : null}
          {title}
        </Button>
      </footer>
    </ActionPopover>
  );
}
