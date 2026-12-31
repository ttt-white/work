import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewPage } from '../support/preview.mjs';

function desktop() {
  const self = { id: 'ab'.repeat(32), name: '家里 Mac', os: 'darwin' };
  const peer = { id: 'cd'.repeat(32), name: '公司 Windows', os: 'windows' };
  const host = { device: peer, connected: true, via: 'relay', latency: 38, error: '' };
  const state = {
    self,
    settings: { name: self.name, enabled: false, mode: 'lan', relay: '', pin: '', port: 48438 },
    hosts: [],
    addresses: [],
    authorized: [],
    relayOnline: false,
    hasToken: false,
    inviteExpires: 0,
    requestExpires: 0,
    inviteRevision: 0,
    requestRevision: 0,
  };
  const project = { path: 'D:\\应用\\样例 项目', name: '样例 项目', branch: 'main' };
  const workspace = { ...project, recent: [project], files: [], changes: [], branches: [], detached: false };
  const expires = Math.floor(Date.now() / 1000) + 600;
  const controls = new Set();
  if (window.testPaired) state.authorized = [{ device: peer, expires: 0 }];
  if (window.testRelay) {
    Object.assign(state.settings, { mode: 'relay', relay: 'wss://relay.example.com:443', enabled: true });
    state.relayOnline = true;
    state.hasToken = true;
  }
  window.calls = [];
  window.payloads = [];
  window.offline = false;
  window.mygo = {
    on: () => () => {},
    channel: (listener) => ({ listener }),
    async callWith(method, args) {
      window.calls.push(method === 'RemoteService.Call' ? args[0] : method);
      window.payloads.push({ method, args });
      switch (method) {
        case 'RemoteService.PrepareHostSetup':
          if (window.testHostPackageMissing) throw new Error('当前版本尚无可用的 Windows 主机包，请在正式发布后重试');
          state.requestExpires = expires;
          return {
            revision: ++state.requestRevision,
            version: '0.3.7',
            size: 12_600_000,
            device: self,
            expires,
            command: 'powershell.exe -NoProfile -Command "verified-host-installer"',
          };
        case 'RemoteService.BrowseDirectory': {
          const path = args[0] || 'C:\\Users\\me';
          return {
            path,
            parent: path === 'D:\\' ? path : 'D:\\',
            next: -1,
            roots: [
              { name: '用户目录', path: 'C:\\Users\\me', directory: true },
              { name: 'D:\\', path: 'D:\\', directory: true },
            ],
            entries:
              path === 'D:\\'
                ? [
                    { name: '.隐藏项目', path: 'D:\\.隐藏项目', directory: true },
                    { name: '说明.txt', path: 'D:\\说明.txt', directory: false },
                  ]
                : [],
          };
        }
        case 'RemoteService.AddProject':
          Object.assign(workspace, { path: args[0], name: args[0].split('\\').pop(), branch: '' });
          return structuredClone(workspace);
        case 'RemoteService.Status':
          return structuredClone(state);
        case 'RemoteService.Pending':
          return state.pending ?? null;
        case 'RemoteService.Request':
          state.requestExpires = expires;
          return { link: 'work://pair/v1#request', revision: ++state.requestRevision, expires, device: self };
        case 'RemoteService.Pair':
          state.hosts = [host];
          state.requestExpires = 0;
          return peer.id;
        case 'RemoteService.Configure':
          state.settings = args[0];
          state.addresses = ['192.168.0.10:48438'];
          break;
        case 'RemoteService.Invite':
          state.inviteExpires = expires;
          return { link: 'work://pair/v1#invite', revision: ++state.inviteRevision, expires, device: self };
        case 'RemoteService.Inspect':
          return { device: peer, expires };
        case 'RemoteService.Grant':
          state.authorized = [{ device: peer, expires }];
          return 'work://pair/v1#grant';
        case 'RemoteService.MobileControl': {
          if (args[0] !== peer.id) throw new Error('未知设备');
          const scope = args[1].startsWith('chat-') ? 'chat' : 'orchestration';
          if (args[1].endsWith('enable')) controls.add(scope);
          if (args[1].endsWith('disable')) controls.delete(scope);
          return controls.has(scope);
        }
        case 'RemoteService.Revoke':
          state.authorized = [];
          break;
        case 'RemoteService.WindowHost':
          return { ...host, connected: !window.offline };
        case 'RemoteService.Tasks':
          return [
            {
              kind: 'chat',
              id: 'test-turn',
              startedAt: Date.now(),
              workspace: project.path,
              agent: 'claude',
              model: 'example',
              prompt: '来自公司主机的任务',
              done: location.search.includes('outcome='),
              failure: location.search.includes('outcome=failed') ? '主机执行失败' : '',
            },
          ];
        case 'RemoteService.ResumeTurn':
          args[1].listener({ delta: '重新接收到的内容' });
          if (location.search.includes('outcome=failed'))
            return { remoteFailure: '主机执行失败', usage: { tokens: 1, window: 200 } };
          if (location.search.includes('outcome=offline')) throw Error('连接中断');
          return { usage: { tokens: 1, window: 200 } };
        case 'RemoteService.Call': {
          switch (args[0]) {
            case 'workspace':
            case 'workspaceDetails':
            case 'selectWorkspace':
              return JSON.stringify(workspace);
            case 'catalog':
              return JSON.stringify({ models: [], unavailable: [] });
            case 'listWorktrees':
              return JSON.stringify({ repositoryPath: project.path, rootPath: project.path, worktrees: [], branches: [] });
            default:
              return '[]';
          }
        }
        case 'AppService.Workspace':
        case 'AppService.WorkspaceDetails':
          return { path: '', branch: '', recent: [], files: [], changes: [], branches: [] };
        case 'AppService.Catalog':
          return { models: [], unavailable: [] };
        case 'AppService.GetAwakeStatus':
          return { mode: 'off', screen: false, active: false, revision: 1 };
        case 'AppService.ClaimAutomationTerminal':
          return { runId: '' };
        default:
          return [];
      }
    },
  };
}

test('本地窗口配置共享、异地授权、撤销和打开远程主机', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop);
  await page.goto(url);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog');
  await page.locator('[data-app-rail-item="account"]').click();
  await page.locator('[data-settings-nav="remote"]').click();
  await button('生成异地申请').click();
  assert.equal(await dialog.locator('textarea').inputValue(), 'work://pair/v1#request');
  await dialog.getByText('关闭', { exact: true }).first().click();
  await button('添加主机').click();
  await dialog.locator('textarea').fill('work://pair/v1#grant');
  await dialog.getByText('添加主机', { exact: true }).click();
  await button('打开').click();
  await page.locator('[aria-label="允许远程连接"]').click();
  await button('导入申请').click();
  await dialog.locator('textarea').fill('work://pair/v1#request');
  await button('查看申请').click();
  await dialog.getByText(/CDCD CDCD/).waitFor();
  await dialog.getByText(/查看项目对话并续聊/).waitFor();
  await button('确认授权').click();
  await dialog.locator('textarea[readonly]').waitFor();
  assert.equal(await dialog.locator('textarea').inputValue(), 'work://pair/v1#grant');
  await page.keyboard.press('Escape');
  assert.equal(await button('允许对话控制').count(), 0);
  await button('撤销授权').click();
  await dialog.getByRole('button', { name: '撤销设备授权' }).click();
  await page.getByText('已授权设备').waitFor({ state: 'hidden' });
  const calls = await page.evaluate(() => window.calls);
  assert.ok(calls.includes('RemoteService.Open'));
  assert.ok(calls.includes('RemoteService.Revoke'));
});

test('远程设置保存期间的新编辑保留，状态刷新完成后只清除已提交的草稿', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop);
  await page.addInitScript(() => {
    const previous = window.mygo.callWith;
    window.savedConfigurations = [];
    window.holdSavedStatus = false;
    window.mygo.callWith = async (method, args, options) => {
      if (method === 'RemoteService.Configure') {
        window.savedConfigurations.push(structuredClone(args));
        await new Promise((resolve) => (window.finishConfiguration = resolve));
      }
      if (method === 'RemoteService.Status' && window.holdSavedStatus)
        await new Promise((resolve) => (window.finishSavedStatus = resolve));
      return previous(method, args, options);
    };
  });
  await page.goto(url);
  await page.locator('[data-app-rail-item=account]').click();
  await page.locator('[data-settings-nav=remote]').click();
  const name = page.getByRole('textbox', { name: '设备名称', exact: true });
  await name.fill('已提交的名称 A');
  await page.getByRole('combobox', { name: '连接方式', exact: true }).click();
  await page.getByRole('option', { name: '公网加密中继', exact: true }).click();
  const token = page.getByLabel('中继密钥', { exact: true });
  await token.fill('submitted-token-a');
  const save = page.getByRole('button', { name: '保存设置', exact: true });
  await save.click();
  await page.waitForFunction(() => window.savedConfigurations.length === 1);
  await name.fill('保存期间的新名称 B');
  await token.fill('new-token-b');
  await page.evaluate(() => {
    window.holdSavedStatus = true;
    window.finishConfiguration();
  });
  await page.waitForFunction(() => typeof window.finishSavedStatus === 'function');
  assert.equal(await name.inputValue(), '保存期间的新名称 B');
  assert.equal(await token.inputValue(), 'new-token-b');
  await page.evaluate(() => {
    window.holdSavedStatus = false;
    window.finishSavedStatus();
  });
  await page.waitForFunction(() =>
    [...document.querySelectorAll('button')].some((el) => el.textContent === '保存设置' && !el.disabled),
  );
  assert.equal(await name.inputValue(), '保存期间的新名称 B');
  assert.equal(await token.inputValue(), 'new-token-b');
  assert.deepEqual(await page.evaluate(() => [window.savedConfigurations[0][0].name, window.savedConfigurations[0][1]]), [
    '已提交的名称 A',
    'submitted-token-a',
  ]);
  await save.click();
  await page.waitForFunction(() => window.savedConfigurations.length === 2);
  await page.evaluate(() => window.finishConfiguration());
  await save.waitFor({ state: 'detached' });
  assert.equal(await name.inputValue(), '保存期间的新名称 B');
  assert.equal(await token.inputValue(), '');
  assert.deepEqual(await page.evaluate(() => [window.savedConfigurations[1][0].name, window.savedConfigurations[1][1]]), [
    '保存期间的新名称 B',
    'new-token-b',
  ]);
});
test('保存后的状态读取被后台刷新抢占时，较新确认仍清除已保存草稿和密钥', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop);
  await page.addInitScript(() => {
    const previous = window.mygo.callWith;
    window.statusWaiters = [];
    window.holdStatus = false;
    window.mygo.callWith = async (method, args, options) => {
      if (method === 'RemoteService.Status' && window.holdStatus)
        await new Promise((resolve) => window.statusWaiters.push(resolve));
      return previous(method, args, options);
    };
  });
  await page.goto(url);
  await page.locator('[data-app-rail-item=account]').click();
  await page.locator('[data-settings-nav=remote]').click();
  const name = page.getByRole('textbox', { name: '设备名称', exact: true });
  await name.fill('后台读取确认的名称');
  await page.getByRole('combobox', { name: '连接方式', exact: true }).click();
  await page.getByRole('option', { name: '公网加密中继', exact: true }).click();
  const token = page.getByLabel('中继密钥', { exact: true });
  await token.fill('saved-before-background-read');
  await page.evaluate(() => {
    window.holdStatus = true;
  });
  const save = page.getByRole('button', { name: '保存设置', exact: true });
  await save.click();
  await page.waitForFunction(() => window.statusWaiters.length === 1);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForFunction(() => window.statusWaiters.length === 2);
  await page.evaluate(() => window.statusWaiters[1]());
  await save.waitFor({ state: 'detached' });
  assert.equal(await name.inputValue(), '后台读取确认的名称');
  assert.equal(await token.inputValue(), '');
  await page.evaluate(() => window.statusWaiters[0]());
  await page.waitForFunction(() => window.calls.filter((method) => method === 'RemoteService.Status').length >= 3);
  assert.equal(await token.inputValue(), '');
  assert.equal(await save.count(), 0);
});

test('远程窗口只读取主机项目，断线恢复只订阅一次，不重发 AI 请求', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop);
  await page.goto(url + '?remote=demo&hostOS=windows&hostName=Office');
  await page
    .getByText(/加密中继 · 38 ms/)
    .first()
    .waitFor();
  await page.getByText('重新接收到的内容', { exact: true }).first().waitFor();
  await page.evaluate(() => {
    window.offline = true;
  });
  await page
    .getByText(/主机离线/)
    .first()
    .waitFor();
  await page.evaluate(() => {
    window.offline = false;
  });
  await page
    .getByText(/加密中继 · 38 ms/)
    .first()
    .waitFor();
  await page.waitForFunction(() => window.calls.filter((m) => m === 'RemoteService.Tasks').length > 1);
  const calls = await page.evaluate(() => window.calls);
  assert.ok(calls.includes('workspace'));
  assert.equal(calls.filter((m) => m === 'RemoteService.ResumeTurn').length, 1);
  assert.ok(
    !calls.some((m) => ['AppService.Workspace', 'AppService.Chat', 'RemoteService.Chat', 'AppService.Catalog'].includes(m)),
  );
});

for (const outcome of ['ok', 'failed', 'offline'])
  test('远程回执只确认已收到的终态 · ' + outcome, async (t) => {
    const { page, url } = await previewPage(t);
    await page.addInitScript(desktop);
    await page.goto(url + '?remote=demo&hostOS=windows&hostName=Office&outcome=' + outcome);
    await page
      .getByText(/重新接收到的内容/)
      .first()
      .waitFor();
    const state = () =>
      page.evaluate(() => ({
        receipts: JSON.parse(localStorage.getItem('work:remote:demo:turn-receipts') || '[]'),
        reads: window.calls.filter((m) => m === 'RemoteService.ResumeTurn').length,
        writes: window.calls.filter((m) => m === 'RemoteService.Chat').length,
      }));
    assert.equal((await state()).reads, 1);
    assert.equal((await state()).receipts.includes('test-turn'), outcome !== 'offline');
    await page.reload();
    await page.waitForFunction(
      () => window.calls.includes('RemoteService.Tasks') && document.querySelector('[data-native-chat-pane]'),
    );
    if (outcome === 'offline') await page.waitForFunction(() => window.calls.includes('RemoteService.ResumeTurn'));
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal((await state()).reads, outcome === 'offline' ? 1 : 0);
    assert.equal((await state()).writes, 0);
  });

async function settingsPage(t, relay = false, paired = false) {
  const { page, url } = await previewPage(t);
  // Playwright does not guarantee relative init script order.
  await page.addInitScript({ content: `window.testRelay = ${relay}; window.testPaired = ${paired}; (${desktop.toString()})();` });
  await page.goto(url);
  await page.locator('[data-app-rail-item="account"]').click();
  await page.locator('[data-settings-nav="remote"]').click();
  await page.locator('[data-remote-settings] input').first().waitFor();
  return page;
}

test('已配对设备默认完整权限，仅提供整台设备撤销', async (t) => {
  const page = await settingsPage(t, true, true);
  await page.getByText('已授权设备', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: /允许.*控制|关闭.*控制/ }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '撤销授权', exact: true }).count(), 1);
  assert.equal(await page.evaluate(() => window.calls.includes('RemoteService.MobileControl')), false);
});

test('连接教程分章节展示，跳转不会保存草稿或改变授权', async (t) => {
  const page = await settingsPage(t, true);
  const guide = page.locator('[data-remote-guide]');
  const button = (label) => guide.getByRole('button', { name: label, exact: true });
  const input = page.getByLabel('设备名称', { exact: true });
  await input.fill('尚未保存的设备名');
  assert.equal(await button('连接教程').getAttribute('aria-expanded'), 'false');
  const start = await page.evaluate(() => window.calls.length);
  await button('连接教程').click();
  await guide.getByText(/TCP 48438/).waitFor();
  for (const [chapter, text] of [
    ['即时配对', '10 分钟'],
    ['异地配对', '24 小时'],
    ['手机连接', 'https://relay.example.com:9443/mobile/'],
    ['使用与排查', 'git status --short'],
  ]) {
    await guide.getByText(chapter, { exact: true }).first().click();
    await guide.getByRole('region', { name: chapter }).getByText(text, { exact: false }).first().waitFor();
  }
  await guide.getByText('手机网页无法打开、无法扫码或连接失败', { exact: true }).click();
  await guide.getByText(/确认 9443 端口已放行/).waitFor();
  await button('前往远程服务器').click();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'remote-servers');
  await button('前往此电脑').click();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'remote-sharing');
  await guide.getByText('手机连接', { exact: true }).first().click();
  if (process.env.WORK_MOBILE_SCREENSHOTS)
    await page.screenshot({ path: process.env.WORK_MOBILE_SCREENSHOTS + '/desktop-guide.png' });
  await page.setViewportSize({ width: 650, height: 640 });
  await guide.evaluate((el) => {
    el.style.maxWidth = '300px';
  });
  assert.ok(
    await guide.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth + 1 &&
        [...el.querySelectorAll('button')].every((b) => b.scrollWidth <= b.clientWidth + 1),
    ),
  );
  await button('连接教程').click();
  assert.equal(await input.inputValue(), '尚未保存的设备名');
  const writes = await page.evaluate(
    (n) =>
      window.calls
        .slice(n)
        .filter((m) => m.startsWith('RemoteService.') && !['RemoteService.Status', 'RemoteService.Pending'].includes(m)),
    start,
  );
  assert.deepEqual(writes, []);
});

test('手机配对二维码本地生成，局域网模式只提供桌面链接', async (t) => {
  const page = await settingsPage(t, true);
  const outside = [];
  page.on('request', (r) => {
    if (r.url().includes('relay.example.com')) outside.push(r.url());
  });
  await page.getByRole('button', { name: '生成配对链接' }).click();
  const dialog = page.getByRole('dialog');
  const image = dialog.getByRole('img', { name: '手机配对二维码' });
  await image.waitFor();
  assert.match(await image.getAttribute('src'), /^data:image\/png;base64,/);
  assert.equal(await dialog.locator('textarea').inputValue(), 'work://pair/v1#invite');
  await dialog.getByText('https://relay.example.com:9443/mobile/', { exact: true }).waitFor();
  if (process.env.WORK_MOBILE_SCREENSHOTS)
    await page.screenshot({ path: process.env.WORK_MOBILE_SCREENSHOTS + '/desktop-qr.png' });
  await dialog.getByRole('button', { name: '放大二维码' }).click();
  const enlarged = page.getByRole('dialog', { name: '扫描配对二维码' });
  await enlarged.getByText(/主机指纹 · ABAB/).waitFor();
  await enlarged.getByRole('img').waitFor();
  // Let the nested dialog take over the Escape handler after it mounts.
  await enlarged.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.keyboard.press('Escape');
  await enlarged.waitFor({ state: 'hidden' });
  await image.waitFor();
  assert.deepEqual(outside, []);
  const local = await settingsPage(t);
  await local.locator('[aria-label="允许远程连接"]').click();
  await local.getByRole('button', { name: '生成配对链接' }).click();
  await local.getByRole('dialog').locator('textarea').waitFor();
  assert.equal(await local.getByRole('img', { name: '手机配对二维码' }).count(), 0);
});

test('远程项目入口使用 Popover，路径草稿关闭即丢弃，提交失败原地保留输入', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop);
  await page.goto(url + '?remote=demo&hostOS=windows&hostName=Office&outcome=ok');
  await page.locator('[data-left-view=workspaces]').click();
  await page.getByRole('button', { name: '添加项目', exact: true }).click();
  const surface = page.locator('[data-action-popover][aria-label="打开远程项目"]');
  await surface.waitFor();
  assert.equal(await page.locator('[data-slot=dialog-overlay]').count(), 0);
  await surface.getByLabel('主机文件夹路径').fill('D:\\draft');
  await page.keyboard.press('Escape');
  await surface.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '添加项目', exact: true }).click();
  await surface.getByLabel('主机文件夹路径').waitFor();
  await page.waitForFunction(() => document.querySelector('[aria-label="主机文件夹路径"]').value === 'C:\\Users\\me');
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, args, options) => {
      if (method === 'RemoteService.AddProject') throw new Error('远程项目失败测试');
      return call(method, args, options);
    };
  });
  await surface.getByLabel('主机文件夹路径').fill('D:\\missing');
  await surface.getByRole('button', { name: '添加并打开', exact: true }).click();
  await surface.getByRole('alert').waitFor();
  assert.equal(await surface.getByLabel('主机文件夹路径').inputValue(), 'D:\\missing');
});

for (const missing of [false, true])
  test('Windows 无界面主机安装向导 · ' + (missing ? '尚未发布' : '生成命令并配对'), async (t) => {
    const { page, url } = await previewPage(t);
    await page.addInitScript({ content: 'window.testHostPackageMissing = ' + missing + '; (' + desktop.toString() + ')();' });
    await page.goto(url);
    await page.locator('[data-app-rail-item="account"]').click();
    await page.locator('[data-settings-nav="remote"]').click();
    await page.getByRole('button', { name: '添加主机', exact: true }).click();
    await page.getByRole('button', { name: 'Windows 无界面主机', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Windows 无界面主机' });
    await dialog.getByRole('button', { name: '生成安装命令' }).click();
    if (missing) {
      await dialog.getByRole('alert').filter({ hasText: '尚无可用' }).waitFor();
      assert.equal(await dialog.getByLabel('PowerShell 安装命令').count(), 0);
      assert.equal(await page.evaluate(() => window.calls.includes('RemoteService.Pair')), false);
    } else {
      await dialog.getByLabel('PowerShell 安装命令').waitFor();
      assert.match(await dialog.getByLabel('PowerShell 安装命令').inputValue(), /verified-host-installer/);
      await dialog.getByText(/ABAB ABAB/).waitFor();
      await dialog.getByLabel('3. 粘贴 Windows 返回的授权链接').fill('work://pair/v1#grant');
      await dialog.getByRole('button', { name: '完成连接' }).click();
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.calls.includes('RemoteService.Pair')), true);
    }
  });

test('远程项目可浏览磁盘、隐藏目录并添加项目，不调用本地文件选择器', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop);
  await page.goto(url + '?remote=demo&hostOS=windows&hostName=Office&outcome=ok');
  await page.locator('[data-left-view=workspaces]').click();
  await page.getByRole('button', { name: '添加项目', exact: true }).click();
  const surface = page.locator('[data-action-popover][aria-label="打开远程项目"]');
  await surface.getByRole('button', { name: 'D:\\', exact: true }).click();
  await surface.getByRole('button', { name: '.隐藏项目', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="主机文件夹路径"]').value === 'D:\\.隐藏项目');
  await surface.getByRole('button', { name: '添加并打开' }).click();
  await surface.waitFor({ state: 'detached' });
  const payloads = await page.evaluate(() => window.payloads);
  assert(payloads.some((p) => p.method === 'RemoteService.AddProject' && p.args[0] === 'D:\\.隐藏项目'));
  assert(!payloads.some((p) => p.method === 'AppService.PickProjectFolders'));
});
