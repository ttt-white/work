import { Check, PanelRight, Play, SlidersHorizontal } from 'lucide-react';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { PanelLoading } from '../ui/panel-loading';
import { usePlugins, requestPlugin, selectPanel, useWorkerStarting } from './client';
import { PanelIcon, PluginsIcon } from './appearance/icons';
import { retryableLazy } from '../shared/components/retryable-lazy';
import { contributionKey, panelFrame, pluginRef, versionKey, type Extension } from './model';
import { DeclarativePanel, Frame, NativePage, ReactPanel, type PanelRenderProps } from './panels/panel-loader';
import type { PageLifecycle } from './panels/page-lifecycle';
import type { useRailPanels } from './panels/rail';
import { cn } from '@/lib/class-names';

const WorklogConsent = retryableLazy('工作记录授权', async () => ({
  default: (await import('./panels/worklog-consent')).WorklogConsent,
}));

export function PanelButton({
  panel,
  extensions,
}: {
  panel: Extension | undefined;
  extensions: ReturnType<typeof useRailPanels>;
}) {
  const { panels, hidden, toggle } = extensions;
  if (!panels.length) return null;
  const active = panel && 'panel:' + contributionKey(panel.manifest, panel.item);
  const selected = panels.find((entry) => entry.id === active);
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          id="activity-plugins"
          type="button"
          variant="plain"
          className="app-rail-button"
          aria-label="插件面板"
          tooltip={selected ? '插件面板 · ' + selected.label : '插件面板'}
          aria-description={selected?.label}
          tooltipSide="bottom"
        >
          <PluginsIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-[min(22rem,90vw)]" data-activity-panel-menu="">
        {panels.map(({ id, panel: ext, label }) => (
          <DropdownMenuItem
            key={id}
            aria-current={id === active ? 'page' : undefined}
            className="aria-current:bg-accent"
            onSelect={() => {
              if (hidden.includes(id)) toggle(id);
              if (id !== active) requestPlugin({ kind: 'panel', ...ext });
            }}
          >
            <PanelIcon name={ext.item.icon} manifest={ext.manifest} />
            <span className="min-w-0 truncate">{label}</span>
            {label !== ext.manifest.name && (
              <span className="text-muted-foreground ml-auto max-w-32 truncate text-xs">{ext.manifest.name}</span>
            )}
          </DropdownMenuItem>
        ))}
        {panel && (
          <DropdownMenuItem onSelect={() => selectPanel('')}>
            <PanelRight />
            返回内置面板
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <SlidersHorizontal />
            自定义活动栏
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-w-[min(22rem,80vw)]">
            {panels.map(({ id, panel: ext, label }) => {
              const checked = !hidden.includes(id);
              return (
                <DropdownMenuItem
                  key={id}
                  role="menuitemcheckbox"
                  aria-checked={checked}
                  onSelect={(event) => {
                    event.preventDefault();
                    if (checked && active === id) selectPanel('');
                    toggle(id);
                  }}
                >
                  <PanelIcon name={ext.item.icon} manifest={ext.manifest} />
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  <Check className={cn('text-muted-foreground size-3.5', !checked && 'invisible')} />
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
export function PluginPanel({ panel, page }: { panel: Extension; page?: PageLifecycle }) {
  const { snapshot } = usePlugins();
  const ref = page?.scope ?? (snapshot && pluginRef(snapshot, panel.manifest));
  const starting = useWorkerStarting(ref);
  if (!snapshot || !ref) return null;
  const title = (page && panel.item.leftSidebarTitle) || panel.item.title;
  const loading = <PanelLoading label={title} />;
  if (starting) return loading;
  const install = snapshot.installed.find((i) => versionKey(i.current.manifest) === versionKey(panel.manifest));
  if (panel.manifest.main && !install?.running) {
    const blocked = install && !install.trusted ? 'Worker 信任已撤销' : install?.workerRecovery?.paused ? '已暂停自动恢复' : '';
    return (
      <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-[13px]">
        <p className="text-muted-foreground wrap-anywhere" role="status">
          {title} {blocked || '已停止'}
        </p>
        {blocked ? (
          <Button size="toolbar" variant="outline" onClick={() => requestPlugin({ kind: 'market', search: panel.manifest.name })}>
            管理插件
          </Button>
        ) : (
          <Button size="toolbar" variant="outline" onClick={() => requestPlugin({ kind: page ? 'page' : 'panel', ...panel })}>
            <Play />
            重新启动
          </Button>
        )}
      </div>
    );
  }
  if (panel.manifest.capabilities.includes('worklog:manage') && !install?.worklogSince)
    return <WorklogConsent scope={ref} name={panel.manifest.name} loadingFallback={loading} />;
  return <PanelView scope={ref} extension={panel} page={!!page} lifecycle={page} />;
}

export function PanelView({ scope, extension, page, lifecycle, previewTheme }: PanelRenderProps) {
  const key = lifecycle?.instance ?? JSON.stringify([scope, extension.item.id, page]);
  const title = (page && extension.item.leftSidebarTitle) || extension.item.title;
  const props = { scope, extension, page, lifecycle, previewTheme, loadingFallback: <PanelLoading label={title} /> };
  const mode = panelFrame(extension.item, page);
  if (mode === 'native') return page && lifecycle?.visible && !previewTheme ? <NativePage key={key} {...props} /> : null;
  if (mode === 'declarative') return <DeclarativePanel key={key} {...props} />;
  if (mode === 'react') return <ReactPanel key={key} {...props} />;
  return <Frame key={key} {...props} />;
}
