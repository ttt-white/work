import { ArrowUpCircle, Copy, FileText, Hash, Info, Loader2, MoreHorizontal, RotateCcw, Trash2 } from 'lucide-react';
import type { MouseEventHandler } from 'react';
import { PluginService, type Release } from '../../mygo';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Switch } from '../ui/switch';
import { PluginImage } from './art';
import { MarketCard, type CardProps } from './market-card';
import { CoverPreview, PluginMark } from './market-artwork';
import type { PluginListEntry as Entry } from './market';
import { themeChoice } from './theme-choice';
import type { Run } from './details';
export type CatalogCardHandlers = {
  openEntry: (key: string, logs?: boolean, trigger?: HTMLElement) => void;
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
export function InstalledActions({
  entry,
  handlers,
  inPage = false,
}: {
  entry: Entry;
  handlers: CatalogCardHandlers;
  inPage?: boolean;
}) {
  const { installed: i, pluginKey: key, name } = entry;
  if (!i) return null;
  const { run, inspect, openEntry, confirm, copy, busy } = handlers;
  const { manifest: m, source } = i.current;
  const { choices, inUse } = themeChoice(m, handlers.active, 'light');
  const status = inUse ? (
    <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs whitespace-nowrap">
      <span aria-hidden="true" className="bg-status-success size-1.5 rounded-full" />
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
          className="max-w-full min-w-0"
          disabled={busy}
          onClick={() => inspect(i.update!)}
          aria-label={'将 ' + name + ' 更新到 ' + i.update.manifest.version}
        >
          <ArrowUpCircle />
          <span className="truncate">更新到 {i.update.manifest.version}</span>
        </Button>
      ) : !inPage && i.enabled && !m.problems.length ? (
        status
      ) : null}
      <span className="relative inline-flex">
        <Switch
          checked={i.enabled}
          disabled={busy || (!i.enabled && !!m.problems.length)}
          onCheckedChange={(on) =>
            run(async () => {
              await PluginService.manage(key, m.hash, on ? 'enable' : 'disable');
              if (on) await handlers.applyAppearance(i.current);
            })
          }
          aria-label={(i.enabled ? '禁用 ' : '启用 ') + name}
        />
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label={name + ' 的更多操作'}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56 max-w-[calc(100vw-1rem)] wrap-anywhere">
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
          <DropdownMenuSeparator />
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
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
export function CatalogCard({
  entry,
  handlers,
  variant = 'cover',
  rank,
  metaDetail,
}: CardProps & { handlers: CatalogCardHandlers }) {
  const {
    installed: i,
    row: { release, otherInstall },
    name,
    pluginKey,
  } = entry;
  const m = release.manifest;
  const compact = variant === 'compact';
  const onOpen: MouseEventHandler<HTMLButtonElement> = (event) => handlers.openEntry(pluginKey, false, event.currentTarget);
  const failure = handlers.failedKey === pluginKey ? handlers.failure : '';
  const problems = m.problems.join('，');
  const review = m.execution !== 'data';
  const pending = handlers.busyKey === pluginKey;
  const action = i ? (
    <InstalledActions entry={entry} handlers={handlers} />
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
      variant="outline"
      size="xs"
      className={compact ? undefined : 'w-32'}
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
      variant={variant}
      rank={rank}
      metaDetail={metaDetail}
      open={onOpen}
      failure={failure}
      action={action}
      artwork={
        <PluginImage
          cover
          image={entry.images.cover}
          lazy
          className="absolute inset-0 size-full"
          fallback={compact ? <PluginMark entry={entry} /> : <CoverPreview entry={entry} />}
        />
      }
    />
  );
}
