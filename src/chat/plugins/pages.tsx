import { memo, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { cn } from '@/lib/class-names';
import { ClosePageButton, pageSurface } from '../components/page-layout';
import { useShellActions } from '../store';
import { usePlugins } from './client';
import { contributionKey, resolvePluginPage, type Extension, type PluginPageTarget } from './model';
import { PluginPanel } from './panel';
import { pageKey } from './page-assets';
import { PageMemory } from './page-memory';
import { ProjectAccess, ProjectPicker } from './project-picker';
import { ProjectPickerContext, usePluginProjects } from './use-plugin-projects';

const maxPages = 4;

type PageProps = Extension & {
  entry: PluginPageTarget;
  memory: PageMemory;
  visible: boolean;
  setRecent: Dispatch<SetStateAction<PluginPageTarget[]>>;
};

// Reordering the LRU shouldn't render every background panel. Pass the stable
// manifest and contribution separately, and bind the state once per keyed page.
const PageContent = memo(function PageContent({ manifest, item, entry, memory, visible, setRecent }: PageProps) {
  const [state] = useState(() => memory.forPage(entry));
  function retain(connected: boolean) {
    if (connected) state.touch();
    setRecent((previous) => {
      if (connected && previous[0] && pageKey(previous[0]) === state.key) return previous;
      const others = previous.filter((row) => pageKey(row) !== state.key);
      if (connected) return [entry, ...others].slice(0, maxPages);
      return others.length === previous.length ? previous : others;
    });
  }
  return (
    <PluginPanel
      panel={{ manifest, item }}
      page={{ visible, retain, state, ...(entry.route === undefined ? {} : { route: entry.route }) }}
    />
  );
});

// Keep only connected views. An activation, permission prompt or failed load
// that outlives a selection must not start a new view in the background.
export const PluginPages = memo(function PluginPages({ target }: { target: PluginPageTarget | null }) {
  const { snapshot } = usePlugins();
  const { closePluginPage } = useShellActions();
  const projects = usePluginProjects(target);
  const [recent, setRecent] = useState<PluginPageTarget[]>([]);
  const [memory] = useState(() => new PageMemory());
  useLayoutEffect(() => memory.prune(snapshot), [snapshot, memory]);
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
          {projects && <ProjectPicker {...projects.control} />}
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
      {projects && current && target && projects.missing.length > 0 && (
        <ProjectAccess key={pageKey(target)} name={current.manifest.name} scope={target.scope} missing={projects.missing} />
      )}
      {[...pages.keys()].sort().map((key) => {
        const entry = pages.get(key)!;
        const visible = entry === target;
        const page = visible ? current : resolvePluginPage(snapshot, entry);
        if (!page) return null;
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
            <ProjectPickerContext value={visible ? (projects?.bridge ?? null) : null}>
              <PageContent {...page} entry={entry} memory={memory} visible={visible} setRecent={setRecent} />
            </ProjectPickerContext>
          </main>
        );
      })}
    </div>
  );
});
