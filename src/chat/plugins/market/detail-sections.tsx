import { ArrowUpRight, ChevronRight } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/class-names';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { CategoryBadge } from './card-chips';
import { pluginFilterKinds } from './catalog-filter';
import { formatInstallCount, type PluginAuthor, type PluginListEntry } from './market';
import { PluginMark } from './market-artwork';

export function Section({ title, count, children }: { title: string; count?: string | undefined; children: ReactNode }) {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="mt-5 min-w-0 first:mt-0">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h3 className="text-[13px] font-semibold wrap-anywhere" id={heading}>
          {title}
        </h3>
        {count && <Badge className="tabular-nums">{count}</Badge>}
      </div>
      <div className="min-w-0 wrap-anywhere">{children}</div>
    </section>
  );
}

export function DetailRow({
  title,
  icon,
  detail,
  trailing,
}: {
  title: string;
  icon: ReactNode;
  detail?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-(--work-divider) py-2.5 first:border-t-0 @max-[22rem]/plugin-detail:gap-x-2">
      <span aria-hidden className="text-muted-foreground shrink-0 [&>svg]:size-4">
        {icon}
      </span>
      <div className="min-w-0 flex-1 basis-32">
        <p className="text-[13px] font-medium">{title}</p>
        {detail && <p className="text-muted-foreground mt-0.5 text-xs leading-4">{detail}</p>}
      </div>
      {trailing && (
        <div className="ml-auto flex max-w-full flex-wrap items-center gap-3 @max-[22rem]/plugin-detail:gap-2">{trailing}</div>
      )}
    </div>
  );
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Button
      type="button"
      variant="link"
      size="inline"
      className="max-w-full"
      title={href}
      onClick={() => window.open(href, '_blank', 'noopener,noreferrer')}
    >
      <span className="truncate">{children}</span>
      <ArrowUpRight data-icon="inline-end" />
    </Button>
  );
}

export function PluginInfo({
  entry,
  author,
  otherCount,
}: {
  entry: PluginListEntry;
  author: PluginAuthor | null;
  otherCount: number;
}) {
  const { source, manifest } = entry.row.release;
  const updated = Date.parse(entry.listing?.updatedAt ?? '');
  const { url = '' } = source;
  const repository = url.startsWith('https://') ? url.replace(/\.git$/, '') : '';
  const github = repository.startsWith('https://github.com/');
  const profile =
    author && repository.startsWith('https://github.com/' + author.publisher + '/')
      ? 'https://github.com/' + author.publisher
      : '';
  const branch = source.commit ? '/tree/' + source.commit + (source.path ? '/' + source.path : '') : '';
  const origin = author?.catalog
    ? '由目录“' + author.catalog + '”列出'
    : author?.provenance === 'git'
      ? '来自 Git 插件的标识'
      : '由插件声明';
  const rows = [
    ['版本', manifest.version],
    ['最新', entry.installed?.update?.manifest.version],
    ['上一版本', entry.installed?.previous?.manifest.version],
    ['更新于', Number.isFinite(updated) && new Date(updated).toLocaleDateString('zh-CN')],
    ['安装次数', entry.installCount !== null && formatInstallCount(entry.installCount)],
    ['需要', source.kind !== 'builtin' && manifest.engine && 'Work 插件接口 ' + manifest.engine],
    ['许可证', manifest.license],
    ['插件 ID', entry.pluginKey],
  ] as const;
  const categories = [...pluginFilterKinds(entry)];
  return (
    <>
      {author && (
        <Section title="发布者">
          <div data-plugin-author="" className="flex min-w-0 flex-col items-start gap-1.5 py-2">
            {profile ? (
              <ExternalLink href={profile}>{author.publisher}</ExternalLink>
            ) : (
              <strong className="text-sm font-semibold">{author.publisher}</strong>
            )}
            <p className="text-muted-foreground text-xs leading-5">{origin}。请核对插件来源。</p>
            {author.catalog && (
              <span className="text-muted-foreground text-xs">此目录中有 {otherCount + 1} 个同名发布者的插件</span>
            )}
          </div>
        </Section>
      )}
      <Section title={entry.installed ? '安装信息' : '插件信息'}>
        <dl className="flex min-w-0 flex-col gap-2 py-2 text-xs leading-5">
          {rows.map(
            ([label, value]) =>
              value && (
                <div key={label} className="flex min-w-0 justify-between gap-3">
                  <dt className="text-muted-foreground shrink-0">{label}</dt>
                  <dd className={cn('min-w-0 text-right select-text', label === '插件 ID' && 'font-mono')}>{value}</dd>
                </div>
              ),
          )}
          {!!categories.length && (
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground shrink-0">类别</dt>
              <dd className="flex min-w-0 flex-wrap justify-end gap-1">
                {categories.map((category) => (
                  <CategoryBadge key={category} category={category} />
                ))}
              </dd>
            </div>
          )}
        </dl>
        {repository && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-(--work-divider) py-2">
            <ExternalLink href={repository}>仓库</ExternalLink>
            {github && <ExternalLink href={repository + branch + '#readme'}>在 GitHub 上阅读 README</ExternalLink>}
          </div>
        )}
      </Section>
    </>
  );
}

export function ReleaseNotes({ entry }: { entry: PluginListEntry }) {
  const update = entry.installed?.update?.manifest;
  const notes = ((update ? update.listing : entry.listing)?.releaseNotes ?? '').trim();
  if (!notes) return null;
  const version = (update ?? entry.row.release.manifest).version;
  return (
    <Section title="新功能" count={version ? 'v' + version : undefined}>
      <p className="py-2 text-[13px] leading-6 whitespace-pre-wrap select-text">{notes}</p>
    </Section>
  );
}

export function RelatedPlugins({
  publisher,
  entries,
  open,
}: {
  publisher: string;
  entries: PluginListEntry[];
  open: (key: string) => void;
}) {
  if (!entries.length) return null;
  return (
    <Section title={'同一目录中由 ' + publisher + ' 发布的其他插件'} count={String(entries.length)}>
      <ul className="divide-y divide-(--work-divider)">
        {entries.map((entry) => (
          <li key={entry.pluginKey}>
            <Button
              type="button"
              variant="plain"
              data-related-plugin={entry.pluginKey}
              className="hover:bg-accent focus-visible:bg-accent flex w-full items-center gap-3 rounded-md py-2 text-left"
              onClick={() => open(entry.pluginKey)}
            >
              <PluginMark entry={entry} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">{entry.name}</span>
                <span className="text-muted-foreground block truncate text-xs">{entry.description}</span>
              </span>
              {entry.installed && <Badge>已安装</Badge>}
              <ChevronRight data-icon="inline-end" className="text-muted-foreground size-4 shrink-0" />
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  );
}
