// Invoked by TestDesktopBrowserFixture. JSON travels over private pipes to a
// disposable Go test process, never through a network service.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { preview } from 'vite';
import { chromium, webkit } from 'playwright';
import { desktop } from './desktop.mjs';

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const replies = lines[Symbol.asyncIterator]();
const receive = async () => JSON.parse((await replies.next()).value);
const fixture = await receive();
const server = await preview({
  configFile: false,
  logLevel: 'silent',
  build: { outDir: process.env.WORK_DESKTOP_SITE || 'dist' },
  preview: { host: '127.0.0.1', port: 0, open: false },
});
const engine = process.env.WORK_PREVIEW_BROWSER === 'chromium' ? chromium : webkit;
const browser = await engine.launch();
const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1370, height: 870 } });
page.setDefaultTimeout(5000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const url = server.resolvedUrls.local[0];
await page.route(/^https?:/, (route) =>
  new URL(route.request().url()).origin === new URL(url).origin ? route.continue() : route.abort(),
);
let pending = Promise.resolve();
const methods = [];
await page.exposeBinding('desktopFixture', ({ frame }, request) => {
  if (frame !== page.mainFrame()) throw Error('trusted renderer only');
  methods.push(request.method || request.op);
  const next = pending.then(async () => {
    process.stdout.write(JSON.stringify(request) + '\n');
    const { result, error } = await receive();
    if (error) throw Error(error);
    return result;
  });
  pending = next.catch(() => {});
  return next;
});
function init({ release, html }) {
  const other = window.mygo.callWith;
  const grants = ['testing:desktop', 'chat:read'].map((capability) => ({ capability, project: '/alpha', identity: 'alpha' }));
  const state = {
    project: '/alpha',
    identity: 'alpha',
    epoch: '1',
    installed: [{ current: release, enabled: true, grants, settings: {} }],
    bundles: [],
    logs: [],
    catalogs: [],
    selected: {},
    checked: 0,
    checking: false,
    autoCheck: false,
  };
  window.mygo.callWith = async (name, args, opts) => {
    const [a, b, c, d, e] = args;
    switch (name) {
      case 'AppService.Chat':
        // Local transcript only. There is no model or external request.
        b.listener({ delta: '前缀检查「操作通过」后缀' });
        return { usage: { tokens: 20, window: 32000 } };
      case 'PluginService.List':
        return structuredClone(state);
      case 'PluginService.Asset':
        return html;
      case 'PluginService.Methods':
        return window.desktopFixture({ op: 'methods', instance: d });
      case 'PluginService.FrameCall':
        return window.desktopFixture({ op: 'call', instance: c, method: d, raw: e });
      case 'PluginService.ResolveDesktopReview':
        return window.desktopFixture({ op: 'resolve', instance: a, ticket: b, choice: c, approved: d });
      case 'PluginService.HideDesktopFrame':
        return window.desktopFixture({ op: 'hide', instance: a });
      case 'PluginService.DetachFrame':
        return window.desktopFixture({ op: 'detach', instance: a });
      default:
        return name.startsWith('PluginService.') ? '' : other(name, args, opts);
    }
  };
}
try {
  await page.addInitScript({
    content:
      'if (window===window.top) { (' +
      desktop.toString() +
      ')(' +
      JSON.stringify({ theme: 'light', agent: 'codex', leftSidebarView: 'workspaces' }) +
      '); (' +
      init.toString() +
      ')(' +
      JSON.stringify(fixture) +
      ') }',
  });
  await page.goto(url);
  const tab = page.locator('[data-app-rail-item="panel:local.test-desktop/desktop"]');
  await tab.waitFor();
  const mark = tab.locator('svg[data-brand="test-desktop"] image');
  await mark.waitFor({ state: 'attached' });
  assert.match(await mark.evaluate((node) => node.href.baseVal), /^data:image\/svg\+xml/);
  const composer = page.locator('[data-native-chat-dock-pinned] [data-native-chat-prompt-editor]');
  await composer.fill('仅用于本机测试的草稿片段');
  await composer.press('Enter');
  const reply = page.locator('[data-native-chat-quote-source]').getByText('前缀检查「操作通过」后缀', { exact: true }).first();
  await reply.evaluate((el) => {
    const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
    const range = document.createRange();
    range.setStart(text, 2);
    range.setEnd(text, text.length - 2);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    const box = range.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2, clientX: box.left + 4, clientY: box.top + 3 }));
  });
  await page.getByRole('menuitem').filter({ hasText: '作为测试草稿' }).click();
  const plugin = page.frameLocator('#plugin-page iframe');
  const button = (name) => plugin.getByRole('button', { name, exact: true });
  const target = page.locator('[data-plugin-review="desktop.select"]');
  const review = page.locator('[data-plugin-review="desktop.run"]');
  const shot = async (name) => {
    if (process.env.WORK_PLUGIN_SHOTS)
      await page.screenshot({ path: process.env.WORK_PLUGIN_SHOTS + '/' + name + '.png', animations: 'disabled' });
  };
  await button('选择应用').waitFor();
  const iconWidth = await plugin.locator('h1 img[alt=""]').evaluate(async (icon) => {
    await icon.decode();
    return icon.naturalWidth;
  });
  assert.equal(iconWidth, 32);
  await button('导入草稿').click();
  await button('读取选中文字').click();
  await button('追加步骤').click();
  assert.equal(await plugin.getByRole('textbox', { name: '中文步骤' }).inputValue(), '检查「操作通过」');
  await button('撤回').click();
  assert.equal(methods.includes('testing.desktop.select'), false);
  await button('插入示例').click();
  async function prepare(capture = false) {
    await button('选择应用').click();
    await target.getByRole('button', { name: fixture.name, exact: true }).click();
    if (capture) await shot('work-picker');
    await target.getByRole('button', { name: '选择此应用' }).click();
    await button('读取窗口').click();
    await plugin.getByText('工作台专用测试窗口', { exact: true }).first().waitFor();
    const body = await plugin.getByRole('main').innerText();
    assert.doesNotMatch(body, /PRIVATE_CONTENT|DO_NOT_READ|NEVER_EXPOSE/);
    if (capture) {
      if ((await plugin.getByRole('list', { name: '窗口控件' }).getByRole('listitem').count()) > 6)
        await button('仅可操作').click();
      await shot('work-editor');
    }
    await button('审阅运行').click();
    if (!(await plugin.locator('html').evaluate(() => window.work.host.reviewsTestRuns))) await button('交给 Work 确认').click();
    await review.waitFor();
    assert.doesNotMatch(await review.innerText(), /样例/);
    assert.match(await review.innerText(), /2 字/);
    if (capture) await shot('work-confirmation');
  }
  await prepare(true);
  await review.getByRole('button', { name: '取消', exact: true }).click();
  await button('选择应用').waitFor();
  await prepare();
  await review.getByRole('button', { name: '确认执行一次' }).click();
  await plugin.getByText('5 / 5 通过').waitFor();
  await shot('work-passed');
  await button('运行记录').click();
  await plugin.getByText('步骤时间轴').waitFor();
  await shot('work-history');
  assert.doesNotMatch(await plugin.getByRole('main').innerText(), /测试名称|样例|工作台专用测试窗口/);
  await button('步骤编排').click();
  await prepare();
  await review.getByRole('button', { name: '确认执行一次' }).click();
  await plugin.getByText('执行中', { exact: true }).first().waitFor();
  await page.getByRole('button', { name: '关闭 本机应用测试', exact: true }).click();
  await page.waitForTimeout(400);
  assert.ok(methods.includes('hide') || methods.includes('detach'));
  await tab.click();
  await button('运行记录').click();
  await plugin.getByText('已停止', { exact: true }).first().waitFor();
  await plugin.getByText('已跳过', { exact: true }).first().waitFor();
  assert.equal(methods.filter((m) => m === 'testing.runs.start').length, 3);
  assert.deepEqual(errors, []);
  console.error(engine.name(), 'Work selected reply, picker, review cancellation, 5 native steps, replay and hide passed');
} catch (err) {
  console.error('Desktop fixture error', err, errors, methods.slice(-14));
  console.error('Renderer:', (await page.locator('body').innerText()).slice(-380));
  for (const frame of page.frames().slice(1))
    console.error(
      'Fixture:',
      (
        await frame
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(-320),
    );
  process.exitCode = 1;
} finally {
  await browser.close();
  await pending;
  await server.close();
  lines.close();
  process.stdin.unref();
}
