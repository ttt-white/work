import { Check, Download } from 'lucide-react';
import type { MouseEventHandler, ReactNode } from 'react';
import { cn } from '@/lib/class-names';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { PluginChips } from './card-chips';
import { formatInstallCount, pluginInstallCountLabel, type PluginListEntry } from './market';
import { CoverPreview, PluginMark } from './market-artwork';

export type CardProps = {
  entry: PluginListEntry;
  variant?: 'compact' | 'cover';
  rank?: number | undefined;
  metaDetail?: string | undefined;
};

// The same geometry is used before the interactive module arrives. No pending row
// is focusable and artwork requests start only after the card is ready.
export function MarketCard({
  entry,
  variant = 'cover',
  rank,
  metaDetail,
  open,
  artwork,
  action,
  failure,
}: CardProps & {
  open?: MouseEventHandler<HTMLButtonElement>;
  artwork?: ReactNode;
  action?: ReactNode;
  failure?: string;
}) {
  const { name, publisher, installed, description, installCount, row } = entry;
  const compact = variant === 'compact';
  const preview = !!entry.images.cover || entry.palettes.length > 0 || !installed;
  const notice = failure || row.release.manifest.problems.join('，');
  const state = installed && (installed.enabled ? '已启用' : '已禁用');
  const title = (
    <h4 className="min-w-0 truncate text-[13px] leading-5 font-semibold" title={name}>
      {open ? (
        <Button
          type="button"
          variant="plain"
          data-plugin-row-name=""
          onClick={open}
          aria-label={[rank && '#' + rank, name, publisher, state].filter(Boolean).join(', ')}
          className="block max-w-full truncate text-left after:absolute after:inset-0 after:rounded-lg focus-visible:ring-0"
        >
          {name}
        </Button>
      ) : (
        name
      )}
    </h4>
  );
  const summary = (
    <p
      title={notice || description}
      className={cn(
        'min-w-0 text-xs leading-[18px] wrap-anywhere',
        notice ? (failure ? 'text-destructive' : 'text-status-warning-text') : 'text-muted-foreground line-clamp-2',
        !compact && preview && 'min-h-9',
      )}
    >
      {notice || description}
    </p>
  );
  const meta = (
    <p className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-4">
      {publisher && <span className="truncate">{publisher}</span>}
      {metaDetail ? (
        <span data-plugin-meta-detail="">{metaDetail}</span>
      ) : (
        installCount !== null && (
          <span
            data-plugin-install-count=""
            className="inline-flex items-center gap-1 tabular-nums"
            title={pluginInstallCountLabel(installCount)}
          >
            <Download aria-hidden className="size-3" />
            <span>
              {formatInstallCount(installCount)}
              <span className="sr-only"> 次安装</span>
            </span>
          </span>
        )
      )}
      {compact && <PluginChips entry={entry} variant="compact" />}
    </p>
  );
  const controls = (
    <div
      className={cn(
        'relative ml-auto flex min-h-6 max-w-full flex-wrap items-center justify-end gap-1.5',
        compact && (installed ? 'min-w-[4.125rem]' : 'min-w-20'),
      )}
    >
      {action ?? <span className="plugin-skeleton-bar h-6 w-16 rounded-md" />}
    </div>
  );
  return (
    <li
      data-plugin-key={open ? entry.pluginKey : undefined}
      aria-hidden={!open || undefined}
      className={cn(
        'bg-card text-card-foreground relative flex min-w-0 rounded-lg border border-(--work-divider) transition-colors',
        open &&
          'hover:border-foreground/20 focus-within:border-foreground/20 has-[[data-plugin-row-name]:focus-visible]:ring-ring has-[[data-plugin-row-name]:focus-visible]:ring-2',
        compact ? '@container/row flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2' : 'flex-col overflow-hidden',
      )}
    >
      {compact ? (
        <>
          {rank && (
            <span
              className="text-muted-foreground w-4 shrink-0 text-center text-xs tabular-nums @max-[18rem]/row:hidden"
              aria-hidden
            >
              {rank}
            </span>
          )}
          <div className="relative size-9 shrink-0 overflow-hidden rounded-lg @max-[19rem]/row:hidden" aria-hidden>
            {artwork ?? <PluginMark entry={entry} />}
          </div>
          <div className="flex min-w-0 flex-1 basis-32 flex-col gap-0.5">
            <div className="flex min-w-0 items-center gap-1.5">
              {title}
              {installed && <Check className="text-status-success size-3.5 shrink-0" role="img" aria-label="已安装" />}
            </div>
            {summary}
            {meta}
          </div>
          {controls}
        </>
      ) : (
        <>
          {preview && (
            <div className="relative aspect-[16/10] max-h-[min(14rem,32dvh)] overflow-hidden border-b border-(--work-divider)">
              {artwork ?? <CoverPreview entry={entry} />}
              {installed && (
                <Badge data-plugin-installed-badge="" className="bg-background text-foreground absolute top-2 left-2 shadow-xs">
                  <Check />
                  已安装
                </Badge>
              )}
            </div>
          )}
          <div className="flex flex-1 flex-col gap-1 px-3 py-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              {!preview && <PluginMark entry={entry} />}
              <div className="flex min-w-0 flex-col gap-0.5">
                {title}
                {meta}
              </div>
            </div>
            {summary}
            <div className="mt-auto flex flex-wrap items-center gap-1 pt-1">
              <PluginChips entry={entry} variant="cover" />
            </div>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-t border-(--work-divider) px-3 py-2">
            {state && <span className="text-muted-foreground shrink-0 text-xs">{state}</span>}
            {controls}
          </div>
        </>
      )}
    </li>
  );
}
