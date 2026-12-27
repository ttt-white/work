import type { ReactNode, RefObject } from 'react';
import { ClosePageButton, PageHeader, pageSurface } from '../components/page-layout';
import { cn } from '@/lib/class-names';
import { useRailPreferences } from '../lib/use-rail-preferences';
import { shortcutParts } from '../lib/keyboard-bindings';
import { useKeyboardBindings } from '../lib/use-keyboard-bindings';
import { ShortcutKeyCombo } from '../ui/shortcut-key-combo';
import { useShellActions } from '../store';

export function MarketFrame({
  embedded,
  detail,
  header,
  count,
  children,
  body,
}: {
  embedded: boolean;
  detail: boolean;
  header: ReactNode;
  count: number | null;
  children: ReactNode;
  body: RefObject<HTMLDivElement | null>;
}) {
  const [rail] = useRailPreferences();
  const key = useKeyboardBindings().chords['open-plugins'][0];
  const pluginMarketKeys = key ? shortcutParts(key) : [];
  const actions = useShellActions();
  if (embedded)
    return (
      <section
        data-settings-section="plugins"
        className="plugin-market @container/settings-section flex min-w-0 scroll-mt-8 flex-col gap-4"
        aria-label="插件"
      >
        {!detail && (
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 @max-lg/settings-section:grid @max-lg/settings-section:grid-cols-[minmax(0,1fr)_auto] @max-lg/settings-section:gap-2 @max-xs/settings-section:gap-x-1">
            <div className="min-w-0 flex-1 basis-56 @max-lg/settings-section:contents @lg/settings-section:flex @lg/settings-section:flex-col @lg/settings-section:gap-1">
              <h2 className="text-foreground flex min-w-0 flex-wrap items-center gap-2 text-xl leading-tight font-semibold wrap-anywhere @max-xs/settings-section:text-lg @max-[14rem]/settings-section:text-sm">
                插件
              </h2>
              <p className="text-muted-foreground max-w-3xl text-[13px] leading-5 wrap-anywhere @max-lg/settings-section:col-span-2 @max-lg/settings-section:row-start-2 @max-xs/settings-section:text-[13px]">
                主题、语言、命令等
                {key && <span className="ml-2">
                  打开方式（在 Work 文本字段中输入时除外）{' '}
                  <ShortcutKeyCombo
                    keys={pluginMarketKeys}
                    className="[&>span]:text-muted-foreground align-middle whitespace-nowrap [&>span]:mx-0.5 [&>span]:text-xs [&>span]:opacity-100"
                    keyCapClassName="min-w-6 font-[family-name:inherit]"
                  />
                </span>}
              </p>
            </div>
            <div className="max-w-full shrink-0 @max-lg/settings-section:col-start-2 @max-lg/settings-section:row-start-1">
              {header}
            </div>
          </div>
        )}
        <div ref={body} className="flex flex-col gap-4">
          {children}
        </div>
      </section>
    );
  return (
    <div className="plugin-market @container/rail-page flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <main
        data-plugins-page=""
        data-rail-page=""
        aria-label="插件"
        className={cn(pageSurface, 'relative')}
      >
        {!detail && (
          <PageHeader data-rail-page-header="" className="px-(--rail-page-gutter)">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              {rail.autoHide && <ClosePageButton label="关闭插件" close={actions.closeSettings} />}
              <h1 className="min-w-0 truncate text-[15px] font-semibold tracking-tight outline-none">插件</h1>
              {count === null ? (
                <span aria-hidden className="bg-muted size-5 shrink-0 rounded-full" />
              ) : (
                <div className="flex shrink-0 items-center gap-1.5">
                  <span
                    data-rail-page-count=""
                    className="bg-muted text-2xs text-muted-foreground inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 font-medium tabular-nums"
                  >
                    {count}
                  </span>
                </div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">{header}</div>
          </PageHeader>
        )}
        <section className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto">
          <div
            ref={body}
            className="flex flex-col gap-4 py-4 ps-(--rail-page-gutter) pe-[max(0px,calc(var(--rail-page-gutter)-100cqi+100%))]"
          >
            {children}
          </div>
        </section>
      </main>
    </div>
  );
}
