import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FolderTree,
  Info,
  ListCollapse,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/chat/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { projectNameFor } from '@/chat/features/sidebar/lib/sidebar-projects';
import type { ExplorerOptions } from '@/chat/features/files/lib/workspace-files';
import { WorkspaceOpenInItems } from '../../workspace/components/workspace-open-in';

import { useKeyboardBindings } from '@/chat/shared/lib/use-keyboard-bindings';

export function ExplorerToolbar({
  options,
  toggle,
  canCollapse,
  collapse,
  refresh,
  searchOpen,
  hasFilters,
  searchId,
  onSearch,
}: {
  options: ExplorerOptions;
  toggle: (key: keyof ExplorerOptions) => void;
  canCollapse: boolean;
  collapse: () => void;
  refresh: () => Promise<void>;
  searchOpen: boolean;
  hasFilters: boolean;
  searchId: string;
  onSearch: () => void;
}) {
  const {
    shell: { workspace },
  } = useShell();
  const { labels, hints, aria } = useKeyboardBindings();
  const project = projectNameFor(workspace.path, workspace.recent);
  const [refreshing, setRefreshing] = useState(false);
  const [spinner, setSpinner] = useState(false);
  useEffect(() => {
    if (!refreshing) return;
    const timer = window.setTimeout(() => setSpinner(true), 200);
    return () => window.clearTimeout(timer);
  }, [refreshing]);
  const run = () => {
    if (refreshing) return;
    setRefreshing(true);
    void refresh().finally(() => {
      setRefreshing(false);
      setSpinner(false);
    });
  };
  return (
    <div data-explorer-toolbar="" className="work-pane-tools">
      <span ref={titleOnOverflow(project)} className="work-section-title min-w-0 flex-1 truncate">
        {project}
      </span>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost-muted"
        data-explorer-search-toggle=""
        tooltip={'搜索文件 (' + [hints.find, hints['show-search']].filter(Boolean).join(' / ') + ')'}
        aria-keyshortcuts={[aria.find, aria['show-search']].filter(Boolean).join(' ')}
        aria-label="搜索文件"
        aria-controls={searchId}
        aria-expanded={searchOpen}
        className="aria-expanded:bg-accent aria-expanded:text-accent-foreground relative"
        onClick={onSearch}
      >
        <Search />
        {!searchOpen && hasFilters ? (
          <span data-search-filter-indicator="" className="bg-foreground absolute top-0.5 right-0.5 size-1.5 rounded-full" />
        ) : null}
      </Button>
      <Button
        type="button"
        variant="ghost-muted"
        size="icon-xs"
        aria-label="全部折叠"
        className="aria-disabled:cursor-not-allowed"
        aria-disabled={!canCollapse}
        onClick={() => {
          if (canCollapse) collapse();
        }}
      >
        <ListCollapse />
      </Button>
      <Button type="button" variant="ghost-muted" size="icon-xs" aria-label="刷新文件管理器" disabled={refreshing} onClick={run}>
        {spinner ? <Loader2 className="animate-spin" /> : <RefreshCw />}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost-muted" size="icon-xs" aria-label="更多文件管理器操作">
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48">
          <DropdownMenuCheckboxItem checked={options.compact} onCheckedChange={() => toggle('compact')}>
            紧凑显示文件夹
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem checked={options.dotfiles} onCheckedChange={() => toggle('dotfiles')}>
            显示点文件<DropdownMenuShortcut>{labels['toggle-dotfiles']}</DropdownMenuShortcut>
          </DropdownMenuCheckboxItem>
          {workspace.branch ? (
            <DropdownMenuCheckboxItem checked={options.ignored} onCheckedChange={() => toggle('ignored')}>
              显示 Git 忽略的文件
            </DropdownMenuCheckboxItem>
          ) : null}
          <DropdownMenuSeparator />
          <WorkspaceOpenInItems project={workspace.path} fullLabels />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export function ExplorerRoot({
  root,
  returnRoot,
  dirs,
  select,
  disabled,
}: {
  root: string;
  returnRoot: string;
  dirs: readonly string[];
  select: (path: string) => void;
  disabled: boolean;
}) {
  const name = root || '仓库根目录';
  return (
    <div
      className="border-border flex min-h-8 min-w-0 shrink-0 items-center gap-1 border-b px-2"
      data-ignore-file-explorer-keys="true"
    >
      {returnRoot ? (
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={disabled}
          tooltip={`返回 ${returnRoot}`}
          aria-label={`返回 ${returnRoot}`}
          onClick={() => select(returnRoot)}
        >
          <ArrowLeft />
        </Button>
      ) : null}
      {dirs.length ? (
        <nav className="flex min-w-0 flex-1 items-center" aria-label="资源管理器根目录">
          {root ? (
            <>
              <Button variant="ghost" size="icon-xs" disabled={disabled} aria-label="仓库根目录" onClick={() => select('')}>
                <FolderTree />
              </Button>
              <ChevronRight className="text-muted-foreground size-3 shrink-0" />
            </>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="xs" className="min-w-0 shrink" disabled={disabled} aria-label="资源管理器根目录">
                {!root ? <FolderTree /> : null}
                <span className="truncate" ref={titleOnOverflow(name)}>
                  {name}
                </span>
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" collisionPadding={8} className="w-72 max-w-[calc(100vw-1rem)]">
              <DropdownMenuRadioGroup value={root} onValueChange={select}>
                {['', ...dirs].map((dir) => (
                  <DropdownMenuRadioItem key={dir} value={dir}>
                    <span className="min-w-0 wrap-anywhere whitespace-normal">{dir || '仓库根目录'}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </nav>
      ) : (
        <span className="text-muted-foreground flex-1 truncate text-xs">稀疏检出</span>
      )}
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label="关于稀疏检出范围">
            <Info />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          aria-label="关于稀疏检出范围"
          align="end"
          collisionPadding={8}
          className="w-72 max-w-[var(--radix-popover-content-available-width)]"
        >
          <div className="space-y-2 p-3 text-xs">
            <p className="font-medium">稀疏检出</p>
            <p>切换目录只会改变显示范围。仓库根目录会显示已检出的根目录文件和上级目录文件。</p>
            <p className="text-muted-foreground">搜索范围仅包含磁盘上存在的文件。</p>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
