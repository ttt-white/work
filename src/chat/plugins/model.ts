import type {
  Contribution,
  Manifest,
  PluginInstall,
  PluginRef,
  PluginSnapshot,
  Release,
  SlashCatalog,
  Source,
  TaskCommand,
} from '../../mygo.ts';

export const railTarget = 'plugins-rail';
export const pluginKinds: Record<string, string> = {
  mcpServers: 'MCP 服务',
  botQueries: 'Work Bot 查询',
  automationActions: '自动化完成动作',
  chat: '聊天任务',
  themes: '应用主题',
  terminalThemes: '终端主题',
  iconThemes: '文件图标',
  syntaxes: '语法高亮',
  panels: '侧栏面板',
  leftSidebar: '菜单面板',
  customEditors: '自定义编辑器',
  previewProviders: '文件预览',
  newFiles: '新建文件',
  fonts: '字体',
  commands: '命令',
  keybindings: '快捷键',
  settings: '设置',
  statusBarItems: '状态栏',
  events: '事件',
  hooks: 'Hooks',
  worker: '原生 Worker',
  languagePacks: '语言包',
  vmRecipes: '虚拟机配方',
};
export const permissions: Record<string, string> = {
  'native:view': '以当前系统账户运行独立原生程序，并在 Work 中显示画面',
  'testing:web': '网页自动化测试 · 管理用例、录制、执行和回放，共用本地运行环境',
  'testing:trial': '网页试跑 · 管理测试用例和回放，操作网页、调用测试模型或运行本机脚本',
  'testing:desktop': '管理 Work 项目的本机测试方案和脱敏记录，读取选定窗口，控制该窗口',
  'worklog:manage': '记录本机所有现有和新增项目的工作，读写该插件的工作日志',
  'chat:read': '读取选中的消息或文字；应用服务还可读取当前项目的有限会话摘要',
  'workspace:read': '读取 Work 已加入项目的信息；可信 Worker 可取得这些项目的文件目录',
  'agent:read': '读取 Work 项目的智能体状态',
  'agent:launch': '发送消息并启动智能体',
  'automation:run': '按计划或在任务成功后运行已授权的插件动作',
  'build:automation': '在授权范围内后台构建或巡检流水线',
  'automation:write': '创建或更改自动化',
  'terminal:send': '在当前工作区运行终端命令',
  'settings:own': '读取和修改自己的设置',
  'storage:own': '使用独立的插件存储',
  'notifications:show': '显示本机通知',
  'workspace:write': '操作工作区',
};
export const isRead = (name: string) =>
  ['chat:read', 'workspace:read', 'agent:read', 'testing:desktop', 'testing:trial', 'testing:web'].includes(name);
export const sourceName = (s: Source) => {
  if (s.kind === 'builtin') return '内置';
  if (s.kind === 'folder') return '本地目录';
  if (s.kind === 'development') return '开发目录';
  if (s.kind === 'git') return 'Git';
  return s.catalog.replace(/^https:\/\//, '').replace(/\.git$/, '');
};
export const source = (kind: string, url = '', ref = '', path = ''): Source => ({
  kind,
  url,
  ref,
  path,
  commit: '',
  catalog: '',
});
export function panelFrame(item: Contribution, page: boolean) {
  return (page && item.leftSidebarFrame) || item.frame || 'iframe';
}
export function hasReactUI(manifest: Manifest) {
  return (
    manifest.execution === 'trusted-ui' ||
    manifest.items.some((item) => item.kind === 'panels' && (item.frame === 'react' || item.leftSidebarFrame === 'react'))
  );
}
export function trustsReact(install: PluginInstall) {
  return !!install.reactTrustHash && install.reactTrustHash === install.current.manifest.hash;
}
export function trustsNative(install: PluginInstall) {
  const { manifest } = install.current;
  return (
    manifest.execution === 'trusted-native' &&
    !!install.nativeTrustHash &&
    install.nativeTrustHash === manifest.hash &&
    hasAuthorization(install, 'native:view')
  );
}
export const versionKey = (m: Manifest) => m.key + '@' + m.hash;
export const contributionKey = (m: Manifest, c: Contribution) => m.key + '/' + c.id;
// A digest identifies the bytes, not the publisher or the update channel.
export function releaseKey({ manifest, source: s }: Release) {
  return JSON.stringify([versionKey(manifest), s.kind, s.catalog, s.url, s.ref, s.path, s.commit]);
}
export type PluginRow = { release: Release; install?: PluginInstall; alternatives: Release[]; otherInstall?: PluginInstall };
// Preserve the catalog, never a project identity, grant, live Worker, setting
// or log entry. This copy is only used to draw the market if List fails.
export function readOnlyCatalog(snapshot: PluginSnapshot): PluginSnapshot {
  return {
    ...snapshot,
    project: '',
    identity: '',
    epoch: '',
    logs: [],
    checking: false,
    checkingIsolation: false,
    isolationReady: false,
    isolationProblem: '',
    installed: snapshot.installed.map(({ current, enabled, disabledFeatures, update }) => ({
      current,
      enabled,
      ...(disabledFeatures && { disabledFeatures }),
      ...(update && { update }),
      trusted: false,
      running: false,
      grants: [],
      settings: {},
    })),
  };
}
export function pluginRows(snapshot: PluginSnapshot) {
  const rows = new Map<string, PluginRow>();
  const seen = new Set<string>();
  for (const install of snapshot.installed) {
    rows.set(install.current.manifest.key, { release: install.current, install, alternatives: [] });
    seen.add(releaseKey(install.current));
  }
  for (const release of [...snapshot.bundles, ...snapshot.catalogs.flatMap((c) => c.releases)]) {
    const id = releaseKey(release);
    if (seen.has(id)) continue;
    seen.add(id);
    const key = release.manifest.key,
      existing = rows.get(key);
    if (!existing) rows.set(key, { release, alternatives: [] });
    else existing.alternatives.push(release);
  }
  return [...rows.values()];
}
export function rowForSource(row: PluginRow, origin: string): PluginRow | undefined {
  if (!origin || sourceName(row.release.source) === origin) return row;
  const release = row.alternatives.find((r) => sourceName(r.source) === origin);
  if (!release) return;
  return {
    release,
    alternatives: [row.release, ...row.alternatives.filter((r) => r !== release)],
    ...(row.install && { otherInstall: row.install }),
  };
}
export type PluginFilter = 'all' | 'available' | 'installed' | 'updates';
export function filterPlugins(rows: PluginRow[], view: PluginFilter, search = '', kind = '', origin = '') {
  const query = search.trim().normalize('NFC').toLowerCase();
  const result: PluginRow[] = [];
  for (const base of rows) {
    const row = rowForSource(base, origin);
    if (!row) continue;
    const {
      release: { manifest: m },
      install,
    } = row;
    if (
      (view === 'available' && (install || row.otherInstall || m.problems.length)) ||
      (view === 'installed' && !install) ||
      (view === 'updates' && !install?.update)
    )
      continue;
    if (kind && !m.kinds.includes(kind)) continue;
    if (
      !query ||
      [m.name, m.key, m.description, ...m.kinds.map((k) => pluginKinds[k] ?? k), ...m.tasks.map((t) => t.slash)].some((v) =>
        v.toLowerCase().normalize('NFC').includes(query),
      )
    )
      result.push(row);
  }
  return result;
}
export function pluginRef(snapshot: PluginSnapshot, m: Manifest): PluginRef {
  return { key: m.key, hash: m.hash, project: snapshot.project, identity: snapshot.identity, epoch: snapshot.epoch };
}
export function hasGrant(i: PluginInstall, ref: PluginRef, capability: string) {
  return (
    !!ref.identity &&
    i.current.manifest.key === ref.key &&
    i.current.manifest.hash === ref.hash &&
    hasAuthorization(i, capability)
  );
}

export function hasAuthorization(i: PluginInstall, capability: string) {
  return i.current.manifest.capabilities.includes(capability) && i.grants.some((g) => g.capability === capability);
}
export function activePlugins(snapshot: PluginSnapshot | null) {
  return snapshot?.installed.filter((i) => i.enabled && !i.current.manifest.problems.length) ?? [];
}
// The master switch controls availability without changing per-feature preferences.
export function featureEnabled(install: PluginInstall, kind: string, id: string) {
  return !install.disabledFeatures?.[kind + '/' + id];
}

export function enabledTasks(install: PluginInstall) {
  return install.current.manifest.tasks.filter((task) => featureEnabled(install, 'chat', task.id));
}

// A menu page reuses its panel descriptor even when the sidebar is turned off.
export function featureItems(manifest: Manifest) {
  return manifest.items.flatMap((item) => {
    if (item.kind === 'settings' || item.kind === 'keybindings') return [];
    // Native contributions only describe the full-page entry. They cannot be enabled on the right.
    const rows =
      item.kind === 'panels' && item.frame === 'native'
        ? []
        : [{ kind: item.kind, item, title: item.title || item.family || item.text || item.id }];
    if (item.kind === 'panels' && item.leftSidebarTitle) rows.push({ kind: 'leftSidebar', item, title: item.leftSidebarTitle });
    return rows;
  });
}

export type Extension = { manifest: Manifest; item: Contribution };
export function contributions(snapshot: PluginSnapshot | null, kind: string): Extension[] {
  return activePlugins(snapshot).flatMap((install) => {
    const { manifest } = install.current;
    return manifest.items
      .filter((item) => {
        if (kind === 'panels' && item.frame === 'native') return false;
        if (kind === 'leftSidebar' ? item.kind !== 'panels' || !item.leftSidebarTitle : item.kind !== kind) return false;
        if (kind === 'keybindings') return featureEnabled(install, 'commands', item.command);
        return featureEnabled(install, kind, item.id);
      })
      .map((item) => ({ manifest, item }));
  });
}
export type RailPanel = { id: `panel:${string}`; label: string; panel: Extension };
// All enabled panels are available on the right, including those without a full-page view.
export function rightSidebarPanels(snapshot: PluginSnapshot | null): RailPanel[] {
  const panels = contributions(snapshot, 'panels');
  const counts = new Map<string, number>();
  const normalize = (label: string) => label.trim().normalize('NFKC').toLowerCase();
  for (const { item } of panels) {
    const name = normalize(item.title);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return panels.map((panel) => {
    const { item, manifest } = panel;
    const key = contributionKey(manifest, item);
    const label = counts.get(normalize(item.title)) === 1 ? item.title : item.title + ' · ' + key;
    return { id: `panel:${key}`, label, panel };
  });
}

export function leftSidebarPanels(snapshot: PluginSnapshot | null): RailPanel[] {
  return contributions(snapshot, 'leftSidebar').map((panel) => ({
    id: `panel:${contributionKey(panel.manifest, panel.item)}`,
    label: panel.item.leftSidebarTitle!,
    panel,
  }));
}
export type PluginPageTarget = {
  panel: string;
  scope: PluginRef;
  session?: string;
  projectUpdates?: boolean;
  switching?: boolean;
  route?: import('../../../packages/plugin-sdk/src/sdk').JSONValue;
};

export function pendingPluginGrants(install: PluginInstall) {
  return install.current.manifest.capabilities.filter((cap) => isRead(cap) && !hasAuthorization(install, cap));
}

// Only Work can present the other registered projects or confirm a new grant.
export function projectCapability({ manifest, item }: Extension) {
  if (manifest.execution !== 'sandboxed-ui' || manifest.main || panelFrame(item, true) !== 'iframe') return;
  if (manifest.capabilities.includes('testing:web') && permissions['testing:web']) return 'testing:web';
  return manifest.capabilities.includes('workspace:read') ? 'workspace:read' : undefined;
}

// A history entry never grants access. A project change, update or uninstall
// invalidates it, including while waiting for a settings leave confirmation.
export function resolvePluginPage(snapshot: PluginSnapshot | null, { scope, panel }: PluginPageTarget) {
  if (!snapshot || scope.epoch !== snapshot.epoch || scope.project !== snapshot.project || scope.identity !== snapshot.identity)
    return;
  const live = snapshot.installed.find(({ current: { manifest } }) => manifest.key === scope.key && manifest.hash === scope.hash);
  if (!live?.enabled || live.current.manifest.problems.length || !featureEnabled(live, 'leftSidebar', panel)) return;
  const manifest = live.current.manifest;
  const item = manifest.items.find((entry) => entry.kind === 'panels' && entry.id === panel && entry.leftSidebarTitle);
  return item && { manifest, item };
}
export function fileEditors(snapshot: PluginSnapshot | null, path: string) {
  return contributions(snapshot, 'customEditors')
    .filter(({ item }) => item.extensions.some((ext) => path.toLowerCase().endsWith(ext.toLowerCase())))
    .sort((a, b) => Number(b.item.priority === 'default') - Number(a.item.priority === 'default'));
}
// A catalog summary can suggest an install, but never supply a renderer.
function fileSuffix(path: string, extensions: string[]) {
  let match = '';
  for (const extension of extensions) {
    // Catalog metadata must not broaden an extension search into a path.
    if (!/^\.?[a-z0-9+_-][a-z0-9+_.-]*$/i.test(extension)) continue;
    const suffix = extension.toLowerCase().replace(/^\.?/, '.');
    if (suffix.length > match.length && path.endsWith(suffix)) match = suffix;
  }
  return match;
}

export function previewProviders(snapshot: PluginSnapshot | null, path: string): Extension[] {
  const lower = path.toLowerCase();
  return contributions(snapshot, 'previewProviders')
    .map((provider) => ({ provider, suffix: fileSuffix(lower, provider.item.extensions) }))
    .filter((row) => row.suffix)
    .sort((a, b) => b.suffix.length - a.suffix.length)
    .map((row) => row.provider);
}

export function filePluginSuggestion(snapshot: PluginSnapshot, path: string, previewOnly = false) {
  const lower = path.toLowerCase();
  const installed = new Set<string>();
  for (const plugin of snapshot.installed) {
    const { manifest } = plugin.current;
    installed.add(manifest.key);
    if (manifest.problems.length) continue;
    for (const item of manifest.items) {
      if (item.kind !== 'previewProviders' || (plugin.enabled && featureEnabled(plugin, item.kind, item.id))) continue;
      if (fileSuffix(lower, item.extensions)) return { status: 'disabled' as const, search: manifest.key };
    }
  }
  let search = '';
  for (const catalog of snapshot.catalogs) {
    for (const { manifest } of catalog.releases) {
      if (manifest.problems.length || installed.has(manifest.key) || !manifest.listing) continue;
      if (previewOnly && !manifest.kinds.includes('previewProviders')) continue;
      const suffix = fileSuffix(lower, manifest.listing.fileTypes);
      if (suffix.length > search.length) search = suffix;
    }
  }
  return search ? { status: 'installable' as const, search } : undefined;
}

export function previewAvailability(snapshot: PluginSnapshot | null, path: string) {
  if (!snapshot) return 'unsupported';
  if (previewProviders(snapshot, path).length) return 'available';
  return filePluginSuggestion(snapshot, path, true)?.status ?? 'unsupported';
}
export type ChatExtension = { manifest: Manifest; task: TaskCommand };
export function chatCommands(snapshot: PluginSnapshot | null): ChatExtension[] {
  return activePlugins(snapshot).flatMap((install) =>
    enabledTasks(install).map((task) => ({ manifest: install.current.manifest, task })),
  );
}
export function slashExtensions(
  snapshot: PluginSnapshot | null,
  reserved: string[],
  catalog?: SlashCatalog | null,
  live?: SlashCatalog | null,
) {
  const used = new Set(reserved.map((s) => s.toLowerCase()));
  for (const report of [catalog, live]) {
    for (const c of report?.commands ?? []) for (const name of [c.name, ...(c.aliases ?? [])]) used.add(name.toLowerCase());
    for (const skill of report?.skills ?? []) used.add(skill.name.toLowerCase().replace(/^skill:/, ''));
  }
  const all = chatCommands(snapshot).filter((c) => c.task.slash);
  return all.map(({ manifest, task }) => {
    const base = 'plugin:' + manifest.key + ':' + task.id;
    let qualified = base;
    for (let n = 2; used.has(qualified); n++) qualified = base + ':' + n;
    used.add(qualified);
    const alias = !used.has(task.slash) && all.filter((c) => c.task.slash === task.slash).length === 1 ? task.slash : qualified;
    return { manifest, task, qualified, alias, aliases: [alias] };
  });
}
export function shortcutMatches(
  chord: string,
  e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'>,
  mac: boolean,
) {
  const parts = chord
    .toLowerCase()
    .split('+')
    .map((s) =>
      s
        .trim()
        .replace(/^mod$/, mac ? 'meta' : 'ctrl')
        .replace(/^(cmd|command)$/, 'meta')
        .replace(/^control$/, 'ctrl')
        .replace(/^option$/, 'alt'),
    );
  const key = parts.pop();
  if (
    !key ||
    !parts.some((m) => ['ctrl', 'alt', 'meta'].includes(m)) ||
    parts.some((m) => !['ctrl', 'alt', 'meta', 'shift'].includes(m))
  )
    return false;
  return (
    e.shiftKey === parts.includes('shift') &&
    e.altKey === parts.includes('alt') &&
    e.metaKey === parts.includes('meta') &&
    e.ctrlKey === parts.includes('ctrl') &&
    e.key.toLowerCase() === (key === 'plus' ? '+' : key === 'space' ? ' ' : key)
  );
}
