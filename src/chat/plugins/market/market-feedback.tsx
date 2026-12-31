import { CircleAlert, PackageCheck, PackageOpen, SearchX, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '../../ui/button';
import type { CatalogTab } from './catalog-filter';

export function CatalogNotice({
  tone,
  title,
  body,
  actions,
}: {
  tone: 'error' | 'warning';
  title: string;
  body: string;
  actions: ReactNode;
}) {
  const Icon = tone === 'error' ? CircleAlert : TriangleAlert;
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className="bg-muted/60 flex min-w-0 flex-wrap items-start gap-2 rounded-lg px-3 py-2"
    >
      <Icon
        aria-hidden
        className={tone === 'error' ? 'text-destructive mt-0.5 size-4' : 'text-status-warning-text mt-0.5 size-4'}
      />
      <div className="min-w-0 flex-1 basis-48 text-xs leading-5 wrap-anywhere">
        <p className="font-medium">{title}</p>
        {body && <p className="text-muted-foreground">{body}</p>}
      </div>
      {actions && <div className="ml-auto flex items-center gap-1">{actions}</div>}
    </div>
  );
}

type EmptyProps = {
  query: string;
  filtered: boolean;
  tab: CatalogTab;
  hasCatalogEntries: boolean;
  readOnly: boolean;
  reset: () => void;
  choose: (tab: CatalogTab) => void;
  show: (mode: 'local-path' | 'sources') => void;
};
export function EmptyMarket({ query, filtered, tab, hasCatalogEntries, readOnly, reset, choose, show }: EmptyProps) {
  const narrowed = query || filtered;
  const installed = tab === 'installed' || tab === 'updates';
  const complete = tab === 'available' && hasCatalogEntries;
  const Icon = narrowed ? SearchX : complete ? PackageCheck : PackageOpen;
  const title = query
    ? '没有与“' + query + '”匹配的插件'
    : filtered
      ? '没有与这些筛选条件匹配的插件'
      : installed
        ? '尚未安装插件'
        : complete
          ? '目录中的插件已全部安装'
          : '暂无可浏览的插件';
  return (
    <section
      data-plugin-empty=""
      className="mx-auto flex max-w-md flex-col items-center gap-2 px-3 py-[clamp(1rem,12dvh,7rem)] text-center"
    >
      <span className="bg-muted text-muted-foreground mb-1 grid size-11 place-items-center rounded-xl">
        <Icon className="size-5" aria-hidden />
      </span>
      <h3 className="max-w-full text-sm font-semibold wrap-anywhere">{title}</h3>
      {!narrowed && !installed && !complete && (
        <p className="text-muted-foreground text-[13px] leading-5">
          {readOnly ? '插件服务暂时不可用。' : '从本地文件夹或 Git 仓库安装，也可以添加插件目录。'}
        </p>
      )}
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        {narrowed ? (
          <Button size="sm" variant="outline" onClick={reset}>
            {query && filtered ? '清除搜索和筛选' : query ? '清除搜索' : '清除筛选'}
          </Button>
        ) : installed || complete ? (
          <Button size="sm" variant="outline" onClick={() => choose(installed ? 'all' : 'installed')}>
            {installed ? '浏览所有插件' : '显示已安装的插件'}
          </Button>
        ) : (
          !readOnly && (
            <>
              <Button size="sm" onClick={() => show('local-path')}>
                安装插件…
              </Button>
              <Button size="sm" variant="outline" onClick={() => show('sources')}>
                添加目录…
              </Button>
            </>
          )
        )}
      </div>
    </section>
  );
}
