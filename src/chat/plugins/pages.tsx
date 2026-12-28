import { memo, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '@/lib/class-names';
import { ClosePageButton, pageSurface } from '../components/page-layout';
import { useShellActions } from '../store';
import { usePlugins } from './client';
import { contributionKey, resolvePluginPage, type PluginPageTarget } from './model';
import { PluginPanel } from './panel';

const maxPages = 4;
function pageKey({ scope, panel }: PluginPageTarget) {
  return JSON.stringify([scope.project, scope.identity, scope.epoch, scope.key, scope.hash, panel]);
}

// Keep only connected views. An activation, permission prompt or failed load
// that outlives a selection must not start a new view in the background.
export const PluginPages = memo(function PluginPages({ target }: { target: PluginPageTarget | null }) {
  const { snapshot } = usePlugins();
  const { closePluginPage } = useShellActions();
  const [recent, setRecent] = useState<PluginPageTarget[]>([]);
  const root = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, [target]);
  if (!target && !recent.length) return null;
  const pages = new Map(recent.map((entry) => [pageKey(entry), entry]));
  if (target) pages.set(pageKey(target), target);
  const current = target && resolvePluginPage(snapshot, target);
  const label = current?.item.leftSidebarTitle;
  return (
    <div
      className={current ? 'relative isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-clip' : 'hidden'}
      data-app-page-column={current ? '' : undefined}
    >
      {current && (
        <div className="flex h-(--app-header-height) shrink-0 items-center justify-end pr-[calc(4px+var(--mygo-titlebar-inset-right,0px))] select-none [--app-region:drag]">
          <span
            className="text-muted-foreground absolute left-1/2 max-w-1/3 -translate-x-1/2 truncate text-[13px] font-medium max-[680px]:hidden"
            title={label}
          >
            {label}
          </span>
          <div className="[--app-region:no-drag]">
            <ClosePageButton label={'关闭 ' + label} close={closePluginPage} />
          </div>
        </div>
      )}
      {/* Moving an iframe in the DOM reloads it. Keep DOM order independent of recency. */}
      {[...pages.keys()].sort().map((key) => {
        const entry = pages.get(key)!;
        const visible = entry === target;
        const page = visible ? current : resolvePluginPage(snapshot, entry);
        if (!page) return null;
        const retain = (connected: boolean) => {
          setRecent((previous) => {
            if (connected && previous[0] && pageKey(previous[0]) === key) return previous;
            const others = previous.filter((item) => pageKey(item) !== key);
            if (connected) return [entry, ...others].slice(0, maxPages);
            return others.length === previous.length ? previous : others;
          });
        };
        return (
          <main
            key={key}
            ref={visible ? root : undefined}
            id={visible ? 'plugin-page' : undefined}
            data-rail-page={visible ? '' : undefined}
            data-plugin-page={visible ? contributionKey(page.manifest, page.item) : undefined}
            aria-label={page.item.leftSidebarTitle}
            inert={!visible}
            tabIndex={-1}
            className={cn(pageSurface, 'outline-none', !visible && 'hidden')}
          >
            <PluginPanel panel={page} page={{ visible, retain }} />
          </main>
        );
      })}
    </div>
  );
});
