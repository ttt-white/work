// Native calls are simulated in memory. Optional document tests use verified Work plugins.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sampleCatalog } from '../support/plugin-catalog.mjs';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';
import { openWorkspace } from '../support/workspace.mjs';
import { paneMenu } from '../support/panes.mjs';
const report = sampleCatalog();
const editors = process.env.WORK_PLUGIN_REPORT ? JSON.parse(readFileSync(process.env.WORK_PLUGIN_REPORT, 'utf8')) : null;
const json = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const taskManifest = json('../../fixtures/plugins/test-task/work-plugin.json');
const sdk = json('../../../packages/plugin-sdk/package.json');
const apiVersion = json('../../../internal/plugins/protocol/version.json');
const sdkFile = sdk.name + '-' + sdk.version + '.zip';
const task = {
  manifest: {
    ...taskManifest,
    manifestVersion: apiVersion.protocol,
    pluginApi: apiVersion.protocol,
    engine: '>=0.1.0',
    items: taskManifest.settings.map((c) => ({ ...c, id: c.key, kind: 'settings', setting: JSON.stringify(c) })),
    tasks: taskManifest.commands,
    key: 'local.test-task',
    hash: 'task-v1',
    images: [],
    kinds: ['chat', 'settings'],
    problems: [],
  },
  source: { kind: 'folder', path: '/plugins/test-task' },
};
function fixture({ packages, bundles, assets, files, content, documents, catalogs, selected, sdkFile }) {
  const base = window.mygo.callWith;
  window.grammars = [];
  window.Worker = class extends Worker {
    postMessage(...args) {
      const [message] = args;
      if (message?.grammars) {
        const stats = { scope: message.scope };
        window.grammars.push(stats);
        this.stats = stats;
        this.addEventListener('message', ({ data }) => {
          if (data.failed) stats.failed = true;
          if (data.ready) stats.ready = true;
          if (data.data instanceof Uint32Array) stats.tokens = data.data.length / 5;
        });
      }
      return super.postMessage(...args);
    }
    terminate() {
      if (this.stats) this.stats.terminated = true;
      return super.terminate();
    }
  };

  const listeners = new Map();
  window.mygo.on = (name, fn) => {
    const set = listeners.get(name) ?? new Set();
    set.add(fn);
    listeners.set(name, set);
    return () => set.delete(fn);
  };
  window.emitPlugin = (name, payload) => listeners.get(name)?.forEach((fn) => fn(payload));
  const install = (current) => ({
    current,
    grants: current.manifest.capabilities
      .filter((capability) =>
        ['chat:read', 'workspace:read', 'agent:read', 'testing:trial', 'testing:web', 'testing:desktop'].includes(capability),
      )
      .map((capability) => ({ capability })),
    worklogSince: current.manifest.capabilities.includes('worklog:manage') ? Date.now() : 0,
    reactTrustHash:
      current.manifest.execution === 'trusted-ui' ||
      current.manifest.items.some((i) => i.kind === 'panels' && (i.frame === 'react' || i.leftSidebarFrame === 'react'))
        ? current.manifest.hash
        : '',
    settings: {},
    enabled: true,
    trusted: !!current.manifest.main,
    running: !!current.manifest.main,
  });
  const state = (window.pluginState = {
    sdkFile,
    project: '/alpha',
    identity: 'alpha',
    epoch: '1',
    installed: packages.map(install),
    bundles,
    catalogs,
    logs: [],
    selected,
    checked: 0,
    checking: false,
    autoCheck: true,
  });
  window.saved = [];
  window.calls = [];
  const pending = new Map();
  const reviews = new Map();
  let staged = null,
    stageID = '';
  window.mygo.callWith = async (method, args, opts) => {
    if (method === 'AppService.SelectWorkspace' || method === 'AppService.SelectWorkspaceAtRef') {
      if (!args[0]) return base('AppService.Workspace', [], opts);
      const workspace = await base(method, args, opts);
      state.project = workspace.path;
      state.identity = workspace.name;
      state.epoch = String(+state.epoch + 1);
      return workspace;
    }
    if (method === 'AppService.TerminalStart') {
      window.restarted = args[0];
      return { id: 'restarted', title: '终端', command: 'shell' };
    }
    if (method === 'AppService.TerminalAttach') return new Promise(() => {});
    if (method === 'AppService.SetWindowCloseState') {
      window.closeState = args;
      return;
    }
    if (method === 'AppService.ResolveEditorClose') {
      window.closedRequest = args;
      return;
    }
    if (method === 'AppService.ListAutomations') return { automations: structuredClone(window.saved), runs: [], warning: '' };
    if (method === 'AppService.PreviewAutomationSchedule') return [Date.now() + 3600000];
    if (method === 'AppService.SourceControlComparison')
      return { base: 'main', entries: [], tracked: [], head: '', commits: [], branchHistory: false };
    if (method === 'AppService.ListWorkspaceDirectory')
      return files.map((path) => ({ path, directory: false, identity: path, ignored: false, symlink: false, version: '1' }));
    if (method === 'AppService.ReadEditorDocument') {
      if (content === null && args[2] === '1') return { kind: 'unchanged', content: '', size: 145, version: '1' };
      if (content === null) return { kind: 'binary', content: '', size: 145, version: '1' };
      const text = typeof content === 'string' ? content : content[args[1]];
      return { kind: 'text', content: text, size: text.length, version: '1' };
    }
    if (!method.startsWith('PluginService.')) return base(method, args, opts);
    window.calls.push([method, ...args.slice(0, 2)]);
    const [key, op] = args;
    const entry = state.installed.find((i) => i.current.manifest.key === (key?.key ?? key));
    switch (method) {
      case 'PluginService.Diagnostics':
        return { bytes: 120, keys: 1, limit: 5242880, elapsed: 5, problems: [] };
      case 'PluginService.List':
        if (window.pluginListError) throw new Error(window.pluginListError);
        return structuredClone(state);
      case 'PluginService.DownloadSDK':
        if (window.downloadError) throw new Error(window.downloadError);
        return window.downloadPath ?? '';
      case 'PluginService.CreatePlugin':
        if (window.createError) throw new Error(window.createError);
        return state.project + '/plugins/' + key.id;
      case 'PluginService.RunTerminal':
        if (key !== 'terminal-2' || window.ptyStarted) throw new Error('invalid PTY');
        window.ptyStarted = true;
        return { id: 'terminal-2', command: 'echo approved', title: '测试终端' };
      case 'PluginService.ExportDraft':
        window.recovered = args;
        return true;
      case 'PluginService.CheckIsolation': {
        state.isolationReady = true;
        for (const release of [
          ...state.bundles,
          ...state.installed.map((i) => i.current),
          ...state.catalogs.flatMap((c) => c.releases),
        ])
          if (release.manifest.requiresIsolation) release.manifest.problems = [];
        return;
      }
      case 'PluginService.OpenIsolated': {
        const request = pending.get(key);
        pending.delete(key);
        if (request?.kind !== 'open' || !state.isolationReady) throw new Error('not authorized');
        window.isolated = request.path;
        return;
      }
      case 'PluginService.TrustReact': {
        const ref = reviews.get(key);
        const target = state.installed.find((i) => i.current.manifest.key === ref?.key);
        if (
          pending.get(key)?.kind !== 'react' ||
          !target?.enabled ||
          target.current.manifest.hash !== ref.hash ||
          ref.epoch !== state.epoch
        )
          throw new Error('not reviewed');
        pending.delete(key);
        reviews.delete(key);
        target.reactTrustHash = ref.hash;
        target.reactDenied = false;
        return;
      }
      case 'PluginService.ReactPanel': {
        if (
          !entry?.enabled ||
          entry.reactTrustHash !== key.hash ||
          entry.current.manifest.hash !== key.hash ||
          key.epoch !== state.epoch
        )
          throw new Error('not trusted');
        if (window.reactError) throw new Error(window.reactError);
        if (window.pauseReact) await new Promise((resolve) => (window.resumeReact = resolve));
        return { source: assets[key.key + '/' + op + '/' + args[2]], methods: ['storage.get', 'storage.set'] };
      }
      case 'PluginService.StartWorker': {
        if (!entry.trusted && !op) throw new Error('Worker 信任已撤销');
        if (op && (pending.get(op)?.kind !== 'worker' || reviews.get(op)?.hash !== key.hash)) throw new Error('not reviewed');
        reviews.delete(op);
        pending.delete(op);
        entry.running = true;
        entry.trusted = true;
        return;
      }
      case 'PluginService.StopWorker':
        entry.running = false;
        return;
      case 'PluginService.Grant':
        if (args.length !== 3 || typeof args[2] !== 'boolean') throw new Error('invalid grant request');
        if (op === 'worklog:manage') {
          entry.worklogSince = args[2] ? Date.now() : 0;
          return;
        }
        entry.grants = entry.grants.filter((g) => g.capability !== op);
        if (args[2]) entry.grants.push({ capability: op });
        return;
      case 'PluginService.Draft':
        if (args[3] && !entry.grants.some((g) => g.capability === 'chat:read')) throw new Error('missing consent');
        return '请完成以下任务，并说明结果和验证方式。\n\n' + args[2];
      case 'PluginService.Review': {
        if (key.project !== state.project || key.epoch !== state.epoch) throw new Error('stale project');
        const id = String(window.calls.length);
        const operation = { ...op, permission: op.agent === 'pi' ? 'full-access' : 'ask' };
        pending.set(id, structuredClone(operation));
        if (op.kind === 'react' || op.kind === 'worker') reviews.set(id, key);
        return { id, operation };
      }
      case 'PluginService.Cancel':
        reviews.delete(key);
        pending.delete(key);
        return;
      case 'PluginService.RunTask': {
        const request = pending.get(key);
        if (!request) throw new Error('not reviewed');
        pending.delete(key);
        window.requests.push(request);
        args[2].listener({ delta: '已执行插件任务' });
        return { usage: { tokens: 42, window: 32000 } };
      }
      case 'PluginService.SaveTask': {
        const config = pending.get(key).automation;
        pending.delete(key);
        const saved = {
          id: 'saved',
          revision: 1,
          config,
          runCount: 0,
          updatedAt: Date.now(),
          createdAt: Date.now(),
          nextRunAt: Date.now() + 3600000,
        };
        window.saved.push(saved);
        return saved;
      }
      case 'PluginService.Command':
        pending.delete(key);
        return window.commandAction ?? 'sidebar.left.toggle';
      case 'PluginService.Catalog': {
        if (args[2]) state.catalogs.push({ url: key, ref: op, checked: 1, warning: '', releases: [] });
        else state.catalogs = state.catalogs.filter((c) => c.url !== key);
        return;
      }
      case 'PluginService.AutoCheck':
        state.autoCheck = key;
        return;
      case 'PluginService.Screenshot':
        return window.catalogImage?.(...args);
      case 'PluginService.Inspect': {
        const releases = [
          ...bundles,
          ...state.catalogs.flatMap((c) => c.releases),
          ...state.installed.flatMap((e) => e.update ?? []),
        ];
        staged = releases.find((r) => r.manifest.key === op && r.manifest.hash === args[2] && r.source.catalog === key.catalog);
        if (!op && window.manualPackage)
          staged = {
            ...structuredClone(window.manualPackage),
            source: { ...key, commit: key.kind === 'git' ? window.manualPackage.source.commit || 'a'.repeat(40) : '' },
          };
        if (!staged) throw new Error('没有对应的固定版本');
        stageID = 'stage-' + window.calls.length;
        return {
          id: stageID,
          release: staged,
          replaces: state.installed.find((i) => i.current.manifest.key === op)?.current.manifest.version ?? '',
        };
      }
      case 'PluginService.Install': {
        if (!staged || stageID !== key) throw new Error('插件请求已过期或已处理');
        if (!op) {
          staged = null;
          return;
        }
        const next = install(staged);
        staged = null;
        const installError = window.installErrors?.[next.current.manifest.key] ?? window.installError;
        if (installError) throw new Error(installError);
        const prior = state.installed.find((i) => i.current.manifest.key === next.current.manifest.key);
        if (prior) {
          next.previous = prior.current;
          next.enabled = prior.enabled;
          state.installed.splice(state.installed.indexOf(prior), 1, next);
        } else state.installed.push(next);
        next.running = next.enabled && !!next.current.manifest.main;
        return;
      }
      case 'PluginService.SelectAppearance': {
        if (key.some((c) => (state.selected[c.kind] ?? '') !== c.expected)) throw new Error('选择已改变');
        return key.map((c) => {
          if (c.target) state.selected[c.kind] = c.target;
          else delete state.selected[c.kind];
          return { ...c, expected: c.target, target: c.expected };
        });
      }
      case 'PluginService.Select':
        if (args[3]) state.selected[args[2]] = key + '/' + args[3];
        else delete state.selected[args[2]];
        return;
      case 'PluginService.SetFeatureEnabled': {
        const [, hash, kind, id, enabled] = args;
        if (!entry?.enabled || entry.current.manifest.hash !== hash) throw new Error('插件已更新');
        if (window.featureError) throw new Error(window.featureError);
        const features = (entry.disabledFeatures ??= {});
        if (enabled) delete features[kind + '/' + id];
        else {
          features[kind + '/' + id] = true;
          if (state.selected[kind] === key + '/' + id) delete state.selected[kind];
        }
        return;
      }
      case 'PluginService.SetSetting': {
        const [, hash, name, raw] = args;
        if (entry.current.manifest.hash !== hash) throw new Error('插件已更新');
        if (window.pauseSetting) await new Promise((resolve) => (window.finishSetting = resolve));
        if (window.settingError) throw new Error(window.settingError);
        if (raw === '') delete entry.settings[name];
        else entry.settings[name] = raw;
        return;
      }
      case 'PluginService.Manage':
        if (['untrust-react', 'disable', 'rollback'].includes(args[2])) delete entry.reactTrustHash;
        if (args[2] === 'untrust-react') {
          entry.reactDenied = true;
          return;
        }
        if (args[2] === 'retry-worker') {
          if (!entry.trusted || entry.workerRecovery?.hash !== op) throw new Error('not retryable');
          delete entry.workerRecovery;
          entry.running = true;
          return;
        }
        if (args[2] === 'rollback') {
          [entry.previous, entry.current] = [entry.current, entry.previous];
        } else if (args[2] === 'untrust') {
          entry.trusted = false;
          entry.running = false;
        } else if (args[2] === 'uninstall') state.installed = state.installed.filter((i) => i !== entry);
        else entry.enabled = args[2] === 'enable';
        if (['enable', 'rollback'].includes(args[2])) {
          const defaults = install(entry.current);
          Object.assign(entry, {
            reactTrustHash: entry.reactDenied ? '' : defaults.reactTrustHash,
            trusted: entry.trusted && defaults.trusted,
          });
        }
        entry.running = entry.enabled && entry.trusted && !!entry.current.manifest.main;
        return;
      case 'PluginService.Asset':
        return assets[key + '/' + args[2] + '/' + args[3]];
      case 'PluginService.ReadPreviewChunk': {
        const [, , path, version, offset, length] = args;
        if (version !== '1' || !documents[path]) throw new Error('文件已更改');
        return btoa(atob(documents[path]).slice(offset, offset + length));
      }
      case 'PluginService.PreviewFile':
        return window.mygo.callWith('AppService.ReadEditorDocument', [key.project, args[3], ''], opts);
      case 'PluginService.ValidatePreviewFile':
        return;
      case 'PluginService.Methods':
        return ['storage.get'];
      case 'PluginService.FrameCall':
        return JSON.stringify({ value: 'ok' });
      case 'PluginService.Document': {
        const request = pending.get(key);
        pending.delete(key);
        if (!request || request.kind !== op) throw new Error('not reviewed');
        if (op === 'save') {
          if (window.conflict) throw new Error('磁盘文件已更改');
          documents[request.path] = request.data;
          window.written = request.data;
        }
        if (op === 'create') {
          documents[request.path] = '';
          window.created = request.path;
        }
        return { path: request.path, bytes: true, data: documents[request.path], version: op === 'save' ? 'v2' : 'v1' };
      }
      default:
        return '';
    }
  };
}
async function open(
  t,
  {
    packages = [],
    bundles = [],
    assets = {},
    files = ['main.ts'],
    content = 'let x = 42;',
    documents = {},
    catalogs = [],
    selected = {},
    theme = 'light',
    withTask = true,
  } = {},
) {
  const { page, url } = await previewPage(t);
  // Browser scenarios use only local files and the simulated host.
  const external = [];
  await page.context().route(/^https?:/, (route) => {
    const request = new URL(route.request().url());
    if (request.origin === new URL(url).origin) return route.continue();
    external.push(request.origin);
    return route.abort();
  });
  t.after(() => assert.deepEqual(external, [], '插件测试不应访问外部网络'));
  if (catalogs.some((c) => c.url === report.url)) {
    await page.exposeFunction(
      'catalogImage',
      () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    );
  }
  const initial = withTask ? [task] : [];
  const data = {
    sdkFile,
    packages: [...initial, ...packages],
    bundles,
    assets,
    files,
    content,
    documents,
    catalogs,
    selected,
  };
  await page.addInitScript({
    content:
      'if (window===window.top) { (' +
      desktop.toString() +
      ')(' +
      JSON.stringify({ theme, agent: 'codex', leftSidebarView: 'workspaces' }) +
      '); (' +
      fixture.toString() +
      ')(' +
      JSON.stringify(data) +
      ') }',
  });
  await page.goto(url);
  await page.locator('[data-sidebar-worktree-id="gamma"]').waitFor();
  await page.waitForFunction(() => window.calls.some(([name]) => name === 'PluginService.List'));
  const editor = page.locator('[data-native-chat-dock-pinned] [data-native-chat-prompt-editor]');
  const byName = (name) => page.getByRole('button', { name, exact: true });

  return { page, editor, byName, rail: page.locator('[data-app-rail-item="plugins"]') };
}
async function openFilters(page) {
  await page.getByRole('button', { name: '筛选和排序', exact: true }).click();
  const filters = page.getByRole('dialog', { name: '筛选和排序' });
  await filters.waitFor();
  return filters;
}
async function closeFilters(page) {
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: '筛选和排序' }).waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '筛选和排序');
}
async function filterPlugins(page, state) {
  const filters = await openFilters(page);
  const radio = filters.getByRole('radio', { name: state, exact: true });
  await radio.click();
  assert.ok(await radio.isChecked());
  await closeFilters(page);
}
async function shot(page, name) {
  if (process.env.WORK_PLUGIN_SHOTS)
    await page.screenshot({ path: process.env.WORK_PLUGIN_SHOTS + '/' + name + '.png', animations: 'disabled' });
}
const sample = {
  manifest: {
    key: 'local.sample',
    hash: 'sample-v1',
    execution: 'sandboxed-ui',
    name: '示例扩展',
    version: '1.0.0',
    description: '命令、主题和面板',
    capabilities: [],
    kinds: ['themes', 'commands', 'panels', 'customEditors'],
    items: [
      { kind: 'themes', title: '海蓝', id: 'blue', extensions: [] },
      { kind: 'commands', title: '切换工作区侧栏', id: 'toggle', action: 'sidebar.left.toggle', extensions: [] },
      { kind: 'keybindings', key: 'Mod+Shift+J', command: 'toggle', extensions: [] },
      { kind: 'panels', title: '项目看板', id: 'board', extensions: [] },
      { kind: 'customEditors', title: '字节测试', id: 'test', extensions: ['.test'], contentKind: 'bytes' },
    ],
    images: [],
    tasks: [],
    problems: [],
  },
  source: { kind: 'builtin', path: 'sample' },
};
const sampleAssets = {
  'local.sample/themes/blue': JSON.stringify({ base: 'dark', tokens: { '--background': '#102030', '--foreground': '#ffffff' } }),
  'local.sample/panels/board':
    '<main id="result"></main><script>work.storage.get("key").then(v=>document.querySelector("main").textContent=v+":"+work.host.has("storage.get")+":"+work.host.has("terminal.send"))</script>',
  'local.sample/customEditors/test':
    '<button id="edit">Change</button><span></span><script>work.document.session({decode:c=>new Uint8Array(c.bytes),encode:a=>({kind:"bytes",bytes:a.buffer})}).then(s=>{document.querySelector("span").textContent=s.value.join(",");document.querySelector("#edit").onclick=()=>s.change(new Uint8Array([1,2,3]))})</script>',
};

function buildCenter() {
  const plugin = structuredClone(sample);
  Object.assign(plugin.manifest, {
    key: 'local.build-center',
    name: '构建中心',
    description: '查看构建记录，审阅构建任务。',
    kinds: ['chat', 'panels', 'leftSidebar'],
    capabilities: ['agent:launch', 'chat:read'],
    tasks: [{ id: 'build', title: '审阅构建中心', slash: 'build-center', messageAction: true, template: '{{input}}' }],
    items: [{ kind: 'panels', id: 'build', title: '构建中心', leftSidebarTitle: '构建中心', extensions: [] }],
  });
  return {
    withTask: false,
    packages: [plugin],
    assets: {
      'local.build-center/panels/build': '<main>侧栏构建记录</main><textarea aria-label="临时内容"></textarea>',
      'local.build-center/leftSidebar/build': '<main>完整构建记录</main>',
    },
  };
}

test('插件功能分别控制同 ID 的侧栏面板、菜单页面与任务，关闭总开关后保留选择', async (t) => {
  const { page, rail, byName } = await open(t, buildCenter());
  const menu = page.locator('[data-app-rail-item="panel:local.build-center/build"]');
  const details = page.locator('[data-plugin-details="local.build-center"]');
  const features = details.getByRole('region', { name: '插件功能' });
  const showDetails = async () => {
    await rail.click();
    await page.locator('[data-plugin-key="local.build-center"] [data-plugin-row-name]').first().click();
    await features.waitFor();
  };
  const toggle = (name, checked) => features.getByRole('switch', { name, checked });
  const panel = '侧栏面板 · 构建中心';
  const full = '菜单面板 · 构建中心';
  const task = '聊天任务 · 审阅构建中心';
  await showDetails();
  assert.equal(await features.getByRole('switch', { checked: true }).count(), 3);
  await features.getByText('3', { exact: true }).waitFor();
  await shot(page, 'plugin-features');
  await page.evaluate(() => (window.featureError = '无法保存功能开关'));
  await toggle(panel, true).click();
  await page.getByText('无法保存功能开关', { exact: true }).first().waitFor();
  assert.ok(await toggle(panel, true).isEnabled());
  assert.ok(await byName('打开面板').isEnabled());
  await page.evaluate(() => (window.featureError = ''));
  await toggle(panel, true).press('Space');
  await toggle(panel, false).waitFor();
  assert.ok(await byName('打开面板').isDisabled());
  assert.ok(await byName('打开页面').isEnabled());
  assert.ok(await menu.isVisible());
  await toggle(task, true).click();
  await toggle(task, false).waitFor();
  assert.ok(await byName('打开草稿').isDisabled());
  await shot(page, 'plugin-features-page-only');
  await byName('打开页面').click();
  await page.frameLocator('#plugin-page iframe').getByText('完整构建记录').waitFor();
  assert.equal(await page.evaluate(() => window.calls.findLast(([m]) => m === 'PluginService.Methods')[2]), 'leftSidebar');
  await byName('关闭 构建中心').click();
  await showDetails();
  await toggle(panel, false).click();
  await toggle(panel, true).waitFor();
  await toggle(full, true).click();
  await menu.waitFor({ state: 'detached' });
  assert.ok(await byName('打开页面').isDisabled());
  assert.ok(await byName('打开面板').isEnabled());
  await details.getByRole('switch', { name: '禁用 构建中心' }).click();
  await details.getByRole('switch', { name: '启用 构建中心' }).waitFor();
  assert.equal(await features.getByRole('switch', { disabled: true }).count(), 3);
  await details.getByRole('switch', { name: '启用 构建中心' }).click();
  await details.getByRole('switch', { name: '禁用 构建中心' }).waitFor();
  assert.equal(await features.getByRole('switch', { checked: true }).count(), 1);
  await byName('打开面板').click();
  const sidebar = page.frameLocator('[data-plugin-surface="panels"] iframe');
  await sidebar.getByText('侧栏构建记录').waitFor();
  const field = sidebar.getByRole('textbox', { name: '临时内容' });
  await field.fill('尚未保存的构建说明');
  const methods = () =>
    field.evaluate(() => ['work.openPage', 'work.openTask', 'task.openDraft'].map((m) => window.work.host.has(m)));
  assert.deepEqual(await methods(), [false, false, false]);
  // Simulate another desktop window enabling the siblings, then disabling just this panel.
  await page.evaluate(() => {
    window.pluginState.installed[0].disabledFeatures = {};
    window.emitPlugin('plugins-changed', true);
  });
  await menu.waitFor();
  await field.evaluate(
    () =>
      new Promise((resolve) => {
        if (window.work.host.has('work.openPage')) resolve();
        else window.work.on('host.methodsChanged', resolve);
      }),
  );
  assert.deepEqual(await methods(), [true, true, true]);
  assert.equal(await field.inputValue(), '尚未保存的构建说明');
  await page.evaluate(() => {
    window.pluginState.installed[0].disabledFeatures = { 'panels/build': true };
    window.emitPlugin('plugins-changed', true);
  });
  await page.locator('[data-plugin-surface="panels"]').waitFor({ state: 'detached' });
  assert.equal(await byName('插件面板').count(), 0);
  await menu.click();
  await page.frameLocator('#plugin-page iframe').getByText('完整构建记录').waitFor();
  await page.evaluate(() => {
    window.pluginState.installed[0].disabledFeatures = { 'leftSidebar/build': true };
    window.emitPlugin('plugins-changed', true);
  });
  await page.locator('#plugin-page').waitFor({ state: 'detached' });
  await page.locator('[data-activity-item-id="panel:local.build-center/build"]').waitFor();
});

test('跨窗口关闭任务会取消在途请求并保留草稿，重新启用后直接执行', async (t) => {
  const { page, editor, byName } = await open(t, buildCenter());
  const prompt = page.getByRole('textbox', { name: '任务草稿' });
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, args, opts) => {
      if (method === 'PluginService.Review' && args[1].kind === 'agent' && !window.resumeTaskReview)
        await new Promise((resolve) => {
          window.resumeTaskReview = resolve;
        });
      return call(method, args, opts);
    };
  });
  await editor.fill('/build-center 检查构建');
  await editor.press('Enter');
  await prompt.fill('保留手工填写的构建说明');
  await byName('运行任务').click();
  await page.waitForFunction(() => !!window.resumeTaskReview);
  await page.evaluate(() => {
    window.pluginState.installed[0].disabledFeatures = { 'chat/build': true };
    window.emitPlugin('plugins-changed', true);
  });
  await page.getByText('此任务已关闭。', { exact: false }).waitFor();
  await page.evaluate(() => window.resumeTaskReview());
  await page.waitForFunction(() => window.calls.some(([method]) => method === 'PluginService.Cancel'));
  assert.equal(await prompt.inputValue(), '保留手工填写的构建说明');
  assert.equal(await prompt.isEditable(), false);
  assert.equal(await page.evaluate(() => window.requests.length), 0);
  await page.evaluate(() => {
    window.pluginState.installed[0].disabledFeatures = {};
    window.emitPlugin('plugins-changed', true);
  });
  await byName('运行任务').click();
  await page.waitForFunction(() => window.requests.length === 1);
  assert.equal(await page.locator('[data-plugin-review]').count(), 0);
});

test('插件功能在窄窗口可操作，任务关闭后移除斜杠命令和消息操作', async (t) => {
  const { page, editor, rail } = await open(t, { ...buildCenter(), theme: 'dark' });
  await editor.fill('测试消息');
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  await rail.click();
  await page.locator('[data-plugin-key="local.build-center"] [data-plugin-row-name]').first().click();
  const features = page.getByRole('region', { name: '插件功能' });
  await features.waitFor();
  await page.setViewportSize({ width: 360, height: 720 });
  const task = features.getByRole('switch', { name: '聊天任务 · 审阅构建中心' });
  await task.click();
  await features.getByRole('switch', { checked: false }).waitFor();
  assert.ok(await features.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await shot(page, 'plugin-features-small-dark');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator('[data-app-rail-item="workspaces"]').click();
  const message = page.locator('[data-native-chat-message-id]').getByText('测试消息', { exact: true }).first();
  await message.click({ button: 'right' });
  await page.getByRole('menu').first().waitFor();
  assert.equal(await page.getByRole('menuitem').filter({ hasText: '审阅构建中心' }).count(), 0);
  await page.keyboard.press('Escape');
  await editor.focus();
  await page.keyboard.insertText('/build-c');
  const option = page.getByRole('option').filter({ hasText: '审阅构建中心' });
  assert.equal(await option.count(), 0);
  await page.evaluate(() => {
    window.pluginState.installed[0].disabledFeatures = {};
    window.emitPlugin('plugins-changed', true);
  });
  await option.first().waitFor();
  await page.keyboard.press('Escape');
  await message.click({ button: 'right' });
  await page.getByRole('menuitem').filter({ hasText: '审阅构建中心' }).first().waitFor();
});

async function workerMenus(t, { trusted = true } = {}) {
  const plugins = ['first', 'second'].map((id) => {
    const plugin = structuredClone(sample);
    const title = id === 'first' ? '看板' : '日志';
    Object.assign(plugin.manifest, {
      key: 'local.' + id,
      hash: id + '-v1',
      name: title,
      main: 'worker.mjs',
      execution: 'trusted-worker',
      items: [{ kind: 'panels', id: 'board', title: title + '速览', leftSidebarTitle: title, icon: 'book', extensions: [] }],
    });
    if (id === 'first')
      plugin.manifest.items.push(
        { kind: 'commands', title: '刷新看板', id: 'refresh', extensions: [] },
        { kind: 'keybindings', key: 'Mod+Shift+J', command: 'refresh', extensions: [] },
      );
    return plugin;
  });
  const { page, byName } = await open(t, {
    withTask: false,
    assets: {
      'local.first/leftSidebar/board': '<main>看板整页</main>',
      'local.second/leftSidebar/board': '<main>日志整页</main>',
      'local.first/panels/board': '<main>看板面板</main>',
    },
  });
  await page.evaluate(
    ({ plugins, trusted }) => {
      window.pluginState.installed = plugins.map((current) => ({
        current,
        grants: [],
        settings: {},
        enabled: true,
        trusted,
        running: false,
      }));
      const call = window.mygo.callWith;
      window.starts = [];
      window.mygo.callWith = async (method, args, opts) => {
        const key = args[0]?.key;
        if (method === 'PluginService.StartWorker') window.starts.push(key);
        if (method === 'PluginService.StartWorker' && key === 'local.first' && !window.resumeWorker) {
          const error = await new Promise((resolve) => {
            window.resumeWorker = resolve;
          });
          if (error) throw new Error(error);
        }
        return call(method, args, opts);
      };
      window.emitPlugin('plugins-changed', true);
    },
    { plugins, trusted },
  );
  const first = page.locator('[data-app-rail-item="panel:local.first/board"]');
  const second = page.locator('[data-app-rail-item="panel:local.second/board"]');
  const frame = page.frameLocator('#plugin-page iframe');
  const paused = () => page.waitForFunction(() => !!window.resumeWorker);
  const resume = (error) => page.evaluate((message) => window.resumeWorker(message), error);
  await first.waitFor();
  return { page, byName, first, second, frame, paused, resume };
}

function menuPages(count = 2) {
  const options = buildCenter();
  const { manifest } = options.packages[0];
  const [build] = manifest.items;
  for (let i = 1; i <= count; i++) {
    const id = 'page' + i;
    manifest.items.push({ ...build, id, title: '面板 ' + i, leftSidebarTitle: '菜单 ' + i });
    options.assets[manifest.key + '/leftSidebar/' + id] =
      '<textarea aria-label="草稿">' + id + '</textarea><div style="height:2000px"></div>';
  }
  return options;
}

function dataMenus() {
  const data = menuPages(5);
  const { manifest } = data.packages[0];
  manifest.capabilities.push('storage:own');
  const views = [
    { view: 'note', title: '项目笔记', field: 'note', placeholder: '写下想法' },
    { view: 'list', title: '清单', field: 'todos' },
    {
      view: 'form',
      title: '偏好设置',
      field: 'prefs',
      fields: [
        { id: 'name', label: '称呼', type: 'text' },
        { id: 'detail', label: '说明', type: 'textarea' },
        { id: 'show', label: '显示', type: 'switch' },
      ],
    },
    {
      view: 'dashboard',
      title: '概览',
      field: 'stats',
      fields: [
        { id: 'count', label: '待办总数' },
        { id: 'text', label: '备注' },
      ],
    },
    { view: 'note', title: '另一个入口', field: 'note' },
  ];
  for (const [index, view] of views.entries()) {
    const id = 'page' + (index + 1);
    Object.assign(
      manifest.items.find((item) => item.id === id),
      { leftSidebarFrame: 'declarative', leftSidebarEntry: id + '.json' },
    );
    data.assets[manifest.key + '/leftSidebar/' + id] = JSON.stringify(view);
  }
  return data;
}
async function setupData(page) {
  await page.evaluate(() => {
    const original = window.mygo.callWith;
    window.pluginData = { note: '开始', stats: { count: 14, text: '<script>不作为 HTML</script>' } };
    window.reads = [];
    window.emitChange = (key, value) => {
      window.pluginData[key] = value;
      window.emitPlugin('plugin-signaled', {
        key: 'local.build-center',
        hash: 'sample-v1',
        epoch: '1',
        identity: 'alpha',
        type: 'storage.changed',
        data: JSON.stringify({ key }),
      });
    };
    window.mygo.callWith = async (method, args, options) => {
      if (method === 'PluginService.FrameCall') {
        const [, scope, , action, raw] = args;
        const { key, value } = JSON.parse(raw);
        if (!['leftSidebar', 'panels'].includes(scope) || !['storage.get', 'storage.set'].includes(action))
          throw Error('undeclared action ' + action);
        if (action === 'storage.set') window.emitChange(key, value);
        else window.reads.push(key);
        return JSON.stringify({ value: window.pluginData[key] ?? null });
      }
      const result = await original(method, args, options);
      return method === 'PluginService.Methods' ? ['storage.get', 'storage.set'] : result;
    };
  });
}

function notebookSource(frame, ready) {
  const read = (file) => readFileSync(new URL('../../../packages/plugin-sdk/src/' + file, import.meta.url), 'utf8');
  if (frame === 'react') return read('notebook.react.mjs');
  if (frame === 'declarative') return read('note.json');
  return read('page.html')
    .replace('<link rel="stylesheet" href="./page.css" />', () => '<style>' + read('page.css') + '</style>')
    .replace(
      '<script src="./page.js"></script>',
      () =>
        (ready ? '<script>(' + ready.toString() + ')();</script>' : '') +
        '<script>' +
        read('page.js').replace(/<\/script/gi, '<\\/script') +
        '</script>',
    );
}

for (const frame of ['iframe', 'react']) {
  test('公共包 ' + frame + ' 菜单淘汰后恢复草稿和滚动位置，切换项目后清除', async (t) => {
    const data = menuPages(4);
    const { manifest } = data.packages[0];
    manifest.capabilities.push('storage:own');
    manifest.items[0].leftSidebarFrame = frame;
    if (frame === 'react') {
      const trusted = reactMenus().packages[0];
      data.packages[0].source = trusted.source;
      manifest.execution = trusted.manifest.execution;
      manifest.items[0] = trusted.manifest.items[0];
    }
    data.assets[manifest.key + '/leftSidebar/build'] = notebookSource(frame);
    const { page, byName } = await open(t, data);
    await setupData(page);
    await page.setViewportSize({ width: 1200, height: 545 });
    const menu = (id) => page.locator('[data-app-rail-item="panel:local.build-center/' + id + '"]');
    const note = (frame === 'iframe' ? page.frameLocator('#plugin-page iframe') : page).getByRole('textbox', {
      name: '笔记正文',
    });
    const value = '保留 </script> & <测试> 草稿';
    await menu('build').click();
    if (frame === 'react') await approveReact(page, byName);
    await note.fill(value);
    const getScroll = () => note.evaluate((el) => el.getRootNode().host?.scrollTop ?? window.scrollY);
    await note.evaluate((el) => {
      const root = el.getRootNode().host ?? window;
      root.scrollTo(0, 120);
    });
    assert.equal(await getScroll(), 120);
    if (frame === 'iframe') {
      assert.equal(
        await note.evaluate(() => {
          try {
            window.work.pageState.set('a'.repeat(131072));
          } catch (e) {
            return e.message;
          }
        }),
        '菜单临时状态过大',
      );
    }
    const original = await note.elementHandle();
    for (let n = 1; n <= 4; n++) {
      const item = menu('page' + n);
      if (await item.isVisible()) await item.click();
      else {
        // Short windows fold lower menu pages into the rail's overflow menu.
        await page.locator('[data-app-rail-menu]').click();
        await page.getByRole('menuitem', { name: '菜单 ' + n, exact: true }).click();
      }
      await page.frameLocator('#plugin-page iframe').getByRole('textbox', { name: '草稿' }).waitFor();
    }
    await page.waitForFunction(() => window.calls.some(([op]) => op === 'PluginService.DetachFrame'));
    if (frame === 'react') assert.equal(await original.evaluate((el) => el.isConnected), false);
    await page.evaluate(() => window.emitChange('note', '外部保存'));
    const reads = await page.evaluate(() => window.reads);
    assert.deepEqual(reads, ['note']);
    await menu('build').click();
    const view = frame === 'iframe' ? page.frameLocator('#plugin-page iframe') : page;
    await view.getByText('尚未保存').waitFor();
    assert.equal(await note.inputValue(), value);
    await note.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await getScroll(), 120);
    assert.deepEqual(await page.evaluate(() => window.reads), ['note', 'note']);
    await page.locator('[data-app-rail-item="workspaces"]').click();
    await openWorkspace(page, 'beta');
    await page.locator('[data-sidebar-active-path="/beta"]').waitFor();
    await menu('build').click();
    await view.getByText('与右侧便签共享本机内容').waitFor();
    assert.equal(await note.inputValue(), '外部保存');
    assert.equal(await getScroll(), 0);
  });
}

test('菜单预读失败后按需重新读取，在途预读可复用，切换项目后丢弃旧结果', async (t) => {
  const { page } = await open(t, menuPages(3));
  const menu = (n) => page.locator('[data-app-rail-item="panel:local.build-center/page' + n + '"]');
  const note = page.frameLocator('#plugin-page iframe').getByRole('textbox', { name: '草稿' });
  await page.evaluate(() => {
    const original = window.mygo.callWith;
    window.counts = {};
    window.mygo.callWith = async (method, args, opts) => {
      if (method === 'PluginService.Asset') {
        const id = args[3];
        const count = (window.counts[id] = (window.counts[id] ?? 0) + 1);
        if (id === 'page1' && count === 1) throw Error('预读暂时失败');
        if (id === 'page2' && count === 1) await new Promise((resolve) => (window.releaseAsset = resolve));
        if (id === 'page3' && count === 1) {
          await new Promise((resolve) => (window.releaseStaleAsset = resolve));
          return '<p>过期页面</p>';
        }
      }
      return original(method, args, opts);
    };
  });
  await menu(1).hover();
  await page.waitForFunction(() => window.counts.page1 === 1);
  await menu(1).click();
  assert.equal(await note.inputValue(), 'page1');
  await menu(2).focus();
  await page.waitForFunction(() => !!window.releaseAsset);
  await menu(2).click();
  await page.waitForFunction(() => window.calls.filter(([op]) => op === 'PluginService.Methods').length === 2);
  await page.evaluate(() => window.releaseAsset());
  assert.equal(await note.inputValue(), 'page2');
  await menu(3).hover();
  await page.waitForFunction(() => !!window.releaseStaleAsset);
  await page.locator('[data-app-rail-item="workspaces"]').click();
  await openWorkspace(page, 'beta');
  await page.locator('[data-sidebar-active-path="/beta"]').waitFor();
  await page.evaluate(() => window.releaseStaleAsset());
  await menu(3).click();
  assert.equal(await note.inputValue(), 'page3');
  assert.deepEqual(await page.evaluate(() => window.counts), { page1: 2, page2: 1, page3: 2 });
});

test('声明式笔记在格式冲突和保存失败后保留原数据及输入，重试只执行失败的操作', async (t) => {
  const { page, byName } = await open(t, dataMenus());
  await setupData(page);
  const menu = page.locator('[data-app-rail-item="panel:local.build-center/page1"]');
  const note = page.getByRole('textbox', { name: '笔记正文' });
  await menu.click();
  await note.fill('保留输入');
  await page.evaluate(() => window.emitChange('note', { unknown: true }));
  await page.getByText(/存储内容与此界面不匹配/).waitFor();
  assert.ok(await byName('保存笔记').isDisabled());
  await note.press('Control+s');
  assert.deepEqual(await page.evaluate(() => window.pluginData.note), { unknown: true });
  await page.evaluate(() => {
    window.pluginData.note = '新数据';
    const original = window.mygo.callWith;
    window.writes = 0;
    window.mygo.callWith = (method, args, opts) => {
      if (method === 'PluginService.FrameCall' && args[3] === 'storage.set' && ++window.writes === 1)
        throw Error('保存失败，请重试');
      return original(method, args, opts);
    };
  });
  await byName('重试').click();
  await byName('重试').waitFor({ state: 'detached' });
  assert.equal(await note.inputValue(), '保留输入');
  await note.press('Control+s');
  await page.getByText('保存失败，请重试').waitFor();
  await note.fill('继续编辑');
  await byName('重试').click();
  await page.getByText('已与本机存储同步').waitFor();
  assert.deepEqual(
    await page.evaluate(() => [
      window.pluginData.note,
      window.writes,
      window.calls.filter(([op]) => op === 'PluginService.Methods').length,
    ]),
    ['继续编辑', 2, 1],
  );
});

test('声明式预览跟随独立主题，深色工作台可以预览浅色', async (t) => {
  const data = dataMenus();
  data.theme = 'dark';
  const { page, rail, byName } = await open(t, data);
  await setupData(page);
  await rail.click();
  await page.locator('[data-plugin-key="local.build-center"] [data-plugin-row-name]').first().click();
  await page.getByRole('tab', { name: '运行日志' }).click();
  await byName('开发者调试').click();
  await page.getByRole('combobox', { name: '独立预览' }).click();
  await page.getByRole('option', { name: /菜单 1 · 菜单面板/ }).click();
  const preview = page.locator('[data-plugin-debug] [data-plugin-renderer=declarative]');
  await preview.getByRole('textbox').waitFor();
  const colors = () =>
    preview.evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.colorScheme, style.backgroundColor, style.color];
    });
  const light = await colors();
  assert.equal(light[0], 'light');
  await page.getByRole('combobox', { name: '预览主题' }).click();
  await page.getByRole('option', { name: '深色' }).click();
  await preview.getByRole('textbox').waitFor();
  const dark = await colors();
  assert.equal(dark[0], 'dark');
  assert.notEqual(light[1], dark[1]);
  assert.notEqual(light[2], dark[2]);
});

test('声明式笔记、表单、清单和仪表盘共用本机组件，草稿淘汰后恢复且项目间隔离', async (t) => {
  const { page, byName } = await open(t, dataMenus());
  await setupData(page);
  const menu = (n) => page.locator('[data-app-rail-item="panel:local.build-center/page' + n + '"]');
  const area = page.locator('#plugin-page [data-plugin-renderer=declarative]');
  const note = area.getByRole('textbox', { name: '笔记正文' });
  await menu(1).hover();
  await page.waitForFunction(() => window.calls.some(([op]) => op === 'PluginService.Asset'));
  assert.deepEqual(
    await page.evaluate(() =>
      window.calls.filter(([op]) =>
        ['PluginService.Methods', 'PluginService.ReactPanel', 'PluginService.TrustReact'].includes(op),
      ),
    ),
    [],
  );
  await menu(1).click();
  await note.waitFor();
  assert.equal(await note.inputValue(), '开始');
  assert.equal(await page.evaluate(() => window.calls.filter(([op]) => op === 'PluginService.Asset').length), 1);
  await note.fill('清单里的草稿');
  await area.getByText('尚未保存').waitFor();
  await shot(page, 'decl-note');
  await menu(2).click();
  await area.getByRole('textbox', { name: '新事项' }).fill('处理任务');
  await byName('添加').click();
  await area.getByRole('checkbox', { name: '处理任务' }).click();
  await byName('保存清单').click();
  await area.getByText('已与本机存储同步').waitFor();
  assert.deepEqual(await page.evaluate(() => window.pluginData.todos), [{ text: '处理任务', done: true }]);
  await shot(page, 'decl-list');
  await menu(3).click();
  await area.getByRole('textbox', { name: '称呼' }).fill('测试');
  await area.getByRole('textbox', { name: '说明' }).fill('内容');
  await area.getByRole('switch', { name: '显示' }).click();
  await byName('保存表单').click();
  await area.getByText('已与本机存储同步').waitFor();
  assert.deepEqual(await page.evaluate(() => window.pluginData.prefs), { name: '测试', detail: '内容', show: true });
  await shot(page, 'decl-form');
  await menu(4).click();
  await area.getByText('14', { exact: true }).waitFor();
  await area.getByText('<script>不作为 HTML</script>').waitFor();
  assert.equal(await area.locator('iframe,script,button').count(), 0);
  await shot(page, 'decl-dashboard');
  await menu(5).click();
  await note.fill('其他入口修改');
  await byName('保存笔记').click();
  await area.getByText('已与本机存储同步').waitFor();
  assert.equal(await page.locator('[data-plugin-renderer=declarative]').count(), 4);
  assert.equal(await page.getByText('项目笔记', { exact: true }).count(), 0);
  await menu(1).click();
  await area.getByText('尚未保存').waitFor();
  assert.equal(await note.inputValue(), '清单里的草稿');
  assert.equal(await page.evaluate(() => window.pluginData.note), '其他入口修改');
  await page.locator('[data-app-rail-item="workspaces"]').click();
  await openWorkspace(page, 'beta');
  await page.locator('[data-sidebar-active-path="/beta"]').waitFor();
  await menu(1).click();
  await note.waitFor();
  assert.equal(await note.inputValue(), '其他入口修改');
});

test('菜单预读只准备资源，离开后没有后台读写，重新启用不保留旧草稿', async (t) => {
  const { page } = await open(t, dataMenus());
  await setupData(page);
  const menu = page.locator('[data-app-rail-item="panel:local.build-center/page1"]');
  const note = page.getByRole('textbox', { name: '笔记正文' });
  const workspaces = page.locator('[data-app-rail-item=workspaces]');
  const toggle = async (enabled) => {
    await page.evaluate((enabled) => {
      window.pluginState.installed[0].disabledFeatures = enabled ? {} : { 'leftSidebar/page1': true };
      window.emitPlugin('plugins-changed', true);
    }, enabled);
    await menu.waitFor({ state: enabled ? 'visible' : 'detached' });
  };
  const assets = () => page.evaluate(() => window.calls.filter(([op]) => op === 'PluginService.Asset').length);
  await menu.focus();
  await page.waitForFunction(() => window.calls.some(([op]) => op === 'PluginService.Asset'));
  assert.equal(await page.locator('[data-plugin-renderer]').count(), 0);
  await toggle(false);
  await toggle(true);
  await menu.click();
  await note.waitFor();
  assert.equal(await assets(), 2);
  await workspaces.click();
  await page.evaluate(() => window.emitChange('note', '新数据'));
  await menu.hover();
  await page.waitForTimeout(160);
  assert.equal(await assets(), 2);
  assert.deepEqual(await page.evaluate(() => window.reads), ['note']);
  await menu.click();
  await page.waitForFunction(() => window.reads.length === 2);
  assert.equal(await note.inputValue(), '新数据');
  await note.fill('丢弃');
  await workspaces.click();
  await toggle(false);
  await toggle(true);
  await menu.click();
  await note.waitFor();
  assert.equal(await note.inputValue(), '新数据');
});

test('菜单临时状态保留最近 16 份，清单输入草稿不覆盖外部保存的列表', async (t) => {
  const data = menuPages(17);
  const { manifest } = data.packages[0];
  manifest.capabilities.push('storage:own');
  for (const item of manifest.items.slice(2)) {
    item.leftSidebarFrame = 'declarative';
    item.leftSidebarEntry = 'list.json';
    data.assets[manifest.key + '/leftSidebar/' + item.id] = JSON.stringify({ view: 'list', field: 'todos', title: '清单' });
  }
  const { page } = await open(t, data);
  await setupData(page);
  await page.setViewportSize({ width: 1160, height: 1390 });
  const menu = (n) => page.locator('[data-app-rail-item="panel:local.build-center/page' + n + '"]');
  const field = page.locator('#plugin-page').getByRole('textbox', { name: '新事项' });
  const first = page.frameLocator('#plugin-page iframe').getByRole('textbox', { name: '草稿' });
  await menu(1).click();
  await first.evaluate(() => window.work.pageState.set('草稿1'));
  for (let n = 2; n <= 16; n++) {
    await menu(n).click();
    await field.fill('草稿' + n);
  }
  // A read-only visit to the first draft makes the second one the oldest.
  await menu(1).click();
  assert.equal(await first.evaluate(() => window.work.pageState.get()), '草稿1');
  await menu(17).click();
  await field.fill('草稿17');
  await page.evaluate(() => window.emitChange('todos', [{ text: '已保存的新内容', done: true }]));
  await menu(2).click();
  await field.waitFor();
  assert.equal(await field.inputValue(), '');
  await menu(3).click();
  await field.waitFor();
  assert.equal(await field.inputValue(), '草稿3');
  await page.locator('#plugin-page').getByRole('checkbox', { name: '已保存的新内容', checked: true }).waitFor();
  await menu(4).click();
  await field.waitFor();
  assert.equal(await page.locator('[data-plugin-renderer=declarative]').count(), 4);
  await menu(1).click();
  assert.equal(await first.evaluate(() => window.work.pageState.get()), '草稿1');
});

test('声明式界面可以在新建插件中选择，右侧仍保留 iframe', async (t) => {
  const { page, rail, byName } = await open(t, { withTask: false });
  await rail.click();
  await byName('添加插件').click();
  await page.getByRole('menuitem', { name: '插件开发公共包…' }).click();
  await page.getByRole('combobox', { name: '菜单渲染方式' }).click();
  await page.getByRole('option', { name: /声明式/ }).click();
  await byName('生成到当前项目').click();
  await page.getByText('src/note.json').waitFor();
  assert.equal(
    await page.evaluate(() => window.calls.findLast(([m]) => m === 'PluginService.CreatePlugin')[1].menuFrame),
    'declarative',
  );
});

test('插件菜单在同一插件的页面、工作区、插件市场和历史记录之间往返时复用连接及草稿', async (t) => {
  const { page, rail, byName } = await open(t, menuPages());
  const menu = (n) => page.locator('[data-app-rail-item="panel:local.build-center/page' + n + '"]');
  const workspaces = page.locator('[data-app-rail-item="workspaces"]');
  const draft = page.frameLocator('#plugin-page iframe').getByRole('textbox', { name: '草稿' });
  const calls = () =>
    page.evaluate(() =>
      window.calls
        .map(([name]) => name)
        .filter((name) => ['PluginService.Asset', 'PluginService.Methods', 'PluginService.DetachFrame'].includes(name)),
    );
  assert.deepEqual(await calls(), []);
  await menu(1).click();
  await draft.fill('第一份草稿');
  assert.deepEqual(await draft.evaluate(() => window.work.api), apiVersion);
  await draft.evaluate(() => window.scrollTo(0, 250));
  await menu(2).click();
  await draft.fill('第二份草稿');
  const firstLoads = await calls();
  await menu(1).click();
  assert.equal(await draft.inputValue(), '第一份草稿');
  assert.equal(await draft.evaluate(() => window.scrollY), 250);
  await byName('后退').click();
  assert.equal(await draft.inputValue(), '第二份草稿');
  await byName('前进').click();
  assert.equal(await draft.inputValue(), '第一份草稿');
  await workspaces.click();
  assert.equal(await page.locator('#plugin-page').count(), 0);
  await menu(2).click();
  assert.equal(await draft.inputValue(), '第二份草稿');
  await rail.click();
  await page.locator('[data-plugins-page]').waitFor();
  await menu(1).click();
  assert.equal(await draft.inputValue(), '第一份草稿');
  await byName('关闭 菜单 1').click();
  await menu(1).click();
  assert.equal(await draft.inputValue(), '第一份草稿');
  assert.equal(await page.locator('iframe:visible').count(), 1);
  assert.deepEqual(await calls(), firstLoads);
  assert.equal(firstLoads.filter((name) => name === 'PluginService.Asset').length, 2);
  assert.equal(firstLoads.filter((name) => name === 'PluginService.Methods').length, 2);
  assert.ok(!firstLoads.includes('PluginService.DetachFrame'));
});

test('插件菜单保留最近使用的四个页面，淘汰最久未使用的页面，更换项目后清空', async (t) => {
  const { page } = await open(t, menuPages(5));
  const menu = (n) => page.locator('[data-app-rail-item="panel:local.build-center/page' + n + '"]');
  const draft = page.frameLocator('#plugin-page iframe').getByRole('textbox', { name: '草稿' });
  for (const n of [1, 2, 3, 4]) {
    await menu(n).click();
    await draft.fill('缓存 ' + n);
  }
  await menu(1).click();
  assert.equal(await draft.inputValue(), '缓存 1');
  await menu(5).click();
  await draft.fill('缓存 5');
  await page.waitForFunction(() => window.calls.some(([name]) => name === 'PluginService.DetachFrame'));
  assert.equal(await page.locator('[data-plugin-surface="leftSidebar"] iframe').count(), 4);
  await menu(1).click();
  assert.equal(await draft.inputValue(), '缓存 1');
  await menu(2).click();
  assert.equal(await draft.inputValue(), 'page2');
  await page.locator('[data-app-rail-item="workspaces"]').click();
  await openWorkspace(page, 'beta');
  await page.locator('[data-sidebar-active-path="/beta"]').waitFor();
  assert.equal(await page.locator('[data-plugin-surface="leftSidebar"]').count(), 0);
  await menu(1).click();
  assert.equal(await draft.inputValue(), 'page1');
});

function reactMenus({ panel = false } = {}) {
  const data = buildCenter();
  const { manifest } = data.packages[0];
  manifest.execution = 'trusted-ui';
  manifest.capabilities.push('storage:own');
  const item = manifest.items[0];
  item.frame = panel ? 'react' : 'iframe';
  item.entry = panel ? 'build.mjs' : 'panel.html';
  item.leftSidebarFrame = 'react';
  item.leftSidebarEntry = 'build.mjs';
  data.packages[0].source = { kind: 'development', path: '/alpha/plugins/center/src' };
  function factory({ React, jsxRuntime: { jsx, jsxs } }) {
    window.reactExecutions = (window.reactExecutions || 0) + 1;
    return {
      css: '.inside-plugin { display: flex; flex-direction: column; min-height: 2000px; }',
      Component({ work, visible }) {
        const [count, setCount] = React.useState(0);
        const [text, setText] = React.useState('');
        const [changes, note] = React.useState(0);
        const [canOpen, toggle] = React.useState(work.host.has('work.openPage'));
        React.useEffect(() => {
          window.reactMounts = (window.reactMounts || 0) + 1;
          window.reactPanelVersion = work.api;
          void work.storage.get('key').then(setText);
          const watcher = work.storage.onDidChange(() => note((n) => n + 1));
          const methods = work.on('host.methodsChanged', () => toggle(work.host.has('work.openPage')));
          return () => {
            watcher.dispose();
            methods.dispose();
            window.reactCleanups = (window.reactCleanups || 0) + 1;
          };
        }, [work]);
        if (window.crashReact) throw Error('test render error');
        return jsxs('section', {
          className: 'inside-plugin',
          children: [
            jsx('button', { onClick: () => setCount((n) => n + 1), children: work.surface + ' ' + count }),
            jsx('span', { children: text + ' · ' + String(visible) + ' · ' + changes }),
            canOpen && jsx('button', { onClick: () => work.host.call('work.openPage'), children: '打开完整页面' }),
            jsx('textarea', { 'aria-label': 'React 草稿', value: text, onChange: (e) => setText(e.target.value) }),
          ],
        });
      },
    };
  }
  const source = 'export default ' + factory.toString();
  data.assets['local.build-center/leftSidebar/build'] = source;
  if (panel) data.assets['local.build-center/panels/build'] = source;
  return data;
}

async function approveReact(page, byName) {
  await page.waitForFunction(
    () => window.calls.some(([op]) => op === 'PluginService.ReactPanel') || document.querySelector('[data-react-consent]'),
  );
  const enable = byName('启用 React 界面');
  if (await enable.isVisible()) await enable.click();
  assert.equal(await page.locator('[data-plugin-review="react"]').count(), 0);
}

test('插件共享内置预览', async (t) => {
  const data = reactMenus();
  function factory({ React, jsxRuntime: { jsx } }) {
    return {
      Component({ work, ui }) {
        const [ref, setRef] = React.useState(null);
        if (ref) return jsx('article', { 'data-preview-ref': ref.fileRef, children: jsx(ui.FilePreview, ref) });
        return jsx('button', {
          children: '查看文档',
          onClick: async () => setRef(await work.host.call('preview.create', { name: 'demo.md', content: '## 欢迎' })),
        });
      },
    };
  }
  data.assets['local.build-center/leftSidebar/build'] = 'export default ' + factory.toString();
  const sandbox = structuredClone(sample);
  sandbox.manifest.items.find((item) => item.kind === 'panels').leftSidebarTitle = '文档列表';
  data.packages.push(sandbox);
  data.assets['local.sample/leftSidebar/board'] = '<main>待预览文档</main>';
  const { page, byName } = await open(t, data);
  await page.locator('[data-app-rail-item="panel:local.build-center/build"]').click();
  await approveReact(page, byName);
  await byName('查看文档').click();
  const article = page.locator('[data-work-react-root] article[data-preview-ref]');
  const heading = { name: '欢迎', level: 2, exact: true };
  await article.getByRole('heading', heading).waitFor();
  const foreignRef = await article.getAttribute('data-preview-ref');

  await page.locator('[data-app-rail-item="panel:local.sample/board"]').click();
  const frame = page.frameLocator('#plugin-page iframe').getByText('待预览文档');
  await frame.waitFor();
  const result = await frame.evaluate(async (_, foreignRef) => {
    const { host } = window.work;
    const foreign = await host.request({ id: 'other-page', method: 'preview.resolve', params: { fileRef: foreignRef } });
    const { fileRef } = await host.call('preview.create', { name: 'demo.md', content: '## 欢迎' });
    const { status } = await host.call('preview.resolve', { fileRef });
    const { sessionId } = await host.call('preview.open', { fileRef, target: 'inline' });
    return { status, sessionId, foreignAccepted: foreign.ok, workspace: host.has('preview.file') };
  }, foreignRef);
  assert.equal(result.foreignAccepted, false);
  assert.equal(result.workspace, false);
  assert.equal(result.status, 'available');
  const preview = page.getByRole('region', { name: '文件预览' });
  await preview.getByText('demo.md', { exact: true }).waitFor();
  await preview.getByRole('heading', heading).waitFor();
  const closed = await frame.evaluate((_, sessionId) => window.work.host.call('preview.close', { sessionId }), result.sessionId);
  assert.deepEqual(closed, { closed: true });
  await preview.waitFor({ state: 'detached' });
  assert.ok(await frame.isVisible());
});

test('插件共享内置预览 · 沙箱点击打开项目文件弹窗和只读标签页', async (t) => {
  const data = buildCenter();
  data.packages[0].manifest.capabilities.push('workspace:read');
  data.assets['local.build-center/leftSidebar/build'] = `
    <button value="dialog">弹窗快览</button><button value="tab">在标签页查看</button>
    <button value="tab" data-path="source.ts">在标签页查看代码</button>
    <script>
      const files = new Map();
      for (const button of document.querySelectorAll('button')) {
        button.onclick = async () => {
          const path = button.dataset.path || 'doc.md';
          const ref = files.get(path) ?? await work.host.call('preview.file', { path });
          files.set(path, ref);
          await work.host.call('preview.open', { fileRef: ref.fileRef, target: button.value });
        };
      }
    </script>`;
  const content = { 'doc.md': '## 标题', 'source.ts': 'const visibleSource = 42;' };
  const { page } = await open(t, { ...data, files: Object.keys(content), content });
  const menu = page.locator('[data-app-rail-item="panel:local.build-center/build"]');
  await menu.click();
  const frame = page.frameLocator('#plugin-page iframe');
  const heading = { name: '标题', level: 2, exact: true };
  await frame.getByRole('button', { name: '弹窗快览' }).click();
  const dialog = page.getByRole('dialog', { name: 'doc.md' });
  await dialog.getByRole('heading', heading).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  await frame.getByRole('button', { name: '在标签页查看', exact: true }).click();
  const pane = page.locator('[data-file-pane="doc.md"]');
  await pane.locator('[data-file-preview="doc.md"]').getByRole('heading', heading).waitFor();
  await pane.getByText('只读', { exact: true }).waitFor();
  assert.equal(await pane.getByRole('button', { name: '保存文件' }).count(), 0);
  await menu.click();
  await frame.getByRole('button', { name: '在标签页查看代码' }).click();
  const source = page.locator('[data-file-preview="source.ts"]');
  const line = source.locator('.view-line').filter({ hasText: 'visibleSource' });
  await line.click();
  await page.keyboard.type('mutated');
  assert.equal((await line.innerText()).replaceAll('\u00a0', ' '), content['source.ts']);
});

test('React 菜单默认信任，hooks、草稿、滚动和事件在切换后保留，撤销时清理', async (t) => {
  const { page, rail, byName } = await open(t, reactMenus());
  const menu = page.locator('[data-app-rail-item="panel:local.build-center/build"]');
  const workspaces = page.locator('[data-app-rail-item="workspaces"]');
  const details = async () => {
    await rail.click();
    await page.locator('[data-plugin-key="local.build-center"] [data-plugin-row-name]').first().click();
  };
  await page.evaluate(() => {
    window.pluginState.installed[0].trusted = true;
    window.emitPlugin('plugins-changed', true);
  });
  await menu.hover();
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => window.reactExecutions ?? 0), 0);
  await menu.click();
  assert.equal(await page.locator('[data-plugin-review="react"]').count(), 0);
  assert.equal(await page.evaluate(() => window.calls.some(([op]) => op === 'PluginService.TrustReact')), false);
  await approveReact(page, byName);
  await page.getByText('ok · true · 0').waitFor();
  assert.deepEqual(await page.evaluate(() => window.reactPanelVersion), apiVersion);
  assert.equal(await page.locator('#plugin-page iframe').count(), 0);
  assert.equal(await page.evaluate(() => 'work' in window), false);
  await byName('page 0').click();
  const draft = page.getByRole('textbox', { name: 'React 草稿' });
  await draft.fill('保留的内容');
  const scroll = () => draft.evaluate((el) => el.getRootNode().host.scrollTop);
  await draft.evaluate((el) => {
    el.getRootNode().host.scrollTop = 180;
  });
  assert.equal(await scroll(), 180);
  for (const next of ['dark', 'light']) {
    await byName(next === 'dark' ? '切换到深色主题' : '切换到浅色主题')
      .first()
      .click();
    await page.locator('html' + (next === 'dark' ? '.dark' : ':not(.dark)')).waitFor();
    const palette = await draft.evaluate((el) => ({
      scheme: el.getRootNode().host.style.colorScheme,
      background: getComputedStyle(el).getPropertyValue('--work-background').trim(),
      host: getComputedStyle(document.documentElement).getPropertyValue('--background').trim(),
      material: el.closest('[data-work-react-root]').dataset.workMaterial,
    }));
    assert.equal(palette.scheme, next);
    assert.equal(palette.background, palette.host);
    assert.equal(palette.material, 'liquid');
    assert.equal(await scroll(), 180);
    assert.equal(await draft.inputValue(), '保留的内容');
  }
  await workspaces.click();
  await page.locator('[data-work-react-root]').getByText('保留的内容 · false · 0').waitFor({ state: 'attached' });
  await page.evaluate(() => {
    const event = {
      key: 'local.build-center',
      hash: 'sample-v1',
      epoch: '1',
      identity: 'alpha',
      type: 'storage.changed',
      data: '{"key":"note"}',
    };
    window.emitPlugin('plugin-signaled', event);
    window.emitPlugin('plugin-signaled', event);
  });
  await menu.click();
  await page.getByText('保留的内容 · true · 1').waitFor({ state: 'attached' });
  assert.equal(await scroll(), 180);
  assert.equal(await draft.inputValue(), '保留的内容');
  assert.equal(await byName('page 1').count(), 1);
  assert.deepEqual(
    await page.evaluate(() => [
      window.reactMounts,
      window.reactExecutions,
      window.calls.filter(([name]) => name === 'PluginService.ReactPanel').length,
    ]),
    [1, 1, 1],
  );
  await details();
  await byName('打开面板').click();
  await page.frameLocator('[data-plugin-surface="panels"] iframe').getByText('侧栏构建记录').waitFor();
  await details();
  await page.getByRole('tab', { name: '权限' }).click();
  await byName('撤销 React 界面信任').click();
  await page.waitForFunction(() => window.reactCleanups === 1);
  await menu.click();
  await byName('启用 React 界面').waitFor();
  assert.equal(await page.evaluate(() => window.reactExecutions), 1);
});

test('React 面板与菜单共用授权，按实例隔离，关闭菜单功能时保留面板', async (t) => {
  const { page, rail, byName } = await open(t, reactMenus({ panel: true }));
  await rail.click();
  await page.locator('[data-plugin-key="local.build-center"] [data-plugin-row-name]').first().click();
  await byName('打开面板').click();
  await approveReact(page, byName);
  await byName('panel 0').click();
  await byName('panel 1').waitFor();
  const toggle = (enabled) =>
    page.evaluate((enabled) => {
      window.pluginState.installed[0].disabledFeatures = enabled ? {} : { 'leftSidebar/build': true };
      window.emitPlugin('plugins-changed', true);
    }, enabled);
  await toggle(false);
  await byName('打开完整页面').waitFor({ state: 'detached' });
  await toggle(true);
  assert.ok(await byName('panel 1').isVisible());
  await byName('打开完整页面').click();
  await byName('page 0').waitFor();
  assert.deepEqual(
    await page.evaluate(() => window.calls.filter(([op]) => op === 'PluginService.ReactPanel').map(([, , surface]) => surface)),
    ['panels', 'leftSidebar'],
  );
  assert.equal(await page.evaluate(() => window.calls.filter(([op]) => op === 'PluginService.TrustReact').length), 0);
});

test('React 菜单离开时丢弃迟到的代码，加载失败可重试，更新后默认信任新版本', async (t) => {
  const { page, byName } = await open(t, reactMenus());
  const menu = page.locator('[data-app-rail-item="panel:local.build-center/build"]');
  await page.evaluate(() => {
    window.pauseReact = true;
  });
  await menu.click();
  await approveReact(page, byName);
  await page.waitForFunction(() => !!window.resumeReact);
  await byName('关闭 构建中心').click();
  await page.evaluate(() => {
    window.pauseReact = false;
    window.reactError = 'React 加载异常';
    window.resumeReact();
  });
  await menu.click();
  await page.getByText('React 加载异常').waitFor();
  assert.equal(await page.evaluate(() => window.reactExecutions || 0), 0);
  await page.evaluate(() => {
    window.reactError = '';
  });
  await byName('重试').click();
  await byName('page 0').waitFor();
  await page.evaluate(() => {
    const item = window.pluginState.installed[0];
    item.previous = structuredClone(item.current);
    item.current.manifest.hash = 'other-bytes';
    item.reactTrustHash = 'other-bytes';
    window.emitPlugin('plugins-changed', true);
  });
  await page.waitForFunction(() => window.reactCleanups === 1);
  await menu.click();
  await byName('page 0').waitFor();
  assert.equal(await page.evaluate(() => window.reactExecutions), 2);
  assert.equal(await page.locator('[data-react-consent]').count(), 0);
  assert.equal(await page.evaluate(() => window.calls.filter(([op]) => op === 'PluginService.TrustReact').length), 0);
});

test('iframe 加载失败可重试，留在后台时不调用宿主，返回时收到合并后的变更', async (t) => {
  const data = buildCenter();
  data.assets['local.build-center/leftSidebar/build'] = `<main>准备</main><script>
  const label=document.querySelector('main');let changes=0;
  work.on('visibility.changed', async ({visible})=>{
    if(visible)return;
    try{await work.storage.get('background');label.textContent='误执行'}catch{label.textContent='后台已暂停'}
  });
  work.storage.onDidChange(async()=>{const value=await work.storage.get('foreground');label.textContent=value+':'+(++changes)});
  </script>`;
  const { page, byName } = await open(t, data);
  const menu = page.locator('[data-app-rail-item="panel:local.build-center/build"]');
  const frame = page.frameLocator('[data-plugin-surface="leftSidebar"] iframe');
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.assetUnavailable = true;
    window.mygo.callWith = (method, args, opts) => {
      if (method === 'PluginService.Asset' && window.assetUnavailable) throw Error('页面暂时不可用');
      return call(method, args, opts);
    };
  });
  await menu.click();
  await page.getByText('页面暂时不可用').waitFor();
  await page.evaluate(() => {
    window.assetUnavailable = false;
  });
  await byName('重试').click();
  await frame.getByText('准备').waitFor();
  await byName('关闭 构建中心').click();
  await frame.getByText('后台已暂停').waitFor({ state: 'attached' });
  await page.evaluate(() => {
    const event = {
      key: 'local.build-center',
      hash: 'sample-v1',
      epoch: '1',
      identity: 'alpha',
      type: 'storage.changed',
      data: '{"key":"note"}',
    };
    window.emitPlugin('plugin-signaled', event);
    window.emitPlugin('plugin-signaled', event);
  });
  const calls = () => page.evaluate(() => window.calls.filter(([op]) => op === 'PluginService.FrameCall').length);
  assert.equal(await calls(), 0);
  await menu.click();
  await frame.getByText('ok:1').waitFor();
  assert.equal(await calls(), 1);
  await page.evaluate(() => {
    window.pluginState.installed[0].disabledFeatures = { 'leftSidebar/build': true };
    window.emitPlugin('plugins-changed', true);
  });
  await menu.waitFor({ state: 'detached' });
  await page.locator('[data-plugin-surface="leftSidebar"]').waitFor({ state: 'detached' });
});

test('React 预览默认授权，组件渲染出错可在原地恢复', async (t) => {
  const { page, byName, rail } = await open(t, reactMenus());
  await rail.click();
  await page.locator('[data-plugin-key="local.build-center"] [data-plugin-row-name]').first().click();
  await page.getByRole('tab', { name: '运行日志' }).click();
  await byName('开发者调试').click();
  await page.getByRole('combobox', { name: '独立预览' }).click();
  await page.evaluate(() => {
    window.crashReact = true;
  });
  await page.getByRole('option', { name: /菜单面板/ }).click();
  await approveReact(page, byName);
  await page.getByText('插件 React 界面加载失败').waitFor();
  await page.evaluate(() => {
    window.crashReact = false;
  });
  await page.locator('[data-plugin-debug]').getByRole('button', { name: '重试' }).click();
  await byName('page 0').waitFor();
  await byName('关闭调试').click();
  await page.waitForFunction(() => window.reactCleanups === 1);
});

test('插件菜单在 Worker 启动时立即切换，重复选择共用启动，迟到的结果不抢回页面', async (t) => {
  const { page, first, second, frame, paused, resume } = await workerMenus(t);
  await first.click();
  await paused();
  await page.locator('#plugin-page').getByText('正在加载看板…').waitFor();
  assert.equal(await first.getAttribute('aria-current'), 'page');
  await second.click();
  await frame.getByText('日志整页').waitFor();
  await first.click();
  await page.locator('#plugin-page').getByText('正在加载看板…').waitFor();
  await second.click();
  await frame.getByText('日志整页').waitFor();
  await resume();
  await page.waitForFunction(() => window.pluginState.installed[0].running);
  assert.deepEqual(await page.evaluate(() => window.starts), ['local.first', 'local.second']);
  assert.equal(await second.getAttribute('aria-current'), 'page');
  assert.equal(
    await page.evaluate(() => window.calls.some(([op, id]) => op === 'PluginService.Asset' && id === 'local.first')),
    false,
  );
  await first.click();
  await frame.getByText('看板整页').waitFor();
  assert.equal(await page.evaluate(() => window.starts.length), 2);
});

test('插件菜单在命令启动 Worker 期间仍可切换，返回时复用启动且命令只审批一次', async (t) => {
  const { page, first, second, frame, paused, resume } = await workerMenus(t);
  const key = await page.evaluate(() => (/Mac/.test(navigator.platform) ? 'Meta+Shift+j' : 'Control+Shift+j'));
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press(key);
  await paused();
  await page.keyboard.press(key);
  await second.click();
  await frame.getByText('日志整页').waitFor();
  await first.click();
  await page.locator('#plugin-page').getByText('正在加载看板…').waitFor();
  await resume();
  await page.waitForFunction(() => window.calls.some(([op]) => op === 'PluginService.Command'));
  await frame.getByText('看板整页').waitFor();
  assert.deepEqual(await page.evaluate(() => window.starts), ['local.first', 'local.second']);
  assert.equal(await page.evaluate(() => window.calls.filter(([op]) => op === 'PluginService.Review').length), 1);
  assert.equal(await page.evaluate(() => window.calls.some(([op]) => op === 'PluginService.Command')), true);
});

test('插件菜单和右侧面板共享启动，进程提前出现在列表时仍等待激活，关闭整页后不跳转', async (t) => {
  const { page, byName, first, paused, resume } = await workerMenus(t);
  if (!(await page.locator('[data-right-sidebar-open]').count())) await byName('切换右侧边栏').first().click();
  await page.locator('[data-activity-item-id="panel:local.first/board"]').click();
  await paused();
  await page.locator('#right-sidebar-content').getByText('正在加载看板速览…').waitFor();
  await page.evaluate(() => {
    window.pluginState.installed[0].running = true;
    window.emitPlugin('plugins-changed', true);
  });
  await first.click();
  await page.locator('#plugin-page').getByText('正在加载看板…').waitFor();
  await byName('关闭 看板').click();
  await page.locator('#right-sidebar-content').getByText('正在加载看板速览…').waitFor();
  assert.equal(await page.evaluate(() => window.calls.some(([op]) => op === 'PluginService.Methods')), false);
  await resume();
  await page.frameLocator('#right-sidebar-content iframe').getByText('看板面板').waitFor();
  assert.equal(await page.locator('#plugin-page').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.starts), ['local.first']);
});

test('插件菜单启动失败后可在原地重试', async (t) => {
  const { page, first, frame, byName, paused, resume } = await workerMenus(t);
  await first.click();
  await paused();
  await page.evaluate(() => {
    window.pluginState.installed[0].running = true;
    window.emitPlugin('plugins-changed', true);
  });
  await page.evaluate(() => {
    window.pluginState.installed[0].running = false;
  });
  await resume('模拟 Worker 启动失败');
  await page.getByText('模拟 Worker 启动失败', { exact: true }).waitFor();
  await page.locator('#plugin-page').getByText('看板 已停止', { exact: true }).waitFor();
  assert.equal(await page.locator('#plugin-page iframe').count(), 0);
  await byName('重新启动').click();
  await frame.getByText('看板整页').waitFor();
});

test('插件菜单切换项目后独立启动，旧项目启动失败不干扰当前页面', async (t) => {
  const { page, first, frame, byName, paused, resume } = await workerMenus(t);
  await first.click();
  await paused();
  await byName('关闭 看板').click();
  await openWorkspace(page, 'beta');
  await page.locator('[data-sidebar-active-path="/beta"]').waitFor();
  await first.click();
  await frame.getByText('看板整页').waitFor();
  const scopes = await page.evaluate(() =>
    window.calls.filter(([op]) => op === 'PluginService.Methods').map(([, ref]) => ref.project),
  );
  assert.deepEqual(scopes, ['/beta']);
  const lists = await page.evaluate(() => window.calls.filter(([op]) => op === 'PluginService.List').length);
  await resume('旧项目启动失败');
  await page.waitForFunction((n) => window.calls.filter(([op]) => op === 'PluginService.List').length > n, lists);
  assert.equal(await page.getByText('旧项目启动失败').count(), 0);
  assert.equal(await frame.getByText('看板整页').isVisible(), true);
});

test('撤销 Worker 信任后，切换菜单不会自动启动或重新申请信任', async (t) => {
  const { page, first, second } = await workerMenus(t, { trusted: false });
  await first.click();
  await page.locator('#plugin-page').getByText('看板 Worker 信任已撤销').waitFor();
  await second.click();
  await page.locator('#plugin-page').getByText('日志 Worker 信任已撤销').waitFor();
  await first.click();
  await page.locator('#plugin-page').getByRole('button', { name: '管理插件' }).waitFor();
  assert.equal(await page.locator('#plugin-page iframe').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.starts), []);
  assert.equal(await page.evaluate(() => window.calls.filter(([op]) => op === 'PluginService.Review').length), 0);
});

test('撤销 Worker 信任后，需要在详情确认才能重新启动；崩溃暂停可单独重试', async (t) => {
  const worker = structuredClone(sample);
  Object.assign(worker.manifest, {
    main: 'worker.mjs',
    execution: 'trusted-worker',
    service: { scope: 'application', protocol: 0 },
  });
  const { page, rail, byName } = await open(t, { packages: [worker], withTask: false });
  await rail.click();
  await page.locator('[data-plugin-key="local.sample"] [data-plugin-row-name]').first().click();
  const detail = page.locator('[data-plugin-details="local.sample"]');
  await detail.getByRole('tab', { name: '权限' }).click();
  await byName('撤销 Worker 信任').click();
  await byName('重新信任 Worker').click();
  const consent = page.locator('[data-plugin-review="worker"]');
  await consent.getByRole('button', { name: '取消' }).click();
  assert.equal(await page.evaluate(() => window.pluginState.installed[0].running), false);
  assert.equal(await page.evaluate(() => window.calls.filter(([op]) => op === 'PluginService.Review').length), 0);
  await byName('重新信任 Worker').click();
  await consent.getByRole('button', { name: '信任并启动' }).click();
  await byName('撤销 Worker 信任').waitFor();
  await detail.getByRole('tab', { name: '详情' }).click();
  await byName('停止').waitFor();
  await page.evaluate(() => {
    const item = window.pluginState.installed[0];
    item.running = false;
    item.workerRecovery = { hash: item.current.manifest.hash, paused: true, reason: 'exit status 3', retryAt: 0 };
    window.emitPlugin('plugins-changed', true);
  });
  await detail.getByText('exit status 3').waitFor();
  await byName('重试一次').click();
  await byName('停止').waitFor();
  assert.equal(await page.evaluate(() => window.calls.filter(([op]) => op === 'PluginService.StartWorker').length), 1);
});

test('插件菜单短窗口右缘可点击，轻微移动不误拖，移出按钮松手不打开', async (t) => {
  const { page, second, frame } = await workerMenus(t);
  await page.setViewportSize({ width: 1280, height: 600 });
  await second.hover();
  const box = await second.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.down();
  await page.mouse.move(x + 80, y);
  await page.mouse.up();
  assert.equal(await page.locator('#plugin-page').count(), 0);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 6, y + 5);
  await page.mouse.up();
  await frame.getByText('日志整页').waitFor();
  await page.locator('[data-app-rail-item="workspaces"]').click();
  await second.hover();
  await page.mouse.click(box.x + box.width - 5, y);
  await frame.getByText('日志整页').waitFor();
  assert.equal(await page.locator('[data-app-rail-auto-hide]').count(), 0);
  const handle = page.locator('[data-app-rail-hide-handle]');
  const edge = await handle.boundingBox();
  await page.mouse.click(edge.x + edge.width - 2, edge.y + edge.height / 2);
  await page.locator('[data-app-rail-auto-hide]').waitFor({ state: 'attached' });
});

test('切换面板时右上角入口始终显示通用插件图标，菜单保留各面板图标', async (t) => {
  const plugin = structuredClone(sample);
  const board = plugin.manifest.items.find((item) => item.kind === 'panels');
  Object.assign(board, { leftSidebarTitle: '看板', icon: 'book' });
  plugin.manifest.items.push({ ...board, id: 'log', title: '项目日志', leftSidebarTitle: '日志', icon: 'clock' });
  const { page, rail, byName } = await open(t, {
    packages: [plugin],
    assets: { ...sampleAssets, 'local.sample/panels/log': '<main>日志</main>' },
  });
  if (!(await page.locator('[data-right-sidebar-open]').count())) await byName('切换右侧边栏').first().click();
  const trigger = byName('插件面板');
  const glyph = (button) =>
    button.locator('svg').evaluate((svg) => {
      const { width, height, strokeWidth } = getComputedStyle(svg);
      return { paths: svg.innerHTML, width, height, strokeWidth };
    });
  await page.locator('[data-activity-item-id="changes"]').click();
  assert.equal(await rail.locator('svg.lucide-blocks').count(), 1);
  assert.deepEqual(await glyph(trigger), await glyph(rail));
  await shot(page, 'plugins-activity');
  for (const [id, title] of [
    ['board', '项目看板'],
    ['log', '项目日志'],
  ]) {
    const entry = page.locator('[data-app-rail-item="panel:local.sample/' + id + '"]');
    await trigger.click();
    const option = page.getByRole('menuitem', { name: new RegExp('^' + title) });
    assert.equal((await glyph(option)).paths, (await glyph(entry)).paths);
    await option.click();
    await page.getByRole('tab', { name: new RegExp(title), selected: true }).waitFor();
    assert.deepEqual(await glyph(trigger), await glyph(rail));
  }
  await trigger.click();
  await page.getByRole('menuitem', { name: '返回内置面板' }).click();
  assert.deepEqual(await glyph(trigger), await glyph(rail));
});

for (const scenario of ['restore', 'disabled', 'uninstalled', 'new-project', 'another-tool']) {
  test('切换左侧文件视图时右侧只保留当前项目可用的插件面板 · ' + scenario, async (t) => {
    const { page } = await open(t, { packages: [sample], assets: sampleAssets });
    const panel = page.locator('[data-activity-item-id="panel:local.sample/board"]');
    const frame = page.locator('#right-sidebar-content iframe');
    const files = page.locator('[data-left-view="files"]');
    await files.click();
    await page.locator('[data-explorer-side="left"] [data-tree-file="main.ts"]').waitFor();
    await page.locator('[data-activity-item-id="changes"]').click();
    await panel.click();
    await frame.waitFor();
    await page.locator('[data-left-view="workspaces"]').click();
    assert.equal(await panel.getAttribute('aria-selected'), 'true');
    await frame.waitFor();
    if (scenario === 'disabled' || scenario === 'uninstalled') {
      await page.evaluate((remove) => {
        const items = window.pluginState.installed;
        const index = items.findIndex((i) => i.current.manifest.key === 'local.sample');
        if (remove) items.splice(index, 1);
        else items[index].enabled = false;
        window.emitPlugin('plugins-changed', true);
      }, scenario === 'uninstalled');
      await panel.waitFor({ state: 'detached' });
    } else if (scenario === 'new-project') {
      await openWorkspace(page, 'beta');
      await page.locator('[data-sidebar-active-path="/beta"]').waitFor();
    } else if (scenario === 'another-tool') {
      await page.locator('[data-activity-item-id="search"]').click();
    }
    await files.click();
    await page.locator('[data-explorer-side="left"] [data-tree-file="main.ts"]').waitFor();
    assert.equal(await page.locator('[data-explorer-side]').count(), 1);
    if (scenario === 'restore') {
      await frame.contentFrame().getByText('ok:true:false').waitFor();
      assert.equal(await panel.getAttribute('aria-selected'), 'true');
    } else {
      await page.locator(scenario === 'another-tool' ? '[data-search-panel]' : '[data-source-control-panel]').waitFor();
      assert.equal(await frame.count(), 0);
    }
  });
}

test('窄窗中插件命令一次就能打开因空间不足暂时隐藏的文件树', async (t) => {
  const plugin = structuredClone(sample);
  const command = plugin.manifest.items.find((item) => item.kind === 'commands');
  command.action = 'sidebar.explorer.toggle';
  command.title = '切换文件树';
  const { page, byName } = await open(t, { packages: [plugin] });
  await page.evaluate((action) => (window.commandAction = action), command.action);
  const key = await page.evaluate(() => (/Mac/.test(navigator.platform) ? 'Meta+Shift+j' : 'Control+Shift+j'));
  await page.locator('[data-left-view="files"]').click();
  const file = page.locator('[data-explorer-side="left"] [data-tree-file="main.ts"]');
  await file.waitFor();
  await page.setViewportSize({ width: 779, height: 720 });
  const right = page.locator('[data-right-sidebar-open]');
  await right.waitFor({ state: 'hidden' });
  await byName('切换右侧边栏').first().click();
  await right.waitFor();
  await file.waitFor({ state: 'hidden' });
  const toggle = async () => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press(key);
  };
  await toggle();
  await file.waitFor();
  await toggle();
  await file.waitFor({ state: 'hidden' });
});

test('右侧插件和内置面板统一拖拽、单选和记忆顺序，可独立于左侧隐藏与恢复', async (t) => {
  const plugin = structuredClone(sample);
  const board = plugin.manifest.items.find((item) => item.kind === 'panels');
  Object.assign(board, { leftSidebarTitle: '看板', icon: 'book' });
  plugin.manifest.items.push({ ...board, id: 'log', title: '项目日志', leftSidebarTitle: '', icon: 'clock' });
  const { page, byName } = await open(t, {
    packages: [plugin],
    assets: { ...sampleAssets, 'local.sample/panels/log': '<main>日志</main>' },
  });
  const show = async () => {
    if (!(await page.locator('[data-right-sidebar-open]').count())) await byName('切换右侧边栏').first().click();
  };
  await show();
  const trigger = byName('插件面板');
  const left = page.locator('[data-app-rail-item="panel:local.sample/board"]');
  const tabs = page.getByRole('tablist', { name: '右侧面板' });
  const right = tabs.getByRole('tab', { name: /项目看板/ });
  const logs = tabs.getByRole('tab', { name: /项目日志/ });
  const historyTab = tabs.getByRole('tab', { name: '智能体会话历史' });
  const order = () => tabs.getByRole('tab').evaluateAll((els) => els.map((el) => el.dataset.activityItemId));
  const original = ['ai-vault', 'changes', 'search', 'panel:local.sample/board', 'panel:local.sample/log'];
  const reordered = [original[3], ...original.slice(0, 3), original[4]];
  const settle = () => page.waitForFunction(() => !document.getAnimations().some((a) => a.id === 'rail-settle'));
  await right.waitFor();
  assert.deepEqual(await order(), original);
  assert.equal(await page.locator('[data-app-rail-item="panel:local.sample/log"]').count(), 0);
  assert.equal(await trigger.getAttribute('title'), null);
  await trigger.hover();
  const tip = page.getByRole('tooltip');
  await tip.waitFor({ state: 'attached' });
  assert.equal(await tip.textContent(), '插件面板');
  assert.equal(await page.locator('[data-slot=tooltip-content]').count(), 1);
  await shot(page, 'plugin-button-hint');
  await trigger.click();
  await page.locator('[data-activity-panel-menu]').waitFor();
  assert.equal(await tip.count(), 0);
  await page.keyboard.press('Escape');
  await right.hover();
  await tip.filter({ hasText: '项目看板' }).waitFor({ state: 'attached' });
  assert.match(await tip.textContent(), /示例扩展.*项目看板/);
  await right.dragTo(historyTab);
  await settle();
  assert.deepEqual(await order(), reordered);
  assert.equal(await right.getAttribute('aria-selected'), 'false');
  assert.equal(await page.locator('#right-sidebar-content iframe').count(), 0);
  await right.click();
  await page.locator('#right-sidebar-content iframe').waitFor();
  assert.equal(await right.getAttribute('aria-selected'), 'true');
  assert.equal(await tabs.locator('[aria-selected=true]').count(), 1);
  assert.equal(await page.locator('#right-sidebar-content').getAttribute('aria-labelledby'), await right.getAttribute('id'));
  await right.press('ArrowRight');
  assert.equal(await historyTab.evaluate((el) => el === document.activeElement), true);
  await historyTab.press('Enter');
  assert.equal(await historyTab.getAttribute('aria-selected'), 'true');
  await right.click();
  await trigger.click();
  await page.getByRole('menuitem', { name: '自定义活动栏' }).hover();
  const checkbox = page.getByRole('menuitemcheckbox', { name: '项目看板' });
  await checkbox.click();
  await right.waitFor({ state: 'detached' });
  assert.equal(await checkbox.getAttribute('aria-checked'), 'false');
  assert.equal(await historyTab.getAttribute('aria-selected'), 'true');
  assert.equal(await left.isVisible(), true);
  await checkbox.click();
  await right.waitFor();
  assert.deepEqual(await order(), reordered);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.reload();
  await left.waitFor();
  await show();
  await right.waitFor();
  assert.deepEqual(await order(), reordered);
  await right.click({ button: 'right' });
  await page.getByRole('menuitemradio', { name: '侧边' }).click();
  await page.locator('[data-activity-bar="side"]').waitFor();
  await logs.dragTo(right);
  await settle();
  assert.deepEqual(await order(), [original[4], ...reordered.slice(0, -1)]);
  await logs.click();
  await logs.press('Shift+F10');
  await page.getByRole('menuitem', { name: '隐藏此面板' }).click();
  await logs.waitFor({ state: 'detached' });
  assert.equal(await tabs.locator('[aria-selected=true]').count(), 1);
  await trigger.click();
  await page.getByRole('menuitem', { name: /^项目日志/ }).click();
  await logs.waitFor();
  assert.equal(await logs.getAttribute('aria-selected'), 'true');
  await logs.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '重置标签页顺序' }).click();
  assert.deepEqual(await order(), original);
});

test('右侧活动栏取消拖拽不误选，快捷键离开插件，停用后回退到内置面板', async (t) => {
  const { page, editor, byName } = await open(t, { packages: [sample], assets: sampleAssets });
  if (!(await page.locator('[data-right-sidebar-open]').count())) await byName('切换右侧边栏').first().click();
  const tabs = page.getByRole('tablist', { name: '右侧面板' });
  const board = tabs.getByRole('tab', { name: /项目看板/ });
  const changes = tabs.getByRole('tab', { name: '源代码控制' });
  const order = () => tabs.getByRole('tab').evaluateAll((items) => items.map((item) => item.id));
  const settle = () => page.waitForFunction(() => !document.getAnimations().some((a) => a.id === 'rail-settle'));
  await board.waitFor();
  await changes.click();
  const original = await order();
  for (const cancel of ['escape', 'outside']) {
    await board.hover();
    await page.mouse.down();
    const box = await changes.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
    await tabs.locator('[data-dragging]').waitFor();
    assert.equal(await page.getByRole('tooltip').count(), 0);
    if (cancel === 'escape') await page.keyboard.press('Escape');
    else await page.mouse.move(box.x, box.y + 170);
    await page.mouse.up();
    await settle();
    assert.deepEqual(await order(), original);
    assert.equal(await changes.getAttribute('aria-selected'), 'true');
  }
  await board.dragTo(changes);
  await settle();
  const moved = await order();
  assert.notDeepEqual(moved, original);
  await board.click();
  const frame = page.locator('#right-sidebar-content iframe');
  await frame.waitFor();
  await editor.first().press('ControlOrMeta+Shift+g');
  await frame.waitFor({ state: 'detached' });
  assert.equal(await changes.getAttribute('aria-selected'), 'true');
  await board.click();
  await frame.waitFor();
  for (const enabled of [false, true]) {
    await page.evaluate((enabled) => {
      window.pluginState.installed.find((i) => i.current.manifest.key === 'local.sample').enabled = enabled;
      window.emitPlugin('plugins-changed', true);
    }, enabled);
    await board.waitFor({ state: enabled ? 'visible' : 'detached' });
    await frame.waitFor({ state: 'detached' });
    assert.equal(await changes.getAttribute('aria-selected'), 'true');
    assert.equal(await tabs.locator('[aria-selected=true]').count(), 1);
  }
  assert.deepEqual(await order(), moved);
  await board.press('Shift+F10');
  await page.getByRole('menuitem', { name: '隐藏此面板' }).click();
  await board.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement?.id === 'activity-changes');
  await page.reload();
  await byName('插件面板').waitFor();
  assert.equal(await board.count(), 0);
  await byName('插件面板').click();
  await page.getByRole('menuitem', { name: '自定义活动栏' }).hover();
  const entry = page.getByRole('menuitemcheckbox', { name: '项目看板' });
  assert.equal(await entry.getAttribute('aria-checked'), 'false');
  await entry.click();
  await board.waitFor();
  assert.deepEqual(await order(), moved);
});

test('右侧空间不足时保留选中的插件标签，更多菜单可切换内置和扩展面板', async (t) => {
  const plugin = structuredClone(sample);
  const board = plugin.manifest.items.find((item) => item.kind === 'panels');
  const assets = { ...sampleAssets };
  for (let i = 0; i < 10; i++) {
    plugin.manifest.items.push({ ...board, id: 'extra' + i, title: '工具 ' + i, icon: 'clock' });
    assets['local.sample/panels/extra' + i] = '<main>工具 ' + i + '</main>';
  }
  const { page, byName } = await open(t, { packages: [plugin], assets, theme: 'dark' });
  if (!(await page.locator('[data-right-sidebar-open]').count())) await byName('切换右侧边栏').first().click();
  const more = byName('更多右侧面板');
  await more.click();
  await page.getByRole('menuitem', { name: /工具 9/ }).click();
  const selected = page.getByRole('tab', { name: /工具 9/ });
  await selected.waitFor();
  assert.equal(await selected.getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('[data-activity-bar]').evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  await selected.hover();
  await page.getByRole('tooltip').filter({ hasText: '工具 9' }).waitFor({ state: 'attached' });
  await shot(page, 'plugin-overflow-active');
  await more.click();
  assert.equal(await page.getByRole('menuitem', { name: /工具 9/ }).count(), 0);
  await page.getByRole('menuitem', { name: /工具 8/ }).click();
  await page.getByRole('tab', { name: /工具 8/, selected: true }).waitFor();
  await page.getByRole('tab', { name: '源代码控制' }).click();
  await page.getByRole('tab', { name: '源代码控制', selected: true }).waitFor();
});

test('插件面板可拖到内置导航前，隐藏再显示保持顺序，窄窗口仍可打开插件', async (t) => {
  const notes = structuredClone(sample);
  Object.assign(
    notes.manifest.items.find((item) => item.kind === 'panels'),
    { leftSidebarTitle: '便签', icon: 'book' },
  );
  const { page, rail } = await open(t, { packages: [notes] });
  const panel = page.locator('[data-app-rail-item="panel:local.sample/board"]');
  const workspace = page.locator('[data-app-rail-item="workspaces"]');
  const first = page.locator('[data-app-rail-item]').first();
  assert.equal(await panel.getAttribute('aria-label'), '便签');
  assert.equal(await panel.locator('svg.lucide-book').count(), 1);
  await panel.dragTo(workspace);
  assert.equal(await first.getAttribute('aria-label'), '便签');
  assert.equal(await workspace.getAttribute('aria-current'), 'page');
  await page.locator('[data-app-rail-item="customize"]').click();
  const checkbox = page.getByRole('menuitemcheckbox', { name: '便签' });
  await checkbox.click();
  await panel.waitFor({ state: 'detached' });
  await checkbox.click();
  await page.keyboard.press('Escape');
  assert.equal(await first.getAttribute('aria-label'), '便签');
  await page.setViewportSize({ width: 820, height: 320 });
  await rail.waitFor({ state: 'detached' });
  await panel.waitFor();
  await page.locator('[data-app-rail-item="more"]').click();
  await page.getByRole('menuitem', { name: '插件', exact: true }).click();
  await page.locator('[data-plugins-page]').waitFor();
});

test('卡片模块慢加载时首帧就能操作，同一个搜索框保留光标、类别和安装筛选', async (t) => {
  const { page, rail } = await open(t, { bundles: [sample] });
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  let requests = 0;
  await page.route('**/lazy-center-*.js', async (route) => {
    requests++;
    await gate.promise;
    await route.continue();
  });
  await page.evaluate(() => {
    window.firstMarketView = new Promise((resolve) => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector('[data-app-rail-item="plugins"][aria-current=page]')) return;
        observer.disconnect();
        resolve(!!document.querySelector('[data-plugins-page] [aria-label="搜索插件"]'));
      });
      observer.observe(document.body, { childList: true, attributes: true, subtree: true });
    });
  });
  await rail.click();
  const main = page.locator('[data-plugins-page]');
  const loading = main.locator('[data-plugin-loading]');
  await loading.waitFor();
  assert.equal(await page.evaluate(() => window.firstMarketView), true);
  assert.doesNotMatch(await page.locator('body').innerText(), /正在(?:加载插件|打开插件市场)/);
  await page.keyboard.press('Escape');
  await main.waitFor({ state: 'detached' });
  await rail.click();
  await loading.waitFor();
  await page.setViewportSize({ width: 527, height: 429 });
  const filters = await openFilters(page);
  await filters.getByRole('radio', { name: '未安装' }).click();
  await filters.getByRole('button', { name: '主题', exact: true }).click();
  await closeFilters(page);
  const search = main.getByRole('textbox', { name: '搜索插件' });
  await search.fill('示例扩展');
  await search.evaluate((input) => {
    window.originalSearch = input;
    input.setSelectionRange(1, 3);
  });
  const box = await search.boundingBox();
  assert.equal(requests, 1);
  gate.resolve();
  await main.locator('[data-plugin-key="local.sample"]').waitFor();
  assert.equal(await loading.count(), 0);
  assert.equal(await main.getByRole('button', { name: '重置筛选和排序' }).innerText(), '未安装 · 主题');
  assert.deepEqual(await search.boundingBox(), box);
  assert.deepEqual(
    await search.evaluate((input) => [
      input === window.originalSearch,
      input === document.activeElement,
      input.value,
      input.selectionStart,
      input.selectionEnd,
    ]),
    [true, true, '示例扩展', 1, 3],
  );
});

test('设置页首次打开遇到卡片资源错误，原地重试时保留搜索，不阻塞导航', async (t) => {
  const { page } = await open(t, { bundles: [sample] });
  await page.route('**/lazy-center-*.js', (route) => route.abort());
  await page.locator('[data-app-rail-item=account]').click();
  await page.locator('[data-settings-nav=plugins]').click();
  const settings = page.locator('[data-settings-section=plugins]');
  await settings.getByText('无法显示插件列表').waitFor();
  const search = settings.getByRole('textbox', { name: '搜索插件' });
  await search.fill('测试任务');
  await filterPlugins(page, '已安装');
  await page.unroute('**/lazy-center-*.js');
  await settings.getByRole('button', { name: '重试' }).click();
  await settings.locator('[data-plugin-key="local.test-task"]').waitFor();
  assert.equal(await search.inputValue(), '测试任务');
  assert.equal(await settings.getByRole('button', { name: '重置筛选和排序' }).innerText(), '已安装');
});

test('详情代码慢加载时市场直接显示真实列表，搜索和筛选可立即使用', async (t) => {
  const { page, rail } = await open(t, { bundles: [sample] });
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  let delayed = false;
  await page.route('**/market-content-*.js', async (route) => {
    delayed = true;
    await gate.promise;
    await route.continue();
  });
  await rail.click();
  const main = page.locator('[data-plugins-page]');
  await main.getByRole('heading', { name: '插件', exact: true }).waitFor();
  const loading = main.locator('[data-plugin-loading]');
  await main.locator('[data-plugin-key="local.sample"]').first().waitFor();
  assert.equal(await loading.count(), 0);
  const input = main.getByRole('textbox', { name: '搜索插件' });
  const before = await input.boundingBox();
  assert.equal(await main.getByText('正在加载插件…').count(), 0);
  await page.mouse.move(0, 0);
  await shot(page, 'market-instant');
  await page.setViewportSize({ width: 527, height: 429 });
  await shot(page, 'market-instant-small');
  assert.equal(await main.evaluate((el) => el.scrollWidth - el.clientWidth), 0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await filterPlugins(page, '未安装');
  await input.fill('示例扩展');
  assert.ok(delayed);
  assert.equal(await loading.count(), 0);
  await main.locator('[data-plugin-key="local.sample"]').waitFor();
  assert.equal(await input.inputValue(), '示例扩展');
  assert.equal(await input.evaluate((el) => el === document.activeElement), true);
  assert.equal(await main.getByRole('button', { name: '重置筛选和排序' }).innerText(), '未安装');
  assert.deepEqual(await input.boundingBox(), before);
  const title = main.locator('[data-plugin-key="local.sample"] [data-plugin-row-name]');
  await title.click();
  assert.ok(await title.isVisible());
  assert.equal(await loading.count(), 0);
  const progress = main.getByRole('status', { name: '正在打开插件' });
  await progress.waitFor();
  assert.deepEqual(await input.boundingBox(), before);
  await page.keyboard.press('Escape');
  await progress.waitFor({ state: 'detached' });
  await title.waitFor();
  await title.click();
  await progress.waitFor();
  await input.fill('示例');
  await progress.waitFor({ state: 'detached' });
  assert.ok(await input.evaluate((node) => node === document.activeElement));
  await title.click();
  await progress.waitFor();
  gate.resolve();
  await main.locator('[data-plugin-details="local.sample"]').waitFor();
  await page.keyboard.press('Escape');
  await title.waitFor();
  await page.keyboard.press('Escape');
  await main.waitFor({ state: 'detached' });
  await rail.click();
  await main.locator('[data-plugin-key]').first().waitFor();
  assert.equal(await loading.count(), 0);
});

test('详情页返回键恢复列表焦点，不打断设置输入框的文字编辑', async (t) => {
  const { page, rail } = await open(t);
  await rail.click();
  const row = page.locator('[data-plugin-key="local.test-task"] [data-plugin-row-name]').first();
  const detail = page.locator('[data-plugin-details="local.test-task"]');
  const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
  for (const keys of mac ? ['Alt+ArrowLeft', 'Meta+['] : ['Alt+ArrowLeft']) {
    await row.click();
    const heading = detail.locator('#plugin-detail-heading');
    await heading.waitFor();
    const editor = detail.getByRole('textbox', { name: '任务说明' });
    await editor.focus();
    const accepted = await editor.evaluate(
      (el, key) =>
        el.dispatchEvent(
          new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            key: key === 'Alt+ArrowLeft' ? 'ArrowLeft' : '[',
            altKey: key === 'Alt+ArrowLeft',
            metaKey: key === 'Meta+[',
          }),
        ),
      keys,
    );
    assert.equal(accepted, true);
    assert.equal(await detail.isVisible(), true);
    await heading.focus();
    await page.keyboard.press(keys);
    await row.waitFor();
    assert.equal(await row.evaluate((el) => el === document.activeElement), true);
  }
});

test('插件设置保存期间锁定写入，失败保留输入，重置只影响当前项', async (t) => {
  const plugin = structuredClone(task);
  const spec = { key: 'enabled', type: 'boolean', title: '附加说明', default: false };
  plugin.manifest.items.push({ ...spec, id: spec.key, kind: 'settings', setting: JSON.stringify(spec) });
  const { page, rail } = await open(t, { withTask: false, packages: [plugin] });
  await rail.click();
  await page.locator('[data-plugin-key="local.test-task"] [data-plugin-row-name]').first().click();
  const details = page.locator('[data-plugin-details]');
  const field = details.getByRole('textbox', { name: '任务说明' });
  const toggle = details.getByRole('switch', { name: '附加说明' });
  const save = details.getByRole('button', { name: '保存', exact: true });
  const initial = await field.inputValue();
  await field.fill('保留我的说明');
  await page.evaluate(() => (window.pauseSetting = true));
  await save.click();
  await page.waitForFunction(() => !!window.finishSetting);
  assert.ok(await toggle.isDisabled());
  assert.ok(await save.isDisabled());
  assert.equal(await field.isEditable(), false);
  await page.evaluate(() => {
    window.settingError = '模拟设置写入失败';
    window.pauseSetting = false;
    window.finishSetting();
  });
  await page.getByText('模拟设置写入失败').waitFor();
  assert.equal(await field.inputValue(), '保留我的说明');
  await page.evaluate(() => (window.settingError = ''));
  await save.click();
  const reset = details.getByRole('button', { name: '重置 任务说明' });
  await reset.waitFor();
  await toggle.click();
  await details.getByRole('button', { name: '重置 附加说明' }).waitFor();
  await reset.click();
  await reset.waitFor({ state: 'detached' });
  assert.equal(await field.inputValue(), initial);
  assert.ok(await toggle.isChecked());
  assert.deepEqual(await page.evaluate(() => window.pluginState.installed[0].settings), { enabled: 'true' });
});

test('空枚举仍可输入，旧设置内容无效时可单独恢复，数字遵守插件声明', async (t) => {
  const plugin = structuredClone(task);
  plugin.manifest.items = [
    { key: 'constructor', type: 'string', title: '别名', enum: [], default: '默认别名' },
    { key: 'lines', type: 'integer', title: '行数', description: '保留 1 到 10 行记录', minimum: 1, maximum: 10, default: 3 },
  ].map((spec) => ({ ...spec, id: spec.key, kind: 'settings', setting: JSON.stringify(spec) }));
  const { page, rail } = await open(t, { withTask: false, packages: [plugin] });
  await page.evaluate(() => {
    window.pluginState.installed[0].settings.lines = '旧配置';
    window.emitPlugin('plugins-changed', true);
  });
  await rail.click();
  await page.locator('[data-plugin-key="local.test-task"] [data-plugin-row-name]').first().click();
  const details = page.locator('[data-plugin-details]');
  assert.equal(await details.getByRole('textbox', { name: '别名' }).inputValue(), '默认别名');
  await details.getByText(/已保存的值无法读取/).waitFor();
  const reset = details.getByRole('button', { name: '重置 行数' });
  await reset.click();
  await reset.waitFor({ state: 'detached' });
  const field = details.getByRole('spinbutton', { name: '行数' });
  const save = details.getByRole('button', { name: '保存', exact: true }).last();
  assert.equal(await field.inputValue(), '3');
  const fieldId = await field.getAttribute('id');
  await details
    .locator('label')
    .filter({ hasText: /^行数$/ })
    .click();
  assert.equal(await field.evaluate((el) => el === document.activeElement), true);
  assert.equal(await details.getByLabel('行数', { exact: true }).getAttribute('id'), fieldId);
  assert.equal(
    await field.evaluate((el) =>
      el
        .getAttribute('aria-describedby')
        ?.split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent)
        .join(' '),
    ),
    '保留 1 到 10 行记录',
  );
  for (const value of ['0', '1.5', '11']) {
    await field.fill(value);
    assert.ok(await save.isDisabled());
    assert.equal(await field.getAttribute('aria-invalid'), 'true');
    await page.waitForFunction((id) => {
      const el = document.getElementById(id);
      const error = document.getElementById(el?.getAttribute('aria-errormessage') ?? '');
      return !!error?.textContent && el.getAttribute('aria-describedby')?.includes(error.id);
    }, fieldId);
  }
  await field.fill('10');
  await page.waitForFunction((id) => !document.getElementById(id)?.hasAttribute('aria-errormessage'), fieldId);
  await save.click();
  await reset.waitFor();
  assert.deepEqual(await page.evaluate(() => window.pluginState.installed[0].settings), { lines: '10' });
});

test('损坏的设置声明不影响其他项，枚举保留原始类型，字符上限与宿主一致', async (t) => {
  const plugin = structuredClone(task);
  plugin.manifest.items = [
    { key: 'mode', type: 'integer', title: '模式', enum: [0, 1], enumLabels: ['关闭', '开启'] },
    { key: 'note', type: 'string', title: '短说明', maxLength: 2, multiline: true },
  ].map((spec) => ({ ...spec, id: spec.key, kind: 'settings', setting: JSON.stringify(spec) }));
  plugin.manifest.items.push({ kind: 'settings', key: 'broken', id: 'broken', setting: '{' });
  plugin.manifest.items.push({
    kind: 'settings',
    key: 'badRange',
    id: 'badRange',
    setting: JSON.stringify({ title: '错误范围', type: 'integer', minimum: '不限' }),
  });
  const { page, rail } = await open(t, { withTask: false, packages: [plugin] });
  await page.evaluate(() => {
    window.pluginState.installed[0].settings = { mode: '9', broken: 'true' };
    window.emitPlugin('plugins-changed', true);
  });
  await rail.click();
  await page.locator('[data-plugin-key="local.test-task"] [data-plugin-row-name]').first().click();
  const details = page.locator('[data-plugin-details]');
  await details.getByText(/无法读取设置“broken”/).waitFor();
  assert.ok(await details.getByText(/无法读取设置“badRange”/).isVisible());
  const choice = details.getByRole('combobox', { name: '模式' });
  await choice.getByText('请选择').waitFor();
  assert.equal(await page.evaluate(() => window.pluginState.installed[0].settings.mode), '9');
  await choice.click();
  await page.getByRole('option', { name: '关闭', exact: true }).click();
  await choice.getByText('关闭').waitFor();
  const field = details.getByRole('textbox', { name: '短说明' });
  const save = details.getByRole('button', { name: '保存', exact: true });
  await field.fill('好😀呀');
  assert.ok(await save.isDisabled());
  await field.fill('好😀');
  await save.click();
  await details.getByRole('button', { name: '重置 短说明' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.pluginState.installed[0].settings), {
    mode: '0',
    broken: 'true',
    note: JSON.stringify('好😀'),
  });
});

test('未声明字符数上限时也遵守宿主的 UTF-8 字节上限', async (t) => {
  const { page, rail } = await open(t);
  await rail.click();
  await page.locator('[data-plugin-key="local.test-task"] [data-plugin-row-name]').first().click();
  const details = page.locator('[data-plugin-details]');
  const field = details.getByRole('textbox', { name: '任务说明' });
  const save = details.getByRole('button', { name: '保存', exact: true });
  const limit = '测'.repeat(13333) + 'a';
  await field.fill(limit + 'b');
  assert.ok(await save.isDisabled());
  assert.equal(await field.getAttribute('aria-invalid'), 'true');
  await field.fill(limit);
  assert.ok(await save.isEnabled());
  await save.click();
  await details.getByRole('button', { name: '重置 任务说明' }).waitFor();
  assert.equal(await field.inputValue(), limit);
});

test('详情资源不可用时可取消，搜索和列表继续工作', async (t) => {
  const { page, rail, byName } = await open(t, { bundles: [sample] });
  await page.route('**/market-content-*.js', (route) => route.abort());
  await rail.click();
  const list = page.locator('[data-plugins-page]');
  const title = list.locator('[data-plugin-key="local.sample"] [data-plugin-row-name]').first();
  await title.click();
  const notice = list.getByText('无法打开插件详情或操作窗口');
  await notice.waitFor();
  await byName('取消').click();
  await notice.waitFor({ state: 'detached' });
  await list.getByRole('textbox', { name: '搜索插件' }).fill('示例扩展');
  await title.waitFor();
  await byName('添加插件').click();
  await page.getByRole('menu').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'detached' });
  assert.equal(await title.isVisible(), true);
  // Cancel the pending action even while the selected menu is fading out.
  await byName('添加插件').click();
  await page.getByRole('menuitem').filter({ hasText: 'Git URL' }).click();
  await notice.waitFor();
  await page.keyboard.press('Escape');
  await notice.waitFor({ state: 'detached' });
  await title.waitFor();
  await page.unroute('**/market-content-*.js');
  await title.click();
  await byName('重试').click();
  await list.locator('[data-plugin-details="local.sample"]').waitFor();
});

test('插件服务首次读取失败仍可搜索，重试恢复后保留筛选和搜索词', async (t) => {
  const { page, url } = await previewPage(t);
  const data = {
    packages: [task],
    bundles: [sample],
    assets: {},
    files: [],
    content: '',
    documents: {},
    catalogs: [],
    selected: {},
  };
  await page.addInitScript({
    content:
      '(' +
      desktop.toString() +
      ')({theme:"light",agent:"codex"}); (' +
      fixture.toString() +
      ')(' +
      JSON.stringify(data) +
      ');const originalList=window.mygo.callWith;window.mygo.callWith=async (method,args,opts)=>{if(method==="PluginService.List"&&!window.readyToList)throw Error("暂时无法连接");return originalList(method,args,opts)}',
  });
  await page.goto(url);
  await page.locator('[data-app-rail-item=plugins]').click();
  await page.getByText('暂时无法连接').waitFor();
  const search = page.getByRole('textbox', { name: '搜索插件' });
  await search.fill('示例扩展');
  await filterPlugins(page, '未安装');
  await page.evaluate(() => (window.readyToList = true));
  await page.getByRole('button', { name: '重试' }).click();
  await page.locator('[data-plugin-key="local.sample"]').waitFor();
  assert.equal(await search.inputValue(), '示例扩展');
  assert.equal(await page.getByRole('button', { name: '重置筛选和排序' }).innerText(), '未安装');
});

test('本机目录读取卡住后可以重试，旧请求取消且不会丢掉已输入的内容', async (t) => {
  const { page, url } = await previewPage(t);
  await page.clock.install();
  function delayList() {
    const read = window.mygo.callWith;
    window.mygo.callWith = (name, args, opts) => {
      if (name !== 'PluginService.List' || window.unblocked) return read(name, args, opts);
      window.blocked = true;
      return new Promise((_, reject) =>
        opts.signal.addEventListener('abort', () => {
          window.aborted = true;
          reject(opts.signal.reason);
        }),
      );
    };
  }
  const data = { packages: [], bundles: [sample], catalogs: [], selected: {} };
  await page.addInitScript({
    content: `(${desktop})({theme:'light',agent:'codex'}); (${fixture})(${JSON.stringify(data)}); (${delayList})();`,
  });
  await page.goto(url);
  await page.waitForFunction(() => window.blocked);
  await page.locator('[data-app-rail-item=plugins]').click();
  const search = page.getByRole('textbox', { name: '搜索插件' });
  await search.fill('示例');
  await page.clock.fastForward(16000);
  await page.getByText('读取本机插件超时，请重试。').waitFor();
  assert.ok(await page.evaluate(() => window.aborted));
  await page.evaluate(() => (window.unblocked = true));
  await page.getByRole('button', { name: '重试' }).click();
  await page.locator('[data-plugin-key="local.sample"]').waitFor();
  assert.equal(await search.inputValue(), '示例');
});

for (const drawer of ['工作区侧栏', '更多菜单']) {
  test(drawer + '出现插件入口时只预取卡片组件，点击后首帧显示现有插件', async (t) => {
    const { page, byName } = await open(t);
    const narrow = drawer === '工作区侧栏';
    await page.setViewportSize(narrow ? { width: 527, height: 429 } : { width: 820, height: 322 });
    const loaded = page.waitForResponse('**/lazy-center-*.js');
    const details = [];
    page.on('request', (req) => {
      if (req.url().includes('/market-content-')) details.push(req.url());
    });
    await byName(narrow ? '显示工作区侧边栏' : '更多').click();
    const entry = narrow
      ? page.locator('.app-sidebar-mobile-header [aria-label="插件"]')
      : page.getByRole('menuitem', { name: '插件', exact: true });
    await entry.waitFor();
    await (await loaded).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => window.calls.some(([name]) => name === 'PluginService.Screenshot')), false);
    assert.equal(details.length, 0);
    await page.evaluate(() => {
      window.marketOpened = new Promise((resolve) => {
        const observer = new MutationObserver(() => {
          const main = document.querySelector('[data-plugins-page]');
          if (!main) return;
          observer.disconnect();
          resolve(!!main.querySelector('[data-plugin-key="local.test-task"]'));
        });
        observer.observe(document.body, { subtree: true, childList: true });
      });
    });
    await entry.click();
    await page.locator('[data-plugins-page] [data-plugin-key="local.test-task"]').waitFor();
    assert.equal(await page.evaluate(() => window.marketOpened), true);
  });
}

test('小窗工作区侧栏和折叠菜单都能直接进入插件市场，服务中断后重新打开仍能浏览并重试', async (t) => {
  const { page, byName } = await open(t, { bundles: [sample] });
  await page.setViewportSize({ width: 527, height: 429 });
  const main = page.locator('[data-plugins-page]');
  const checkMarket = async () => {
    await main.locator('[data-plugin-key="local.sample"]').first().waitFor();
    assert.equal(await main.locator('[data-plugin-loading]').count(), 0);
    assert.equal(await main.getByText('正在加载插件…').count(), 0);
  };
  await byName('显示工作区侧边栏').click();
  const entry = page.locator('.app-sidebar-mobile-header').getByRole('button', { name: '插件' });
  await entry.click({ trial: true });
  await shot(page, 'market-sidebar-small');
  await page.evaluate(() => {
    window.firstPluginRail = new Promise((resolve) => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector('[data-plugins-page]')) return;
        observer.disconnect();
        resolve(document.querySelector('nav[aria-label="应用导航"] [aria-current=page]')?.dataset.appRailItem);
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
  });
  await entry.click();
  await checkMarket();
  assert.equal(await page.evaluate(() => window.firstPluginRail), 'plugins');
  await page.keyboard.press('Escape');
  await main.waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 820, height: 322 });
  await page.evaluate(() => {
    window.pluginListError = '服务暂时中断';
    window.emitPlugin('plugins-changed', true);
  });
  await page.locator('[data-app-rail-item="more"]').click();
  await page.getByRole('menuitem', { name: '插件', exact: true }).click();
  await checkMarket();
  await main.getByText('暂时只读').waitFor();
  await byName('重试').click();
  await main.getByText('暂时只读').waitFor();
  await page.evaluate(() => (window.pluginListError = ''));
  await byName('重试').click();
  await byName('添加插件').waitFor();
  assert.equal(await byName('添加插件').isEnabled(), true);
});

test('小窗遵守隐藏插件偏好，隐藏后仍可从设置打开，导航自动隐藏时可在市场内关闭', async (t) => {
  const { page, rail, byName } = await open(t);
  const menu = page.locator('[data-app-rail-item="customize"]');
  await menu.click();
  const visible = page.getByRole('menuitemcheckbox', { name: '插件' });
  await visible.click();
  await page.keyboard.press('Escape');
  await rail.waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 527, height: 429 });
  await byName('显示工作区侧边栏').click();
  await byName('关闭侧边栏').waitFor();
  assert.equal(await page.locator('.app-sidebar-mobile-header [aria-label="插件"]').count(), 0);
  await byName('关闭侧边栏').click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator('[data-app-rail-item=account]').click();
  await page.locator('[data-settings-nav=plugins]').click();
  await page.locator('[data-settings-section=plugins] [data-plugin-key="local.test-task"]').waitFor();
  await byName('关闭设置').click();
  await menu.click();
  await visible.click();
  await page.getByRole('menuitemcheckbox', { name: '自动隐藏导航栏' }).click();
  await page.mouse.click(820, 55);
  await page.setViewportSize({ width: 527, height: 429 });
  await byName('显示工作区侧边栏').click();
  await page.locator('.app-sidebar-mobile-header [aria-label="插件"]').click();
  await byName('关闭插件').click();
  await page.locator('[data-plugins-page]').waitFor({ state: 'detached' });
});

test('安装检查期间切换菜单后继续安装，返回共享忙碌状态且完成时不改变当前菜单', async (t) => {
  const { page, rail, byName } = await open(t, { bundles: [sample] });
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, args, opts) => {
      const result = await call(method, args, opts);
      if (method === 'PluginService.Inspect')
        await new Promise((resolve) => {
          window.resumeInspect = resolve;
        });
      return result;
    };
  });
  await rail.click();
  await byName('安装 示例扩展').click();
  await page.waitForFunction(() => !!window.resumeInspect);
  const workspaces = page.locator('[data-app-rail-item=workspaces]');
  await workspaces.click();
  await page.locator('[data-plugins-page]').waitFor({ state: 'detached' });
  await rail.click();
  const install = byName('安装 示例扩展');
  assert.equal(await install.isDisabled(), true);
  assert.match(await install.innerText(), /正在安装/);
  await install.evaluate((button) => button.click());
  assert.equal(await page.evaluate(() => window.calls.filter(([method]) => method === 'PluginService.Inspect').length), 1);
  await workspaces.click();
  await page.evaluate(() => window.resumeInspect());
  await page.waitForFunction(() => window.pluginState.installed.some((i) => i.current.manifest.key === 'local.sample'));
  assert.equal(await workspaces.getAttribute('aria-current'), 'page');
  assert.equal(await page.locator('[data-plugins-page]').count(), 0);
  assert.equal(
    await page.evaluate(() => window.calls.some(([method, , ok]) => method === 'PluginService.Install' && !ok)),
    false,
  );
  await rail.click();
  await page.locator('[data-plugin-key="local.sample"]').getByRole('switch', { name: '禁用 示例扩展' }).waitFor();
});

test('离开插件菜单后安装失败仍可查看错误并重试', async (t) => {
  const { page, rail, byName } = await open(t, { bundles: [sample] });
  await page.evaluate(() => {
    window.installError = '模拟磁盘写入失败';
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, args, opts) => {
      if (method === 'PluginService.Install' && args[1] && !window.resumeInstall)
        await new Promise((resolve) => {
          window.resumeInstall = resolve;
        });
      return call(method, args, opts);
    };
  });
  await rail.click();
  await byName('安装 示例扩展').click();
  await page.waitForFunction(() => !!window.resumeInstall);
  await page.locator('[data-app-rail-item=workspaces]').click();
  await page.evaluate(() => window.resumeInstall());
  await page.waitForFunction(() => window.calls.some(([method, , ok]) => method === 'PluginService.Install' && ok));
  await rail.click();
  await page.getByText('模拟磁盘写入失败', { exact: true }).first().waitFor();
  await page.evaluate(() => (window.installError = ''));
  await byName('安装 示例扩展').click();
  await page.locator('[data-plugin-key="local.sample"]').getByRole('switch', { name: '禁用 示例扩展' }).waitFor();
});

for (const invalidation of ['服务断开', '项目切换']) {
  test('离开插件菜单后' + invalidation + '仍会丢弃失效的安装检查', async (t) => {
    const { page, rail, byName } = await open(t, { bundles: [sample] });
    await page.evaluate(() => {
      const call = window.mygo.callWith;
      window.mygo.callWith = async (method, args, opts) => {
        const result = await call(method, args, opts);
        if (method === 'PluginService.Inspect')
          await new Promise((resolve) => {
            window.resumeInspect = resolve;
          });
        return result;
      };
    });
    await rail.click();
    await byName('安装 示例扩展').click();
    await page.waitForFunction(() => !!window.resumeInspect);
    await page.locator('[data-app-rail-item=workspaces]').click();
    await page.locator('[data-plugins-page]').waitFor({ state: 'detached' });
    if (invalidation === '服务断开') {
      await page.evaluate(() => {
        window.pluginListError = '连接中断';
        window.emitPlugin('plugins-changed', true);
      });
      // Let the failed refresh reach subscribers before restoring the same scope.
      await rail.click();
      await page.getByText('暂时只读').waitFor();
      await page.locator('[data-app-rail-item=workspaces]').click();
      await page.evaluate(() => {
        window.pluginListError = '';
        window.emitPlugin('plugins-changed', true);
      });
    } else {
      await openWorkspace(page, 'beta');
      await page.waitForFunction(() => window.pluginState.project === '/beta');
    }
    await page.evaluate(() => window.resumeInspect());
    await page.waitForFunction(() => window.calls.some(([method, , ok]) => method === 'PluginService.Install' && ok === false));
    assert.equal(
      await page.evaluate(() => window.calls.some(([method, , ok]) => method === 'PluginService.Install' && ok)),
      false,
    );
    await rail.click();
    assert.equal(await byName('安装 示例扩展').isEnabled(), true);
  });
}

test('离线只读期间丢弃在途安装，重连后不会自动提交', async (t) => {
  const { page, rail, byName } = await open(t, { bundles: [sample] });
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, args, opts) => {
      const result = await call(method, args, opts);
      if (method === 'PluginService.Inspect')
        await new Promise((resolve) => {
          window.resumeInspect = resolve;
        });
      return result;
    };
  });
  await rail.click();
  await byName('安装 示例扩展').click();
  await page.waitForFunction(() => !!window.resumeInspect);
  await page.evaluate(() => {
    window.pluginListError = '连接中断';
    window.emitPlugin('plugins-changed', true);
  });
  await page.getByText('暂时只读').waitFor();
  await page.evaluate(() => window.resumeInspect());
  await page.waitForFunction(() => window.calls.some(([method, , ok]) => method === 'PluginService.Install' && ok === false));
  await page.evaluate(() => (window.pluginListError = ''));
  await byName('重试').click();
  await page.getByText('暂时只读').waitFor({ state: 'detached' });
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await page.evaluate(() => window.calls.some(([method, , ok]) => method === 'PluginService.Install' && ok)), false);
});

test('本机插件服务中断时保留列表与详情，恢复前不允许操作或展示已缓存的项目授权', async (t) => {
  const { page, rail, byName } = await open(t, { bundles: [sample] });
  await rail.click();
  await page.setViewportSize({ width: 527, height: 429 });
  const main = page.locator('[data-plugins-page]');
  const input = main.getByRole('textbox', { name: '搜索插件' });
  await input.fill('示例扩展');
  const sampleRow = main.locator('[data-plugin-key="local.sample"]');
  await sampleRow.waitFor();
  const box = await sampleRow.boundingBox();
  await page.evaluate(() => {
    window.pluginListError = '服务暂时中断';
    window.emitPlugin('plugins-changed', true);
  });
  await main.getByText('暂时只读').waitFor();
  assert.equal(await main.locator('[data-plugin-loading]').count(), 0);
  assert.deepEqual(await sampleRow.boundingBox(), box);
  assert.equal(await input.evaluate((el) => el === document.activeElement), true);
  assert.equal(await byName('安装 示例扩展').isDisabled(), true);
  await input.fill('测试任务');
  const taskRow = main.locator('[data-plugin-key="local.test-task"]');
  await taskRow.locator('[data-plugin-row-name]').click();
  const details = main.locator('[data-plugin-details="local.test-task"]');
  await details.waitFor();
  await main.getByText('服务暂时中断').waitFor();
  assert.equal(await byName('打开草稿').isDisabled(), true);
  assert.equal(await details.getByText('插件设置').count(), 0);
  assert.equal(await details.getByRole('tab', { name: '运行日志' }).count(), 0);
  await details.getByRole('tab', { name: '权限' }).click();
  assert.equal(await details.getByText('允许全部 Work 项目').count(), 0);
  assert.equal(await main.locator('[data-plugin-logs]').count(), 0);
  await page.evaluate(() => (window.pluginListError = ''));
  await byName('重试').click();
  await details.getByText('撤销授权').waitFor();
  await details.getByRole('tab', { name: '详情' }).click();
  assert.equal(await byName('打开草稿').isEnabled(), true);
  await page.keyboard.press('Escape');
  await taskRow.waitFor();
  assert.equal(await input.inputValue(), '测试任务');
  assert.equal(await taskRow.locator('[data-plugin-row-name]').evaluate((el) => el === document.activeElement), true);
});

test('等待本机插件服务时显示卡片骨架并支持减少动态效果，后台刷新保留已有结果', async (t) => {
  const { page, url } = await previewPage(t);
  const data = {
    packages: [task],
    bundles: [sample],
    assets: {},
    files: [],
    content: '',
    documents: {},
    catalogs: [],
    selected: {},
  };
  await page.addInitScript({
    content:
      '(' +
      desktop.toString() +
      ')({theme:"dark",agent:"codex"}); (' +
      fixture.toString() +
      ')(' +
      JSON.stringify(data) +
      ');const originalList=window.mygo.callWith;const blocked=new Promise(r=>window.releaseList=r);window.mygo.callWith=async (method,args,opts)=>{if(method==="PluginService.List")await blocked;return originalList(method,args,opts)}',
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(url);
  await page.locator('[data-app-rail-item=plugins]').click();
  const loading = page.locator('[data-plugin-loading]');
  await loading.waitFor();
  assert.equal(
    await loading
      .locator('.plugin-skeleton-bar')
      .first()
      .evaluate((el) => getComputedStyle(el, '::after').animationName),
    'none',
  );
  await shot(page, 'market-loading-dark');
  await page.setViewportSize({ width: 527, height: 429 });
  await shot(page, 'market-loading-small');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('textbox', { name: '搜索插件' }).fill('测试任务');
  await filterPlugins(page, '已安装');
  assert.equal(await loading.locator('[data-plugin-group=installed] li').count(), 1);
  await page.evaluate(() => window.releaseList());
  await page.locator('[data-plugin-key="local.test-task"]').waitFor();
  assert.equal(await page.getByRole('textbox', { name: '搜索插件' }).inputValue(), '测试任务');
  await page.getByRole('textbox', { name: '搜索插件' }).fill('');
  await filterPlugins(page, '全部');
  await page.evaluate(() => {
    window.pluginState.checking = true;
    window.pluginState.catalogs = [
      { url: 'https://example.org/org/plugins', ref: 'main', checked: 1, warning: '', releases: [] },
    ];
    window.emitPlugin('plugins-changed', true);
  });
  await page.locator('button[aria-label="刷新目录"]:disabled').waitFor();
  assert.equal(await loading.count(), 0);
  await page.locator('[data-plugin-key="local.sample"]').first().waitFor();
});

async function marketLayout(page) {
  const sizes = [527, 820, 1280];
  const positions = [];
  for (const width of sizes) {
    await page.setViewportSize({ width, height: width === 527 ? 429 : 800 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() => {
      const root = document.querySelector('[data-plugin-split]');
      return root.dataset.pluginSplit === String(root.clientWidth >= 800);
    });
    positions.push(
      await page.locator('[data-plugins-page]').evaluate((root) => {
        const box = (selector) => {
          const { x, y, width, height } = root.querySelector(selector).getBoundingClientRect();
          return { x, y, width, height };
        };
        return {
          search: box('input[aria-label="搜索插件"]'),
          row: box('[data-plugin-group=installed] li'),
          firstMarketRow: root.querySelector('[data-plugin-group=browse] li') ? box('[data-plugin-group=browse] li') : null,
        };
      }),
    );
  }
  return positions;
}

test('默认市场等待本机数据时不显示远程推荐，搜索栏和首行在三种宽度下不跳动', async (t) => {
  const { page, url } = await previewPage(t);
  const data = {
    packages: [task],
    bundles: [],
    assets: {},
    files: [],
    content: '',
    documents: {},
    catalogs: [],
    selected: {},
  };
  await page.addInitScript({
    content:
      '(' +
      desktop.toString() +
      ')({theme:"light",agent:"codex"}); (' +
      fixture.toString() +
      ')(' +
      JSON.stringify(data) +
      ');const originalList=window.mygo.callWith;const blocked=new Promise(r=>window.releaseList=r);window.mygo.callWith=async (method,args,opts)=>{if(method==="PluginService.List")await blocked;return originalList(method,args,opts)}',
  });
  await page.goto(url);
  await page.locator('[data-app-rail-item=plugins]').click();
  const loading = page.locator('[data-plugin-loading]');
  await loading.waitFor();
  assert.equal(await loading.locator('li').count(), 1);
  assert.doesNotMatch(await loading.innerText(), /热门/);
  const before = await marketLayout(page);
  await page.evaluate(() => window.releaseList());
  await page.locator('[data-plugin-key="local.test-task"]').waitFor();
  assert.deepEqual(await marketLayout(page), before);
});

test('小窗已有本机数据时先画出真实插件，控件加载完成时文字不移动', async (t) => {
  const { page, rail } = await open(t);
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route('**/lazy-center-*.js', async (route) => {
    await gate.promise;
    await route.continue();
  });
  await rail.click();
  await page.setViewportSize({ width: 527, height: 429 });
  const market = page.locator('[data-plugins-page]');
  // ResizeObserver may still be applying the change from two columns to one.
  await market.locator('[data-plugin-split="false"]').waitFor();
  const row = market.locator('[data-plugin-group=installed] li');
  await row.locator('h4').waitFor();
  await page.evaluate(() => document.fonts.ready);
  const positions = () =>
    row.evaluate((el) =>
      [...el.querySelectorAll('h4, p')].map((node) => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return [node.textContent, x, y, width, height];
      }),
    );
  const pending = await positions();
  assert.equal(pending[0][0], task.manifest.name);
  assert.equal(pending[1][0], task.manifest.description);
  assert.equal(await row.locator('button, [role=switch], img, [data-plugin-cover-pending]').count(), 0);
  await shot(page, 'market-local-controls');
  gate.resolve();
  await row.getByRole('switch').waitFor();
  assert.deepEqual(await positions(), pending);
  await shot(page, 'market-local-complete');
});

test('多个本地安装在卡片加载期间保留相同分组、数量和位置', async (t) => {
  const local = (key) => ({ ...sample, source: { kind: 'folder', path: '/' + key }, manifest: { ...sample.manifest, key } });
  const { page, rail } = await open(t, { packages: [local('local.first'), local('local.second')] });
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route('**/lazy-center-*.js', async (route) => {
    await gate.promise;
    await route.continue();
  });
  await rail.click();
  const loading = page.locator('[data-plugin-loading]');
  await loading.waitFor();
  assert.equal(await loading.locator('[data-plugin-group=installed] li').count(), 3);
  assert.equal(await loading.locator('[data-plugin-group=browse] li').count(), 0);
  assert.equal(await loading.locator('li :is(button, [role=switch], img, [data-plugin-cover-pending])').count(), 0);
  await filterPlugins(page, '已安装');
  assert.equal(await loading.locator('li').count(), 3);
  await filterPlugins(page, '全部');
  const before = await marketLayout(page);
  gate.resolve();
  await page.locator('[data-plugin-key="local.test-task"]').waitFor();
  assert.deepEqual(await marketLayout(page), before);
  assert.equal(await page.getByRole('combobox', { name: '插件排序' }).count(), 0);
  assert.equal(await page.locator('[data-plugin-group="browse"]').count(), 0);
});

test('本机已知没有安装或没有搜索结果时无需等候卡片代码，清除搜索可以立即继续浏览', async (t) => {
  const { page, rail, byName } = await open(t, { withTask: false, bundles: [task] });
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route('**/lazy-center-*.js', async (route) => {
    await gate.promise;
    await route.continue();
  });
  await rail.click();
  const market = page.locator('[data-plugins-page]');
  const loading = market.locator('[data-plugin-loading]');
  await loading.waitFor();
  await filterPlugins(page, '已安装');
  await market.getByText('尚未安装插件').waitFor();
  assert.equal(await loading.count(), 0);
  await byName('浏览所有插件').click();
  await loading.waitFor();
  await market.getByRole('textbox', { name: '搜索插件' }).fill('不存在的插件');
  await market.getByText('没有与“不存在的插件”匹配的插件').waitFor();
  assert.equal(await loading.count(), 0);
  await market.getByRole('button', { name: '清除搜索', exact: true }).last().click();
  await loading.waitFor();
  gate.resolve();
  await market.locator('[data-plugin-key="local.test-task"]').waitFor();
});

test('配置目录后，列表代码加载前后搜索栏和两组插件首行的位置稳定', async (t) => {
  const { page, rail } = await open(t, { catalogs: [demoSource()] });
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route('**/lazy-center-*.js', async (route) => {
    await gate.promise;
    await route.continue();
  });
  await rail.click();
  await page.locator('[data-plugin-loading] [data-plugin-group=browse] li').first().waitFor();
  const before = await marketLayout(page);
  gate.resolve();
  await page.locator('[data-plugin-group=browse] [data-plugin-key]').first().waitFor();
  assert.deepEqual(await marketLayout(page), before);
});

for (const theme of ['light', 'dark'])
  test('默认市场为空，刷新和管理来源不会请求 Orca · ' + theme, async (t) => {
    const { page, rail, byName } = await open(t, { theme, withTask: false });
    await rail.click();
    const market = page.locator('[data-plugins-page]');
    const empty = market.getByText('暂无可浏览的插件');
    await empty.waitFor();
    assert.equal(await market.locator('[data-plugin-key]').count(), 0);
    assert.equal(await (await openFilters(page)).getByText('目录来源').count(), 0);
    await closeFilters(page);
    assert.doesNotMatch(await market.innerText(), /Orca|热门|正在加载插件/);
    await page.mouse.move(0, 0);
    await shot(page, 'local-' + theme);
    await page.setViewportSize({ width: 527, height: 429 });
    await shot(page, 'local-small-' + theme);
    await byName('刷新目录').click();
    await page.waitForFunction(() => window.calls.some(([n]) => n === 'PluginService.CheckUpdates'));
    await empty.waitFor();
    await filterPlugins(page, '未安装');
    await empty.waitFor();
    await byName('安装插件…').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('tab', { name: '本地文件夹' }).waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await byName('添加目录…').click();
    await dialog.getByText('暂无来源').waitFor();
    assert.equal(await dialog.getByRole('button', { name: /添加 Orca/ }).count(), 0);
    await page.setViewportSize({ width: 1280, height: 800 });
    await shot(page, 'sources-empty-' + theme);
    await byName('完成').click();
    await dialog.waitFor({ state: 'detached' });
    await shot(page, 'local-available-' + theme);
    assert.deepEqual(
      await page.evaluate(() =>
        window.calls.filter(([n]) => /^PluginService\.(Catalog|RefreshCatalog|Screenshot|Inspect)$/.test(n)),
      ),
      [],
    );
  });

test('卸载本地任务插件后，市场不会提供内置恢复入口', async (t) => {
  const { page, rail, byName } = await open(t);
  await rail.click();
  await page.locator('[data-plugin-key]').getByRole('button', { name: '测试任务 的更多操作' }).click();
  await page.getByRole('menuitem', { name: '移除…' }).click();
  await byName('移除').click();
  await filterPlugins(page, '未安装');
  await page.getByText('暂无可浏览的插件').waitFor();
  assert.equal(await page.locator('[data-plugin-key]').count(), 0);
});

test('从搜索框点击筛选不残留键盘焦点环，用方向键切换仍可见', async (t) => {
  const { page, rail } = await open(t, { bundles: [sample] });
  await rail.click();
  const scope = page.locator('[data-plugins-page]');
  await scope.getByRole('textbox', { name: '搜索插件' }).fill('示例');
  const filters = await openFilters(page);
  const installed = filters.getByRole('radio', { name: '已安装' });
  await installed.click();
  assert.equal(await installed.evaluate((el) => el.matches(':focus-visible')), false);
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(
    () => document.activeElement?.textContent === '未安装' && document.activeElement.matches(':focus-visible'),
  );
  await page.keyboard.press('Space');
  assert.ok(await filters.getByRole('radio', { name: '未安装' }).isChecked());
  await closeFilters(page);
});

test('通过工具栏或空状态清除搜索，鼠标和键盘都能继续输入', async (t) => {
  const { page, rail } = await open(t, { bundles: [sample] });
  await rail.click();
  const root = page.locator('[data-plugins-page]');
  const search = root.getByRole('textbox', { name: '搜索插件' });
  const clear = root.getByRole('button', { name: '清除搜索', exact: true });
  for (const key of ['', 'Enter', 'Space']) {
    for (const text of ['示例', '不存在的插件']) {
      await search.fill(text);
      if (text === '示例') await root.locator('[data-plugin-key="local.sample"]').waitFor();
      else await root.getByText('没有与“不存在的插件”匹配的插件').waitFor();
      if (key) await clear.last().press(key);
      else await clear.last().click();
      assert.equal(await search.inputValue(), '');
      assert.ok(await search.evaluate((el) => el === document.activeElement));
      await page.keyboard.type('test');
      assert.equal(await search.inputValue(), 'test');
    }
  }
});

test('空目录不会被误报为已全部安装', async (t) => {
  const { page, rail } = await open(t, { catalogs: [{ ...demoSource(), releases: [], counts: {} }] });
  await rail.click();
  await filterPlugins(page, '未安装');
  assert.match(await page.locator('[data-plugins-page]').innerText(), /暂无可浏览的插件/);
});

test('空目录读取失败后服务中断仍显示原因，恢复前只重试本机服务', async (t) => {
  const source = { ...demoSource('上次未能连接目录'), checked: 0, releases: [], counts: {} };
  const { page, rail } = await open(t, { withTask: false, catalogs: [source] });
  await rail.click();
  const market = page.locator('[data-plugins-page]');
  const reason = market.getByText('上次未能连接目录');
  await reason.waitFor();
  await page.evaluate(() => {
    window.pluginListError = '服务暂时中断';
    window.emitPlugin('plugins-changed', true);
  });
  await market.getByText('暂时只读').waitFor();
  assert.ok(await reason.isVisible());
  assert.equal(await market.getByRole('button', { name: '来源…' }).count(), 0);
  await page.evaluate(() => (window.pluginListError = ''));
  await market.getByRole('button', { name: '重试', exact: true }).click();
  await market.getByRole('button', { name: '来源…' }).waitFor();
  assert.equal(await page.evaluate(() => window.calls.some(([name]) => name === 'PluginService.RefreshCatalog')), false);
});

for (const theme of ['light', 'dark']) {
  test('长名称、版本和来源在窄窗中保持操作可见 · ' + theme, async (t) => {
    const local = structuredClone(sample);
    local.manifest.name = 'Work 插件 ' + 'LongPluginName'.repeat(4);
    local.source = { kind: 'folder', path: '/plugins/' + 'long-folder-name-'.repeat(5) };
    const catalog = structuredClone(demoSource());
    catalog.releases[0].manifest.listing.name = '示例目录 ' + 'LongCatalogName'.repeat(5);
    const { page, rail } = await open(t, { theme, packages: [local], catalogs: [catalog] });
    await page.evaluate(() => {
      const entry = window.pluginState.installed.find((item) => item.current.manifest.key === 'local.sample');
      entry.update = structuredClone(entry.current);
      entry.update.manifest.version = '2.0.0-preview.' + '0123456789'.repeat(4);
      window.emitPlugin('plugins-changed', true);
    });
    await rail.click();
    const root = page.locator('[data-plugins-page]');
    const row = root.locator('[data-plugin-key="local.sample"]').first();
    await row.getByRole('button', { name: /更新到/ }).waitFor();
    const checkLayout = async (width) => {
      const overflow = await root.evaluate((market) => {
        const nodes = market.querySelectorAll(':scope > section, [data-plugin-key], [data-plugin-details], [role=tablist]');
        return [...nodes]
          .filter((node) => node.scrollWidth > node.clientWidth + 1)
          .map((node) => [node.tagName, node.dataset.pluginKey, node.scrollWidth, node.clientWidth]);
      });
      assert.deepEqual(overflow, [], '市场横向溢出，窗口宽度为 ' + width);
    };
    for (const width of [1440, 1179, 800, 760, 527, 360]) {
      await page.setViewportSize({ width, height: width < 760 ? 480 : 800 });
      await page.evaluate(() => document.fonts.ready);
      await checkLayout(width);
    }
    await row.scrollIntoViewIfNeeded();
    await shot(page, 'market-long-' + theme);
    await row.locator('[data-plugin-row-name]').click();
    await root.locator('[data-plugin-details]').waitFor();
    await checkLayout(360);
    await shot(page, 'detail-long-' + theme);
    await root.getByRole('button', { name: /的更多操作/ }).click();
    await page.getByRole('menuitem', { name: '复制插件 ID' }).waitFor();
  });
}

test('插件列表和详情按实际开关显示状态，来源和 Worker 信任单独展示', async (t) => {
  const git = structuredClone(task);
  git.source = { kind: 'git', url: 'https://example.org/team/notes.git' };
  Object.assign(git.manifest, { key: 'team.notes', name: '随手记', tasks: [], items: [] });
  const dev = structuredClone(git);
  dev.source = { kind: 'development', path: '/plugins/preview' };
  Object.assign(dev.manifest, { key: 'local.preview', name: '文档预览', execution: 'trusted-worker', main: 'index.js' });
  const { page, rail, byName } = await open(t, { packages: [git, dev], catalogs: [demoSource()] });
  await rail.click();
  const market = page.locator('[data-plugins-page]');
  const row = (key) => market.locator('[data-plugin-key="' + key + '"]');
  for (const key of ['local.test-task', 'team.notes', 'local.preview']) {
    await row(key).getByText('已启用', { exact: true }).waitFor();
    assert.equal(await row(key).getByRole('switch').isChecked(), true);
    assert.doesNotMatch(await row(key).innerText(), /未验证|已验证/);
  }
  await row('local.preview').getByText('完全访问').waitFor();
  await row('local.preview').locator('[data-plugin-row-name]').click();
  const details = market.locator('[data-plugin-details="local.preview"]');
  await details.getByText('已启用', { exact: true }).waitFor();
  await details.getByText('开发目录', { exact: true }).waitFor();
  await details.getByText('运行中', { exact: true }).first().waitFor();
  await details.getByRole('switch', { name: '禁用 文档预览' }).click();
  await details.getByText('已禁用', { exact: true }).waitFor();
  await byName('返回插件').click();
  await row('local.preview').getByText('已禁用').waitFor();
  await filterPlugins(page, '已安装');
  await row('local.preview').getByRole('switch', { name: '启用 文档预览' }).click();
  await row('local.preview').getByText('已启用').waitFor();
  assert.equal(await page.evaluate(() => window.pluginState.installed.some((i) => i.running)), true);
  assert.equal(
    await page.evaluate(() => window.pluginState.installed.find((i) => i.current.manifest.key === 'local.preview').trusted),
    true,
  );
});

test('插件设置先显示已安装项，开关和推荐更新偏好与侧栏保持同步', async (t) => {
  const { page, rail, byName } = await open(t, { catalogs: [demoSource()], ...installedSamples('dark-theme', 'minimal-icons') });
  await page.locator('[data-app-rail-item=account]').click();
  await page.locator('[data-settings-nav=plugins]').click();
  const settings = page.locator('[data-settings-section=plugins]');
  const taskRow = settings.locator('[data-plugin-key="local.test-task"]');
  await taskRow.getByRole('switch', { name: '禁用 测试任务' }).click();
  await taskRow.getByText('已禁用').waitFor();
  const browse = settings.getByRole('button', { name: /^插件市场/ });
  assert.equal(await browse.getAttribute('aria-expanded'), 'false');
  assert.equal(await settings.getByRole('button', { name: /^已安装/ }).getAttribute('aria-expanded'), 'true');
  assert.equal(await settings.locator('[data-plugin-key]').count(), 3);
  await settings.getByRole('switch', { name: '为未知文件推荐插件' }).click();
  await settings.getByRole('switch', { name: '每天自动检查插件更新' }).click();
  await page.waitForFunction(() => !window.pluginState.autoCheck);
  await shot(page, 'plugin-settings-installed');
  await browse.click();
  await settings.locator('[data-plugin-key="demo.spreadsheet"]').waitFor();
  assert.equal(await browse.getAttribute('aria-expanded'), 'true');
  await rail.click();
  const market = page.locator('[data-plugins-page]');
  await market.locator('[data-plugin-key="local.test-task"]').getByText('已禁用').waitFor();
  await byName('插件设置').click();
  for (const name of [/为未知文件推荐插件/, /每天自动检查插件更新/]) {
    assert.equal(await page.getByRole('menuitemcheckbox', { name }).getAttribute('aria-checked'), 'false');
  }
});

test('设置和侧栏共用插件市场，支持取消来源输入、Git 版本直接安装和无安装空状态', async (t) => {
  const { page, rail, byName } = await open(t, { withTask: false, bundles: [sample] });
  await page.evaluate((pkg) => (window.manualPackage = pkg), sample);
  await page.locator('[data-app-rail-item=account]').click();
  await page.locator('[data-settings-nav=plugins]').click();
  const settings = page.locator('[data-settings-section=plugins]');
  await settings.locator('[data-plugin-key="local.sample"]').waitFor();
  await filterPlugins(page, '已安装');
  await settings.getByText('尚未安装插件').waitFor();
  await byName('浏览所有插件').click();
  await byName('添加插件').click();
  await page.getByRole('menuitem', { name: '从文件夹…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: '插件文件夹路径' }).fill('/tmp/example');
  await byName('取消').click();
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.calls.some(([n]) => n === 'PluginService.Inspect')), false);
  await byName('添加插件').click();
  await page.getByRole('menuitem', { name: '从 Git URL…' }).click();
  await dialog.getByRole('textbox', { name: '仓库 URL' }).fill('https://github.com/example/notes/releases/tag/v1.2.3');
  await dialog.getByRole('button', { name: '安装', exact: true }).click();
  await settings.locator('[data-plugin-details="local.sample"]').waitFor();
  assert.equal(await dialog.count(), 0);
  const src = await page.evaluate(() => window.calls.find(([n]) => n === 'PluginService.Inspect')[1]);
  assert.equal(src.ref, 'v1.2.3');
  assert.equal(src.url, 'https://github.com/example/notes');
  assert.equal(await page.evaluate(() => window.calls.filter(([n, , ok]) => n === 'PluginService.Install' && ok).length), 1);
  await byName('返回插件').click();
  await rail.click();
  const market = page.locator('[data-plugins-page]');
  await filterPlugins(page, '已安装');
  await market.locator('[data-plugin-key]').getByRole('switch', { name: '禁用 示例扩展' }).waitFor();
});

test('生成 React 菜单时只创建源码，明确选择后才指定 React', async (t) => {
  const { page, rail, byName } = await open(t, { withTask: false });
  await rail.click();
  await byName('添加插件').click();
  await page.getByRole('menuitem', { name: '插件开发公共包…' }).click();
  const mode = page.getByRole('combobox', { name: '菜单渲染方式' });
  assert.match(await mode.innerText(), /iframe/);
  await mode.click();
  await page.getByRole('option', { name: /React/ }).click();
  await page.getByText(/安装后默认信任/).waitFor();
  await byName('生成到当前项目').click();
  await page.getByText('ui/notebook.react.tsx').waitFor();
  assert.equal(
    await page.evaluate(() => window.calls.findLast(([m]) => m === 'PluginService.CreatePlugin')[1].menuFrame),
    'react',
  );
  assert.equal(
    await page.evaluate(() =>
      window.calls.some(([op]) =>
        ['PluginService.TrustReact', 'PluginService.Inspect', 'PluginService.Install', 'PluginService.ReactPanel'].includes(op),
      ),
    ),
    false,
  );
});

test('公共包编译的 React 笔记复用宿主 hooks 和主题，缓存期间保存的内容只更新干净的草稿', async (t) => {
  const data = reactMenus();
  data.assets['local.build-center/leftSidebar/build'] = readFileSync(
    new URL('../../../packages/plugin-sdk/src/notebook.react.mjs', import.meta.url),
    'utf8',
  );
  const { page, byName } = await open(t, data);
  const menu = page.locator('[data-app-rail-item="panel:local.build-center/build"]');
  const workspaces = page.locator('[data-app-rail-item="workspaces"]');
  const note = page.getByRole('textbox', { name: '笔记正文' });
  await page.evaluate(() => {
    const base = window.mygo.callWith;
    window.note = '初始内容';
    window.noteReads = 0;
    window.changeNote = (value) => {
      window.note = value;
      window.emitPlugin('plugin-signaled', {
        key: 'local.build-center',
        hash: 'sample-v1',
        epoch: '1',
        identity: 'alpha',
        type: 'storage.changed',
        data: '{"key":"note"}',
      });
    };
    window.mygo.callWith = async (method, args, opts) => {
      if (method !== 'PluginService.FrameCall') return base(method, args, opts);
      const [, surface, , op, raw] = args;
      const { key, value } = JSON.parse(raw);
      if (surface !== 'leftSidebar' || key !== 'note') throw Error('unexpected call');
      if (op === 'storage.get') window.noteReads++;
      if (op === 'storage.set') window.changeNote(value);
      return JSON.stringify({ value: window.note });
    };
  });
  await menu.click();
  await approveReact(page, byName);
  await page.getByText('与右侧便签共享本机内容').waitFor();
  assert.equal(await note.inputValue(), '初始内容');
  assert.equal(await page.locator('iframe').count(), 0);
  assert.equal(
    await note.evaluate(
      (el) =>
        getComputedStyle(el).getPropertyValue('--work-background').trim() ===
        getComputedStyle(document.documentElement).getPropertyValue('--background').trim(),
    ),
    true,
  );
  assert.equal(await note.evaluate((el) => getComputedStyle(el.closest('main')).display), 'flex');
  await workspaces.click();
  await page.evaluate(() => window.changeNote('兄弟面板更新'));
  assert.equal(await page.evaluate(() => window.noteReads), 1);
  await menu.click();
  await page.waitForFunction(() => window.noteReads === 2);
  await page.waitForFunction(
    () =>
      document.querySelector('#plugin-page [data-plugin-react-host]')?.shadowRoot?.querySelector('textarea')?.value ===
      '兄弟面板更新',
  );
  await note.fill('独立的未保存草稿');
  await workspaces.click();
  await page.evaluate(() => window.changeNote('新的外部修改'));
  await menu.click();
  await page.waitForFunction(() => window.noteReads === 3);
  await page.getByText('尚未保存').waitFor();
  assert.equal(await note.inputValue(), '独立的未保存草稿');
  await shot(page, 'sdk-react');
  await byName('保存笔记').click();
  await page.getByText('与右侧便签共享本机内容').waitFor();
  assert.equal(await page.evaluate(() => window.note), '独立的未保存草稿');
});

test('插件开发公共包可取消、重试和下载，生成到当前项目后直接加载开发目录', async (t) => {
  const { page, rail, byName } = await open(t, { withTask: false });
  await rail.click();
  await byName('添加插件').click();
  await page.getByRole('menuitem', { name: '插件开发公共包…' }).click();
  const dialog = page.getByRole('dialog');
  assert.equal(sdk.name, 'work-plugin');
  await dialog.getByText('src/work-plugin.json').waitFor();
  await dialog.getByText(sdkFile).waitFor();
  await dialog.getByText(/shadcn\/ui 组件、开发 Skill/).waitFor();
  await dialog.getByText('/alpha/plugins/quick-note').waitFor();
  await shot(page, 'sdk');
  const download = byName('下载公共包');
  await download.click();
  await page.waitForFunction(() => window.calls.some(([m]) => m === 'PluginService.DownloadSDK'));
  assert.equal(await dialog.getByRole('status').count(), 0);
  await page.evaluate(() => (window.downloadError = '无法写入所选位置'));
  await download.click();
  await dialog.getByRole('alert').getByText('无法写入所选位置').waitFor();
  await page.evaluate(() => {
    window.downloadError = '';
    window.downloadPath = '/Downloads/' + window.pluginState.sdkFile;
  });
  await download.click();
  await dialog.getByText('已保存至 /Downloads/' + sdkFile).waitFor();
  const id = dialog.getByRole('textbox', { name: '插件 ID' });
  const generate = byName('生成到当前项目');
  await id.fill('../bad');
  assert.equal(await generate.isDisabled(), true);
  await id.fill('aux');
  await dialog.getByText('此 ID 是保留名称，请换一个。').waitFor();
  assert.equal(await generate.isDisabled(), true);
  await id.fill('sample');
  await dialog.getByRole('textbox', { name: '插件名称' }).fill('示例扩展');
  await page.evaluate(() => (window.createError = '同名插件目录已存在'));
  await generate.click();
  await dialog.getByText('同名插件目录已存在').waitFor();
  await page.evaluate((pkg) => {
    window.createError = '';
    window.manualPackage = pkg;
  }, sample);
  await generate.click();
  await dialog.getByText('已生成 示例扩展').waitFor();
  await dialog.getByText('$work-plugin-ui').waitFor();
  await dialog.getByText('ui/panel.tsx').waitFor();
  await dialog.getByText('ui/page.tsx').waitFor();
  await dialog.getByText('pnpm dev').waitFor();
  await shot(page, 'sdk-generated');
  assert.deepEqual(await page.evaluate(() => window.calls.findLast(([m]) => m === 'PluginService.CreatePlugin')[1]), {
    project: '/alpha',
    identity: 'alpha',
    epoch: '1',
    id: 'sample',
    name: '示例扩展',
  });
  assert.equal(
    await page.evaluate(() => window.calls.some(([m]) => m === 'PluginService.Inspect' || m === 'PluginService.Install')),
    false,
  );
  await byName('加载插件').click();
  await page.locator('[data-plugin-details="local.sample"]').waitFor();
  const inspected = await page.evaluate(() => window.calls.find(([m]) => m === 'PluginService.Inspect')[1]);
  assert.equal(inspected.kind, 'development');
  assert.equal(inspected.path, '/alpha/plugins/sample/src');
  await page.locator('[data-plugin-details="local.sample"]').waitFor();
  await byName('返回插件').click();
  await byName('插件设置').click();
  await page.getByRole('menuitem', { name: '开发文件夹…' }).click();
  await dialog.getByText('/alpha/plugins/sample/src').waitFor();
  await byName('插件开发公共包…').click();
  await download.waitFor();
});

test('插件开发公共包在没有项目时仍可下载，小窗口不横向溢出', async (t) => {
  const { page, byName } = await open(t, { theme: 'dark' });
  await page.evaluate(() => {
    Object.assign(window.pluginState, { project: '', identity: '', epoch: '2' });
    window.emitPlugin('plugins-changed', true);
  });
  await page.locator('[data-app-rail-item=account]').click();
  await page.locator('[data-settings-nav=plugins]').click();
  await byName('添加插件').click();
  await page.getByRole('menuitem', { name: '插件开发公共包…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText(/打开本机项目后/).waitFor();
  await page.setViewportSize({ width: 420, height: 410 });
  await shot(page, 'sdk-offline');
  assert.equal(await byName('下载公共包').isEnabled(), true);
  assert.equal(await byName('生成到当前项目').count(), 0);
  assert.equal(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
});

test('目录管理仅添加指定地址，单源刷新、移除和清除筛选仅影响所选目录', async (t) => {
  const origin = 'https://example.org/demo/plugins.git';
  const custom = 'https://example.org/team/plugins.git';
  const listing = structuredClone(sample);
  listing.source = { kind: 'catalog', catalog: origin, path: 'demo' };
  const { page, rail, byName } = await open(t, {
    catalogs: [{ url: origin, ref: 'main', checked: 100, warning: '', releases: [listing] }],
  });
  await rail.click();
  await byName('插件设置').click();
  const auto = page.getByRole('menuitemcheckbox', { name: /每天自动检查/ });
  await auto.click();
  await page.waitForFunction(() => !window.pluginState.autoCheck);
  await page.getByRole('menuitem', { name: '目录来源…' }).click();
  const dialog = page.getByRole('dialog');
  assert.equal(await dialog.getByRole('button', { name: /添加 Orca/ }).count(), 0);
  await dialog.getByRole('textbox', { name: 'Git URL' }).fill(custom);
  await byName('添加源').click();
  await byName('刷新 ' + custom).click();
  assert.deepEqual(
    await page.evaluate(() =>
      window.calls.filter(([n]) => n === 'PluginService.RefreshCatalog' || n === 'PluginService.CheckUpdates'),
    ),
    [['PluginService.RefreshCatalog', custom]],
  );
  await dialog.getByRole('textbox', { name: 'Git URL' }).fill('git@example.org:org/catalog.git');
  await dialog.getByRole('textbox', { name: 'Git 引用' }).fill('stable');
  await byName('添加源').click();
  await dialog.getByText('ssh://git@example.org/org/catalog.git#stable').waitFor();
  await byName('移除 ssh://git@example.org/org/catalog.git').click();
  await byName('完成').click();
  await openFilters(page);
  await page.getByRole('checkbox', { name: origin }).click();
  await closeFilters(page);
  await page.locator('[data-plugin-key="local.sample"]').waitFor();
  assert.equal(await page.locator('[data-plugin-key="local.test-task"]').count(), 0);
  await openFilters(page);
  await byName('清除筛选').click();
  await closeFilters(page);
  await page.locator('[data-plugin-key="local.test-task"]').waitFor();
  const search = page.getByRole('textbox', { name: '搜索插件' });
  await search.fill('测试任务');
  await openFilters(page);
  await page.getByRole('checkbox', { name: custom }).click();
  await closeFilters(page);
  await byName('清除搜索和筛选').waitFor();
  await byName('插件设置').click();
  await page.getByRole('menuitem', { name: '目录来源…' }).click();
  await byName('移除 ' + custom).click();
  await byName('移除 ' + origin).click();
  await dialog.getByText('暂无来源').waitFor();
  await byName('完成').click();
  await page.locator('[data-plugin-key="local.test-task"]').waitFor();
  assert.equal(await search.inputValue(), '测试任务');
  assert.equal(await (await openFilters(page)).getByText('目录来源').count(), 0);
  await closeFilters(page);
});

test('同一插件在不同目录中的类别按选中来源展示，清除来源后移除失效类别', async (t) => {
  const first = 'https://example.org/team/first.git';
  const second = 'https://example.org/team/second.git';
  const catalog = (url, name, tag) => {
    const release = structuredClone(report.catalog[0]);
    release.source.catalog = url;
    release.manifest.name = name;
    release.manifest.listing.categories = [tag];
    release.manifest.listing.name = name + '目录';
    release.manifest.images = [];
    release.manifest.hasCover = false;
    return { url, ref: 'main', checked: 1, warning: '', releases: [release] };
  };
  const { page, rail, byName } = await open(t, {
    catalogs: [catalog(first, '第一版', 'themes'), catalog(second, '第二版', 'integrations')],
    withTask: false,
  });
  await rail.click();
  const title = page.locator('[data-plugin-group="browse"] [data-plugin-row-name]');
  await title.waitFor();
  const total = page.locator('[data-plugin-group=browse] button[aria-expanded] span');
  assert.equal(await total.innerText(), '1');
  assert.equal(await title.innerText(), '第一版');
  await openFilters(page);
  await page.getByRole('checkbox', { name: /第二版目录/ }).click();
  await closeFilters(page);
  assert.equal(await title.innerText(), '第二版');
  assert.equal(await total.innerText(), '1');
  await openFilters(page);
  await byName('集成').click();
  assert.equal(await byName('集成').getAttribute('aria-pressed'), 'true');
  assert.equal(await title.innerText(), '第二版');
  await byName('清除筛选').click();
  assert.equal(await byName('集成').count(), 0);
  await closeFilters(page);
  assert.equal(await total.innerText(), '1');
  assert.equal(await title.innerText(), '第一版');
});

test('同名目录可以按完整仓库地址区分并移除正确的来源', async (t) => {
  const first = 'https://example.org/group/alpha/plugins.git';
  const second = 'https://example.org/group/beta/plugins.git';
  const catalogs = [first, second].map((url) => {
    const release = structuredClone(report.catalog[0]);
    release.source.catalog = url;
    release.manifest.listing.name = '共享目录';
    return { url, ref: 'main', checked: 1, warning: '', releases: [release] };
  });
  const { page, rail, byName } = await open(t, { catalogs });
  await rail.click();
  await page.setViewportSize({ width: 360, height: 620 });
  await byName('插件设置').click();
  await page.getByRole('menuitem', { name: '目录来源…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('共享目录 · example.org/group/beta').waitFor();
  assert.ok(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth));
  await byName('刷新 共享目录 · ' + first).click();
  await byName('移除 共享目录 · ' + second).click();
  await byName('移除 共享目录 · ' + second).waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.pluginState.catalogs.map((c) => c.url)), [first]);
  assert.deepEqual(await page.evaluate(() => window.calls.filter(([n]) => n === 'PluginService.RefreshCatalog')), [
    ['PluginService.RefreshCatalog', first],
  ]);
});

test('插件行只检查自身的目录，来源移除后不误查其他同名插件，仍能从顶部检查全部', async (t) => {
  const origin = 'https://example.org/team/one.git';
  const other = 'https://example.org/team/two.git';
  const release = (catalog) => ({ ...sample, source: { kind: 'catalog', catalog, path: 'test' } });
  const { page, rail, byName } = await open(t, {
    packages: [release(origin)],
    catalogs: [origin, other].map((url) => ({ url, ref: 'main', checked: 1, warning: '', releases: [release(url)] })),
  });
  await rail.click();
  await filterPlugins(page, '已安装');
  const more = page.locator('[data-plugin-key]').getByRole('button', { name: '示例扩展 的更多操作' });
  await more.click();
  const check = page.getByRole('menuitem', { name: '检查更新', exact: true });
  await check.click();
  await page.waitForFunction(() => window.calls.some(([method]) => method === 'PluginService.RefreshCatalog'));
  await byName('插件设置').click();
  await page.getByRole('menuitem', { name: '目录来源…' }).click();
  await byName('移除 ' + origin).click();
  await byName('移除 ' + origin).waitFor({ state: 'detached' });
  await byName('完成').click();
  await more.click();
  await page.getByRole('menuitem', { name: '复制插件 ID' }).waitFor();
  assert.equal(await check.count(), 0);
  await page.keyboard.press('Escape');
  await byName('刷新目录').click();
  await page.waitForFunction(() => window.calls.some(([method]) => method === 'PluginService.CheckUpdates'));
  assert.deepEqual(
    await page.evaluate(() =>
      window.calls.filter(([name]) => ['PluginService.RefreshCatalog', 'PluginService.CheckUpdates'].includes(name)),
    ),
    [['PluginService.RefreshCatalog', origin], ['PluginService.CheckUpdates']],
  );
});

// The built-in glass palette owns inline tokens too. Verify the restored
// workspace and portal surfaces rather than waiting for the tokens to vanish.
async function restoredGlass(page, mode) {
  await page.waitForFunction((mode) => {
    const root = document.documentElement;
    const shell = document.querySelector('.app-layout');
    const dark = mode === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : mode === 'dark';
    const scheme = dark ? 'dark' : 'light';
    return (
      root.style.colorScheme === scheme &&
      root.classList.contains('dark') === dark &&
      shell?.dataset.theme === scheme &&
      shell.dataset.themeStyle === 'liquid-glass' &&
      [root, shell].every((node) => {
        const style = getComputedStyle(node);
        return (
          node.dataset.workMaterial === 'liquid' &&
          !node.hasAttribute('data-work-transparency') &&
          style.getPropertyValue('--background').trim() === (dark ? '#141a23' : '#f7f9fc') &&
          parseFloat(style.getPropertyValue('--work-material-blur')) > 0 &&
          /,\s*0?\.\d+\)$/.test(style.getPropertyValue('--work-material-surface').trim())
        );
      })
    );
  }, mode);
}

test('插件中心直接安装、应用外观、停用和执行命令', async (t) => {
  const { page, rail, byName } = await open(t, { bundles: [sample], assets: sampleAssets });
  await rail.click();
  await page.locator('[data-plugins-page]').waitFor();
  await shot(page, 'center');
  await page.getByRole('textbox', { name: '搜索插件' }).fill('示例扩展');
  assert.equal(await page.locator('[data-plugin-key]').count(), 1);
  await byName('安装 示例扩展').click();
  await page.locator('[data-plugin-key="local.sample"] [data-plugin-row-name]').click();
  await page.locator('[data-plugin-details="local.sample"]').waitFor();
  await byName('应用').click();
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--background') === '#102030');
  await page.waitForFunction(() => {
    const toggle = document.querySelector('[data-plugin-details="local.sample"] [role="switch"][aria-checked="true"]');
    if (!toggle) return false;
    const swatch = document.createElement('span');
    swatch.style.backgroundColor = 'var(--primary)';
    toggle.append(swatch);
    const track = getComputedStyle(swatch).backgroundColor;
    swatch.style.backgroundColor = 'var(--primary-foreground)';
    const thumb = getComputedStyle(swatch).backgroundColor;
    swatch.remove();
    return (
      track !== thumb &&
      getComputedStyle(toggle).backgroundColor === track &&
      getComputedStyle(toggle.querySelector('[data-slot="switch-thumb"]')).backgroundColor === thumb
    );
  });
  await shot(page, 'details');
  await byName('运行命令').click();
  assert.equal(await page.locator('[data-plugin-review]').count(), 0);
  await page.waitForFunction(() => window.calls.some(([m]) => m === 'PluginService.Command'));
  await page.locator('[data-plugin-details]').getByRole('switch', { name: '禁用 示例扩展' }).click();
  await page.locator('[data-plugin-details]').getByRole('switch', { name: '启用 示例扩展' }).waitFor();
  await restoredGlass(page, 'light');
});

test('有更新时只显示与目标版本匹配的更新说明', async (t) => {
  const current = structuredClone(sample);
  current.manifest.listing = {
    categories: ['themes'],
    fileTypes: [],
    contributes: [],
    themePreview: [],
    releaseNotes: '旧版说明',
  };
  const { page, rail } = await open(t, { packages: [current] });
  await page.evaluate(() => {
    const item = window.pluginState.installed.find((i) => i.current.manifest.key === 'local.sample');
    item.update = structuredClone(item.current);
    Object.assign(item.update.manifest, { version: '2.0.0', hash: 'sample-v2' });
    item.update.manifest.listing.releaseNotes = '新版说明';
    window.emitPlugin('plugins-changed', true);
  });
  await rail.click();
  await filterPlugins(page, '更新');
  await page.locator('[data-plugin-key="local.sample"] [data-plugin-row-name]').click();
  const notes = page.locator('[data-plugin-details="local.sample"]');
  await notes.getByText('新版说明').waitFor();
  assert.equal(await notes.getByText('旧版说明').count(), 0);
});

test('全部更新直接显示进度且无需审核，失败保留旧版并继续其他项，重试后仍可回滚', async (t) => {
  const b = structuredClone(sample);
  b.manifest.key = 'local.other';
  b.manifest.name = '第二个示例';
  const { page, rail, byName } = await open(t, { packages: [sample, b], withTask: false });
  await page.evaluate(() => {
    for (const entry of window.pluginState.installed) {
      entry.update = structuredClone(entry.current);
      entry.update.manifest.version = '2.0.0';
      entry.update.manifest.hash += '-v2';
    }
    window.installErrors = { 'local.sample': '模拟磁盘写入失败' };
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, args, opts) => {
      if (method === 'PluginService.Install' && args[1] && !window.resumeBulkInstall)
        await new Promise((resolve) => {
          window.resumeBulkInstall = resolve;
        });
      return call(method, args, opts);
    };
    window.emitPlugin('plugins-changed', true);
  });
  await rail.click();
  await filterPlugins(page, '更新');
  await byName('全部更新').click();
  const versions = () => page.evaluate(() => window.pluginState.installed.map((e) => e.current.manifest.version));
  await page.waitForFunction(() => !!window.resumeBulkInstall);
  const progress = byName('正在更新 1/2');
  assert.equal(await progress.isDisabled(), true);
  assert.equal(await progress.getAttribute('aria-busy'), 'true');
  assert.equal(await page.getByRole('dialog').count(), 0);
  await progress.evaluate((button) => {
    button.click();
    button.click();
  });
  assert.deepEqual(await versions(), ['1.0.0', '1.0.0']);
  await page.evaluate(() => window.resumeBulkInstall());
  await byName('全部更新').waitFor();
  await page
    .getByText(/模拟磁盘写入失败/)
    .first()
    .waitFor();
  assert.deepEqual(await versions(), ['1.0.0', '2.0.0']);
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await page.evaluate(() => window.calls.filter(([name]) => name === 'PluginService.Inspect').length), 2);
  assert.equal(await page.evaluate(() => window.calls.filter(([name]) => name === 'PluginService.Grant').length), 0);
  await page.evaluate(() => (window.installErrors = {}));
  await byName('全部更新').click();
  await page.waitForFunction(() => window.pluginState.installed.every((e) => e.current.manifest.version === '2.0.0'));
  await byName('全部更新').waitFor({ state: 'detached' });
  assert.equal(await page.getByRole('dialog').count(), 0);
  const ids = await page.evaluate(() =>
    window.calls.filter(([name, , ok]) => name === 'PluginService.Install' && ok).map(([, id]) => id),
  );
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 3);
  await page.locator('[data-plugin-key]').getByRole('button', { name: '示例扩展 的更多操作' }).click();
  await page.getByRole('menuitem', { name: '回滚到 1.0.0…' }).click();
  await byName('回滚').click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.deepEqual(await versions(), ['1.0.0', '2.0.0']);
});

test('全部更新切换菜单后继续处理后续插件，设置与侧栏共享更新进度', async (t) => {
  const other = structuredClone(sample);
  other.manifest.key = 'local.other';
  other.manifest.name = '第二个示例';
  const { page, rail, byName } = await open(t, { packages: [sample, other], withTask: false });
  await page.evaluate(() => {
    for (const entry of window.pluginState.installed) {
      entry.update = structuredClone(entry.current);
      entry.update.manifest.version = '2.0.0';
      entry.update.manifest.hash += '-v2';
    }
    window.bulkInspections = [];
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, args, opts) => {
      const result = await call(method, args, opts);
      if (method === 'PluginService.Inspect') await new Promise((resolve) => window.bulkInspections.push(resolve));
      return result;
    };
    window.emitPlugin('plugins-changed', true);
  });
  await rail.click();
  await byName('全部更新').click();
  await page.waitForFunction(() => window.bulkInspections.length === 1);
  await page.locator('[data-app-rail-item=account]').click();
  await page.locator('[data-settings-nav=plugins]').click();
  const settings = page.locator('[data-settings-section=plugins]');
  assert.equal(await settings.getByRole('button', { name: '正在更新 1/2' }).isDisabled(), true);
  await page.locator('[data-app-rail-item=workspaces]').click();
  await page.evaluate(() => window.bulkInspections[0]());
  await page.waitForFunction(() => window.bulkInspections.length === 2);
  await rail.click();
  assert.equal(await byName('正在更新 2/2').isDisabled(), true);
  await page.locator('[data-app-rail-item=workspaces]').click();
  await page.evaluate(() => window.bulkInspections[1]());
  await page.waitForFunction(() => window.pluginState.installed.every((i) => i.current.manifest.version === '2.0.0'));
  await rail.click();
  await byName('全部更新').waitFor({ state: 'detached' });
  assert.equal(
    await page.evaluate(() => window.calls.filter(([method, , ok]) => method === 'PluginService.Install' && ok).length),
    2,
  );
});

test('全部更新检查期间服务断开会丢弃未提交的更新，恢复后不会自动安装', async (t) => {
  const { page, rail, byName } = await open(t, { packages: [sample], withTask: false });
  await page.evaluate(() => {
    const entry = window.pluginState.installed[0];
    entry.update = structuredClone(entry.current);
    entry.update.manifest.version = '2.0.0';
    entry.update.manifest.hash += '-v2';
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, args, opts) => {
      const result = await call(method, args, opts);
      if (method === 'PluginService.Inspect')
        await new Promise((resolve) => {
          window.resumeBulkInspect = resolve;
        });
      return result;
    };
    window.emitPlugin('plugins-changed', true);
  });
  await rail.click();
  await byName('全部更新').click();
  await page.waitForFunction(() => !!window.resumeBulkInspect);
  await page.evaluate(() => {
    window.pluginListError = '连接中断';
    window.emitPlugin('plugins-changed', true);
  });
  await page.getByText('暂时只读').waitFor();
  await page.evaluate(() => window.resumeBulkInspect());
  await page.waitForFunction(() => window.calls.some(([method, , ok]) => method === 'PluginService.Install' && ok === false));
  await page.evaluate(() => (window.pluginListError = ''));
  await byName('重试').click();
  await page.getByText('暂时只读').waitFor({ state: 'detached' });
  await byName('全部更新').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await page.evaluate(() => window.pluginState.installed[0].current.manifest.version), '1.0.0');
  assert.equal(await page.evaluate(() => window.calls.some(([method, , ok]) => method === 'PluginService.Install' && ok)), false);
});

test('斜杠命令保留原草稿，直接创建独立聊天和自动化', async (t) => {
  const { page, editor, byName } = await open(t);
  await page
    .locator('[data-native-chat-dock-pinned] input[type=file][multiple]')
    .first()
    .setInputFiles({ name: 'kept.md', mimeType: 'text/markdown', buffer: Buffer.from('attachment-private-body') });
  await page.getByText('kept.md', { exact: true }).first().waitFor();
  await editor.focus();
  await page.keyboard.insertText('/test-t');
  await page.getByRole('option').filter({ hasText: '测试任务' }).first().waitFor();
  await editor.press('Tab');
  await page.keyboard.insertText('原始草稿');
  await editor.press('Enter');
  const prompt = page.getByRole('textbox', { name: '任务草稿' });
  await prompt.waitFor();
  assert.match(await prompt.inputValue(), /原始草稿/);
  assert.doesNotMatch(await prompt.inputValue(), /attachment-private-body|kept.md/);
  await prompt.fill('核对更新记录');
  await shot(page, 'draft');
  await byName('运行任务').click();
  await page.waitForFunction(() => window.requests.length === 1);
  assert.equal(await page.evaluate(() => window.requests[0].prompt), '核对更新记录');
  await page.getByText('已执行插件任务', { exact: true }).first().waitFor();
  await byName('保存为自动化').click();
  await byName('保存自动化').click();
  assert.equal(await page.locator('[data-plugin-review]').count(), 0);
  await page.waitForFunction(() => window.saved.length === 1);
  const config = await page.evaluate(() => window.saved[0].config);
  assert.equal(config.prompt, '核对更新记录');
  assert.equal(config.model, 'codex');
  assert.equal(config.workspacePath, '/alpha');
  assert.equal(config.agent, 'codex');
  assert.ok(!('plugin' in config));
});

test('空市场没有内置任务命令或旧别名', async (t) => {
  const { page, editor } = await open(t, { withTask: false });
  for (const command of ['/work-task', '/chat-task']) {
    await editor.fill(command);
    await page.waitForFunction(() => window.calls.some(([name]) => name === 'PluginService.List'));
    assert.equal(await page.getByRole('option').filter({ hasText: '转为任务' }).count(), 0);
  }
});

test('小窗打开自动化时保留已编辑任务，资源延迟不出现整页加载文字', async (t) => {
  const { page, editor, byName } = await open(t);
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route('**/editor-*.js', async (route) => {
    await gate.promise;
    await route.continue();
  });
  await page.setViewportSize({ width: 527, height: 429 });
  await editor.fill('/test-task 审阅后才保存');
  await editor.press('Enter');
  const task = page.locator('[data-plugin-task]');
  await task.waitFor();
  const prompt = page.getByRole('textbox', { name: '任务草稿' });
  await prompt.fill('审阅后的提示词');
  const bounds = await task.boundingBox();
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 429);
  assert.equal(await task.evaluate((el) => el.scrollHeight - el.clientHeight), 0);
  assert.equal(await task.evaluate((el) => el.scrollWidth - el.clientWidth), 0);
  await shot(page, 'task-small');
  await byName('保存为自动化').click();
  assert.ok(await task.isVisible());
  assert.equal(await prompt.inputValue(), '审阅后的提示词');
  assert.equal(await page.getByText('正在加载自动化编辑器…').count(), 0);
  gate.resolve();
  await byName('保存自动化').waitFor();
  assert.equal(await page.evaluate(() => window.saved.length), 0);
});

test('停用后撤销授权，重新启用仍需用户主动恢复', async (t) => {
  const { page, rail, byName } = await open(t);
  await rail.click();
  await page.locator('[data-plugin-key="local.test-task"] [data-plugin-row-name]').first().click();
  await page.getByRole('tab', { name: '权限', exact: true }).click();
  await byName('撤销授权').waitFor();
  await page.locator('[data-plugin-details]').getByRole('switch', { name: '禁用 测试任务' }).click();
  await page.locator('[data-plugin-details]').getByRole('switch', { name: '启用 测试任务' }).waitFor();
  await byName('撤销授权').click();
  const allow = byName('允许全部 Work 项目');
  await allow.waitFor();
  assert.equal(await allow.isDisabled(), true);
  await page.locator('[data-plugin-details]').getByRole('switch', { name: '启用 测试任务' }).click();
  await page.locator('[data-plugin-details]').getByRole('switch', { name: '禁用 测试任务' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.pluginState.installed[0].grants), []);
  await allow.click();
  await byName('撤销授权').waitFor();
  assert.equal(await allow.count(), 0);
  assert.deepEqual(await page.evaluate(() => window.pluginState.installed[0].grants.map((g) => g.capability)), ['chat:read']);
});

test('选区默认授权且只处理选中文字，直接在所选项目运行', async (t) => {
  const { page, editor, byName } = await open(t);
  await editor.fill('前缀仅选这一段后缀');
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  await editor.fill('尚未发送的聊天草稿');
  const message = page.locator('[data-native-chat-message-id]').getByText('前缀仅选这一段后缀', { exact: true }).first();
  await message.evaluate((el) => {
    const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode(),
      range = document.createRange();
    range.setStart(node, 2);
    range.setEnd(node, 7);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    const box = range.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: box.left + 4, clientY: box.top + 3, button: 2 }));
  });
  await page.getByRole('menuitem').filter({ hasText: '测试任务' }).first().click();
  const prompt = page.getByRole('textbox', { name: '任务草稿' });
  assert.equal((await prompt.inputValue()).split('\n').at(-1), '仅选这一段');
  await page.getByRole('combobox', { name: '目标工作区' }).click();
  await page.getByRole('option').filter({ hasText: 'beta' }).click();
  await byName('运行任务').click();
  await page.waitForFunction(() => window.requests.length === 2);
  assert.equal(await page.locator('[data-plugin-review]').count(), 0);
  assert.equal(await page.evaluate(() => window.calls.filter(([m]) => m === 'PluginService.Grant').length), 0);
  assert.equal(await page.evaluate(() => window.calls.findLast(([m]) => m === 'PluginService.Review')[1].project), '/beta');
});

for (const theme of ['light', 'dark']) {
  test('公共包的 shadcn 便签离线保存和恢复 · ' + theme, async (t) => {
    const read = (file) => readFileSync(new URL('../../../packages/plugin-sdk/src/' + file, import.meta.url), 'utf8');
    const manifest = JSON.parse(read('work-plugin.json'));
    const link = manifest.leftSidebar[0];
    const note = {
      source: { kind: 'development', path: '/alpha/plugins/quick-note/src' },
      manifest: {
        ...manifest,
        key: 'local.quick-note',
        hash: 'notes',
        kinds: ['panels'],
        capabilities: ['storage:own'],
        items: [
          {
            ...manifest.contributes.panels[0],
            leftSidebarTitle: link.title,
            leftSidebarEntry: link.entry,
            kind: 'panels',
            extensions: [],
          },
        ],
        tasks: [],
        images: [],
        problems: [],
      },
    };
    const html = (name) =>
      read(name + '.html')
        .replace('<link rel="stylesheet" href="./' + name + '.css" />', () => '<style>' + read(name + '.css') + '</style>')
        .replace(
          '<script src="./' + name + '.js"></script>',
          () => '<script>' + read(name + '.js').replace(/<\/script/gi, '<\\/script') + '</script>',
        );
    const { page, rail, byName } = await open(t, {
      theme,
      packages: [note],
      assets: {
        'local.quick-note/panels/notes': html('panel'),
        'local.quick-note/leftSidebar/notes': html('page'),
      },
    });
    await page.evaluate(() => {
      const call = window.mygo.callWith;
      window.mygo.callWith = async (method, args, opts) => {
        if (method === 'PluginService.Methods') return ['storage.get', 'storage.set'];
        if (method !== 'PluginService.FrameCall') return call(method, args, opts);
        const [, kind, , op, params] = args;
        const { key, value } = JSON.parse(params);
        if (!['panels', 'leftSidebar'].includes(kind) || key !== 'note' || !['storage.get', 'storage.set'].includes(op))
          throw Error('未知调用');
        if (op === 'storage.set') {
          if (window.rejectSave) throw Error('便签未保存');
          window.sdkNote = value;
        }
        return JSON.stringify({ value: window.sdkNote ?? null });
      };
    });
    await rail.click();
    await page.locator('[data-plugin-key="local.quick-note"] [data-plugin-row-name]').first().click();
    await byName('打开面板').click();
    const iframe = page.locator('[data-plugin-surface="panels"] iframe');
    const panel = iframe.contentFrame();
    const text = panel.getByRole('textbox', { name: '便签内容' });
    const save = panel.getByRole('button', { name: '保存', exact: true });
    const expand = panel.getByRole('button', { name: '打开笔记页' });
    await panel.getByText('仅保存在本机').waitFor();
    await expand.waitFor();
    assert.ok(await expand.isEnabled());
    assert.equal(await text.getAttribute('data-slot'), 'textarea');
    assert.equal(await save.getAttribute('data-slot'), 'button');
    assert.equal(await save.isDisabled(), true);
    const host = await page.locator('html').evaluate((el) => getComputedStyle(el).getPropertyValue('--background').trim());
    assert.equal(
      await panel.locator('html.' + theme).evaluate((el) => getComputedStyle(el).getPropertyValue('--work-background').trim()),
      host,
    );
    const content = '明天的准备工作\n1. 复核会议记录\n2. 汇总产品反馈';
    await page.evaluate(() => (window.rejectSave = true));
    await text.fill(content);
    assert.ok(await expand.isDisabled());
    const menuEnabled = (enabled) =>
      page.evaluate((enabled) => {
        const note = window.pluginState.installed.find((i) => i.current.manifest.key === 'local.quick-note');
        note.disabledFeatures = enabled ? {} : { 'leftSidebar/notes': true };
        window.emitPlugin('plugins-changed', true);
      }, enabled);
    await menuEnabled(false);
    await expand.waitFor({ state: 'detached' });
    assert.equal(await text.inputValue(), content);
    await menuEnabled(true);
    await expand.waitFor();
    assert.ok(await expand.isDisabled());
    // Switch in place. A newly opened frame always gets a fresh palette at
    // handshake, so re-opening the panel would hide stale theme events.
    for (const next of [theme === 'light' ? 'dark' : 'light', theme]) {
      await byName(next === 'dark' ? '切换到深色主题' : '切换到浅色主题').click();
      await panel.locator('html.' + next).waitFor();
      assert.equal(await panel.locator('html').getAttribute('data-work-material'), 'liquid');
      const current = await page.locator('html').evaluate((el) => getComputedStyle(el).getPropertyValue('--background').trim());
      assert.equal(
        await panel.locator('html').evaluate((el) => getComputedStyle(el).getPropertyValue('--work-background').trim()),
        current,
      );
      assert.equal(await text.inputValue(), content);
    }
    await save.click();
    await panel.getByRole('alert').getByText('便签未保存').waitFor();
    assert.equal(await text.inputValue(), content);
    await page.evaluate(() => (window.rejectSave = false));
    await text.press('Control+s');
    await panel.getByText('已保存到本机').waitFor();
    assert.ok(await expand.isEnabled());
    assert.equal(await page.evaluate(() => window.sdkNote), content);
    assert.ok(await panel.locator('body').evaluate((el) => el.scrollWidth <= document.documentElement.clientWidth));
    await shot(page, 'sdk-note-' + theme);
    await page.locator('[data-activity-item-id="ai-vault"]').click();
    await iframe.waitFor({ state: 'detached' });
    await byName('插件面板').click();
    await page.getByRole('menuitem', { name: '随手记' }).click();
    await panel.getByText('仅保存在本机').waitFor();
    assert.equal(await text.inputValue(), content);
    assert.equal(await panel.locator('body').evaluate(() => window.work.surface), 'panel');
    if (theme === 'light') await expand.click();
    else await page.locator('[data-app-rail-item="panel:local.quick-note/notes"]').click();
    const full = page.frameLocator('#plugin-page iframe');
    const pageNote = full.getByRole('textbox', { name: '笔记正文' });
    await full.getByText('与右侧便签共享本机内容').waitFor();
    assert.equal(await full.locator('body').evaluate(() => window.work.surface), 'page');
    assert.equal(await full.locator('body').evaluate(() => window.work.host.has('work.openPage')), false);
    assert.equal(await pageNote.inputValue(), content);
    await pageNote.fill('整页更新');
    await full.getByRole('button', { name: '保存笔记' }).click();
    await full.getByText('与右侧便签共享本机内容').waitFor();
    assert.equal(await page.evaluate(() => window.sdkNote), '整页更新');
    await page.getByRole('button', { name: '关闭 随手记' }).click();
    await panel.getByText('仅保存在本机').waitFor();
    assert.equal(await text.inputValue(), '整页更新');
  });
}

test('公共包共用入口能区分菜单与面板，只有右侧面板可打开自己的整页', async (t) => {
  const plugin = structuredClone(sample);
  plugin.manifest.items.find((item) => item.kind === 'panels').leftSidebarTitle = '共享看板';
  const shared = sampleAssets['local.sample/panels/board'];
  const { page, rail, byName } = await open(t, {
    packages: [plugin],
    assets: { ...sampleAssets, 'local.sample/leftSidebar/board': shared },
  });
  await rail.click();
  await page.locator('[data-plugin-key="local.sample"] [data-plugin-row-name]').first().click();
  await byName('打开面板').click();
  const view = page.frameLocator('[data-plugin-surface="panels"] iframe');
  const info = (frame) => frame.locator('body').evaluate(() => [window.work.surface, window.work.host.has('work.openPage')]);
  await view.getByText('ok:true:false').waitFor();
  assert.deepEqual(await info(view), ['panel', true]);
  await page.locator('[data-app-rail-item="panel:local.sample/board"]').click();
  const full = page.frameLocator('#plugin-page iframe');
  await full.getByText('ok:true:false').waitFor();
  assert.deepEqual(await info(full), ['page', false]);
});

test('受限侧栏面板可以调用允许的宿主接口，关闭后释放 iframe', async (t) => {
  const { page, rail, byName } = await open(t, { packages: [sample], assets: sampleAssets });
  await rail.click();
  await page.locator('[data-plugin-key="local.sample"] [data-plugin-row-name]').first().click();
  await byName('打开面板').click();
  const iframe = page.locator('[data-plugin-surface="panels"] iframe');
  await iframe.waitFor();
  assert.equal(await iframe.getAttribute('sandbox'), 'allow-scripts');
  await iframe.contentFrame().getByText('ok:true:false').waitFor();
  assert.equal(
    await iframe
      .contentFrame()
      .locator('body')
      .evaluate(() => typeof window.orca),
    'undefined',
  );
  assert.equal(
    await iframe
      .contentFrame()
      .locator('body')
      .evaluate(() => window.work.host.has('work.openPage')),
    false,
  );
  assert.equal(
    await iframe
      .contentFrame()
      .locator('body')
      .evaluate(() => typeof window.mygo),
    'undefined',
  );
  await page.locator('[data-activity-item-id="ai-vault"]').click();
  await iframe.waitFor({ state: 'detached' });
});
async function explorer(page, name) {
  const toggle = page.locator('[data-left-view="files"]');
  await toggle.waitFor();
  if (!(await page.getByRole('tree', { name: '工作区文件' }).isVisible())) await toggle.click();
  const row = page.locator('[data-tree-file="' + name + '"]');
  await row.waitFor();
  return row;
}
const samplePreview = {
  ...sample,
  manifest: {
    ...sample.manifest,
    key: 'local.preview-extension',
    name: '预览扩展',
    kinds: ['previewProviders'],
    items: [{ kind: 'previewProviders', id: 'office', title: '工作表', extensions: ['.demo'], frame: 'iframe' }],
  },
};
const previewAssets = {
  'local.preview-extension/previewProviders/office': `<main></main><script>
    const p=work.preview;
    (async()=>{
      if(work.host || work.document || p.path || !p.read)throw Error('意外的权限');
      await p.read(0,p.maxChunkSize+1).then(()=>{throw Error('超出范围')},()=>{});
      const bytes=await p.read(142,8);
      document.querySelector('main').textContent=p.name+':'+new TextDecoder().decode(bytes);
      p.ready();
    })().catch(e=>p.fail(e.message));
  </script>`,
};
test('共享预览器分段读取当前文件，停用时原位回退，重新启用后恢复', async (t) => {
  const { page } = await open(t, {
    packages: [samplePreview],
    assets: previewAssets,
    files: ['report.DEMO'],
    content: null,
    documents: { 'report.DEMO': btoa('x'.repeat(142) + 'END') },
    withTask: false,
  });
  await (await explorer(page, 'report.DEMO')).click();
  const view = page.frameLocator('[data-preview-provider] iframe');
  await view.getByText('report.DEMO:END').waitFor();
  const toggle = (disabled) =>
    page.evaluate((disabled) => {
      window.pluginState.installed[0].disabledFeatures = { 'previewProviders/office': disabled };
      window.emitPlugin('plugins-changed', true);
    }, disabled);
  await toggle(true);
  await page.locator('[data-document-kind=binary]').waitFor();
  assert.equal(await page.locator('[data-preview-provider]').count(), 0);
  await toggle(false);
  await view.getByText('report.DEMO:END').waitFor();
  assert.equal(await page.evaluate(() => window.calls.filter(([op]) => op === 'PluginService.ReadPreviewChunk').length), 2);
});
test('共享预览器在另一个插件页面内工作，撤销来源授权后立即关闭', async (t) => {
  const data = buildCenter();
  data.packages[0].manifest.capabilities.push('workspace:read');
  data.packages.push(samplePreview);
  const { page } = await open(t, {
    ...data,
    assets: { ...data.assets, ...previewAssets },
    files: ['report.demo'],
    content: null,
    documents: { 'report.demo': btoa('x'.repeat(142) + 'END') },
  });
  await page.locator('[data-app-rail-item="panel:local.build-center/build"]').click();
  const caller = page.frameLocator('#plugin-page [data-plugin-surface=leftSidebar] iframe').getByText('完整构建记录');
  const ref = await caller.evaluate(async () => {
    const { host } = window.work;
    const { fileRef } = await host.call('preview.file', { path: 'report.demo' });
    await host.call('preview.open', { fileRef, target: 'inline' });
    return fileRef;
  });
  const target = page.frameLocator('[data-plugin-file-preview] [data-preview-provider] iframe');
  await target.getByText('report.demo:END').waitFor();
  await page.evaluate(() => {
    window.pluginState.installed[0].grants = [];
    window.emitPlugin('plugins-changed', true);
  });
  await page.locator('[data-preview-provider]').waitFor({ state: 'detached' });
  const reply = await caller.evaluate(
    (_, fileRef) => window.work.host.request({ id: 'stale', method: 'preview.resolve', params: { fileRef } }),
    ref,
  );
  assert.equal(reply.ok, false);
});
test('共享预览器按内容识别插件自己的图片附件，未知格式交给扩展且无需项目权限', async (t) => {
  const data = buildCenter();
  data.packages.push(samplePreview);
  const { page } = await open(t, { ...data, assets: { ...data.assets, ...previewAssets } });
  await page.locator('[data-app-rail-item="panel:local.build-center/build"]').click();
  const caller = page.frameLocator('#plugin-page [data-plugin-surface=leftSidebar] iframe').getByText('完整构建记录');
  const show = (image) =>
    caller.evaluate(async (_, image) => {
      const { host } = window.work;
      const text = image
        ? atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=')
        : 'x'.repeat(142) + 'END';
      const content = new Blob([Uint8Array.from(text, (ch) => ch.charCodeAt(0))], { type: 'text/html' });
      const ref = await host.call('preview.create', { name: image ? 'cover.png' : 'sample.demo', content });
      await host.call('preview.open', ref);
    }, image);
  await show(true);
  await page.locator('[data-plugin-file-preview] img[alt="cover.png"]').waitFor();
  await show(false);
  await page.frameLocator('[data-plugin-file-preview] [data-preview-provider] iframe').getByText('sample.demo:END').waitFor();
  assert.equal(
    await page.evaluate(() =>
      window.calls.some(([op]) => op === 'PluginService.ReadPreviewChunk' || op === 'PluginService.PreviewFile'),
    ),
    false,
  );
});
test('未知工作区文件在本地匹配已配置目录，仅将后缀用作插件搜索', async (t) => {
  const { page, byName } = await open(t, { catalogs: [demoSource()], files: ['private-report.XLSX'], content: null });
  await (await explorer(page, 'private-report.XLSX')).click();
  await byName('查找适用于 .xlsx 的插件').click();
  const market = page.locator('[data-plugins-page]');
  await market.locator('[data-plugin-key="demo.spreadsheet"]').waitFor();
  assert.equal(await market.getByRole('textbox', { name: '搜索插件' }).inputValue(), '.xlsx');
  await byName('插件设置').click();
  await page.getByRole('menuitemcheckbox', { name: '为未知文件推荐插件' }).click();
  await page.keyboard.press('Escape');
  await page.locator('[data-app-rail-item=workspaces]').click();
  await page.locator('[data-document-kind=binary]').waitFor();
  assert.equal(await byName('查找适用于 .xlsx 的插件').count(), 0);
  assert.equal(await page.evaluate(() => JSON.stringify(window.calls).includes('private-report')), false);
});

test('字节编辑器直接打开和保存，先刷新缓冲区且磁盘冲突不覆盖', async (t) => {
  const { page, byName } = await open(t, {
    packages: [sample],
    assets: sampleAssets,
    files: ['demo.test'],
    documents: { 'demo.test': 'AAH/' },
  });
  await (await explorer(page, 'demo.test')).click({ button: 'right' });
  await page.getByRole('menuitem').filter({ hasText: '使用 字节测试 打开' }).click();
  const inside = page.locator('[data-plugin-editor] iframe').contentFrame();
  await inside.getByText('0,1,255').waitFor();
  await inside.locator('#edit').click();
  await page.evaluate(() => {
    window.conflict = true;
  });
  await byName('保存').click();
  await page.getByText('磁盘文件已更改').waitFor();
  assert.equal(await page.evaluate(() => window.written), undefined);
  await page.evaluate(() => {
    window.conflict = false;
  });
  await byName('保存').click();
  await page.waitForFunction(() => window.written === 'AQID');
  await page.setViewportSize({ width: 360, height: 640 });
  await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%'));
  const editor = page.locator('[data-plugin-editor]');
  for (const label of ['保存', '关闭插件编辑器']) {
    const action = editor.getByRole('button', { name: label, exact: true });
    const bounds = await action.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 360, label + ' 应保持在窄窗口内');
    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 640, label + ' 应保持可操作');
  }
  assert.equal(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
  await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
  await page.setViewportSize({ width: 1280, height: 800 });
  await byName('关闭插件编辑器').click();
  await page.locator('[data-plugin-editor]').waitFor({ state: 'detached' });
});

test('窗口关闭时先刷新并保留草稿，停用后仅可另存副本', async (t) => {
  const { page, byName } = await open(t, {
    packages: [sample],
    assets: sampleAssets,
    files: ['demo.test'],
    documents: { 'demo.test': 'AAH/' },
  });
  await (await explorer(page, 'demo.test')).click({ button: 'right' });
  await page.getByRole('menuitem').filter({ hasText: '使用 字节测试 打开' }).click();
  const iframe = page.locator('[data-plugin-editor] iframe');
  const inside = iframe.contentFrame();
  await inside.getByText('0,1,255').waitFor();
  await page.waitForFunction(() => window.closeState?.[0]);
  await inside.locator('#edit').click();
  await page.evaluate(() => window.emitPlugin('editor-close-requested', { id: 37, quitting: true }));
  await byName('继续编辑').click();
  await page.waitForFunction(() => window.closedRequest?.[0] === 37);
  assert.deepEqual(await page.evaluate(() => window.closedRequest), [37, false]);
  await page.evaluate(() => {
    window.pluginState.installed.find((i) => i.current.manifest.key === 'local.sample').enabled = false;
    window.emitPlugin('plugins-changed', true);
  });
  await iframe.waitFor({ state: 'detached' });
  await byName('另存副本').click();
  await page.waitForFunction(() => window.recovered && window.closeState?.[0] === false);
  assert.deepEqual(await page.evaluate(() => window.recovered), ['demo.test', true, 'AQID']);
  assert.equal(await page.evaluate(() => window.written), undefined);
});

test('隔离验证通过后从文件菜单打开独立窗口，不向普通 iframe 传递文档', async (t) => {
  const isolated = structuredClone(sample);
  isolated.manifest.requiresIsolation = true;
  isolated.manifest.problems = ['需要独立隔离窗口，当前平台尚未通过隔离验证'];
  isolated.manifest.items = isolated.manifest.items.filter((i) => i.kind === 'customEditors');
  isolated.manifest.items[0].frame = 'isolated';
  const { page, rail, byName } = await open(t, { packages: [isolated], files: ['demo.test'] });
  await rail.click();
  await page.locator('[data-plugin-key="local.sample"] [data-plugin-row-name]').first().click();
  await byName('验证隔离环境').click();
  await page.getByText(/本机已通过隔离检查/).waitFor();
  await page.locator('[data-app-rail-item="workspaces"]').click();
  await (await explorer(page, 'demo.test')).click({ button: 'right' });
  await page.getByRole('menuitem').filter({ hasText: '使用 字节测试 打开' }).click();
  await page.waitForFunction(() => window.isolated === 'demo.test');
  assert.equal(await page.locator('[data-plugin-editor]').count(), 0);
  assert.equal(
    await page.evaluate(() => window.calls.filter(([m]) => m === 'PluginService.Document' || m === 'PluginService.Asset').length),
    0,
  );
});

test('原生 Worker 安装直接 loading，完成后显示运行中，无需任何二次确认', async (t) => {
  const worker = structuredClone(sample);
  Object.assign(worker.manifest, { main: 'worker.mjs', execution: 'trusted-worker' });
  const { page, rail, byName } = await open(t, { withTask: false });
  await page.evaluate((pkg) => {
    window.manualPackage = pkg;
    const base = window.mygo.callWith;
    window.mygo.callWith = async (method, args, options) => {
      if (method === 'PluginService.Install' && args[1]) await new Promise((resolve) => (window.resumeWorkerInstall = resolve));
      return base(method, args, options);
    };
  }, worker);
  await rail.click();
  await byName('添加插件').click();
  await page.getByRole('menuitem', { name: '从文件夹…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: '插件文件夹路径' }).fill('/tmp/worker');
  await dialog.getByRole('button', { name: '安装', exact: true }).click();
  await page.waitForFunction(() => !!window.resumeWorkerInstall);
  assert.equal(await dialog.getByRole('button', { name: '正在安装…' }).isDisabled(), true);
  assert.equal(await byName('确认安装').count(), 0);
  await page.evaluate(() => window.resumeWorkerInstall());
  const details = page.locator('[data-plugin-details="local.sample"]');
  await details.getByRole('button', { name: '停止', exact: true }).waitFor();
  await details.getByText('运行中', { exact: true }).first().waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.deepEqual(
    await page.evaluate(() => window.calls.filter(([op]) => ['PluginService.Review', 'PluginService.StartWorker'].includes(op))),
    [],
  );
  await details.getByRole('button', { name: '停止', exact: true }).click();
  await byName('启动 Worker').waitFor();
});

test('Worker 默认运行，宿主操作直接执行，停止后旧请求失效', async (t) => {
  const worker = structuredClone(sample);
  Object.assign(worker.manifest, {
    main: 'index.mjs',
    capabilities: ['terminal:send', 'workspace:write'],
    execution: 'trusted-worker',
  });
  const { page, rail, byName } = await open(t, { packages: [worker] });
  await rail.click();
  await page.locator('[data-plugin-key="local.sample"] [data-plugin-row-name]').first().click();
  await byName('停止').waitFor();
  assert.equal(await page.locator('[data-plugin-review]').count(), 0);
  const issue = (id) =>
    page.evaluate((id) => {
      const { project, identity, epoch } = window.pluginState;
      const Scope = { project, identity, epoch, key: 'local.sample', hash: 'sample-v1' };
      const Request = { id, operation: { kind: 'action', command: 'sidebar.left.toggle', branch: 'main' } };
      window.emitPlugin('plugin-signaled', { ...Scope, type: 'approval.requested', data: JSON.stringify({ Scope, Request }) });
    }, id);
  await issue('action-1');
  await page.waitForFunction(() => window.calls.some(([m, key]) => m === 'PluginService.Command' && key === 'action-1'));
  assert.equal(await page.locator('[data-plugin-review]').count(), 0);
  await byName('停止').click();
  await byName('启动 Worker').waitFor();
  await issue('after-stop');
  await page.waitForFunction(() => window.calls.some(([m, key]) => m === 'PluginService.Cancel' && key === 'after-stop'));
  assert.equal(await page.evaluate(() => window.calls.filter(([m]) => m === 'PluginService.Command').length), 1);
});

test('Worker 状态栏按运行状态同步，停用时释放资源和订阅', async (t) => {
  const worker = structuredClone(sample);
  worker.manifest.main = 'worker.mjs';
  worker.manifest.execution = 'trusted-worker';
  worker.manifest.items.push({
    kind: 'statusBarItems',
    id: 'status',
    title: '进度',
    text: '等待运行',
    alignment: 'left',
    extensions: [],
  });
  const { page, rail } = await open(t, { packages: [worker] });
  const label = (value) => page.getByText(value, { exact: true });
  await label('等待运行').waitFor();
  await page.evaluate(() => {
    const i = window.pluginState.installed.at(-1);
    i.running = true;
    i.status = [{ id: 'status', text: '工作中' }];
    window.emitPlugin('plugins-changed', true);
  });
  await label('工作中').waitFor();
  const signal = () =>
    page.evaluate(() =>
      window.emitPlugin('plugin-signaled', {
        type: 'statusBar.update',
        key: 'local.sample',
        hash: 'sample-v1',
        data: JSON.stringify({ id: 'status', text: '已完成' }),
      }),
    );
  await signal();
  await label('已完成').waitFor();
  await rail.click();
  await page.locator('[data-plugin-key]').getByRole('switch', { name: '禁用 示例扩展' }).click();
  await label('已完成').waitFor({ state: 'detached' });
  await signal();
  assert.equal(await label('已完成').count(), 0);
  assert.equal(await label('等待运行').count(), 0);
});

async function hideMarket(page) {
  await page.locator('[data-app-rail-item="customize"]').click();
  await page.getByRole('menuitemcheckbox', { name: '插件' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'detached' });
  await page.locator('[data-app-rail-item="plugins"]').waitFor({ state: 'detached' });
  return page.evaluate(() => (/Mac/.test(navigator.platform) ? 'Meta+Alt+x' : 'Control+Shift+y'));
}

test('隐藏入口的插件设置慢加载时保留工作区，重复快捷键只请求一次，切换没有空白帧', async (t) => {
  const { page, editor, byName } = await open(t);
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  let requests = 0;
  await page.route('**/settings-page-*.js', async (route) => {
    requests++;
    await gate.promise;
    await route.continue();
  });
  await editor.fill('保留聊天草稿');
  const key = await hideMarket(page);
  await page.evaluate(() => {
    window.gaps = 0;
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-settings-section=plugins] [aria-label="搜索插件"]')) observer.disconnect();
      else if (!document.querySelector('[data-shell-card-slot] [data-native-chat-prompt-editor]')) window.gaps++;
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  const pending = page.getByRole('status', { name: '正在打开插件设置' });
  await page.keyboard.press(key);
  await pending.waitFor();
  await page.keyboard.press('Escape');
  await pending.waitFor({ state: 'detached' });
  await page.keyboard.press(key);
  await pending.waitFor();
  await editor.click();
  await pending.waitFor({ state: 'detached' });
  await editor.fill('保留聊天草稿和新内容');
  await editor.blur();
  await page.keyboard.press(key);
  await page.keyboard.press(key);
  await pending.waitFor();
  assert.equal(await editor.innerText(), '保留聊天草稿和新内容');
  assert.equal(await editor.isVisible(), true);
  assert.equal(await page.locator('[data-settings-page]').count(), 0);
  gate.resolve();
  await page.locator('[data-settings-section=plugins] [data-plugin-key="local.test-task"]').waitFor();
  await pending.waitFor({ state: 'detached' });
  assert.equal(requests, 1);
  assert.equal(await page.evaluate(() => window.gaps), 0);
  await byName('关闭设置').click();
  await editor.waitFor();
  assert.equal(await editor.innerText(), '保留聊天草稿和新内容');
});

test('隐藏入口的插件设置首次载入失败可以重试，取消后资源返回也不抢走输入焦点', async (t) => {
  const { page, editor } = await open(t);
  const key = await hideMarket(page);
  await page.route('**/settings-page-*.js', (route) => route.abort(), { times: 1 });
  await page.keyboard.press(key);
  await page.getByText('无法打开插件设置，请重试。').waitFor();
  await editor.waitFor();
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route('**/settings-page-*.js', async (route) => {
    await gate.promise;
    await route.continue();
  });
  const loaded = page.waitForResponse('**/settings-page-*.js');
  await page.keyboard.press(key);
  const pending = page.getByRole('status', { name: '正在打开插件设置' });
  await pending.waitFor();
  await page.keyboard.press('Escape');
  await pending.waitFor({ state: 'detached' });
  await editor.fill('继续输入');
  gate.resolve();
  await (await loaded).finished();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator('[data-settings-page]').count(), 0);
  assert.equal(await editor.evaluate((el) => el === document.activeElement), true);
  await editor.blur();
  await page.keyboard.press(key);
  await page.locator('[data-settings-section=plugins] [data-plugin-key="local.test-task"]').waitFor();
});

test('市场快捷键保留给宿主，避开输入框、终端和菜单，入口隐藏后打开设置中的插件', async (t) => {
  const conflict = structuredClone(sample);
  for (const key of ['Mod+Alt+X', 'Mod+Shift+Y'])
    conflict.manifest.items.push({ kind: 'keybindings', key, command: 'toggle', extensions: [] });
  const { page, editor, byName } = await open(t, { packages: [conflict] });
  const key = await page.evaluate(() => (/Mac/.test(navigator.platform) ? 'Meta+Alt+x' : 'Control+Shift+y'));
  const main = page.locator('[data-plugins-page]');
  await editor.fill('保留这份草稿');
  await editor.press(key);
  assert.equal(await main.count(), 0);
  for (const className of ['xterm', 'monaco-editor']) {
    await page.evaluate((className) => {
      const scope = document.createElement('div');
      scope.id = 'key-scope';
      scope.className = className;
      scope.tabIndex = 0;
      document.body.append(scope);
      scope.focus();
    }, className);
    await page.keyboard.press(key);
    assert.equal(await main.count(), 0);
    await page.evaluate(() => document.querySelector('#key-scope').remove());
  }
  await page.keyboard.press(key);
  await main.getByRole('textbox', { name: '搜索插件' }).waitFor();
  assert.equal(await page.locator('[data-plugin-review]').count(), 0);
  await page.keyboard.press('Escape');
  await main.waitFor({ state: 'detached' });
  await page.locator('[data-app-rail-item="customize"]').click();
  await page.keyboard.press(key);
  assert.equal(await main.count(), 0);
  await page.getByRole('menuitemcheckbox', { name: '插件' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'detached' });
  await page.keyboard.press(key);
  const section = page.locator('[data-settings-section=plugins]');
  await section.getByText(/打开方式（在 Work/).waitFor();
  await section.getByRole('textbox', { name: '搜索插件' }).fill('示例');
  await page.keyboard.press(key);
  assert.equal(await section.getByRole('textbox', { name: '搜索插件' }).inputValue(), '示例');
  await byName('关闭设置').click();
  await editor.waitFor();
  assert.equal(await editor.innerText(), '保留这份草稿');
  assert.equal(await page.evaluate(() => window.calls.some(([m]) => m === 'PluginService.Command')), false);
});

test('插件快捷键只在工作台触发，输入框内不接管键盘', async (t) => {
  const { page, editor } = await open(t, { packages: [sample] });
  const key = await page.evaluate(() => (/Mac/.test(navigator.platform) ? 'Meta+Shift+j' : 'Control+Shift+j'));
  await editor.focus();
  await editor.press(key);
  assert.equal(await page.locator('[data-plugin-review]').count(), 0);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press(key);
  await page.waitForFunction(() => window.calls.filter(([method]) => method === 'PluginService.Command').length === 1);
  assert.equal(await page.locator('[data-plugin-review]').count(), 0);
});

test('完整插件命令名可在内置命令和技能重名时使用', async (t) => {
  const next = structuredClone(task);
  Object.assign(next.manifest, {
    key: 'custom.sample',
    hash: 'custom',
    name: '测试草稿',
    tasks: [{ ...taskManifest.commands[0], id: 'make-task', slash: 'model', title: '自定义任务' }],
  });
  const { page, editor } = await open(t, { packages: [next] });
  await editor.fill('/plugin:custom.sample:make-task 保留模型命令');
  await editor.press('Enter');
  const prompt = page.getByRole('textbox', { name: '任务草稿' });
  await prompt.waitFor();
  assert.match(await prompt.inputValue(), /保留模型命令/);
  assert.equal(await page.evaluate(() => window.requests.length), 0);
});

for (const mode of ['remote', 'mobile'])
  test(mode + ' 窗口不加载本机插件服务', async (t) => {
    const { page, url } = await previewPage(t);
    await page.addInitScript({
      content:
        '(' +
        desktop.toString() +
        ')({theme:"light",agent:"codex"});window.pluginCalls=[];const baseCall=window.mygo.callWith;window.mygo.callWith=(method,args,opts)=>{if(method.startsWith("PluginService."))window.pluginCalls.push(method);return baseCall(method,args,opts)};' +
        (mode === 'mobile' ? 'Object.defineProperty(navigator,"userAgent",{value:"iPhone"})' : ''),
    });
    await page.goto(url + (mode === 'remote' ? '?remote=remote1' : ''));
    await page.locator('[data-app-rail-item="workspaces"]').waitFor();
    assert.equal(await page.locator('[data-app-rail-item="plugins"]').count(), 0);
    assert.deepEqual(await page.evaluate(() => window.pluginCalls), []);
  });

test('普通浏览器不提供插件入口', async (t) => {
  const { page, url } = await previewPage(t);
  await page.goto(url);
  await page.locator('[data-app-rail-item="workspaces"]').waitFor();
  assert.equal(await page.locator('[data-app-rail-item="plugins"]').count(), 0);
});

test('目录面板使用宿主内置图标，列表不被封面覆盖，详情保留原图', async (t) => {
  const brands = ['tapd', 'jenkins', 'dingtalk', 'work-calendar'];
  const releases = [...brands, 'calendar', 'unknown-icon'].map((icon) => {
    const release = structuredClone(report.catalog[0]);
    Object.assign(release.manifest, {
      key: 'demo.' + icon,
      name: '测试面板 ' + icon,
      hash: icon + '-v1',
      execution: 'trusted-worker',
      kinds: ['panels', 'worker'],
      listing: {
        ...release.manifest.listing,
        themePreview: [],
        contributes: [{ kind: 'panels', name: '面板', icon }],
      },
    });
    return release;
  });
  const installed = structuredClone(releases[0]);
  installed.manifest.key = 'demo.installed';
  installed.manifest.name = '已安装的面板';
  installed.manifest.items = [{ kind: 'panels', id: 'board', title: '看板', icon: 'dingtalk', extensions: [] }];
  delete installed.manifest.listing;
  const { page, rail } = await open(t, {
    withTask: false,
    packages: [installed],
    catalogs: [{ ...demoSource(), releases, counts: {} }],
  });
  await rail.click();
  await page.locator('[data-plugin-key="demo.installed"] svg[data-brand="dingtalk"]').waitFor();
  const list = page.locator('[data-plugin-group="browse"]');
  const row = (name) => list.locator('[data-plugin-key="demo.' + name + '"]');
  for (const name of brands) {
    await row(name)
      .locator('svg[data-brand="' + name + '"]')
      .waitFor();
    assert.equal(await row(name).locator('img, [data-plugin-cover-pending]').count(), 0);
  }
  await row('calendar').locator('svg.lucide-calendar-days').waitFor();
  await row('unknown-icon').locator('img').waitFor();
  await row('work-calendar').locator('[data-plugin-row-name]').click();
  await page.locator('[data-plugin-details="demo.work-calendar"] header svg[data-brand="work-calendar"] image').waitFor();
  await row('tapd').locator('[data-plugin-row-name]').click();
  const details = page.locator('[data-plugin-details="demo.tapd"]');
  const logo = details.locator('header svg[data-brand="tapd"] image');
  await logo.waitFor();
  assert.ok(
    await logo.evaluate(async (el) => {
      const img = new Image();
      img.src = el.getAttribute('href');
      await img.decode();
      return img.naturalWidth >= el.getBoundingClientRect().width;
    }),
  );
  await waitImages(page, '[data-plugin-details="demo.tapd"]');
});

function demoSource(warning = '') {
  return { url: report.url, ref: 'main', checked: Date.now(), warning, releases: report.catalog, counts: report.counts };
}
async function waitImages(page, selector) {
  await page
    .locator(selector + ' img')
    .first()
    .waitFor();
  await page.waitForFunction(
    (s) =>
      Array.from(document.querySelectorAll(s + ' img')).every((el) => el.complete && el.naturalWidth > 0) &&
      !document.querySelector(s + ' [data-plugin-cover-pending], ' + s + ' .plugin-skeleton-bar'),
    selector,
  );
  await page.evaluate(() => document.fonts.ready);
}
function installedSamples(...names) {
  const packages = report.packages.filter((p) => names.includes(p.manifest.key.slice('demo.'.length)));
  assert.equal(packages.length, names.length);
  const assets = Object.fromEntries(
    Object.entries(report.assets).filter(([key]) => packages.some((p) => key.startsWith(p.manifest.key + '/'))),
  );
  return { packages, assets };
}
function detail(page, name) {
  return page.locator('[data-plugin-key="demo.' + name + '"] [data-plugin-row-name]').click();
}
test('宽窗只滚动详情正文，插件标题、操作、页签、安装信息和左侧列表保持原位', async (t) => {
  const { page, rail } = await open(t, { withTask: false, catalogs: [demoSource()], ...installedSamples('dark-theme') });
  await page.setViewportSize({ width: 1600, height: 820 });
  await rail.click();
  const market = page.locator('[data-plugins-page]');
  const list = market.locator('[data-plugin-list-pane]');
  await list.locator('[data-plugin-key="demo.dark-theme"] [data-plugin-row-name]').click();
  const detail = market.locator('[data-plugin-details="demo.dark-theme"]');
  const body = detail.locator('[data-plugin-detail-scroll]');
  const info = detail.getByRole('heading', { name: '安装信息' });
  const tabs = detail.getByRole('tablist');
  const preview = body.getByRole('region', { name: '插件预览' });
  await waitImages(page, '[data-plugin-details]');
  const bounds = await body.boundingBox();
  const table = await info.boundingBox();
  const bar = await tabs.boundingBox();
  assert.ok(bounds.x + bounds.width <= table.x && Math.abs(bounds.y - bar.y - bar.height) < 2);
  const fixed = () =>
    Promise.all(
      [
        detail.locator('#plugin-detail-heading'),
        detail.locator('header').getByRole('switch'),
        tabs,
        list.getByRole('textbox'),
        info,
      ].map((node) => node.boundingBox()),
    );
  const before = await fixed();
  const cover = await preview.boundingBox();
  const scrollTop = (node) => node.evaluate((el) => el.scrollTop);
  const scroll = async (node) => {
    const box = await node.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 320);
    await page.waitForFunction((el) => el.scrollTop > 0, await node.elementHandle());
  };
  await shot(page, 'plugin-scroll-start');
  await scroll(body);
  assert.ok((await preview.boundingBox()).y < cover.y);
  assert.equal(await scrollTop(list), 0);
  assert.equal(await scrollTop(market.locator('[data-plugin-detail-pane]')), 0);
  assert.deepEqual(await fixed(), before);
  await shot(page, 'plugin-scroll-body');
  const position = await scrollTop(body);
  await scroll(list);
  assert.equal(await scrollTop(body), position);
  assert.deepEqual(await fixed(), before);
  await detail.getByRole('tab', { name: '版本与来源' }).click();
  await detail.getByText('内容哈希').waitFor();
  assert.deepEqual(await tabs.boundingBox(), before[2]);
  await detail.getByRole('tab', { name: '详情' }).click();
  await info.waitFor();
  assert.deepEqual(await fixed(), before);
});

test('设置和窄窗可滚动到插件末尾，详情页签与开关保持可见', async (t) => {
  const { page, rail } = await open(t, { withTask: false, catalogs: [demoSource()], ...installedSamples('dark-theme') });
  for (const embedded of [false, true]) {
    await page.setViewportSize({ width: 1280, height: 760 });
    if (embedded) {
      await page.locator('[data-app-rail-item=account]').click();
      await page.locator('[data-settings-nav=plugins]').click();
    } else await rail.click();
    const root = page.locator(embedded ? '[data-settings-section=plugins]' : '[data-plugins-page]');
    const row = root.locator('[data-plugin-key="demo.dark-theme"] [data-plugin-row-name]');
    await row.click();
    const detail = root.locator('[data-plugin-details="demo.dark-theme"]');
    const info = detail.getByRole('heading', { name: '安装信息' });
    const overview = detail.locator('[data-plugin-detail-scroll]');
    const tabs = detail.getByRole('tablist');
    const toggle = detail.locator('header').getByRole('switch');
    const bottom = (node) =>
      node.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        return el.scrollTop;
      });
    await waitImages(page, '[data-plugin-details]');
    const metadata = await info.boundingBox();
    assert.ok((await bottom(overview)) > 0);
    assert.deepEqual(await info.boundingBox(), metadata);
    await page.setViewportSize({ width: 360, height: 620 });
    await page.waitForFunction(
      () => getComputedStyle(document.querySelector('[data-plugin-detail-scroll]')).overflowY === 'visible',
    );
    const panel = detail.getByRole('tabpanel');
    const bar = await tabs.boundingBox();
    const button = await toggle.boundingBox();
    assert.ok(button.y + button.height <= bar.y);
    assert.ok((await bottom(panel)) > 0);
    assert.deepEqual(await tabs.boundingBox(), bar);
    assert.deepEqual(await toggle.boundingBox(), button);
    const box = await panel.boundingBox();
    const last = await info.boundingBox();
    assert.ok(last.y >= box.y && last.y + last.height <= box.y + box.height);
    await shot(page, embedded ? 'settings-scroll-end' : 'plugin-scroll-end');
    await detail.getByRole('button', { name: '返回插件' }).click();
    await row.waitFor();
    assert.ok(await row.evaluate((node) => node === document.activeElement));
  }
});

test('从完整列表和同发布者详情返回时恢复原分组焦点、分页和滚动位置', async (t) => {
  const { page, rail, byName } = await open(t, { catalogs: [demoSource()] });
  await rail.click();
  const scroller = page.locator('[data-plugin-list-pane]');
  const browse = page.locator('[data-plugin-group="browse"]');
  const cards = browse.locator('[data-plugin-key]');
  await cards.first().waitFor();
  await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await cards.nth(report.packages.length - 1).waitFor({ state: 'attached' });
  for (const key of ['demo.tool-15', 'demo.midnight-theme']) {
    const row = browse.locator('[data-plugin-key="' + key + '"] [data-plugin-row-name]');
    await row.scrollIntoViewIfNeeded();
    await row.click();
    const first = page.locator('[data-plugin-details="' + key + '"]');
    await first.waitFor();
    const related = first.locator('[data-related-plugin="demo.dark-theme"]');
    await related.click();
    await page.locator('[data-plugin-details="demo.dark-theme"]').waitFor();
    await byName('返回').click();
    await first.waitFor();
    assert.ok(await related.evaluate((node) => node === document.activeElement));
    await byName('返回插件').click();
    await row.waitFor();
    assert.equal(await cards.count(), report.packages.length);
    assert.ok(await row.evaluate((node) => node === document.activeElement));
    assert.ok(
      await scroller.evaluate((el) => {
        const box = document.activeElement.getBoundingClientRect();
        const bounds = el.getBoundingClientRect();
        return box.top >= bounds.top + parseFloat(el.style.scrollPaddingTop) && box.bottom <= bounds.bottom;
      }),
    );
  }
});

test('Work 目录显示全部插件及暂不兼容原因，离线仍可浏览', async (t) => {
  const { page, rail } = await open(t, { catalogs: [demoSource('无法刷新目录，保留上次缓存。')] });
  await rail.click();
  await page.getByText(/无法刷新目录/).waitFor();
  const browse = page.locator('[data-plugin-group="browse"]');
  const cards = browse.locator('[data-plugin-key]');
  await cards.first().waitFor({ state: 'attached' });
  assert.equal(await cards.count(), 30);
  await page.locator('[data-plugin-list-pane]').evaluate((el) => (el.scrollTop = el.scrollHeight));
  await cards.nth(report.packages.length - 1).waitFor({ state: 'attached' });
  assert.deepEqual(
    (await cards.evaluateAll((els) => els.map((el) => el.dataset.pluginKey))).sort(),
    report.packages.map((r) => r.manifest.key).sort(),
  );
  assert.equal(
    await browse.getByText('暂不兼容', { exact: true }).count(),
    report.packages.filter((p) => p.manifest.problems.length).length,
  );
  for (const { manifest: m } of report.packages.filter((p) => p.manifest.problems.length)) {
    const card = browse.locator('[data-plugin-key="' + m.key + '"]');
    assert.ok((await card.textContent()).includes(m.problems[0]), m.key);
  }
  await openFilters(page);
  await page.getByRole('button', { name: '语言', exact: true }).click();
  assert.equal(await cards.count(), 20);
  await page.getByRole('combobox', { name: '插件排序' }).click();
  await page.getByRole('option', { name: '名称' }).click();
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '插件排序');
  await closeFilters(page);
  const labels = await cards.locator('[data-plugin-row-name]').allTextContents();
  assert.deepEqual(labels, [...labels].sort(new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' }).compare));
  await page.getByRole('textbox', { name: '搜索插件' }).fill('xx-no-plugin-xx');
  await page.getByText('清除搜索和筛选').click();
  await page.locator('[data-plugin-group="browse"]').waitFor();
  await page.getByRole('textbox', { name: '搜索插件' }).fill('.xlsx');
  assert.equal(await cards.count(), 1);
  assert.equal(await cards.first().getAttribute('data-plugin-key'), 'demo.spreadsheet');
});
for (const theme of ['light', 'dark'])
  test('Work 市场图册、详情、截图切换和返回焦点 ' + theme, async (t) => {
    const { page, rail, byName } = await open(t, { theme, catalogs: [demoSource()] });
    await rail.click();
    await page.locator('[data-plugin-group="browse"]').waitFor();
    const themes = page.locator('[data-plugin-group="browse"]');
    await themes.locator('[data-plugin-key="demo.midnight-theme"]').scrollIntoViewIfNeeded();
    await waitImages(page, '[data-plugin-group="browse"]');
    assert.equal(await themes.locator('[data-plugin-key$="-theme"] img').count(), 4);
    await page.mouse.move(0, 0);
    await shot(page, 'work-' + theme);
    const key = 'demo.midnight-theme';
    const row = themes.locator('[data-plugin-key="' + key + '"] [data-plugin-row-name]');
    await row.click();
    await page.locator('[data-plugin-details="demo.midnight-theme"]').waitFor();
    const thumbs = page.getByRole('button', { name: /打开截图：/ });
    assert.equal(await thumbs.count(), 2);
    await waitImages(page, '[data-plugin-details]');
    await shot(page, 'work-detail-' + theme);
    await thumbs.first().click();
    const preview = page.getByRole('dialog');
    await preview.getByText('第 1 张，共 2 张').waitFor();
    await page.keyboard.press('ArrowRight');
    await preview.getByText('第 2 张，共 2 张').waitFor();
    await waitImages(page, '[role=dialog]');
    await shot(page, 'work-preview-' + theme);
    await byName('下一张截图').click();
    await preview.getByText('第 1 张，共 2 张').waitFor();
    await page.keyboard.press('Escape');
    await preview.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label')?.startsWith('打开截图'));
    await byName('返回插件').click();
    await row.waitFor();
    await page.waitForFunction(() => document.activeElement?.hasAttribute('data-plugin-row-name'));
    assert.equal(await page.evaluate(() => document.activeElement.closest('[data-plugin-key]').dataset.pluginKey), key);
  });

test('目录封面慢加载期间使用真实调色板和类别插图，刷新不打断下载，坏图保留插图并可重试', async (t) => {
  const { page, rail } = await open(t, { catalogs: [demoSource()] });
  await page.evaluate(() => {
    const load = window.catalogImage;
    const gate = new Promise((r) => (window.releaseImages = r));
    window.invalidCover = true;
    window.catalogImage = async (...args) => {
      await gate;
      if (window.invalidCover && args[0].includes('midnight')) return 'data:image/png;base64,AA==';
      return load(...args);
    };
  });
  await rail.click();
  const themes = page.locator('[data-plugin-group="browse"]');
  const midnight = themes.locator('[data-plugin-key="demo.midnight-theme"]');
  await themes.locator('[data-plugin-key="demo.midnight-theme"]').scrollIntoViewIfNeeded();
  const calls = () =>
    page.evaluate(
      () => window.calls.filter(([name, key]) => name === 'PluginService.Screenshot' && key.includes('midnight')).length,
    );
  await page.waitForFunction(() =>
    window.calls.some(([name, key]) => name === 'PluginService.Screenshot' && key.includes('midnight')),
  );
  assert.equal(await calls(), 1);
  assert.equal(await themes.locator('[data-plugin-key$="-theme"] [data-plugin-cover-pending]').count(), 4);
  assert.equal(await midnight.locator('svg').first().isVisible(), true);
  assert.equal(await page.locator('[data-plugins-page] .plugin-skeleton-bar').count(), 0);
  await page.mouse.move(0, 0);
  await shot(page, 'market-cover-pending');
  await page.setViewportSize({ width: 527, height: 429 });
  await shot(page, 'market-cover-small');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => {
    window.pluginState.checking = true;
    window.emitPlugin('plugins-changed', true);
  });
  await page.locator('button[aria-label="刷新目录"]:disabled').waitFor();
  // Restore the preview in the viewport after the narrow layout reflows.
  await themes.locator('[data-plugin-key="demo.midnight-theme"]').scrollIntoViewIfNeeded();
  const before = await themes.boundingBox();
  await page.evaluate(() => window.releaseImages());
  await waitImages(page, '[data-plugin-group="browse"]');
  assert.equal(await midnight.locator('img').count(), 0);
  assert.ok(await midnight.locator('svg').first().isVisible());
  assert.equal(await themes.locator('img').count(), 3);
  assert.equal(await calls(), 1);
  assert.deepEqual(await themes.boundingBox(), before);
  await page.evaluate(() => {
    window.invalidCover = false;
    window.pluginState.checking = false;
    window.pluginState.catalogs[0].checked++;
    window.emitPlugin('plugins-changed', true);
  });
  await midnight.locator('img').waitFor();
  assert.equal(await calls(), 2);
  assert.deepEqual(await themes.boundingBox(), before);
  await page.setViewportSize({ width: 527, height: 429 });
  await shot(page, 'market-ready-small');
});

test('已安装 Work 主题保留目录信息，使用按钮匹配当前明暗模式并可撤销', async (t) => {
  const { page, rail, byName } = await open(t, { theme: 'dark', catalogs: [demoSource()], ...installedSamples('dark-theme') });
  await rail.click();
  await filterPlugins(page, '已安装');
  const key = 'demo.dark-theme';
  const card = page.locator('[data-plugin-key="' + key + '"]');
  await card.locator('[data-plugin-install-count]').waitFor({ state: 'attached' });
  await card.locator('img').waitFor();
  const use = byName('使用 深色主题');
  await use.click();
  await card.getByText('使用中 · 深色').waitFor();
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--background') === '#0d1117');
  assert.deepEqual(await page.evaluate(() => window.pluginState.selected), {
    themes: key + '/dark',
    terminalThemes: key + '/dark',
  });
  await page.locator('[data-toast-undo]').click();
  await use.waitFor();
  assert.deepEqual(await page.evaluate(() => window.pluginState.selected), {});
  await restoredGlass(page, 'dark');
});

test('外观设置选择已安装主题、独立终端配色并恢复内置主题', async (t) => {
  const { page } = await open(t, installedSamples('dark-theme', 'light-theme', 'minimal-icons'));
  await page.locator('[data-app-rail-item=account]').click();
  await page.locator('[data-settings-nav=appearance]').click();
  const choose = async (label, name) => {
    await page.getByRole('combobox', { name: label, exact: true }).click();
    await page.getByRole('option', { name }).click();
  };
  await choose('外观模式', /^Dark Default/);
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--background') === '#0d1117');
  assert.deepEqual(await page.evaluate(() => window.pluginState.selected), { themes: 'demo.dark-theme/dark' });
  await choose('终端主题', /^Dark Dimmed/);
  await page.waitForFunction(() => window.pluginState.selected.terminalThemes === 'demo.dark-theme/dimmed');
  await choose('外观模式', /^Light Modern/);
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--background') === '#ffffff');
  assert.equal(await page.evaluate(() => window.pluginState.selected.terminalThemes), 'demo.dark-theme/dimmed');
  await choose('外观模式', /^跟随系统$/);
  await restoredGlass(page, 'system');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('work-shell-preferences')).themeMode), 'system');
  await page.emulateMedia({ colorScheme: 'dark' });
  await restoredGlass(page, 'dark');
  assert.equal(await page.evaluate(() => window.pluginState.selected.themes), undefined);
  assert.equal(await page.evaluate(() => window.pluginState.selected.terminalThemes), 'demo.dark-theme/dimmed');
  await choose('终端主题', /^内置终端配色$/);
  await page.waitForFunction(() => !window.pluginState.selected.terminalThemes);
  await page.getByRole('button', { name: /更多主题/ }).click();
  await page.locator('[data-settings-section=plugins]').waitFor();
});

test('外观设置保存失败保留原主题，并允许重试', async (t) => {
  const { page } = await open(t, installedSamples('dark-theme'));
  await page.locator('[data-app-rail-item=account]').click();
  await page.locator('[data-settings-nav=appearance]').click();
  const select = page.getByRole('combobox', { name: '外观模式', exact: true });
  await select.click();
  await page.getByRole('option', { name: /^Dark Default/ }).click();
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--background') === '#0d1117');
  await page.evaluate(() => {
    window.rejectThemeSelection = true;
    const call = window.mygo.callWith;
    window.mygo.callWith = (method, args, opts) => {
      if (method === 'PluginService.SelectAppearance' && window.rejectThemeSelection)
        return Promise.reject(new Error('主题保存失败'));
      return call(method, args, opts);
    };
  });
  await select.click();
  await page.getByRole('option', { name: '浅色', exact: true }).click();
  await page.getByText('主题保存失败', { exact: true }).waitFor();
  assert.match(await select.innerText(), /Dark Default/);
  assert.equal(await page.evaluate(() => window.pluginState.selected.themes), 'demo.dark-theme/dark');
  assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--background')), '#0d1117');
  await page.evaluate(() => (window.rejectThemeSelection = false));
  await select.click();
  await page.getByRole('option', { name: '浅色', exact: true }).click();
  await restoredGlass(page, 'light');
  assert.match(await select.innerText(), /浅色/);
});

test('内置风格与插件主题互相切换，清除插件失败时保留原配色', async (t) => {
  const { page } = await open(t, installedSamples('dark-theme'));
  await page.locator('[data-app-rail-item=account]').click();
  await page.locator('[data-settings-nav=appearance]').click();
  const rose = page.getByRole('radio', { name: '玫瑰色', exact: true });
  const technology = page.getByRole('radio', { name: '科技风', exact: true });
  const background = (value) =>
    page.waitForFunction((value) => document.documentElement.style.getPropertyValue('--background') === value, value);
  await rose.click();
  await background('#fff7f8');
  await page.getByRole('combobox', { name: '外观模式', exact: true }).click();
  await page.getByRole('option', { name: /^Dark Default/ }).click();
  await background('#0d1117');
  assert.equal(await rose.getAttribute('aria-checked'), 'false');
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.rejectStyle = true;
    window.mygo.callWith = (method, args, opts) => {
      if (method === 'PluginService.SelectAppearance' && window.rejectStyle) return Promise.reject(new Error('无法更换风格主题'));
      return call(method, args, opts);
    };
  });
  await technology.click();
  await page.getByText('无法更换风格主题', { exact: true }).waitFor();
  await background('#0d1117');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('work-shell-preferences')).themeStyle), 'rose');
  await page.evaluate(() => (window.rejectStyle = false));
  await technology.click();
  await background('#f2f8fc');
  assert.equal(await technology.getAttribute('aria-checked'), 'true');
  assert.equal(await page.evaluate(() => window.pluginState.selected.themes), undefined);
});

test('Work 主题切换、终端配色、文件图标及还原', async (t) => {
  const { page, rail, byName } = await open(t, installedSamples('dark-theme', 'light-theme', 'minimal-icons'));
  await rail.click();
  await detail(page, 'dark-theme');
  const apply = async (label) => {
    const row = page
      .locator('[data-plugin-details] section div')
      .filter({ has: page.locator('> span') })
      .filter({ hasText: label })
      .last();
    await row.getByRole('button', { name: '应用', exact: true }).click();
    await row.getByRole('button', { name: '恢复默认', exact: true }).waitFor();
  };
  const theme = (color) =>
    page.waitForFunction((value) => document.documentElement.style.getPropertyValue('--background') === value, color);
  await apply('Dark Default应用主题');
  await theme('#0d1117');
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations === 1)
        .map((a) => a.finished.catch(() => {})),
    ),
  );
  await shot(page, 'dark-theme');
  await apply('Dark Dimmed终端主题');
  await page.waitForFunction(() => window.calls.some(([m, k]) => m === 'PluginService.Asset' && k.endsWith('dark-theme')));
  assert.equal(await page.evaluate(() => window.pluginState.selected.terminalThemes), 'demo.dark-theme/dimmed');
  await byName('返回插件').click();
  await detail(page, 'light-theme');
  await apply('Light Modern应用主题');
  await theme('#ffffff');
  await page
    .locator('[data-plugin-details]')
    .getByRole('button', { name: /的更多操作$/ })
    .click();
  await page.getByRole('menuitem', { name: '移除…' }).click();
  await byName('移除').click();
  await restoredGlass(page, 'light');
  await detail(page, 'minimal-icons');
  await apply('Minimal文件图标');
  await page.locator('[data-app-rail-item="workspaces"]').click();
  const file = await explorer(page, 'main.ts');
  const icon = file.locator('img');
  await icon.waitFor();
  assert.match(await icon.getAttribute('src'), /^data:image\/svg\+xml;base64,/);
});

test('全部测试外观资源在工作台、xterm 和文件树应用并还原', async (t) => {
  const packages = report.packages.filter(({ manifest: m }) =>
    m.kinds.some((k) => ['themes', 'terminalThemes', 'iconThemes'].includes(k)),
  );
  const assets = Object.fromEntries(
    Object.entries(report.assets).filter(([k]) => /\/(?:themes|terminalThemes|iconThemes)\//.test(k)),
  );
  const { page } = await open(t, { packages, assets });
  const select = async (kind, key) =>
    page.evaluate(
      ({ kind, key }) => {
        if (key) window.pluginState.selected[kind] = key;
        else delete window.pluginState.selected[kind];
        window.emitPlugin('plugins-changed', true);
      },
      { kind, key },
    );
  const file = await explorer(page, 'main.ts');
  for (const [key, raw] of Object.entries(assets).filter(([k]) => k.includes('/iconThemes/'))) {
    const [id, kind, name] = key.split('/');
    const icon = JSON.parse(raw);
    const expected = icon.files[icon.fileExtensions.ts];
    await select(kind, id + '/' + name);
    await file.locator('img').first().waitFor();
    await page.waitForFunction(
      (value) => document.querySelector('[data-tree-file="main.ts"] img')?.getAttribute('src') === value,
      expected,
    );
    await file
      .locator('img')
      .first()
      .evaluate((img) => img.decode());
  }
  await select('iconThemes', '');
  for (const [key, raw] of Object.entries(assets).filter(([k]) => k.includes('/themes/'))) {
    const [id, kind, name] = key.split('/');
    const palette = JSON.parse(raw);
    await select(kind, id + '/' + name);
    await page.waitForFunction(({ base, tokens }) => {
      const el = document.documentElement;
      return (
        el.classList.contains('dark') === (base === 'dark') &&
        Object.entries(tokens).every(([k, v]) => el.style.getPropertyValue(k).trim() === v)
      );
    }, palette);
  }
  await select('themes', '');
  await restoredGlass(page, 'light');
  await page.evaluate(() => {
    const w = window.pluginState.installed[0];
    w.running = true;
    window.emitPlugin('plugins-changed', true);
  });
  await page.waitForFunction(() => window.calls.filter(([m]) => m === 'PluginService.List').length > 5);
  await page.evaluate(() => {
    const { project, identity, epoch } = window.pluginState;
    const Scope = { project, identity, epoch, key: 'local.test-task', hash: 'task-v1' };
    const Request = { id: 'terminal-2', operation: { kind: 'terminal', command: 'echo approved', branch: 'main' } };
    window.emitPlugin('plugin-signaled', { ...Scope, type: 'approval.requested', data: JSON.stringify({ Scope, Request }) });
  });
  await page.waitForFunction(() => window.ptyStarted === true);
  assert.equal(await page.locator('[data-plugin-review]').count(), 0);
  const terminal = page.locator('[data-terminal-status="running"]');
  await terminal.waitFor();
  for (const [key, raw] of Object.entries(assets).filter(([k]) => k.includes('/terminalThemes/'))) {
    const [id, kind, name] = key.split('/');
    const color = JSON.parse(raw).terminal.background;
    const title = packages.find((r) => r.manifest.key === id).manifest.items.find((c) => c.kind === kind && c.id === name).title;
    await select(kind, id + '/' + name);
    await page.waitForFunction((color) => {
      const el = document.querySelector('[data-terminal-status="running"]');
      return el?.style.getPropertyValue('--terminal-surface') === color;
    }, color);
    await (await paneMenu(page)).getByRole('menuitem', { name: '终端主题', exact: true }).hover();
    await page.getByRole('menuitemradio', { name: title, exact: true, checked: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
  }
  await select('terminalThemes', '');
  await (await paneMenu(page)).getByRole('menuitem', { name: '终端主题', exact: true }).hover();
  await page.getByRole('menuitemradio', { name: /跟随应用/, checked: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await terminal.locator('.xterm').click({ button: 'right' });
  await page.getByRole('menuitem').filter({ hasText: '重启终端' }).click();
  await page.waitForFunction(() => window.restarted);
  assert.equal(await page.evaluate(() => window.restarted.command), '');
  assert.equal(await page.evaluate(() => window.calls.filter(([m]) => m === 'PluginService.RunTerminal').length), 1);
  t.diagnostic(packages.length + ' packages, ' + Object.keys(assets).length + ' contributions');
});

test('插件字体在停用后从字体集合和样式中移除', async (t) => {
  const font = structuredClone(sample);
  font.manifest.items = [
    { id: 'Demo', kind: 'fonts', title: 'Demo', family: 'Demo', faces: [{ style: 'normal', weight: '100 900' }], extensions: [] },
  ];
  font.manifest.kinds = ['fonts'];
  const bytes = readFileSync(
    new URL('../../../node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2', import.meta.url),
  );
  const { page } = await open(t, {
    packages: [font],
    assets: { 'local.sample/fonts/Demo': JSON.stringify([bytes.toString('base64')]) },
    selected: { fonts: 'local.sample/Demo' },
  });
  await page.waitForFunction(
    () =>
      Array.from(document.fonts).some((f) => f.family.includes('WorkPlugin-') && f.status === 'loaded') &&
      document.documentElement.style.getPropertyValue('--font-mono').includes('WorkPlugin-'),
  );
  await page.evaluate(() => {
    window.pluginState.installed[1].enabled = false;
    window.emitPlugin('plugins-changed', true);
  });
  await page.waitForFunction(
    () =>
      !Array.from(document.fonts).some((f) => f.family.includes('WorkPlugin-')) &&
      !document.documentElement.style.getPropertyValue('--font-mono').includes('WorkPlugin-'),
  );
});

for (const [key, ext, selector] of [
  ['docx', 'docx', '#pages'],
  ['spreadsheet', 'xlsx', '#workbook'],
  ['image-markup', 'png', '#info'],
])
  test('Work 编辑器实际预览 ' + ext, { skip: !editors?.packages.some((p) => p.manifest.key.endsWith('.' + key)) }, async (t) => {
    const pkg = editors.packages.find((p) => p.manifest.key.endsWith('.' + key));
    const file = 'demo.' + ext;
    const { page, byName } = await open(t, {
      packages: [pkg],
      assets: editors.assets,
      files: [file],
      documents: editors.documents,
    });
    await (await explorer(page, file)).click({ button: 'right' });
    const title = pkg.manifest.items.find((item) => item.kind === 'customEditors').title;
    await page
      .getByRole('menuitem')
      .filter({ hasText: '使用 ' + title + ' 打开' })
      .click();
    const frame = page.locator('[data-plugin-editor] iframe').contentFrame();
    const target = frame.locator(selector);
    try {
      await target.waitFor();
      if (ext === 'docx') await target.getByText('Work plugin document').first().waitFor();
      else if (ext === 'xlsx') await target.getByText('PluginSheet', { exact: true }).first().waitFor();
      else await target.filter({ hasText: '128' }).waitFor();
      await shot(page, key);
    } catch (e) {
      t.diagnostic((await frame.locator('body').innerText()).slice(0, 600));
      throw e;
    }
    await byName('关闭插件编辑器').click();
    await page.locator('[data-plugin-editor]').waitFor({ state: 'detached' });
  });
test('20 个 Work 语法包在 Monaco 建立 TextMate token，释放语法线程', async (t) => {
  const data = installedSamples(...Array.from({ length: 20 }, (_, i) => 'lang-' + i));
  const content = {};
  for (const { manifest: m } of data.packages) content['example' + m.items[0].extensions[0]] = 'const value = 42';
  const { page } = await open(t, { ...data, files: Object.keys(content), content });
  page.on('console', (message) => {
    if (message.type() === 'warning' || message.type() === 'error') t.diagnostic(message.text().slice(0, 200));
  });
  for (const { manifest: m } of data.packages) {
    const item = m.items[0];
    const file = 'example' + item.extensions[0];
    await (await explorer(page, file)).click();
    try {
      await page.waitForFunction(
        (name) => window.grammars.some((g) => g.scope === name && (g.tokens !== undefined || g.failed)),
        item.scopeName,
      );
    } catch (e) {
      t.diagnostic(
        JSON.stringify(
          await page.evaluate(() => [
            window.calls.slice(-5),
            window.grammars,
            document.querySelector('[data-workbench]')?.innerText?.slice(-250),
          ]),
        ),
      );
      throw e;
    }
    if (m.key.endsWith('lang-0')) await shot(page, 'tokens');
  }
  const stats = await page.evaluate(() => window.grammars);
  t.diagnostic(JSON.stringify(stats));
  assert.equal(new Set(stats.filter((g) => g.ready && g.tokens > 0).map((g) => g.scope)).size, 20);
  await page.evaluate(() => {
    for (const entry of window.pluginState.installed) entry.enabled = false;
    window.emitPlugin('plugins-changed', true);
  });
  await page.waitForFunction(() => window.grammars.every((g) => g.terminated));
});

for (const theme of ['light', 'dark'])
  test('Minimal Icons 应用到文件树、标签和外观预览，恢复后移除 · ' + theme, async (t) => {
    const key = 'demo.minimal-icons';
    const pack = report.packages.find((r) => r.manifest.key === key);
    const asset = key + '/iconThemes/minimal';
    const { page, rail, byName } = await open(t, {
      packages: [pack],
      theme,
      assets: { [asset]: report.assets[asset] },
      files: ['app.tsx', 'package.json', 'LICENSE', 'README.md', 'settings.json'],
    });
    await rail.click();
    await page
      .locator('[data-plugin-key="' + key + '"] [data-plugin-row-name]')
      .first()
      .click();
    await byName('应用图标').click();
    await byName('恢复内置图标').waitFor();
    await page.getByText('使用中 · Minimal', { exact: true }).waitFor();
    await shot(page, 'minimal-details-' + theme);
    await page.locator('[data-app-rail-item="workspaces"]').click();
    const file = await explorer(page, 'app.tsx');
    const src = await file.locator('[data-plugin-icon=color]').getAttribute('src');
    assert.equal(src, JSON.parse(report.assets[asset]).files['icons/typescript.svg']);
    const mono = page.locator('[data-tree-file="package.json"] [data-plugin-icon=monochrome]');
    await mono.waitFor();
    assert.ok(
      await mono.evaluate((el) => {
        const s = getComputedStyle(el);
        return s.maskImage.includes('data:image/svg+xml') && s.backgroundColor === s.color && el.offsetWidth > 0;
      }),
    );
    await file.click();
    assert.equal(await page.locator('[data-tab-title="app.tsx"] [data-plugin-icon=color]').getAttribute('src'), src);
    await shot(page, 'minimal-workbench-' + theme);
    await page.locator('[data-app-rail-item=account]').click();
    await page.locator('[data-settings-nav=appearance]').click();
    const settings = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: '主题', exact: true }) })
      .last();
    await settings.locator('[data-plugin-icon]').first().waitFor();
    await shot(page, 'minimal-settings-' + theme);
    await settings.getByRole('combobox', { name: '文件图标主题' }).click();
    await page.getByRole('option', { name: '内置图标' }).click();
    await page.waitForFunction(() => !window.pluginState.selected.iconThemes);
    await settings.locator('[data-plugin-icon]').first().waitFor({ state: 'detached' });
    await page.locator('[data-app-rail-item="workspaces"]').click();
    await explorer(page, 'app.tsx');
    assert.equal(await page.locator('[data-plugin-icon]').count(), 0);
  });

test('左侧文件快捷键保留右侧插件及其页面状态', async (t) => {
  const { page, editor, byName } = await open(t, { packages: [sample], assets: sampleAssets });
  if (!(await page.locator('[data-right-sidebar-open]').count())) await byName('切换右侧边栏').first().click();
  const board = page.getByRole('tab', { name: /项目看板/ });
  const files = page.locator('[data-left-view=files]');
  const frame = page.locator('#right-sidebar-content iframe');
  await files.click();
  await board.click();
  await frame.waitFor();
  await frame.evaluate((node) => (window.originalPanel = node));
  await page.locator('[data-left-view=workspaces]').click();
  await editor.first().press('ControlOrMeta+Shift+e');
  await files.and(page.locator('[data-state=on]')).waitFor();
  assert.equal(await frame.evaluate((node) => node === window.originalPanel), true);
  assert.equal(await board.getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('[data-activity-bar] [aria-selected=true]').count(), 1);
});

for (const reason of ['same-field', 'list-error', 'other-field'])
  test('review plugin input after ' + reason, async (t) => {
    const { page, rail } = await open(t);
    await rail.click();
    await page.locator('[data-plugin-key="local.test-task"] [data-plugin-row-name]').first().click();
    const detail = page.locator('[data-plugin-details]');
    const field = detail.getByRole('textbox', { name: '任务说明' });
    const pending = 'uncommitted edit';
    await field.fill(pending);
    const prior = await page.evaluate(() => window.calls.filter(([n]) => n === 'PluginService.List').length);
    await page.evaluate((reason) => {
      if (reason === 'list-error') window.pluginListError = '连接中断';
      else
        window.pluginState.installed[0].settings[reason === 'same-field' ? 'instruction' : 'somethingElse'] =
          JSON.stringify('new value from another window');
      window.emitPlugin('plugins-changed', true);
    }, reason);
    await page.waitForFunction((prev) => window.calls.filter(([n]) => n === 'PluginService.List').length > prev, prior);
    if (reason === 'list-error') {
      await field.waitFor({ state: 'detached' });
      await page.evaluate(() => {
        window.pluginListError = '';
        window.emitPlugin('plugins-changed', true);
      });
      await field.waitFor();
    } else if (reason === 'same-field') await detail.getByText(/其他窗口已修改此设置/).waitFor();
    assert.equal(await field.inputValue(), pending);
    assert.equal(await page.evaluate(() => window.calls.filter(([n]) => n === 'PluginService.SetSetting').length), 0);
    if (reason === 'same-field') {
      await detail.getByText('使用最新值').click();
      assert.equal(await field.inputValue(), 'new value from another window');
    }
  });

test('开发者调试按需开启并展示存储容量', async (t) => {
  const { page, rail } = await open(t, { withTask: false, packages: [structuredClone(task)] });
  await rail.click();
  await page.locator('[data-plugin-key="local.test-task"] [data-plugin-row-name]').first().click();
  const details = page.locator('[data-plugin-details]');
  assert.equal(await page.evaluate(() => window.calls.filter(([m]) => m === 'PluginService.Diagnostics').length), 0);
  await details.getByRole('tab', { name: '运行日志' }).click();
  await details.getByText('开发者调试', { exact: true }).click();
  await details.getByText(/存储 120/).waitFor();
  await details.getByText('关闭调试', { exact: true }).click();
  assert.equal(await details.locator('[data-plugin-debug]').count(), 0);
});

// SDK notebook entries and simulated storage for all three renderers. Timing is
// diagnostic only. CI checks the deterministic lifetime and call counts above.
if (process.env.WORK_PLUGIN_TIMINGS) {
  for (const frame of ['iframe', 'react', 'declarative']) {
    test('菜单性能 · ' + frame, async (t) => {
      const data = reactMenus();
      const manifest = data.packages[0].manifest;
      manifest.items[0].leftSidebarFrame = frame;
      function reportReady() {
        const observer = new MutationObserver(() => {
          if (!document.querySelector('textarea:enabled')) return;
          observer.disconnect();
          parent.postMessage('notebook-ready', '*');
        });
        observer.observe(document.body, { subtree: true, childList: true, attributes: true });
      }
      data.assets['local.build-center/leftSidebar/build'] = notebookSource(frame, reportReady);
      const { page, byName } = await open(t, data);
      const menu = page.locator('[data-app-rail-item="panel:local.build-center/build"]');
      const note = (frame === 'iframe' ? page.frameLocator('#plugin-page iframe') : page).getByRole('textbox', {
        name: '笔记正文',
      });
      await page.evaluate(() => {
        window.addEventListener('message', (e) => {
          if (e.data === 'notebook-ready' && e.source === document.querySelector('#plugin-page iframe')?.contentWindow)
            window.readyFrame = e.source;
        });
        const base = window.mygo.callWith;
        window.mygo.callWith = async (method, args, opts) => {
          const result = await base(method, args, opts);
          return method === 'PluginService.Methods' ? ['storage.get', 'storage.set'] : result;
        };
      });
      await menu.click();
      if (frame === 'react') await approveReact(page, byName);
      await note.fill('计时前预热');
      const samples = { cold: [], warm: [] };
      const reset = async (enabled) => {
        await page.evaluate((enabled) => {
          window.pluginState.installed[0].disabledFeatures = enabled ? {} : { 'leftSidebar/build': true };
          window.emitPlugin('plugins-changed', true);
        }, enabled);
        await menu.waitFor({ state: enabled ? 'visible' : 'detached' });
      };
      for (let round = 0; round < 12; round++) {
        for (const kind of ['cold', 'warm']) {
          await page.locator('[data-app-rail-item="workspaces"]').click();
          if (kind === 'cold') {
            await reset(false);
            await reset(true);
          }
          // Keep Playwright locator polling and cross-frame round trips out of
          // the measurement. Check editability on the next animation frame.
          const elapsed = await menu.evaluate(async (el) => {
            const start = performance.now();
            el.click();
            while (performance.now() - start < 5000) {
              await new Promise(requestAnimationFrame);
              const view = document.querySelector('#plugin-page [data-plugin-renderer]');
              if (!view?.getClientRects().length) continue;
              const child = view.querySelector('iframe');
              if (
                child
                  ? window.readyFrame === child.contentWindow
                  : (view.querySelector('textarea:enabled') ??
                    view.querySelector('[data-plugin-react-host]')?.shadowRoot?.querySelector('textarea:enabled'))
              )
                return performance.now() - start;
            }
            throw Error('菜单未就绪');
          });
          samples[kind].push(Math.round(elapsed));
        }
      }
      const counts = await page.evaluate(
        () =>
          window.calls.map(([op]) => op).filter((op) => ['PluginService.ReactPanel', 'PluginService.Asset'].includes(op)).length,
      );
      assert.equal(counts, 13);
      for (const [kind, ms] of Object.entries(samples)) {
        const sorted = ms.toSorted((a, b) => a - b);
        t.diagnostic(JSON.stringify({ frame, kind, ms, median: (sorted[5] + sorted[6]) / 2 }));
      }
    });
  }
}

async function projectPicker(t, capabilities = ['workspace:read', 'storage:own'], updates = false, revoked = false) {
  const data = buildCenter();
  data.packages[0].manifest.capabilities = capabilities;
  data.assets['local.build-center/leftSidebar/build'] =
    '<button>选择项目</button><button id="block">暂停切换</button><output></output><script>' +
    'const guard=document.getElementById("block");guard.onclick=async()=>{const blocked=guard.textContent==="暂停切换";' +
    'await work.host.call("work.setProjectSwitchBlocked",{blocked});guard.textContent=blocked?"恢复切换":"暂停切换"};' +
    'async function current(){document.querySelector("output").textContent=JSON.stringify(await work.host.call("work.currentProject"))}' +
    'work.on("host.methodsChanged",current);work.on("work.projectChanged",current);' +
    (updates ? 'work.host.call("work.enableProjectUpdates");' : '') +
    'current();document.querySelector("button").onclick=(e)=>work.host.call("work.openProjectPicker",{anchor:e.currentTarget.getBoundingClientRect().toJSON()})</script>';
  const { page, byName } = await open(t, data);
  if (revoked)
    await page.evaluate(() => {
      window.pluginState.installed[0].grants = [];
      window.emitPlugin('plugins-changed', true);
    });
  await page.locator('[data-app-rail-item="panel:local.build-center/build"]').click();
  const frame = page.frameLocator('#plugin-page iframe');
  const menu = page.locator('[data-plugin-project-picker]');
  const current = (name) => frame.getByText(name ? JSON.stringify({ displayName: name }) : 'null', { exact: true }).waitFor();
  const choose = (name) => menu.getByRole('option').filter({ hasText: name }).click();
  return { page, byName, frame, menu, choose, current };
}

test('工作区原位切换保留 iframe 和文档，不重复加载页面资源', async (t) => {
  const { page, frame, choose, current } = await projectPicker(t, ['workspace:read', 'storage:own'], true);
  await current('alpha');
  const original = await page.locator('#plugin-page iframe').elementHandle();
  await frame.locator('output').evaluate(() => {
    window.originalDocument = document;
  });
  const assets = () => page.evaluate(() => window.calls.filter(([method]) => method === 'PluginService.Asset').length);
  const before = await assets();
  for (const name of ['beta', 'alpha', 'gamma']) {
    await frame.getByRole('button', { name: '选择项目' }).click();
    await choose(name);
    await current(name);
    assert.ok(await original.evaluate((node) => node.isConnected && node === document.querySelector('#plugin-page iframe')));
    assert.ok(await frame.locator('output').evaluate(() => window.originalDocument === document));
    assert.equal(await assets(), before);
  }
});

test('工作区项目选择器由 Work 展示，切换后继续打开同一插件，默认授权覆盖项目切换', async (t) => {
  const { page, byName, frame, menu, choose, current } = await projectPicker(t);
  await current('alpha');
  await frame.getByRole('button', { name: '选择项目' }).click();
  await menu.waitFor();
  const trigger = await frame.getByRole('button', { name: '选择项目' }).boundingBox();
  const bounds = await menu.boundingBox();
  assert.ok(Math.abs(bounds.x - trigger.x) <= 1 && Math.abs(bounds.y - trigger.y - trigger.height - 4) <= 1);
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await byName('切换项目').count(), 0);
  const rows = menu.getByRole('option');
  assert.deepEqual(await rows.evaluateAll((items) => items.map((item) => item.title)), ['/alpha', '/beta', '/gamma']);
  await menu.getByLabel('搜索工作区项目').fill('bet');
  assert.equal(await menu.getByRole('option').count(), 1);
  await menu.getByLabel('搜索工作区项目').press('Enter');
  await menu.waitFor({ state: 'hidden' });
  assert.equal(await page.getByRole('dialog').count(), 0);
  await byName('切换工作区项目 · beta').waitFor();
  assert.equal(await byName('允许全部 Work 项目').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.pluginState.installed[0].grants), [{ capability: 'workspace:read' }]);
  await current('beta');
  await frame.getByRole('button', { name: '选择项目' }).click();
  await choose('alpha');
  await byName('切换工作区项目 · alpha').waitFor();
  await current('alpha');
  assert.equal(await byName('允许全部 Work 项目').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.selections), ['/beta', '/alpha']);
  assert.deepEqual(await page.evaluate(() => window.pluginState.installed[0].grants), [{ capability: 'workspace:read' }]);
});

test('工作区项目选择器同步别名、隐藏和排序，取消、草稿阻止和离线均保留原项目', async (t) => {
  const { page, byName, frame, menu, choose, current } = await projectPicker(t);
  await current('alpha');
  await page.evaluate(() => {
    function preference(key, value) {
      localStorage.setItem(key, JSON.stringify(value));
      window.dispatchEvent(new StorageEvent('storage', { key }));
    }
    preference('work-sidebar-project-meta', {
      '/alpha': { displayName: '聊天项目' },
      '/beta': { displayName: '测试项目' },
      '/gamma': { hidden: true },
    });
    preference('work:sidebar-layout:v1', { order: ['/beta', '/alpha'] });
    window.unavailablePath = '/beta';
  });
  await current('聊天项目');
  const trigger = byName('切换工作区项目 · 聊天项目');
  await frame.getByRole('button', { name: '暂停切换' }).click();
  await frame.getByRole('button', { name: '恢复切换' }).waitFor();
  await trigger.click();
  const list = menu.getByRole('option');
  assert.deepEqual(await list.evaluateAll((rows) => rows.map((row) => row.title)), ['/beta', '/alpha']);
  assert.equal(await list.first().getAttribute('aria-disabled'), 'true');
  await menu.getByRole('status').waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => window.selections), []);
  await frame.getByRole('button', { name: '恢复切换' }).click();
  await frame.getByRole('button', { name: '暂停切换' }).waitFor();
  await trigger.press('ArrowDown');
  await menu.getByLabel('搜索工作区项目').fill('gamma');
  await menu.getByText('没有匹配的项目').waitFor();
  await menu.getByLabel('搜索工作区项目').fill('/beta');
  await choose('测试项目');
  await menu
    .getByRole('alert')
    .filter({ hasText: /无法切换项目/ })
    .waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await page.locator('[aria-label="切换工作区项目 · 聊天项目"]:focus').waitFor();
  await current('聊天项目');
  assert.deepEqual(await page.evaluate(() => window.selections), ['/beta']);
  assert.deepEqual(await page.evaluate(() => window.pluginState.installed[0].grants), [{ capability: 'workspace:read' }]);
});

test('工作区项目选择器不会在切换期间打开已被替换的插件版本', async (t) => {
  const { page, byName, choose, current } = await projectPicker(t);
  await current('alpha');
  await page.evaluate(() => {
    window.delaySelection = true;
  });
  await byName('切换工作区项目 · alpha').click();
  await choose('beta');
  await page.waitForFunction(() => !!window.selectNow);
  await page.evaluate(() => {
    window.pluginState.installed[0].current.manifest.hash = 'v2';
    window.selectNow();
  });
  await page.getByText(/原插件已更新或停用/).waitFor();
  assert.equal(await page.locator('#plugin-page iframe').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.pluginState.installed[0].grants.map((g) => g.capability)), [
    'workspace:read',
  ]);
});

test('工作区项目选择器可用于无读取权限的插件，不向插件公开项目也不产生授权', async (t) => {
  const data = buildCenter();
  data.packages[0].manifest.capabilities = ['storage:own'];
  data.assets['local.build-center/leftSidebar/build'] =
    '<output></output><script>document.querySelector("output").textContent=String(work.host.has("work.currentProject"))</script>';
  const { page, byName } = await open(t, { ...data, theme: 'dark' });
  await page.locator('[data-app-rail-item="panel:local.build-center/build"]').click();
  const frame = page.frameLocator('#plugin-page iframe');
  await frame.getByText('false').waitFor();
  await page.setViewportSize({ width: 490, height: 570 });
  await byName('切换工作区项目 · alpha').click();
  const menu = page.locator('[data-plugin-project-picker]');
  const box = await menu.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 490);
  await menu.getByRole('option').filter({ hasText: 'beta' }).click();
  await byName('切换工作区项目 · beta').waitFor();
  await frame.getByText('false').waitFor();
  assert.deepEqual(await page.evaluate(() => window.selections), ['/beta']);
  assert.deepEqual(await page.evaluate(() => window.pluginState.installed[0].grants), []);
});

test('插件默认开通全部声明权限，工作区和消息权限无需申请', async (t) => {
  const { page, byName, current } = await projectPicker(t, ['workspace:read', 'testing:trial', 'chat:read', 'agent:launch']);
  await current('alpha');
  await page.getByRole('region', { name: '插件统一授权' }).waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => window.pluginState.installed[0].grants.map((g) => g.capability)), [
    'workspace:read',
    'testing:trial',
    'chat:read',
  ]);
  assert.equal(await page.getByRole('dialog').count(), 0);
  await byName('切换工作区项目 · alpha').click();
  await page.locator('[data-plugin-project-picker]').getByRole('option').filter({ hasText: 'alpha' }).click();
  assert.deepEqual(await page.evaluate(() => window.selections), []);
  assert.equal(await page.evaluate(() => window.calls.filter(([m]) => m === 'PluginService.Grant').length), 0);
});

test('插件权限主动撤销后可重新开启，部分成功后重试只申请余下权限', async (t) => {
  const { page, byName, current } = await projectPicker(t, ['workspace:read', 'testing:trial'], false, true);
  await current();
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.grantAttempts = [];
    window.mygo.callWith = async (method, args, opts) => {
      if (method === 'PluginService.Grant') {
        window.grantAttempts.push(args[1]);
        if (window.grantAttempts.length === 2) throw new Error('试跑授权暂时不可用');
      }
      return call(method, args, opts);
    };
  });
  await byName('允许全部 Work 项目').click();
  await current('alpha');
  const access = page.getByRole('region', { name: '插件统一授权' });
  await access.getByRole('alert').filter({ hasText: '试跑授权暂时不可用' }).waitFor();
  await byName('允许网页试跑').click();
  await access.waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => window.grantAttempts), ['workspace:read', 'testing:trial', 'testing:trial']);
  assert.equal(await page.getByRole('dialog').count(), 0);
});

test('工作区项目选择器切换后自动恢复同版本受信任的 Worker，无需再次审阅', async (t) => {
  const { page, byName, second, frame } = await workerMenus(t);
  await second.click();
  await frame.getByText('日志整页').waitFor();
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, args, opts) => {
      const result = await call(method, args, opts);
      if (method === 'AppService.SelectWorkspace' || method === 'AppService.SelectWorkspaceAtRef') {
        window.pluginState.installed[1].running = false;
      }
      return result;
    };
  });
  await byName('切换工作区项目 · alpha').click();
  await page.locator('[data-plugin-project-picker]').getByRole('option').filter({ hasText: 'beta' }).click();
  await byName('切换工作区项目 · beta').waitFor();
  await frame.getByText('日志整页').waitFor();
  assert.deepEqual(await page.evaluate(() => window.starts), ['local.second', 'local.second']);
  assert.equal(await page.evaluate(() => window.calls.some(([m]) => m === 'PluginService.Review')), false);
  assert.equal(await page.getByRole('dialog').count(), 0);
});

test('插件详情默认授予声明权限，撤销后可批量恢复余下权限', async (t) => {
  const data = buildCenter();
  data.packages[0].manifest.capabilities = ['workspace:read', 'agent:read', 'chat:read', 'storage:own', 'agent:launch'];
  const { page, rail, byName } = await open(t, data);
  await rail.click();
  await page.locator('[data-plugin-key="local.build-center"] [data-plugin-row-name]').first().click();
  await page.getByRole('tab', { name: '权限', exact: true }).click();
  await byName('撤销授权').nth(2).waitFor();
  assert.equal(await byName('一键统一授权').count(), 0);
  await byName('撤销授权').last().click();
  await byName('撤销授权').last().click();
  await byName('一键统一授权').click();
  await byName('撤销授权').nth(2).waitFor();
  assert.equal(await byName('一键统一授权').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.pluginState.installed[0].grants.map((g) => g.capability)), [
    'workspace:read',
    'agent:read',
    'chat:read',
  ]);
  await byName('撤销授权').last().click();
  await byName('允许全部 Work 项目').waitFor();
  assert.equal(await byName('撤销授权').count(), 2);
});

test('插件安装默认授权本机工作日志，安装后可以主动撤销', async (t) => {
  const { page, rail, byName } = await open(t, { withTask: false });
  await page.evaluate((pkg) => {
    pkg.manifest.capabilities = ['worklog:manage', 'storage:own'];
    window.manualPackage = pkg;
  }, sample);
  await rail.click();
  await byName('添加插件').click();
  await page.getByRole('menuitem', { name: '从文件夹…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: '插件文件夹路径' }).fill('/tmp/example');
  await dialog.getByRole('button', { name: '安装', exact: true }).click();
  await page.locator('[data-plugin-details="local.sample"]').waitFor();
  await page.getByRole('tab', { name: '权限', exact: true }).click();
  await byName('撤销工作日志授权').click();
  await byName('允许本机所有项目').waitFor();
  assert.deepEqual(await page.evaluate(() => window.pluginState.installed[0].grants), []);
});

for (const mode of ['sandboxed-ui', 'trusted-worker', 'trusted-ui']) {
  test('插件安装默认授予全部声明权限，无二次确认 · ' + mode, async (t) => {
    const { page, rail, byName } = await open(t, { withTask: false });
    await page.evaluate(
      ({ pkg, mode }) => {
        pkg.manifest.capabilities = [
          'workspace:read',
          'chat:read',
          'agent:read',
          'testing:trial',
          'testing:web',
          'testing:desktop',
          'storage:own',
          'agent:launch',
          'automation:write',
        ];
        pkg.manifest.execution = mode;
        if (mode === 'trusted-worker') pkg.manifest.main = 'worker.mjs';
        if (mode === 'trusted-ui') pkg.manifest.items.find((i) => i.kind === 'panels').frame = 'react';
        window.manualPackage = pkg;
      },
      { pkg: sample, mode },
    );
    await rail.click();
    await byName('添加插件').click();
    await page.getByRole('menuitem', { name: '从文件夹…' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox', { name: '插件文件夹路径' }).fill('/tmp/example');
    await dialog.getByRole('button', { name: '安装', exact: true }).click();
    await page.locator('[data-plugin-details="local.sample"]').waitFor();
    assert.equal(await dialog.count(), 0);
    const installed = await page.evaluate(() => window.pluginState.installed[0]);
    assert.deepEqual(
      installed.grants.map((g) => g.capability),
      ['workspace:read', 'chat:read', 'agent:read', 'testing:trial', 'testing:web', 'testing:desktop'],
    );
    assert.equal(installed.enabled, true);
    assert.equal(installed.running, mode === 'trusted-worker');
    assert.equal(installed.reactTrustHash, mode === 'trusted-ui' ? installed.current.manifest.hash : '');
    assert.equal(
      await page.evaluate(
        () => window.calls.filter(([n]) => ['PluginService.Grant', 'PluginService.TrustReact'].includes(n)).length,
      ),
      0,
    );
  });
}

test('插件新文件路径与加载失败使用 Popover，关闭丢弃草稿，提交路径后直接创建', async (t) => {
  const extension = structuredClone(sample);
  extension.manifest.kinds.push('newFiles');
  extension.manifest.items.push({ kind: 'newFiles', id: 'new-test', title: '字节文件', extension: '.test', extensions: [] });
  const { page } = await open(t, { packages: [extension], assets: sampleAssets, files: ['demo.test'] });
  const asset = '**/' + json('../../../dist/.vite/manifest.json')['src/chat/plugins/workspace/document.tsx'].file;
  await page.route(asset, (route) => route.abort());
  const show = async () => {
    await (await explorer(page, 'demo.test')).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '新建 字节文件', exact: true }).click();
  };
  await show();
  const failure = page.locator('[data-action-popover]').getByRole('alert').filter({ hasText: '插件文档加载失败' });
  await failure.waitFor();
  assert.equal(await page.locator('[data-slot=dialog-overlay]').count(), 0);
  await page.keyboard.press('Escape');
  await failure.waitFor({ state: 'detached' });
  await show();
  await failure.waitFor();
  await page.unroute(asset);
  await failure.getByRole('button', { name: '重试', exact: true }).click();
  const surface = page.locator('[data-action-popover][aria-label="新建 字节文件"]');
  await surface.waitFor();
  await page.waitForFunction(() => {
    const row = document.querySelector('[data-tree-file="demo.test"]').getBoundingClientRect();
    const popup = document.querySelector('[data-action-popover]').getBoundingClientRect();
    return Math.abs(popup.y - row.bottom - 8) < 2 || Math.abs(popup.bottom - row.y + 8) < 2;
  });
  assert.equal(await page.locator('[data-slot=dialog-overlay]').count(), 0);
  await surface.getByLabel('文件相对路径').fill('draft.test');
  await page.keyboard.press('Escape');
  await surface.waitFor({ state: 'detached' });
  await page.locator('[data-tree-file="demo.test"]:focus').waitFor();
  await show();
  assert.equal(await surface.getByLabel('文件相对路径').inputValue(), '未命名.test');
  await surface.getByLabel('文件相对路径').fill('review.test');
  await surface.getByRole('button', { name: '创建文件', exact: true }).click();
  await page.waitForFunction(() => window.created === 'review.test');
  await surface.waitFor({ state: 'detached' });
  await page.locator('[data-plugin-editor] iframe').waitFor();
  assert.equal(await page.locator('[data-plugin-review]').count(), 0);
});
