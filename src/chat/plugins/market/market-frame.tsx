import { PackageOpen } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { ClosePageButton, PageHeader, pageSurface } from '../../shared/components/page-layout';
import { cn } from '@/lib/class-names';
import { useRailPreferences } from '../../features/sidebar/lib/use-rail-preferences';
import { shortcutParts } from '../../shared/lib/keyboard-bindings';
import { useKeyboardBindings } from '../../shared/lib/use-keyboard-bindings';
import { ShortcutKeyCombo } from '../../ui/shortcut-key-combo';
import { useShellActions } from '../../store';

export function MarketFrame({
  embedded,
  split,
  panel,
  header,
  children,
  body,
}: {
  embedded: boolean;
  split: boolean;
  panel: ReactNode;
  header: ReactNode;
  children: ReactNode;
  body: RefObject<HTMLDivElement | null>;
}) {
  const [rail] = useRailPreferences();
  const key = useKeyboardBindings().chords['open-plugins'][0];
  const actions = useShellActions();
  if (embedded)
    return (
      <section data-settings-section="plugins" className="@container/settings-section h-full min-w-0" aria-label="插件">
        <div ref={body} className="flex h-full min-w-0 flex-col">
          {panel ?? (
            <div
              data-plugin-list-pane=""
              className="scrollbar-sleek min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain pb-8"
            >
              <div className="flex min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-3">
                  <h1 className="text-xl font-semibold tracking-tight @max-xs/settings-section:text-lg">插件</h1>
                  {key && (
                    <span className="inline-flex @max-[17rem]/settings-section:sr-only" title="打开插件，输入文字时除外">
                      <span className="sr-only">打开方式（在 Work 文本字段中输入时除外）</span>
                      <ShortcutKeyCombo keys={shortcutParts(key)} size="compact" />
                    </span>
                  )}
                </div>
                {header}
              </div>
              {children}
            </div>
          )}
        </div>
      </section>
    );
  return (
    <main data-plugins-page="" data-rail-page="" aria-label="插件" className={cn(pageSurface, '@container/rail-page relative')}>
      <div ref={body} data-plugin-split={split} className="flex min-h-0 min-w-0 flex-1">
        {(split || !panel) && (
          <section
            aria-label="插件列表"
            className={cn(
              'flex min-h-0 min-w-0 flex-col',
              split ? 'w-[clamp(18rem,28cqi,23rem)] shrink-0 border-r border-(--work-divider)' : 'flex-1',
            )}
          >
            <PageHeader data-rail-page-header="" divided={false} className="h-10 pr-2 pl-3">
              <div className="flex min-w-0 items-center gap-2">
                {rail.autoHide && <ClosePageButton label="关闭插件" close={actions.closeSettings} />}
                <h1 className="truncate text-[13px] font-semibold">插件</h1>
              </div>
              {header}
            </PageHeader>
            <div
              data-plugin-list-pane=""
              className="scrollbar-sleek -mt-1 min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-3"
            >
              {children}
            </div>
          </section>
        )}
        {(split || panel) && (
          <section
            data-plugin-detail-pane=""
            aria-label="插件详情"
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-(--rail-page-gutter) pt-5"
          >
            {panel ?? (
              <div className="text-muted-foreground flex h-full flex-col items-center justify-center gap-3 text-[13px]">
                <PackageOpen className="size-8 opacity-50" strokeWidth={1.4} aria-hidden />
                选择插件查看详情
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
