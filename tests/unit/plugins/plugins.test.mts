import test from 'node:test';
import assert from 'node:assert/strict';
import type { PluginInstall, PluginSnapshot, Release, SlashCatalog } from '../../../src/mygo.ts';
import {
  chatCommands,
  contributions,
  featureEnabled,
  featureItems,
  fileEditors,
  filePluginSuggestion,
  filterPlugins,
  hasGrant,
  leftSidebarPanels,
  rightSidebarPanels,
  pluginRef,
  pluginRows,
  previewAvailability,
  previewProviders,
  readOnlyCatalog,
  releaseKey,
  resolvePluginPage,
  shortcutMatches,
  slashExtensions,
  source,
} from '../../../src/chat/plugins/model.ts';
import {
  catalogSourceLabel,
  marketEntries,
  entryMatches,
  paintableThemeColorOr,
} from '../../../src/chat/plugins/market/market.ts';
import {
  catalogCategories,
  matchesPluginFilter,
  NO_PLUGIN_LIST_FILTER,
  pluginCategoryLabel,
  pluginFilterKinds,
  pluginFilterSize,
  reconcilePluginFilter,
} from '../../../src/chat/plugins/market/catalog-filter.ts';
import { gitInstallSource } from '../../../src/chat/plugins/market/install-source.ts';
import { matchSyntax, tokenIndex, tokenName, tokenTypes } from '../../../src/chat/plugins/appearance/tokens.ts';
import { completeSlash, slashTrigger } from '../../../src/chat/features/composer/lib/slash-picker.ts';

const catalogUrl = 'https://example.org/demo/plugins.git';

function pkg(key = 'local.task', hash = 'v1'): Release {
  return {
    manifest: {
      key,
      hash,
      name: '任务模板',
      version: '1.0.0',
      description: 'Café',
      images: [],
      capabilities: ['chat:read'],
      tasks: [{ id: 'plan', slash: 'test-task', title: '测试任务', template: '{{input}}', messageAction: true }],
      kinds: ['chat', 'customEditors'],
      items: [{ kind: 'customEditors', id: 'draft', extensions: ['.note'] }],
      problems: [],
    },
    source: source('builtin', '', '', key),
  } as Release;
}
function install(current: Release): PluginInstall {
  return { current, enabled: true, settings: {}, running: false, trusted: false, grants: [] };
}
function snapshot(...releases: Release[]) {
  return {
    project: '/demo',
    identity: 'id',
    epoch: '7',
    bundles: [],
    catalogs: [],
    installed: releases.map(install),
  } as PluginSnapshot;
}

test('自定义目录标记展示实际仓库的域名和完整组织路径', () => {
  const repo = 'ssh://git@code.example.org:22/Team/Tools/catalog.git';
  assert.equal(catalogSourceLabel('工具', repo), '工具 · code.example.org/team/tools');
  assert.equal(catalogSourceLabel(repo, repo), 'code.example.org/team/tools');
  assert.equal(catalogSourceLabel('工具', ''), '工具');
});

test('市场类别合并目录别名，保留扩展类别，official 标签不代表发布者身份', () => {
  const [local] = marketEntries(snapshot(pkg()));
  const custom = { ...local, categories: ['official', 'icon-themes', 'tools.git-tools', 'panels', 'keybindings'] };
  const theme = { ...local, categories: ['terminal-themes', 'app-themes', 'interface-language', 'i18n'] };
  assert.deepEqual([...pluginFilterKinds(custom)], ['icons', 'tools.git-tools', 'commands']);
  assert.deepEqual([...pluginFilterKinds({ ...local, categories: ['official'] })], ['commands', 'editors']);
  assert.deepEqual(catalogCategories([custom, local, theme]), [
    'themes',
    'translations',
    'icons',
    'editors',
    'commands',
    'tools.git-tools',
  ]);
  assert.equal(pluginCategoryLabel('tools.git-tools'), 'Git Tools');
  assert.equal(pluginCategoryLabel('language-packs'), '翻译');
  assert.equal(pluginCategoryLabel('vm-recipes'), '远程/虚拟机');
  assert.equal(entryMatches(local, '命令和面板 编辑器'), true);
});

test('目录与类别同时生效，移除来源时仅清除失效项', () => {
  const [local] = marketEntries(snapshot(pkg()));
  const entry = { ...local, catalogIds: [catalogUrl], categories: ['syntax'] };
  const filter = { categories: new Set(['languages', 'commands']), sourceIds: new Set(['removed', catalogUrl]) };
  assert.ok(matchesPluginFilter(entry, filter));
  assert.equal(matchesPluginFilter(local, filter), false);
  assert.equal(matchesPluginFilter({ ...entry, categories: ['themes'] }, filter), false);
  assert.equal(matchesPluginFilter({ ...entry, catalogIds: ['third'] }, filter), false);
  assert.ok(matchesPluginFilter(local, NO_PLUGIN_LIST_FILTER));
  const sources = [{ url: catalogUrl }];
  const next = reconcilePluginFilter(filter, catalogCategories([local, entry]), sources);
  assert.equal(next.categories, filter.categories);
  assert.deepEqual([...next.sourceIds], [catalogUrl]);
  assert.equal(pluginFilterSize(filter), 4);
  assert.equal(reconcilePluginFilter(next, catalogCategories([entry, local]), sources), next);
  assert.deepEqual(reconcilePluginFilter(next, catalogCategories([local]), []), {
    categories: new Set(['commands']),
    sourceIds: new Set(),
  });
});

test('右侧活动栏包含无左侧入口的面板，同名项可区分，移除或停用后不显示', () => {
  const current = pkg();
  const item = { ...current.manifest.items[0], kind: 'panels', id: 'tools', title: '版本', leftSidebarTitle: '' };
  current.manifest.items.push(item, { ...item, id: 'other' }, { ...item, title: '日志', id: 'log' });
  const live = snapshot(current);
  assert.deepEqual(
    rightSidebarPanels(live).map(({ id, label }) => [id, label]),
    [
      ['panel:local.task/tools', '版本 · local.task/tools'],
      ['panel:local.task/other', '版本 · local.task/other'],
      ['panel:local.task/log', '日志'],
    ],
  );
  assert.deepEqual(leftSidebarPanels(live), []);
  live.installed[0].enabled = false;
  assert.deepEqual(rightSidebarPanels(live), []);
  assert.deepEqual(rightSidebarPanels(null), []);
});

test('左侧菜单只列出已启用且声明入口的面板，历史记录在项目或版本变化后失效', () => {
  const current = pkg();
  const item = { ...current.manifest.items[0], kind: 'panels', id: 'notes', leftSidebarTitle: '便签' };
  current.manifest.items.push(item, { ...item, id: 'other', leftSidebarTitle: '' });
  const live = snapshot(current);
  const target = { panel: item.id, scope: pluginRef(live, current.manifest) };
  const panel = { manifest: current.manifest, item };
  assert.deepEqual(leftSidebarPanels(live), [{ id: 'panel:local.task/notes', label: '便签', panel }]);
  assert.deepEqual(resolvePluginPage(live, target), panel);
  assert.equal(resolvePluginPage(live, { ...target, panel: 'other' }), undefined);
  for (const change of [{ project: '/next' }, { identity: 'new' }, { epoch: '8' }, { hash: 'v2' }, { key: 'another' }]) {
    assert.equal(resolvePluginPage(live, { ...target, scope: { ...target.scope, ...change } }), undefined);
  }
  for (const state of [null, snapshot(), snapshot(current), snapshot(structuredClone(current))]) {
    if (state?.installed.length) {
      const plugin = state.installed[0];
      if (plugin.current === current) plugin.enabled = false;
      else plugin.current.manifest.problems.push('不可用');
    }
    assert.deepEqual(leftSidebarPanels(state), []);
    assert.equal(resolvePluginPage(state, target), undefined);
  }
});

test('同一 ID 的菜单面板、侧栏面板与任务独立开关，关闭菜单后无法通过历史记录打开', () => {
  const current = pkg();
  const base = current.manifest.items[0];
  const item = { ...base, kind: 'panels', id: 'plan', title: '速记', leftSidebarTitle: '全部笔记', defaultEnabled: false };
  current.manifest.items = [item, { ...base, kind: 'settings' }];
  const state = snapshot(current);
  const install = state.installed[0];
  const target = { panel: 'plan', scope: pluginRef(state, current.manifest) };
  assert.deepEqual(
    featureItems(current.manifest).map(({ kind, title }) => [kind, title]),
    [
      ['panels', '速记'],
      ['leftSidebar', '全部笔记'],
    ],
  );
  // Defaults are applied only on installation. The live preference may override them.
  assert.equal(rightSidebarPanels(state).length, 1);
  install.disabledFeatures = { 'panels/plan': true, 'chat/plan': true };
  assert.deepEqual(rightSidebarPanels(state), []);
  assert.deepEqual(chatCommands(state), []);
  assert.deepEqual(slashExtensions(state, []), []);
  assert.equal(leftSidebarPanels(state)[0].label, '全部笔记');
  assert.equal(resolvePluginPage(state, target)?.item, item);
  assert.deepEqual(readOnlyCatalog(state).installed[0].disabledFeatures, install.disabledFeatures);
  install.disabledFeatures = { 'leftSidebar/plan': true };
  assert.deepEqual(leftSidebarPanels(state), []);
  assert.equal(resolvePluginPage(state, target), undefined);
  assert.equal(rightSidebarPanels(state)[0].label, '速记');
  assert.equal(chatCommands(state)[0].task.messageAction, true);
  assert.equal(slashExtensions(state, [])[0].alias, 'test-task');
  install.enabled = false;
  assert.deepEqual(rightSidebarPanels(state), []);
  assert.deepEqual(chatCommands(state), []);
  assert.equal(featureEnabled(install, 'panels', 'plan'), true);
  assert.equal(featureEnabled(install, 'leftSidebar', 'plan'), false);
});

test('关闭命令同时停用关联快捷键，不影响同 ID 编辑器和其他插件', () => {
  const current = pkg();
  const editor = current.manifest.items[0];
  current.manifest.items.push(
    { ...editor, kind: 'commands', title: '新建草稿' },
    { ...editor, kind: 'keybindings', id: 'mod+j', key: 'Mod+J', command: editor.id },
  );
  const state = snapshot(current, pkg('other.notes'));
  assert.equal(contributions(state, 'keybindings').length, 1);
  assert.equal(featureItems(current.manifest).length, 2);
  state.installed[0].disabledFeatures = { 'commands/draft': true };
  assert.deepEqual(contributions(state, 'commands'), []);
  assert.deepEqual(contributions(state, 'keybindings'), []);
  assert.equal(fileEditors(state, 'a.note').length, 2);
  state.installed[0].disabledFeatures = { 'customEditors/draft': true };
  assert.equal(contributions(state, 'keybindings').length, 1);
  assert.deepEqual(
    fileEditors(state, 'a.note').map(({ manifest }) => manifest.key),
    ['other.notes'],
  );
});

test('预览器优先匹配完整后缀，独立于编辑器和目录推荐', () => {
  const local = pkg('local.preview');
  const editor = local.manifest.items[0];
  local.manifest.kinds.push('previewProviders');
  local.manifest.items.push(
    { ...editor, kind: 'previewProviders', extensions: ['.gz'] },
    { ...editor, kind: 'previewProviders', id: 'archive', extensions: ['.tar.gz', '.zip'] },
  );
  const state = snapshot(local);
  const path = 'private/备份.TAR.GZ';
  assert.deepEqual(
    previewProviders(state, path).map(({ item }) => item.id),
    ['archive', 'draft'],
  );
  assert.equal(previewAvailability(state, 'a.note'), 'unsupported');
  const [entry] = marketEntries(state);
  assert.ok(entryMatches(entry, '文件预览 .TAR.GZ'));
  assert.ok(pluginFilterKinds(entry).has('previews'));
  state.installed[0].disabledFeatures = { 'previewProviders/draft': true };
  assert.equal(fileEditors(state, 'a.note').length, 1);
  assert.equal(previewAvailability(state, path), 'available');
  state.installed[0].enabled = false;
  assert.equal(previewAvailability(state, path), 'disabled');
  assert.deepEqual(filePluginSuggestion(state, path), { status: 'disabled', search: 'local.preview' });

  const offer = pkg('demo.archives');
  offer.manifest.listing = {
    name: '目录',
    categories: [],
    fileTypes: ['gz', '.TAR.GZ'],
    contributes: [],
    themePreview: [],
    updatedAt: '',
    releaseNotes: '',
    addedAt: 0,
  };
  state.catalogs = [{ url: catalogUrl, ref: 'main', checked: 0, warning: '', releases: [offer] }];
  state.installed = [];
  assert.equal(previewAvailability(state, path), 'unsupported');
  assert.deepEqual(filePluginSuggestion(state, path), { status: 'installable', search: '.tar.gz' });
  offer.manifest.kinds = ['previewProviders'];
  assert.equal(previewAvailability(state, path), 'installable');
  assert.deepEqual(previewProviders(state, path), []);
  offer.manifest.problems.push('不兼容');
  assert.equal(previewAvailability(state, path), 'unsupported');
});

test('插件目录只读副本保留条目且不携带项目、授权、设置、日志或 Worker 状态', () => {
  const current = pkg();
  const live = snapshot(current);
  live.logs = [{ time: 5, key: current.manifest.key, message: 'log' }];
  live.installed[0] = {
    ...install(current),
    trusted: true,
    reactTrustHash: current.manifest.hash,
    running: true,
    status: [{ id: 'active' }],
    settings: { instruction: 'private' },
    grants: [{ capability: 'chat:read' }],
  };
  const cached = readOnlyCatalog(live);
  assert.deepEqual([cached.project, cached.identity, cached.epoch, cached.logs], ['', '', '', []]);
  assert.deepEqual(cached.installed, [install(current)]);
  assert.equal(live.installed[0].settings.instruction, 'private');
  assert.equal(live.installed[0].grants.length, 1);
  assert.equal(live.installed[0].trusted, true);
});

test('同一个内容哈希可对应多个来源，详情与安装状态只归属于实际来源', () => {
  const local = pkg(),
    offer = pkg(),
    older = pkg('local.task', 'v0');
  offer.source = { ...source('catalog'), catalog: catalogUrl, commit: 'current' };
  older.source = { ...offer.source, commit: 'older' };
  const state = snapshot();
  state.bundles = [local];
  state.catalogs = [{ url: catalogUrl, ref: 'main', checked: 100, warning: '', releases: [offer, offer, older] }];
  assert.notEqual(releaseKey(local), releaseKey(offer));
  const rows = pluginRows(state);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].alternatives.length, 2);
  assert.equal(filterPlugins(rows, 'available', 'test-task', 'chat', 'example.org/demo/plugins')[0].release, offer);
  assert.equal(filterPlugins(rows, 'all', 'CAFE\u0301', 'chat', '内置')[0].release, local);
  assert.equal(filterPlugins(rows, 'all', '任务', 'themes').length, 0);
  state.installed = [{ ...install(local), update: offer }];
  const installed = pluginRows(state);
  const [other] = filterPlugins(installed, 'all', '', '', 'example.org/demo/plugins');
  assert.equal(other.release, offer);
  assert.equal(other.install, undefined);
  assert.equal(other.otherInstall?.current, local);
  for (const view of ['installed', 'available', 'updates'] as const)
    assert.equal(filterPlugins(installed, view, '', '', 'example.org/demo/plugins').length, 0);
  assert.equal(filterPlugins(installed, 'updates', '', '', '内置')[0].install?.current, local);
  assert.equal(filterPlugins(installed, 'installed')[0].release, local);
});

test('市场把同来源的目录信息补到真实安装包上，隔离其他渠道和版本的封面与命令', () => {
  const installed = pkg('demo.theme');
  const key = installed.manifest.key;
  installed.source = { ...source('catalog', catalogUrl, 'main', 'themes/one'), catalog: catalogUrl, commit: '1' };
  const offer = structuredClone(installed);
  offer.manifest.items = [];
  offer.manifest.tasks = [];
  offer.manifest.hasCover = true;
  offer.manifest.listing = {
    name: '示例目录',
    categories: ['themes'],
    fileTypes: ['xlsx'],
    contributes: [],
    themePreview: [],
    updatedAt: '',
    releaseNotes: '',
    addedAt: 1,
  };
  offer.manifest.images = [{ path: 'real.png', alt: '示例', sha256: '123' }];
  const other = structuredClone(offer);
  other.source.catalog = 'https://example.org/org/repository';
  other.manifest.images[0].path = 'other.png';
  other.manifest.listing!.name = '其他目录';
  const wrongVersion = structuredClone(offer);
  wrongVersion.manifest.hash = 'v2';
  wrongVersion.manifest.images[0].path = 'v2.png';
  const state = snapshot(installed);
  state.catalogs = [
    { url: other.source.catalog, ref: 'main', checked: 100, counts: { [key]: 1000 }, warning: '', releases: [other] },
    { url: catalogUrl, ref: 'main', checked: 200, counts: { [key]: 42 }, warning: '', releases: [wrongVersion, offer] },
  ];
  for (const ids of [new Set<string>(), new Set([catalogUrl])]) {
    const [entry] = marketEntries(state, ids);
    assert.equal(entry.row.release, installed);
    assert.equal(entry.installed?.current, installed);
    assert.equal(entry.images.cover?.release, offer);
    assert.equal(entry.images.cover?.checked, 200);
    assert.equal(entry.catalogName, '示例目录');
    assert.equal(entry.installCount, 42);
    assert.ok(entryMatches(entry, '.xlsx'));
    assert.ok(entryMatches(entry, 'test-task'));
    assert.equal(entry.row.alternatives.length, 2);
  }
  const [alternative] = marketEntries(state, new Set([other.source.catalog]));
  assert.equal(alternative.row.release, other);
  assert.equal(alternative.images.cover?.release, other);
  assert.equal(alternative.installCount, 1000);
  assert.equal(alternative.installed, undefined);
  assert.equal(alternative.row.otherInstall?.current, installed);
  state.installed = [];
  state.bundles = [pkg(key)];
  const [bundle] = marketEntries(state);
  assert.equal(bundle.images.cover, undefined);
  assert.equal(bundle.row.release.source.kind, 'builtin');
  state.catalogs[1].releases = [wrongVersion];
  assert.equal(marketEntries(state)[0].images.cover, undefined);
  assert.equal(paintableThemeColorOr('url(https://example.org/a)', 'none'), 'none');
  assert.equal(paintableThemeColorOr('#a0f274', 'none'), '#a0f274');
});

test('Git 地址支持仓库简写、SSH、固定标签与目录，拒绝带凭据和跨目录的输入', () => {
  assert.deepEqual(gitInstallSource('a/b#v1.1.0'), source('git', 'https://github.com/a/b', 'v1.1.0'));
  assert.deepEqual(gitInstallSource('git@example.com:a/b.git#tag'), source('git', 'ssh://git@example.com/a/b.git', 'tag'));
  assert.deepEqual(
    gitInstallSource('https://github.com/a/b/releases/tag/v1.2.3'),
    source('git', 'https://github.com/a/b', 'v1.2.3'),
  );
  assert.deepEqual(
    gitInstallSource('https://github.com/a/b/tree/main/plugins/theme'),
    source('git', 'https://github.com/a/b', 'main', 'plugins/theme'),
  );
  for (const url of [
    'https://u:p@github.com/a/b',
    'ssh://admin@example.com/a/b',
    'https://github.com/a/b/tree/main/../x',
    'https://github.com/a/b?x=1',
    'file:///local',
  ])
    assert.throws(() => gitInstallSource(url));
});

test('停用与不兼容插件不注册贡献，首选编辑器按后缀匹配', () => {
  const state = snapshot(pkg('a.one'), pkg('b.two'), pkg('c.three'), pkg('d.four'));
  state.installed[1].current.manifest.items[0].priority = 'default';
  state.installed[2].enabled = false;
  state.installed[3].current.manifest.problems = ['需要独立窗口'];
  assert.equal(contributions(state, 'customEditors').length, 2);
  assert.deepEqual(
    fileEditors(state, 'FOLDER/A.NoTe').map((x) => x.manifest.key),
    ['b.two', 'a.one'],
  );
  assert.equal(fileEditors(state, 'A.note.tmp').length, 0);
  assert.equal(fileEditors(null, 'A.note').length, 0);
});

test('统一授权覆盖其他 Work 项目，仍校验版本和本机身份', () => {
  const state = snapshot(pkg());
  const item = state.installed[0];
  const scope = pluginRef(state, item.current.manifest);
  assert.ok(!hasGrant(item, scope, 'chat:read'));
  item.grants = [{ capability: 'chat:read' }];
  assert.ok(hasGrant(item, scope, 'chat:read'));
  assert.ok(hasGrant(item, { ...scope, identity: 'other-id', project: '/other' }, 'chat:read'));
  assert.ok(!hasGrant(item, scope, 'workspace:read'));
  for (const change of [{ hash: 'v2' }, { key: 'different.task' }, { identity: '' }])
    assert.ok(!hasGrant(item, { ...scope, ...change }, 'chat:read'));
});

test('斜杠命令让出内置命令、技能、实时命令和其他插件的重名入口', () => {
  const state = snapshot(pkg());
  const name = 'plugin:local.task:plan';
  assert.equal(slashExtensions(state, [])[0].alias, 'test-task');
  const disk: SlashCatalog = { agent: 'pi', skills: [{ name: 'skill:test-task', scope: 'home', description: '' }], commands: [] };
  assert.equal(slashExtensions(state, [], disk)[0].alias, name);
  assert.equal(slashExtensions(state, ['TEST-TASK'])[0].alias, name);
  assert.equal(
    slashExtensions(state, [], null, {
      ...disk,
      skills: [],
      commands: [{ name: 'demo', description: '', aliases: ['test-task'] }],
    })[0].alias,
    name,
  );
  assert.equal(slashExtensions(state, [name, 'test-task'])[0].alias, name + ':2');
  state.installed.push(install(pkg('b.other')));
  assert.deepEqual(
    slashExtensions(state, []).map((c) => c.alias),
    [name, 'plugin:b.other:plan'],
  );
  const trigger = slashTrigger('/plugin:local', 'codex')!;
  assert.ok(trigger.dispatchable);
  const item = {
    id: name,
    name,
    kind: 'command' as const,
    token: '/' + name,
    rank: 0,
    aliases: [name],
    description: '',
    argumentHint: '',
    annotation: '',
    host: true,
  };
  assert.equal(completeSlash('/' + name + ' body', '/plugin:local'.length, trigger, item).draft, '/' + name + ' body');
});

test('插件只注册清单声明的斜杠命令，空市场没有默认命令', () => {
  assert.deepEqual(slashExtensions(snapshot(), []), []);
  const plugin = pkg();
  assert.deepEqual(slashExtensions(snapshot(plugin), [])[0].aliases, ['test-task']);
  const other = pkg('local.custom');
  other.manifest.tasks[0].slash = 'chat-task';
  assert.deepEqual(
    slashExtensions(snapshot(plugin, other), []).map((c) => c.aliases),
    [['test-task'], ['chat-task']],
  );
});

test('快捷键区分平台、修饰键，不拦截普通输入', () => {
  const event = { key: 'Y', ctrlKey: false, metaKey: true, shiftKey: true, altKey: false };
  assert.ok(shortcutMatches('Mod+Shift+Y', event, true));
  assert.ok(!shortcutMatches('Mod+Shift+Y', event, false));
  assert.ok(shortcutMatches('Mod+Shift+Y', { ...event, ctrlKey: true, metaKey: false }, false));
  assert.ok(!shortcutMatches('Cmd+Y', event, true));
  assert.ok(!shortcutMatches('Mod+Shift+Y', { ...event, altKey: true }, true));
  assert.ok(!shortcutMatches('Shift+Y', { ...event, metaKey: false }, true));
  assert.ok(!shortcutMatches('Unknown+Mod+Shift+Y', event, true));
});

test('TextMate 按最具体的文件名或后缀选语法，嵌套 token 使用内部作用域', () => {
  assert.equal(matchSyntax('C:\\work\\My.CFG', { extensions: ['.cfg'], filenames: ['my.cfg'] }), Number.MAX_SAFE_INTEGER);
  assert.equal(matchSyntax('work/a.test.js', { extensions: ['.js', '.test.js'], filenames: [] }), 8);
  assert.equal(matchSyntax('work/a.doc', { extensions: ['.js'], filenames: [] }), 0);
  assert.equal(tokenName('constant.numeric.hex.test'), 'number');
  assert.equal(tokenName('string.regexp.test'), 'regexp');
  assert.equal(tokenTypes[tokenIndex(['source.test', 'string.quoted', 'variable.parameter.foo'])], 'variable.parameter');
  assert.equal(tokenIndex(['source.test', 'unclassified']), -1);
});
