import { lazy, Suspense } from 'react';
const Debug = lazy(() => import('../panels/debug'));
import { useRef, useLayoutEffect, useState } from 'react';
import { ArrowLeft, Play, ShieldCheck, Square, PanelRight, Loader2 } from 'lucide-react';
import { PluginService, type Manifest, type PluginSnapshot, type Release } from '../../../mygo';
import { useShell } from '../../store';
import { Button } from '../../ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from '../../ui/dialog';
import { cn } from '@/lib/class-names';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../ui/tabs';
import { SelectField } from '../../ui/select';
import { recoveryScope } from '../../features/chat/lib/recovery-drafts';
import { PluginFeatures } from './features';
import { PluginSetting } from './plugin-setting';
import { grantPluginAccess, requestPlugin, restoreWorkerTrust } from '../client';
import { InstalledActions, type CatalogCardHandlers } from './cards';
import { PluginAccess, PluginStatus } from './card-chips';
import { catalogSourceLabel, pluginInstallCountLabel, type PluginAuthor, type PluginListEntry } from './market';
import { Section, PluginInfo, RelatedPlugins, ReleaseNotes } from './detail-sections';
import { PluginMark } from './market-artwork';
import { MarketGallery } from './market-gallery';
import {
  contributionKey,
  hasAuthorization,
  isRead,
  pendingPluginGrants,
  permissions,
  featureEnabled,
  pluginRef,
  sourceName,
  releaseKey,
  hasReactUI,
  trustsNative,
  trustsReact,
} from '../model';

export type Run = (work: () => Promise<unknown>) => void;
export function Permissions({ manifest: m }: { manifest: Manifest }) {
  return (
    <div className="flex flex-col gap-2 text-xs">
      {m.capabilities.length === 0 && !hasReactUI(m) && <p className="text-muted-foreground">未申请额外的宿主权限。</p>}
      {m.capabilities.map((c) => (
        <p key={c} className="flex items-center justify-between gap-2">
          <span>{permissions[c] ?? c}</span>
          <span className="text-muted-foreground shrink-0">
            {c === 'native:view'
              ? '首次打开时确认'
              : m.execution === 'trusted-native' && c === 'workspace:read'
                ? '可选'
                : c === 'worklog:manage'
                  ? '默认开启'
                  : isRead(c)
                    ? '默认授权全部项目'
                    : c.endsWith(':own')
                      ? '仅限此插件'
                      : c === 'notifications:show'
                        ? '本机通知'
                        : '默认授权'}
          </span>
        </p>
      ))}
      {m.execution === 'trusted-native' && (
        <p className="bg-status-warning/10 text-status-warning-text rounded-md p-3 leading-5">
          原生程序可以读写本机文件、执行命令。仅在确认信任后启动，插件内容变化后需要重新授权。
        </p>
      )}
      {hasReactUI(m) && (
        <p className="bg-status-warning/10 text-status-warning-text rounded-md p-3 leading-5">
          React 界面默认信任并直接加载。插件代码在 Work 主窗口内运行，可读取工作台数据、调用本机接口。
        </p>
      )}
      {m.main && (
        <p className="bg-status-warning/10 text-status-warning-text rounded-md p-3">
          首次安装后原生 Worker 会自动运行，可以使用当前系统账户直接读取文件、运行命令。撤销信任后需要手动确认才能再次运行。
        </p>
      )}
      {m.kinds.includes('customEditors') && (
        <p className="text-muted-foreground">编辑器接收所打开的文件内容，点击保存后直接写入。</p>
      )}
      {m.kinds.includes('previewProviders') && (
        <p className="text-muted-foreground">预览器只能读取当前预览的文件，不能修改原文件。</p>
      )}
    </div>
  );
}
export function Origin({ release: { source: s, manifest: m } }: { release: Release }) {
  return (
    <dl className="plugin-security-chrome bg-card text-muted-foreground grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs break-all">
      {(
        [
          ['标识', m.key],
          ['来源', [sourceName(s), s.url, s.path].filter(Boolean).join(' · ')],
          ['提交', s.commit],
          ['内容哈希', m.hash],
          ['运行方式', m.execution],
          ['Work 接口', s.kind === 'builtin' ? '' : m.engine],
          ['许可', m.license],
        ] as const
      )
        .filter(([, v]) => v)
        .map(([label, v]) => (
          <div className="contents" key={label}>
            <dt>{label}</dt>
            <dd className="text-foreground select-text">{v}</dd>
          </div>
        ))}
    </dl>
  );
}
const rowClass =
  'flex min-h-10 flex-wrap items-center justify-between gap-3 border-t border-border px-3.5 py-2 text-sm first:border-t-0';
export function Details({
  entry,
  entries,
  snapshot,
  back,
  showInstalled,
  handlers,
  previous,
  preview,
  openRelated,
  split,
  showLogs,
}: {
  entry: PluginListEntry;
  entries: PluginListEntry[];
  snapshot: PluginSnapshot;
  back: () => void;
  showInstalled: () => void;
  handlers: CatalogCardHandlers;
  previous: boolean;
  preview: boolean;
  split: boolean;
  showLogs: boolean;
  openRelated: (key: string) => void;
}) {
  const { row, installCount, name, publisher } = entry;
  const { inspect, run, busy, readOnly } = handlers;
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (!preview) heading.current?.focus({ preventScroll: true });
  }, [entry.pluginKey, preview]);
  const { shell } = useShell();
  const { install: i, release, alternatives } = row;
  const { manifest: m } = release;
  const recovery =
    i?.enabled &&
    i.trusted &&
    !i.running &&
    i.workerRecovery?.hash === m.hash &&
    (i.workerRecovery.paused || i.workerRecovery.retryAt)
      ? i.workerRecovery
      : null;
  const ref = pluginRef(snapshot, m);
  const trustWorker = i && !readOnly && m.main && !i.trusted && (
    <Dialog key={JSON.stringify(ref)}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" disabled={!i.enabled || busy}>
          <ShieldCheck />
          重新信任 Worker
        </Button>
      </DialogTrigger>
      <DialogContent data-plugin-review="worker">
        <DialogTitle>重新信任并启动 Worker？</DialogTitle>
        <DialogDescription>
          「{m.name}」{m.version} 将以你的系统账户运行，可以读取和修改本机文件、执行命令。确认后，Work 可以自动启动此插件的
          Worker。
        </DialogDescription>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">取消</Button>
          </DialogClose>
          <DialogClose asChild>
            <Button disabled={busy} onClick={() => run(() => restoreWorkerTrust(ref))}>
              信任并启动
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  const pendingGrants = i && !readOnly ? pendingPluginGrants(i) : [];
  const manage = (action: string) => run(() => PluginService.manage(m.key, m.hash, action));
  const hasFeatures = m.items.some((c) => !['settings', 'keybindings'].includes(c.kind));
  const panels = m.items.filter((c) => c.kind === 'panels' && i && featureEnabled(i, c.kind, c.id));
  const primaryPanel = m.main && panels.length === 1 ? panels[0] : undefined;

  const icons = m.items.filter((c) => c.kind === 'iconThemes' && i && featureEnabled(i, c.kind, c.id));
  const selectedIcons = icons.find((c) => snapshot.selected['iconThemes'] === contributionKey(m, c));
  const settings = m.items.filter((c) => c.kind === 'settings');
  const logs = snapshot.logs.filter((l) => l.key === m.key);
  const [activeTab, setActiveTab] = useState(showLogs ? 'logs' : 'details');
  const [debug, toggleDebug] = useState('');
  const [version, setVersion] = useState('');
  const alt = alternatives.find((c) => releaseKey(c) === version);
  const s = release.source;
  const catalog = s.kind === 'catalog' ? entry.catalogName : null;
  const author: PluginAuthor | null =
    publisher && publisher !== 'local'
      ? { publisher, catalog, provenance: catalog ? 'catalog' : s.kind === 'git' ? 'git' : 'manifest' }
      : null;
  const authorPlugins =
    author && catalog
      ? entries.filter((e) => e.publisher === publisher && e.pluginKey !== m.key && e.row.release.source.catalog === s.catalog)
      : [];
  const label = previous ? '返回' : '返回插件';
  const otherSources = [
    ...new Set(alternatives.filter((r) => r.source.catalog && r.source.catalog !== s.catalog).map((r) => sourceName(r.source))),
  ];
  const currentSource = s.kind === 'catalog' ? catalogSourceLabel(entry.catalogName, s.catalog) : sourceName(s);
  const facts = [author?.publisher, m.version && 'v' + m.version, installCount !== null && pluginInstallCountLabel(installCount)]
    .filter(Boolean)
    .join(' · ');
  const summary = entry.listing?.contributes ?? [];
  const actionLabel = '安装';
  const showPermissions = !!i || !!m.capabilities.length || !!m.main || hasReactUI(m);
  const sections = [
    { id: 'details', title: '详情' },
    ...(showPermissions ? [{ id: 'permissions', title: '权限' }] : []),
    { id: 'source', title: '版本与来源' },
    ...(i && !readOnly ? [{ id: 'logs', title: '运行日志' }] : []),
  ];
  const hasOverview = !!(
    entry.images.cover ||
    entry.images.screenshots.length ||
    entry.palettes.length ||
    m.main ||
    m.tasks.length ||
    hasFeatures ||
    summary.length ||
    settings.length ||
    entry.listing?.releaseNotes ||
    i?.update?.manifest.listing?.releaseNotes ||
    authorPlugins.length
  );

  const panelClass = 'scrollbar-sleek min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain py-5 outline-none';
  const columnClass =
    'scrollbar-sleek min-h-0 @[42rem]/plugin-detail:overflow-y-auto @[42rem]/plugin-detail:overscroll-contain @[42rem]/plugin-detail:py-5';
  return (
    <article
      className="@container/plugin-detail mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col wrap-anywhere"
      aria-labelledby="plugin-detail-heading"
      data-plugin-details={m.key}
    >
      <header className="scrollbar-sleek relative max-h-[55%] shrink-0 overflow-y-auto overscroll-contain">
        <div className="flex items-start gap-5 @max-[26rem]/plugin-detail:gap-2">
          {!preview && (
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-sm"
              className={split ? 'absolute top-0 right-0' : undefined}
              aria-label={label}
              onClick={back}
            >
              <ArrowLeft />
            </Button>
          )}
          <div className="shrink-0 @max-[15rem]/plugin-detail:hidden">
            <PluginMark entry={entry} large />
          </div>
          <div className={cn('min-w-0 flex-1', split && 'pr-9')}>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h3
                id="plugin-detail-heading"
                ref={heading}
                tabIndex={-1}
                title={name}
                className="line-clamp-2 min-w-0 text-2xl leading-tight font-semibold tracking-tight wrap-anywhere outline-none @max-[26rem]/plugin-detail:text-lg"
              >
                {name}
              </h3>
            </div>
            <div className="text-muted-foreground mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
              {facts && <span>{facts}</span>}
              <span className="plugin-security-chrome bg-background text-muted-foreground">{currentSource}</span>
            </div>
            {entry.description && (
              <p
                title={entry.description}
                className="text-foreground/85 mt-1.5 line-clamp-3 max-w-prose text-[13px] leading-5 @max-[26rem]/plugin-detail:line-clamp-2"
              >
                {entry.description}
              </p>
            )}
            <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-2 text-xs">
              {i && <PluginStatus enabled={i.enabled} />}
              {i?.enabled && m.main && <span>{i.draining || (i.running ? '运行中' : '未启动')}</span>}
              {i?.enabled && icons.length > 0 && <span>{selectedIcons ? '使用中 · ' + selectedIcons.title : '尚未应用'}</span>}
              <PluginAccess manifest={m} />
              {!i && m.execution === 'data' && (
                <span className="plugin-security-chrome text-muted-foreground inline-flex items-center gap-1.5 text-xs">
                  <ShieldCheck className="size-3.5" />
                  仅内容
                </span>
              )}
              {i?.enabled && primaryPanel && (
                <Button
                  size="sm"
                  disabled={busy}
                  aria-label={'打开 ' + primaryPanel.title}
                  onClick={() => requestPlugin({ kind: 'panel', manifest: m, item: primaryPanel })}
                >
                  <PanelRight />
                  {i.running || !m.main ? '打开面板' : '启动并打开'}
                </Button>
              )}
              {i?.enabled && icons.length === 1 && (
                <Button
                  size="sm"
                  disabled={busy}
                  variant={selectedIcons ? 'outline' : 'default'}
                  onClick={() => run(() => PluginService.select(m.key, m.hash, 'iconThemes', selectedIcons ? '' : icons[0]!.id))}
                >
                  {selectedIcons ? '恢复内置图标' : '应用图标'}
                </Button>
              )}
              {row.otherInstall ? (
                <Button
                  size="sm"
                  className="h-auto min-h-8 max-w-full whitespace-normal"
                  variant="outline"
                  onClick={showInstalled}
                >
                  管理已安装版本 · {sourceName(row.otherInstall.current.source)}
                </Button>
              ) : i ? (
                <InstalledActions entry={entry} handlers={handlers} inPage />
              ) : (
                <Button
                  size="toolbar"
                  className="max-w-full"
                  disabled={busy || !!m.problems.length}
                  aria-label={actionLabel + '：' + name}
                  onClick={() => inspect(release, true)}
                >
                  {handlers.busyKey === m.key && <Loader2 className="animate-spin" />}
                  {actionLabel}
                </Button>
              )}
            </div>
          </div>
        </div>
        {otherSources.length > 0 && s.kind === 'catalog' && (
          <p className="text-muted-foreground mt-1 text-xs">
            {otherSources.join('、')} 也收录了此插件。更新只来自安装时所用的目录，如需切换，请移除后重新安装。
          </p>
        )}
        {row.otherInstall && (
          <p className="text-muted-foreground text-sm">此插件已从其他来源安装。更换来源前请检查发布者与权限，并卸载已有版本。</p>
        )}
        {m.requiresIsolation && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-(--work-field) p-3 text-[13px]">
            <div className="flex min-w-32 flex-1 flex-col gap-1">
              <p className="font-medium">
                独立编辑器窗口 ·{' '}
                {snapshot.isolationReady ? '本机已通过隔离检查' : snapshot.checkingIsolation ? '验证中' : '需要本机验证'}
              </p>
              <p className="text-muted-foreground text-xs leading-5">
                编辑器使用临时会话，禁用网络访问和工作台接口。每次启动 Work 都会重新检查。{snapshot.isolationProblem}
              </p>
            </div>
            {!snapshot.isolationReady && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy || snapshot.checkingIsolation}
                onClick={() => run(() => PluginService.checkIsolation())}
              >
                验证隔离环境
              </Button>
            )}
          </div>
        )}
        {m.problems.length > 0 && (
          <p className="bg-muted mt-4 rounded-lg p-3 text-sm" role="status">
            暂不兼容 · {m.problems.join('，')}
          </p>
        )}
      </header>
      <Tabs
        className="mt-4 flex min-h-0 min-w-0 flex-1 flex-col"
        value={sections.some((section) => section.id === activeTab) ? activeTab : 'details'}
        onValueChange={setActiveTab}
      >
        <TabsList
          aria-label="插件详情"
          className="w-full shrink-0 gap-x-6 rounded-none border-b border-(--work-divider) bg-transparent p-0 @max-[22rem]/plugin-detail:gap-x-3"
        >
          {sections.map(({ id, title }) => (
            <TabsTrigger
              key={id}
              value={id}
              className="data-[state=active]:border-foreground -mb-px h-9 rounded-none border-b-2 border-transparent px-0 text-[13px] data-[state=active]:bg-transparent data-[state=active]:shadow-none"
            >
              {title}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent
          value="details"
          className={cn(
            panelClass,
            hasOverview && [
              '@[42rem]/plugin-detail:grid @[42rem]/plugin-detail:grid-cols-[minmax(0,1fr)_15rem]',
              '@[42rem]/plugin-detail:grid-rows-[minmax(0,1fr)] @[42rem]/plugin-detail:overflow-hidden @[42rem]/plugin-detail:py-0',
            ],
          )}
        >
          {hasOverview && (
            <div data-plugin-detail-scroll="" className={cn('min-w-0 @[42rem]/plugin-detail:pr-5', columnClass)}>
              <MarketGallery entry={entry} />
              {i && !readOnly && m.main && (
                <Section title="原生 Worker">
                  <div className="flex flex-col gap-3 py-3">
                    <p>{i.draining || (i.running ? '运行中' : i.trusted ? '当前未运行' : '尚未信任')}</p>
                    {recovery && (
                      <div role="status" className="bg-status-warning/10 text-status-warning-text rounded-md p-3 text-sm">
                        <p>
                          {recovery.paused
                            ? '此版本连续失败，已暂停自动恢复。可以重试一次、回滚或停用插件。'
                            : `应用服务异常，将于 ${new Date(recovery.retryAt).toLocaleTimeString()} 自动重试。`}
                        </p>
                        <p className="mt-1 text-xs break-all select-text">{recovery.reason}</p>
                      </div>
                    )}
                    <p className="text-muted-foreground text-xs">
                      {i.trusted
                        ? '需要本机 Node.js 24 或更高版本。启动失败时可查看运行日志并重试。'
                        : '自动启动已关闭。访问插件页面、切换项目或重启 Work 都不会恢复信任。'}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {!i.trusted ? (
                        trustWorker
                      ) : i.running ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => run(() => PluginService.stopWorker(m.key, m.hash))}
                        >
                          <Square />
                          停止
                        </Button>
                      ) : recovery ? (
                        <Button size="sm" disabled={busy} onClick={() => manage('retry-worker')}>
                          <Play />
                          重试一次
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          disabled={!i.enabled || busy}
                          onClick={() => requestPlugin({ kind: 'worker', manifest: m })}
                        >
                          <Play />
                          启动 Worker
                        </Button>
                      )}
                    </div>
                  </div>
                </Section>
              )}
              <PluginFeatures entry={entry} snapshot={snapshot} handlers={handlers} />
              {i && !readOnly && !!settings.length && (
                <Section title="插件设置">
                  {settings.map((c) => {
                    const raw = Object.hasOwn(i.settings, c.key) ? i.settings[c.key] : undefined;
                    return (
                      <PluginSetting
                        scope={recoveryScope(shell.workspace)}
                        key={JSON.stringify([recoveryScope(shell.workspace), m.key, m.hash, c.key])}
                        entry={c}
                        manifest={m}
                        raw={raw}
                        handlers={handlers}
                      />
                    );
                  })}
                </Section>
              )}
              <ReleaseNotes entry={entry} />
              {author && <RelatedPlugins publisher={author.publisher} entries={authorPlugins} open={openRelated} />}
            </div>
          )}
          <aside
            className={cn(
              'min-w-0',
              hasOverview && [
                'mt-6 @[42rem]/plugin-detail:mt-0 @[42rem]/plugin-detail:border-l @[42rem]/plugin-detail:border-(--work-divider) @[42rem]/plugin-detail:pl-5',
                columnClass,
              ],
            )}
          >
            <PluginInfo entry={entry} author={author} otherCount={authorPlugins.length} />
          </aside>
        </TabsContent>
        <TabsContent value="permissions" className={panelClass}>
          {showPermissions && (
            <Section title="可访问">
              <div className="py-3">
                <Permissions manifest={m} />
              </div>
              {i && !readOnly && m.execution === 'trusted-native' && (
                <div className={rowClass}>
                  <span className="text-muted-foreground min-w-40 flex-1 text-xs leading-5">
                    {trustsNative(i)
                      ? '已授权此版本。撤销将结束该插件在所有窗口中的会话和正在运行的任务。'
                      : '尚未授权。请从左侧菜单打开插件页面，确认后运行。'}
                  </span>
                  {trustsNative(i) && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => run(() => PluginService.grant(ref, 'native:view', false))}
                    >
                      撤销原生运行授权
                    </Button>
                  )}
                </div>
              )}
              {i && !readOnly && m.main && (
                <div className={rowClass}>
                  <span className="text-muted-foreground min-w-40 flex-1 text-xs leading-5">
                    {i.trusted
                      ? '撤销信任将立即停止 Worker，解除项目和目录关联。已经执行的操作无法撤回。'
                      : 'Worker 信任已撤销，确认后才会再次运行。'}
                  </span>
                  {i.trusted ? (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => manage('untrust')}>
                      撤销 Worker 信任
                    </Button>
                  ) : (
                    trustWorker
                  )}
                </div>
              )}
              {i && !readOnly && hasReactUI(m) && (
                <div className={rowClass}>
                  <span className="text-muted-foreground min-w-40 flex-1 text-xs leading-5">
                    {trustsReact(i)
                      ? '已信任此版本的所有 React 界面。撤销将关闭这些界面，已执行的操作无法撤回。'
                      : 'React 界面已关闭，可在打开页面时直接启用。'}
                  </span>
                  {trustsReact(i) && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => manage('untrust-react')}>
                      撤销 React 界面信任
                    </Button>
                  )}
                </div>
              )}
              {i && !readOnly && m.capabilities.includes('worklog:manage') && (
                <div className={rowClass}>
                  <span className="text-muted-foreground min-w-40 flex-1 text-xs leading-5">
                    授权后从现在起记录本机所有现有和新增项目中工作台、编排和自动化的任务与结果摘录，允许读写本插件已保存的日志。撤销后停止记录，已存日志仍保留。
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || (!i.enabled && !i.worklogSince)}
                    onClick={() => run(() => PluginService.grant(ref, 'worklog:manage', !i.worklogSince))}
                  >
                    <ShieldCheck />
                    {i.worklogSince ? '撤销工作日志授权' : '允许本机所有项目'}
                  </Button>
                </div>
              )}
              {i && pendingGrants.length > 1 && (
                <div className={rowClass}>
                  <span className="min-w-0 flex-1 text-xs wrap-anywhere">
                    Work 已加入及以后加入的全部项目 · 还有 {pendingGrants.length} 项可授权
                  </span>
                  <Button
                    size="sm"
                    disabled={busy || !i.enabled}
                    onClick={() => run(() => grantPluginAccess(ref, pendingGrants))}
                  >
                    <ShieldCheck />
                    一键统一授权
                  </Button>
                </div>
              )}
              {i &&
                !readOnly &&
                m.capabilities.filter(isRead).map((cap) => {
                  const granted = hasAuthorization(i, cap);
                  return (
                    <div className={rowClass} key={cap}>
                      <span className="min-w-0 flex-1 text-xs wrap-anywhere">
                        {permissions[cap]}
                        <span className="text-muted-foreground mt-1 block">Work 已加入及以后加入的全部项目</span>
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || (!granted && !i.enabled)}
                        onClick={() => run(() => PluginService.grant(ref, cap, !granted))}
                      >
                        <ShieldCheck />
                        {granted ? '撤销授权' : '允许全部 Work 项目'}
                      </Button>
                    </div>
                  );
                })}
            </Section>
          )}
        </TabsContent>
        <TabsContent value="source" className={panelClass}>
          <Section title="版本与来源">
            <div className="py-3.5">
              <Origin release={release} />
            </div>
            {!!alternatives.length && (
              <div className={rowClass}>
                <SelectField
                  className="max-w-full flex-1"
                  label="其他发布版本"
                  value={version}
                  options={[
                    { value: '', label: '其他发布版本' },
                    ...alternatives.map((r) => ({
                      value: releaseKey(r),
                      label: r.manifest.version + ' · ' + sourceName(r.source),
                    })),
                  ]}
                  change={setVersion}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    !alt ||
                    !!row.otherInstall ||
                    busy ||
                    !!alt.manifest.problems.length ||
                    alt.manifest.hash === i?.current.manifest.hash
                  }
                  onClick={() => alt && inspect(alt)}
                >
                  检查此版本
                </Button>
              </div>
            )}
          </Section>
        </TabsContent>
        <TabsContent value="logs" className={panelClass}>
          {i && !readOnly && (
            <Button
              variant="ghost-muted"
              size="xs"
              aria-expanded={debug === m.hash}
              onClick={() => toggleDebug(debug === m.hash ? '' : m.hash)}
            >
              {debug === m.hash ? '关闭调试' : '开发者调试'}
            </Button>
          )}
          {i && !readOnly && debug === m.hash && (
            <div className="mt-3">
              <Suspense fallback={<p>加载调试工具…</p>}>
                <Debug key={JSON.stringify(ref)} snapshot={snapshot} install={i} />
              </Suspense>
            </div>
          )}
          {i && !readOnly && (
            <div data-plugin-logs="" className="mt-5">
              <Section title="运行日志" count={String(logs.length)}>
                {logs.length ? (
                  <pre className="bg-muted/40 text-2xs px-3.5 py-2.5 font-mono leading-5 break-all whitespace-pre-wrap select-text">
                    {logs
                      .slice(0, 50)
                      .map((l) => new Date(l.time).toLocaleString() + '  ' + l.message)
                      .join('\n')}
                  </pre>
                ) : (
                  <p className="text-muted-foreground px-3.5 py-3 text-xs">暂无日志</p>
                )}
              </Section>
            </div>
          )}
        </TabsContent>
      </Tabs>
    </article>
  );
}
