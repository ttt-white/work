import { Ellipsis, FileArchive, FolderCog, FolderOpen, GitBranch, Library, Plus, RefreshCw } from 'lucide-react';
import { PluginService, type PluginSnapshot } from '../../../mygo';
import { SettingsToggle } from '../../features/settings/components/settings-layout';
import { Button } from '../../ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../ui/dropdown-menu';
import { usePluginSuggestions } from './suggestion-preferences';
import type { useMarketOperations } from './use-market-operations';

type MarketOptions = {
  snapshot: PluginSnapshot | null;
  ops: ReturnType<typeof useMarketOperations>;
  embedded: boolean;
};

export function MarketPreferences({ snapshot, ops, embedded }: MarketOptions) {
  const [{ enabled }, setSuggestions] = usePluginSuggestions();
  const { busy, readOnly, run } = ops.handlers;
  const options = [
    {
      title: '为未知文件推荐插件',
      checked: enabled,
      disabled: readOnly,
      onChange: (value: boolean) => setSuggestions({ enabled: value }),
    },
    {
      title: '每天自动检查插件更新',
      description: '更新仍需手动安装',
      checked: !!snapshot?.autoCheck,
      disabled: busy,
      onChange: (value: boolean) => run(() => PluginService.autoCheck(value)),
    },
  ];
  if (embedded)
    return (
      <div
        className="grid min-w-0 gap-y-1 border-b border-(--work-divider) pb-3 @[32rem]/settings-section:grid-cols-2 @[32rem]/settings-section:gap-x-8"
        role="group"
        aria-label="推荐与更新"
      >
        {options.map(({ title, description, ...toggle }) => (
          <div key={title} className="flex min-h-8 items-center justify-between gap-3 text-[13px]">
            <span title={description}>{title}</span>
            <SettingsToggle label={title} {...toggle} />
          </div>
        ))}
      </div>
    );
  return (
    <DropdownMenuGroup>
      {options.map(({ title, description, checked, disabled, onChange }) => (
        <DropdownMenuCheckboxItem
          key={title}
          checked={checked}
          disabled={disabled}
          onCheckedChange={onChange}
          onSelect={(event) => event.preventDefault()}
        >
          <span>
            {title}
            {description && <span className="text-muted-foreground block text-xs">{description}</span>}
          </span>
        </DropdownMenuCheckboxItem>
      ))}
    </DropdownMenuGroup>
  );
}

export function MarketActions({
  snapshot,
  ops,
  embedded,
  open,
  onOpenChange,
  refresh,
  refreshing,
}: MarketOptions & {
  refresh: () => void;
  refreshing: boolean;
  open: boolean;
  onOpenChange: (value: boolean) => void;
}) {
  const {
    show,
    handlers: { busy },
  } = ops;
  return (
    <div className="flex items-center gap-1">
      <Button size="icon-toolbar" variant="ghost-muted" disabled={refreshing} aria-label="刷新目录" onClick={refresh}>
        <RefreshCw className={refreshing ? 'motion-safe:animate-spin' : undefined} />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost-muted" size="icon-toolbar" aria-label="添加插件" disabled={busy}>
            <Plus />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48">
          <DropdownMenuGroup>
            <DropdownMenuItem onSelect={() => show('local-path')}>
              <FolderOpen />
              从文件夹…
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => show('git')}>
              <GitBranch />从 Git URL…
            </DropdownMenuItem>
          </DropdownMenuGroup>
          {snapshot?.sdkFile && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem onSelect={() => show('sdk')}>
                  <FileArchive />
                  插件开发公共包…
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost-muted" size="icon-toolbar" aria-label="插件设置" tooltipSide="bottom">
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-w-[calc(100vw-1rem)]">
          <DropdownMenuGroup>
            <DropdownMenuItem disabled={busy} onSelect={() => show('sources')}>
              <Library />
              目录来源…
            </DropdownMenuItem>
            <DropdownMenuItem disabled={busy} onSelect={() => show('development')}>
              <FolderCog />
              开发文件夹…
            </DropdownMenuItem>
          </DropdownMenuGroup>
          {!embedded && (
            <>
              <DropdownMenuSeparator />
              <MarketPreferences snapshot={snapshot} ops={ops} embedded={false} />
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
