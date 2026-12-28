import { ArrowUpCircle, Copy, FileText, Hash, Info, Loader2, Settings, RotateCcw, Trash2 } from 'lucide-react';
import { PluginService, type Release } from '../../mygo';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Switch } from '../ui/switch';
import { PluginImage } from './art';
import { MarketCard, type CardProps } from './market-card';
import { PluginStatus } from './card-chips';
import { PluginMark } from './market-artwork';
import type { PluginListEntry as Entry } from './market';
import { themeChoice } from './theme-choice';
import type { Run } from './details';
export type CatalogCardHandlers = {
  openEntry: (key: string, logs?: boolean) => void;
  inspect: (release: Release, oneClick?: boolean) => void;
  confirm: (entry: Entry, mode: 'rollback' | 'uninstall') => void;
  run: Run;
  copy: (value: string, success: string) => void;
  failedKey: string;
  failure: string;
  readOnly: boolean;
  busy: boolean;
  checking: boolean;
  busyKey: string;
  active: Record<string, string>;
  applyAppearance: (release: Release) => Promise<void>;
};
function PluginToggle({ entry, handlers, compact = false }: { entry: Entry; handlers: CatalogCardHandlers; compact?: boolean }) {
  const { installed, name, pluginKey } = entry;
  if (!installed) return null;
  const { current, enabled } = installed;
  const disabled = handlers.busy || (!enabled && !!current.manifest.problems.length);
  const label = (enabled ? '禁用 ' : '启用 ') + name;
  function change(on: boolean) {
    handlers.run(async () => {
      await PluginService.manage(pluginKey, current.manifest.hash, on ? 'enable' : 'disable');
      if (on) await handlers.applyAppearance(current);
    });
  }
  if (compact)
    return (
      <Button
        type="button"
        variant="plain"
        className="hover:bg-foreground/5 relative inline-flex h-[18px] shrink-0 items-center rounded px-0.5"
        role="switch"
        aria-checked={enabled}
        aria-label={label}
        tooltip={label}
        disabled={disabled}
        onClick={() => change(!enabled)}
      >
        <PluginStatus enabled={enabled} />
      </Button>
    );
  return <Switch checked={enabled} disabled={disabled} onCheckedChange={change} aria-label={label} />;
}

export function InstalledActions({
  entry,
  handlers,
  inPage = false,
  embedded = false,
}: {
  entry: Entry;
  handlers: CatalogCardHandlers;
  inPage?: boolean;
  embedded?: boolean;
}) {
  const { installed: i, pluginKey: key, name } = entry;
  if (!i) return null;
  const { run, inspect, openEntry, confirm, copy, busy } = handlers;
  const { manifest: m, source } = i.current;
  const { choices, inUse } = themeChoice(m, handlers.active, 'light', i);
  const status = inUse ? (
    <span className="text-muted-foreground text-xs whitespace-nowrap">
      {inUse.themeMode === 'dark' ? '使用中 · 深色' : inUse.themeMode === 'light' ? '使用中 · 浅色' : '使用中'}
    </span>
  ) : choices.length > 0 ? (
    <Button
      variant="outline"
      size="xs"
      aria-label={'使用 ' + name}
      disabled={busy}
      onClick={() => run(() => handlers.applyAppearance(i.current))}
    >
      使用
    </Button>
  ) : null;
  return (
    <>
      {handlers.busyKey === key ? (
        <Loader2 className="text-muted-foreground size-4 animate-spin" />
      ) : i.update ? (
        <Button
          variant="outline"
          size="xs"
          className="max-w-full min-w-0 @max-[30rem]/row:max-w-16"
          title={'更新到 ' + i.update.manifest.version}
          disabled={busy}
          onClick={() => inspect(i.update!)}
          aria-label={'将 ' + name + ' 更新到 ' + i.update.manifest.version}
        >
          <ArrowUpCircle data-icon="inline-start" />
          <span className="max-w-32 truncate">
            更新<span className="@max-[30rem]/row:hidden @max-[26rem]/plugin-detail:hidden">到 {i.update.manifest.version}</span>
          </span>
        </Button>
      ) : !inPage && i.enabled && !m.problems.length ? (
        status
      ) : null}
      {(inPage || embedded) && <PluginToggle entry={entry} handlers={handlers} />}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost-muted" size="icon-xs" aria-label={name + ' 的更多操作'}>
            <Settings className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48 max-w-[calc(100vw-1rem)] wrap-anywhere">
          <DropdownMenuGroup>
            <DropdownMenuLabel className="line-clamp-2">{name}</DropdownMenuLabel>
            {!inPage && (
              <DropdownMenuItem onSelect={() => openEntry(key)}>
                <Info />
                详情
              </DropdownMenuItem>
            )}
            {!inPage && m.main && !handlers.readOnly && (
              <DropdownMenuItem onSelect={() => openEntry(key, true)}>
                <FileText />
                查看日志
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => copy(key, '已复制插件 ID')}>
              <Copy />
              复制插件 ID
            </DropdownMenuItem>
            {inPage && (
              <DropdownMenuItem onSelect={() => copy(m.hash, '已复制内容哈希')}>
                <Hash />
                复制内容哈希
              </DropdownMenuItem>
            )}
            {source.kind === 'catalog' && entry.catalogIds.includes(source.catalog) && (
              <DropdownMenuItem
                disabled={busy || handlers.checking}
                onSelect={() => run(() => PluginService.refreshCatalog(source.catalog))}
              >
                <ArrowUpCircle />
                检查更新
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            {i.previous && (
              <DropdownMenuItem disabled={busy} onSelect={() => confirm(entry, 'rollback')}>
                <RotateCcw />
                <span className="truncate">回滚到 {i.previous.manifest.version}…</span>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem variant="destructive" disabled={busy} onSelect={() => confirm(entry, 'uninstall')}>
              <Trash2 />
              移除…
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
export function CatalogCard({ entry, handlers, selected, embedded }: CardProps & { handlers: CatalogCardHandlers }) {
  const {
    installed: i,
    row: { release, otherInstall },
    name,
    pluginKey,
  } = entry;
  const m = release.manifest;
  const onOpen = () => handlers.openEntry(pluginKey);
  const failure = handlers.failedKey === pluginKey ? handlers.failure : '';
  const problems = m.problems.join('，');
  const review = m.execution !== 'data';
  const pending = handlers.busyKey === pluginKey;
  const action = i ? (
    <InstalledActions entry={entry} handlers={handlers} embedded={embedded} />
  ) : problems ? (
    <Button size="xs" variant="plain" className="text-status-warning-text text-xs whitespace-nowrap" onClick={onOpen}>
      暂不兼容
    </Button>
  ) : otherInstall ? (
    <Button size="xs" variant="outline" onClick={onOpen}>
      查看详情
    </Button>
  ) : (
    <Button
      variant="secondary"
      size="xs"
      className="h-5 rounded px-2 text-[11px]"
      aria-label={(review ? '审核并安装 ' : '安装 ') + name}
      disabled={handlers.busy}
      onClick={review ? onOpen : () => handlers.inspect(release, true)}
    >
      {pending ? (
        <>
          <Loader2 className="animate-spin" />
          正在安装…
        </>
      ) : failure && !review ? (
        '重试'
      ) : review ? (
        '审核并安装'
      ) : (
        '安装'
      )}
    </Button>
  );
  return (
    <MarketCard
      entry={entry}
      selected={!!selected}
      embedded={embedded}
      toggle={i && !embedded ? <PluginToggle entry={entry} handlers={handlers} compact /> : undefined}
      open={onOpen}
      failure={failure}
      action={action}
      artwork={
        <PluginImage
          cover
          image={entry.images.cover}
          lazy
          className="absolute inset-0 size-full"
          fallback={<PluginMark entry={entry} />}
        />
      }
    />
  );
}
