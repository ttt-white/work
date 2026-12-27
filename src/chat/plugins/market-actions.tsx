import { ChevronDown, Ellipsis, FileArchive, FolderCog, FolderOpen, GitBranch, Library, Plus } from 'lucide-react';
import { PluginService, type PluginSnapshot } from '../../mygo';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { usePluginSuggestions } from './suggestion-preferences';
import type { useMarketOperations } from './use-market-operations';

export function MarketActions({
  snapshot,
  ops,
  open,
  onOpenChange,
}: {
  snapshot: PluginSnapshot | null;
  ops: ReturnType<typeof useMarketOperations>;
  open: boolean;
  onOpenChange: (value: boolean) => void;
}) {
  const [{ enabled }, setSuggestions] = usePluginSuggestions();
  const {
    show,
    handlers: { busy, run },
  } = ops;
  return (
    <div className="flex items-center gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" size="toolbar" aria-label="添加插件" disabled={busy}>
            <Plus data-icon="inline-start" />
            <span className="@max-[28rem]/rail-page:sr-only @max-[22rem]/settings-section:sr-only">添加插件</span>
            <ChevronDown data-icon="inline-end" />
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
        <DropdownMenuContent align="end" className="w-64 max-w-[calc(100vw-1rem)]">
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
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuCheckboxItem
              checked={enabled}
              onCheckedChange={(value) => setSuggestions({ enabled: value })}
              onSelect={(event) => event.preventDefault()}
            >
              为未知文件推荐插件
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={!!snapshot?.autoCheck}
              disabled={busy}
              onCheckedChange={(value) => run(() => PluginService.autoCheck(value))}
              onSelect={(event) => event.preventDefault()}
            >
              <span>
                每天自动检查插件更新<span className="text-muted-foreground block text-xs">更新仍需手动安装</span>
              </span>
            </DropdownMenuCheckboxItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
