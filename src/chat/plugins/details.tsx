import { useRef, useLayoutEffect, Fragment, useState } from 'react';
import {
  ArrowLeft,
  Play,
  ShieldCheck,
  Square,
  FileCode,
  Palette,
  SquareTerminal,
  Shapes,
  PanelRight,
  FilePlus,
  FilePen,
  Terminal,
  Keyboard,
  Loader2,
  Type,
  Languages,
  Puzzle,
  MessagesSquare,
} from 'lucide-react';
import {
  PluginService,
  type Contribution,
  type Manifest,
  type PluginInstall,
  type PluginSnapshot,
  type Release,
} from '../../mygo';
import { useShell } from '../store';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { SelectField } from '../ui/select';
import { Switch } from '../ui/switch';
import { Textarea } from '../ui/textarea';
import { requestPlugin } from './client';
import { InstalledActions, type CatalogCardHandlers } from './cards';
import { PluginChips } from './card-chips';
import { pluginInstallCountLabel, type PluginAuthor, type PluginListEntry } from './market';
import { Section, DetailRow, PluginInfo, RelatedPlugins, ReleaseNotes } from './detail-sections';
import { PluginMark, ThemeColorSwatch } from './market-artwork';
import { MarketGallery } from './market-gallery';
import { contributionKey, hasGrant, isRead, permissions, pluginKinds, pluginRef, sourceName, releaseKey } from './model';

export type Run = (work: () => Promise<unknown>) => void;
export function Permissions({ manifest: m }: { manifest: Manifest }) {
  return (
    <div className="flex flex-col gap-2 text-xs">
      {m.capabilities.length === 0 && <p className="text-muted-foreground">未申请额外的宿主权限。</p>}
      {m.capabilities.map((c) => (
        <p key={c} className="flex items-center justify-between gap-2">
          <span>{permissions[c] ?? c}</span>
          <span className="text-muted-foreground shrink-0">
            {c === 'worklog:manage' ? '单独授权' : isRead(c) ? '按项目授权' : c.endsWith(':own') ? '仅限此插件' : c === 'notifications:show' ? '本机通知' : '逐次确认'}
          </span>
        </p>
      ))}
      {m.main && (
        <p className="bg-status-warning/10 text-status-warning-text rounded-md p-3">
          原生 Worker 默认关闭。完全信任后，它可以使用当前系统账户直接读取文件、运行命令，宿主无法限制这些直接操作。
        </p>
      )}
      {m.kinds.includes('customEditors') && (
        <p className="text-muted-foreground">编辑器仅接收你确认打开的文件内容，保存时会再次确认。</p>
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
const glyphs: Record<string, typeof Puzzle> = {
  themes: Palette,
  terminalThemes: SquareTerminal,
  iconThemes: Shapes,
  panels: PanelRight,
  newFiles: FilePlus,
  customEditors: FilePen,
  commands: Terminal,
  syntaxes: FileCode,
  fonts: Type,
  languagePacks: Languages,
  keybindings: Keyboard,
};
function Setting({ entry, install, run }: { entry: Contribution; install: PluginInstall; run: Run }) {
  const spec = JSON.parse(entry.setting) as {
    type: string;
    title: string;
    description?: string;
    enum?: Array<number | string>;
    enumLabels?: string[];
    minimum?: number;
    maximum?: number;
    maxLength?: number;
    multiline?: boolean;
    default?: string | number | boolean;
  };
  const { key, hash } = install.current.manifest;
  const raw = install.settings[entry.key];
  const initial = raw ? (JSON.parse(raw) as string | boolean | number) : (spec.default ?? '');
  const [value, setValue] = useState(String(initial));
  const save = (v: unknown) =>
    run(() => PluginService.setSetting(key, hash, entry.key, v === undefined ? '' : JSON.stringify(v)));
  const numeric = spec.type === 'number' || spec.type === 'integer';
  return (
    <div className={rowClass}>
      <div className="min-w-32 flex-1">
        <div>{spec.title}</div>
        {spec.description && <p className="text-muted-foreground text-xs">{spec.description}</p>}
      </div>
      {spec.type === 'boolean' ? (
        <Switch checked={initial === true} aria-label={spec.title} onCheckedChange={save} />
      ) : spec.enum ? (
        <SelectField
          className="w-auto max-w-full"
          value={JSON.stringify(initial)}
          label={spec.title}
          options={spec.enum.map((v, i) => ({ value: JSON.stringify(v), label: spec.enumLabels?.[i] ?? String(v) }))}
          change={(v) => save(JSON.parse(v))}
        />
      ) : (
        <div className="flex min-w-0 flex-1 basis-72 items-center gap-2">
          {spec.multiline ? (
            <Textarea value={value} onChange={(e) => setValue(e.target.value)} aria-label={spec.title} />
          ) : (
            <Input
              aria-label={spec.title}
              value={value}
              type={numeric ? 'number' : 'text'}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
          <Button
            size="sm"
            variant="secondary"
            disabled={String(initial) === value || (numeric && value.trim() === '')}
            onClick={() => save(numeric ? Number(value) : value)}
          >
            保存
          </Button>
        </div>
      )}
      {raw !== undefined && (
        <Button size="sm" variant="ghost-muted" onClick={() => save(undefined)}>
          重置
        </Button>
      )}
    </div>
  );
}
export function Details({
  entry,
  entries,
  snapshot,
  back,
  showInstalled,
  handlers,
  previous,
}: {
  entry: PluginListEntry;
  entries: PluginListEntry[];
  snapshot: PluginSnapshot;
  back: () => void;
  showInstalled: () => void;
  handlers: CatalogCardHandlers;
  previous: boolean;
}) {
  const { row, installCount, name, publisher } = entry;
  const { inspect, run, busy, readOnly } = handlers;
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, [entry.pluginKey]);
  const { shell } = useShell();
  const { install: i, release, alternatives } = row;
  const { manifest: m } = release;
  const ref = pluginRef(snapshot, m);
  const manage = (action: string) => run(() => PluginService.manage(m.key, m.hash, action));
  const rows = m.items.filter((c) => !['settings', 'keybindings'].includes(c.kind));
  const panels = m.items.filter((c) => c.kind === 'panels');
  const primaryPanel = m.main && panels.length === 1 ? panels[0] : undefined;

  const icons = m.items.filter((c) => c.kind === 'iconThemes');
  const selectedIcons = icons.find((c) => snapshot.selected['iconThemes'] === contributionKey(m, c));
  const settings = m.items.filter((c) => c.kind === 'settings');
  const logs = snapshot.logs.filter((l) => l.key === m.key);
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
  const currentSource =
    s.kind === 'builtin'
      ? '随 Work 附带'
      : s.kind === 'folder'
        ? '本地文件夹'
        : s.kind === 'development'
          ? '开发文件夹'
          : s.kind === 'git'
            ? 'Git URL'
            : catalog;
  const summary = entry.listing?.contributes ?? [];
  const actionLabel = m.execution === 'data' ? '安装' : '审核并安装';
  return (
    <article
      className="@container/plugin-detail mx-auto w-full max-w-5xl wrap-anywhere"
      aria-labelledby="plugin-detail-heading"
      data-plugin-details={m.key}
    >
      <div className="flex flex-wrap items-start gap-3 @max-[26rem]/plugin-detail:gap-x-2">
        <Button type="button" variant="ghost-muted" size="icon-sm" aria-label={label} onClick={back}>
          <ArrowLeft />
        </Button>
        <PluginMark entry={entry} large />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3
              id="plugin-detail-heading"
              ref={heading}
              tabIndex={-1}
              className="min-w-0 text-xl leading-tight font-semibold tracking-tight wrap-anywhere outline-none @max-[26rem]/plugin-detail:text-base"
            >
              {name}
            </h3>
          </div>
          <div className="text-muted-foreground mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
            {author && <span className="min-w-0 wrap-anywhere">{author.publisher}</span>}
            {['v' + m.version, installCount !== null ? pluginInstallCountLabel(installCount) : null, currentSource]
              .filter(Boolean)
              .map((fact, index) => (
                <Fragment key={fact}>
                  {(author || index > 0) && <span aria-hidden>·</span>}
                  <span>{fact}</span>
                </Fragment>
              ))}
          </div>
          <div className="mt-2 flex min-h-5 flex-wrap items-center gap-x-3 gap-y-1.5">
            <PluginChips entry={entry} />
            {i ? (
              <span className="text-muted-foreground text-xs">
                {!i.enabled
                  ? '已禁用'
                  : i.running
                    ? '运行中'
                    : selectedIcons
                      ? '使用中 · ' + selectedIcons.title
                      : icons.length
                        ? '已启用 · 尚未应用'
                        : m.main
                          ? '已启用 · 未启动'
                          : '已启用'}
              </span>
            ) : m.execution === 'data' ? (
              <span className="plugin-security-chrome text-muted-foreground inline-flex items-center gap-1.5 text-xs">
                <ShieldCheck className="size-3.5" />
                仅内容
              </span>
            ) : null}
          </div>
          {entry.description && <p className="text-foreground/85 mt-3 max-w-prose text-sm leading-6">{entry.description}</p>}
          {otherSources.length > 0 && s.kind === 'catalog' && (
            <p className="text-muted-foreground mt-1 text-xs">
              {otherSources.join('、')} 也收录了此插件。更新只来自安装时所用的目录，如需切换，请移除后重新安装。
            </p>
          )}
        </div>
        <div className="flex min-h-9 max-w-full flex-wrap items-center gap-2 @max-[46rem]/plugin-detail:basis-full">
          {i?.enabled && primaryPanel && (
            <Button
              size="sm"
              disabled={busy}
              aria-label={'打开 ' + primaryPanel.title}
              onClick={() => requestPlugin({ kind: 'panel', manifest: m, item: primaryPanel })}
            >
              <PanelRight />
              {i.running ? '打开面板' : i.trusted ? '启动并打开' : '审查并打开'}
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
            <Button size="sm" className="h-auto min-h-8 max-w-full whitespace-normal" variant="outline" onClick={showInstalled}>
              管理已安装版本 · {sourceName(row.otherInstall.current.source)}
            </Button>
          ) : i ? (
            <InstalledActions entry={entry} handlers={handlers} inPage />
          ) : (
            <Button
              size="sm"
              className="w-36"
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
      {row.otherInstall && (
        <p className="text-muted-foreground text-sm">此插件已从其他来源安装。更换来源前请检查发布者与权限，并卸载已有版本。</p>
      )}
      {m.requiresIsolation && (
        <div className="bg-(--work-field) mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg p-3 text-[13px]">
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
      <div className="mt-5 grid grid-cols-1 gap-5 @[46rem]/plugin-detail:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="min-w-0">
          <MarketGallery entry={entry} />
          {i && !readOnly && m.main && (
            <Section title="原生 Worker">
              <div className="flex flex-col gap-3 px-4 py-3">
                <p>{i.running ? '运行中' : i.trusted ? '已信任此版本，当前未运行' : '未信任，默认关闭'}</p>
                <p className="text-muted-foreground text-xs">
                  需要本机 Node.js 24 或更高版本。更新、回滚和开发目录变化都会清除信任。
                </p>
                <div className="flex flex-wrap gap-2">
                  {i.running ? (
                    <Button size="sm" variant="outline" onClick={() => run(() => PluginService.stopWorker(m.key, m.hash))}>
                      <Square />
                      停止
                    </Button>
                  ) : (
                    <Button size="sm" disabled={!i.enabled} onClick={() => requestPlugin({ kind: 'worker', manifest: m })}>
                      <Play />
                      {i.trusted ? '启动 Worker' : '审查并启动'}
                    </Button>
                  )}
                  {i.trusted && (
                    <Button variant="ghost" size="sm" onClick={() => manage('untrust')}>
                      撤销信任
                    </Button>
                  )}
                </div>
              </div>
            </Section>
          )}
          {!!(m.tasks.length + rows.length + summary.length) && (
            <Section title="为 Work 添加" count={String(m.tasks.length + (rows.length || summary.length))}>
              {m.tasks.map((task) => (
                <DetailRow
                  key={task.id}
                  icon={<MessagesSquare />}
                  title={task.title}
                  detail={task.slash ? '/' + task.slash : '消息菜单'}
                  trailing={
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!i?.enabled || busy}
                      onClick={() =>
                        requestPlugin({
                          kind: 'task',
                          manifest: m,
                          task,
                          text: '',
                          message: false,
                          groupId: shell.activeGroupId,
                          project: shell.workspace.path,
                        })
                      }
                    >
                      打开草稿
                    </Button>
                  }
                />
              ))}
              {!rows.length &&
                summary.map((c, n) => {
                  const Icon = glyphs[c.kind] ?? Puzzle;
                  const colors = entry.listing?.themePreview.find((p) => p.label === c.name);
                  return (
                    <DetailRow
                      key={n}
                      title={c.name}
                      icon={colors ? <ThemeColorSwatch background={colors.background} accent={colors.accent} /> : <Icon />}
                      detail={[pluginKinds[c.kind] ?? c.kind, c.detail].filter(Boolean).join(' · ')}
                    />
                  );
                })}
              {rows.map((item) => {
                const active = snapshot.selected[item.kind] === contributionKey(m, item);
                const shortcut = m.items
                  .filter((c) => c.kind === 'keybindings' && c.command === item.id)
                  .map((c) => c.key)
                  .join(' · ');
                const Icon = glyphs[item.kind] ?? Puzzle;
                const title = item.title || item.family || item.text || item.id;
                const colors = entry.listing?.themePreview.find((p) => p.label === title);
                let action;
                if (['themes', 'terminalThemes', 'iconThemes', 'fonts'].includes(item.kind))
                  action = (
                    <Button
                      disabled={!i?.enabled || busy}
                      size="xs"
                      variant={active ? 'secondary' : 'outline'}
                      onClick={() => run(() => PluginService.select(m.key, m.hash, item.kind, active ? '' : item.id))}
                    >
                      {active ? '恢复默认' : '应用'}
                    </Button>
                  );
                if (item.kind === 'commands')
                  action = (
                    <Button
                      disabled={!i?.enabled || busy}
                      size="xs"
                      variant="outline"
                      onClick={() => requestPlugin({ kind: 'command', manifest: m, item })}
                    >
                      运行命令
                    </Button>
                  );
                if (item.kind === 'panels')
                  action = (
                    <Button
                      disabled={!i?.enabled || busy}
                      size="xs"
                      variant="outline"
                      onClick={() => requestPlugin({ kind: 'panel', manifest: m, item })}
                    >
                      打开面板
                    </Button>
                  );
                if (item.kind === 'newFiles')
                  action = (
                    <Button
                      disabled={!i?.enabled || busy || !snapshot.project}
                      size="xs"
                      variant="outline"
                      onClick={() => requestPlugin({ kind: 'create', manifest: m, item, path: '' })}
                    >
                      新建文件
                    </Button>
                  );
                return (
                  <DetailRow
                    key={item.kind + item.id}
                    title={title}
                    icon={colors ? <ThemeColorSwatch background={colors.background} accent={colors.accent} /> : <Icon />}
                    detail={[pluginKinds[item.kind] ?? item.kind, shortcut || item.extensions.join(', ')]
                      .filter(Boolean)
                      .join(' · ')}
                    trailing={action}
                  />
                );
              })}
            </Section>
          )}
          {i && !readOnly && !!settings.length && (
            <Section title="插件设置">
              {settings.map((c) => (
                <Setting key={c.key + i.settings[c.key]} entry={c} install={i} run={run} />
              ))}
            </Section>
          )}
          {(i || m.capabilities.length > 0 || m.main) && (
            <Section title="可访问">
              <div className="p-4">
                <Permissions manifest={m} />
              </div>
              {i && !readOnly && m.capabilities.includes('worklog:manage') && (
                <div className={rowClass}>
                  <span className="text-muted-foreground min-w-40 flex-1 text-xs leading-5">
                    授权后从现在起记录本机所有现有和新增项目中工作台、编排和自动化的任务与结果摘录，允许读写本插件已保存的日志。撤销后停止记录，已存日志仍保留。
                  </span>
                  <Button size="sm" variant="outline" disabled={busy || (!i.enabled && !i.worklogSince)}
                    onClick={() => run(() => PluginService.grant(ref, 'worklog:manage', '', !i.worklogSince))}>
                    <ShieldCheck />{i.worklogSince ? '撤销工作日志授权' : '允许本机所有项目'}
                  </Button>
                </div>
              )}
              {i &&
                !readOnly &&
                m.capabilities.filter(isRead).map((cap) => {
                  const granted = hasGrant(i, ref, cap);
                  return (
                    <div className={rowClass} key={cap}>
                      <span className="min-w-0 flex-1 text-xs wrap-anywhere">
                        {permissions[cap]}
                        <span className="text-muted-foreground mt-1 block">{ref.project || '尚未选择项目'}</span>
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || (!granted && (!i.enabled || !ref.identity))}
                        onClick={() => run(() => PluginService.grant(ref, cap, ref.project, !granted))}
                      >
                        <ShieldCheck />
                        {granted ? '撤销授权' : '允许当前项目'}
                      </Button>
                    </div>
                  );
                })}
              {!readOnly &&
                i?.grants
                  .filter((g) => g.identity !== ref.identity || g.project !== ref.project)
                  .map((g) => (
                    <div className={rowClass} key={g.project + g.capability}>
                      <span className="min-w-0 flex-1 text-xs wrap-anywhere">
                        {permissions[g.capability]} · {g.project}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost-muted"
                        disabled={busy}
                        onClick={() => run(() => PluginService.grant(ref, g.capability, g.project, false))}
                      >
                        撤销授权
                      </Button>
                    </div>
                  ))}
            </Section>
          )}
          <ReleaseNotes entry={entry} />
          {i && !readOnly && (
            <div data-plugin-logs="" className="mt-5">
              <Section title="运行日志" count={String(logs.length)}>
                {logs.length ? (
                  <pre className="scrollbar-sleek bg-muted/40 text-2xs max-h-44 overflow-auto px-3.5 py-2.5 font-mono leading-5 break-all whitespace-pre-wrap select-text">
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
          {author && <RelatedPlugins publisher={author.publisher} entries={authorPlugins} open={handlers.openEntry} />}
        </div>
        <aside className="min-w-0">
          <PluginInfo entry={entry} author={author} otherCount={authorPlugins.length} />
          <Section title="版本与来源">
            <div className="p-3.5">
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
        </aside>
      </div>
    </article>
  );
}
