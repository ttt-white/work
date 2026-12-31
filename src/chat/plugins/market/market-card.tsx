import { Download } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/class-names';
import { Button } from '../../ui/button';
import { PluginAccess, PluginStatus } from './card-chips';
import { catalogSourceLabel, formatInstallCount, pluginInstallCountLabel, type PluginListEntry } from './market';
import { PluginMark } from './market-artwork';
import { sourceName } from '../model';

export type CardProps = { entry: PluginListEntry; selected?: boolean; embedded: boolean };

function marketCardRowClasses(embedded: boolean) {
  return cn(
    '@container/row relative flex min-h-20 min-w-0 items-center gap-3 rounded-lg px-3 py-2.5',
    embedded && 'px-1 @[28rem]/settings-section:min-h-16',
  );
}

export function PendingMarketCard({ embedded }: { embedded: boolean }) {
  return (
    <li aria-hidden className={marketCardRowClasses(embedded)}>
      <span className="plugin-skeleton-bar size-9 shrink-0 rounded-md @max-[13rem]/row:hidden" />
      <div
        className={cn(
          'flex min-w-0 flex-1 flex-col',
          embedded &&
            '@[28rem]/row:grid @[28rem]/row:grid-cols-[minmax(0,1fr)_auto] @[28rem]/row:items-center @[28rem]/row:gap-x-4',
        )}
      >
        <span className="flex h-[18px] items-center">
          <span className="plugin-skeleton-bar h-3 w-1/3 rounded" />
        </span>
        <span className="flex h-[18px] items-center">
          <span className="plugin-skeleton-bar h-2.5 w-4/5 rounded" />
        </span>
        <span
          className={cn(
            'flex min-h-6 items-center justify-between gap-2',
            embedded && '@[28rem]/row:col-start-2 @[28rem]/row:row-span-2 @[28rem]/row:row-start-1',
          )}
        >
          <span className={cn('plugin-skeleton-bar h-2 w-1/4 rounded', embedded && '@[28rem]/row:hidden')} />
          <span className="plugin-skeleton-bar h-5 w-12 rounded" />
        </span>
      </div>
    </li>
  );
}

// Keep the initial non-interactive row the same size while its controls load.
export function MarketCard({
  entry,
  selected,
  embedded,
  open,
  artwork,
  action,
  toggle,
  failure,
}: CardProps & {
  open?: () => void;
  artwork?: ReactNode;
  action?: ReactNode;
  toggle?: ReactNode;
  failure?: string;
}) {
  const { name, publisher, installed, description, installCount, row } = entry;
  const { manifest, source } = row.release;
  const notice = failure || manifest.problems.join('，');
  const state = installed && (installed.enabled ? '已启用' : '已禁用');
  const local = source.kind === 'folder' || source.kind === 'development';
  const byline = local || publisher === 'local' ? sourceName(source) : publisher;
  const catalog = source.kind === 'catalog' ? catalogSourceLabel(entry.catalogName, source.catalog) : '';
  return (
    <li
      data-plugin-key={open ? entry.pluginKey : undefined}
      aria-hidden={!open || undefined}
      className={cn(
        marketCardRowClasses(embedded),
        selected ? 'bg-(--work-selection)' : open && 'hover:bg-(--work-hover)',
        open && 'focus-within:ring-ring/50 focus-within:ring-2 focus-within:ring-inset',
      )}
    >
      <div className="relative size-9 shrink-0 overflow-hidden rounded-md @max-[13rem]/row:hidden" aria-hidden>
        <PluginMark entry={entry} fallback={artwork} />
      </div>
      <div
        className={cn(
          'flex min-w-0 flex-1 flex-col',
          embedded &&
            '@[28rem]/row:grid @[28rem]/row:grid-cols-[minmax(0,1fr)_auto] @[28rem]/row:items-center @[28rem]/row:gap-x-4',
        )}
      >
        <div className={cn('flex min-w-0 items-center justify-between gap-2', embedded && '@[28rem]/row:justify-start')}>
          <h4 className="min-w-0 truncate text-[13px] leading-[18px] font-semibold" title={name}>
            {open ? (
              <Button
                type="button"
                variant="plain"
                data-plugin-row-name=""
                onClick={open}
                aria-current={selected || undefined}
                aria-label={[name, byline, state].filter(Boolean).join(', ')}
                className={cn(
                  'block max-w-full truncate text-left after:absolute after:inset-0 after:rounded-lg',
                  selected && 'text-(--work-selection-foreground)',
                )}
              >
                {name}
              </Button>
            ) : (
              name
            )}
          </h4>
          {embedded && (
            <span className="text-muted-foreground hidden max-w-24 truncate text-xs @[28rem]/row:inline">
              {manifest.version && 'v' + manifest.version}
            </span>
          )}
          {embedded && (
            <span className="hidden @[28rem]/row:inline-flex">
              <PluginAccess manifest={manifest} />
            </span>
          )}
          {installed
            ? (toggle ?? <PluginStatus enabled={installed.enabled} />)
            : installCount !== null && (
                <span
                  data-plugin-install-count=""
                  className="text-muted-foreground inline-flex shrink-0 items-center gap-1 text-[11px] tabular-nums"
                  title={pluginInstallCountLabel(installCount)}
                >
                  <Download aria-hidden className="size-3" />
                  {formatInstallCount(installCount)}
                  <span className="sr-only">次安装</span>
                </span>
              )}
        </div>
        <p
          title={notice || description}
          className={cn(
            'min-w-0 text-xs leading-normal',
            notice
              ? failure
                ? 'text-destructive wrap-anywhere'
                : 'text-status-warning-text line-clamp-2 wrap-anywhere'
              : 'text-muted-foreground truncate',
          )}
        >
          {notice || description || entry.pluginKey}
        </p>
        <div
          className={cn(
            'flex min-h-6 min-w-0 items-center justify-between gap-2',
            embedded && '@[28rem]/row:col-start-2 @[28rem]/row:row-span-2 @[28rem]/row:row-start-1',
          )}
        >
          <div
            className={cn(
              'text-muted-foreground flex min-w-0 flex-1 items-center gap-2 text-[11px] leading-4',
              embedded && '@[28rem]/row:hidden',
            )}
          >
            <PluginAccess manifest={manifest} />
            <span className="truncate" title={catalog || byline}>
              {byline}
            </span>
            {installed && manifest.version && (
              <span className="max-w-24 truncate tabular-nums @max-[16rem]/row:hidden">v{manifest.version}</span>
            )}
            {installed && installCount !== null && (
              <span
                data-plugin-install-count=""
                className="inline-flex shrink-0 items-center gap-1 tabular-nums @max-[23rem]/row:hidden"
                title={pluginInstallCountLabel(installCount)}
              >
                <Download aria-hidden className="size-3" />
                {formatInstallCount(installCount)}
              </span>
            )}
          </div>
          <div
            className={cn(
              'relative flex max-w-[66%] shrink-0 flex-wrap items-center justify-end gap-1',
              embedded && 'gap-2 @[28rem]/row:max-w-full',
            )}
          >
            {action ?? <span className="plugin-skeleton-bar h-5 w-12 rounded" />}
          </div>
        </div>
      </div>
    </li>
  );
}
