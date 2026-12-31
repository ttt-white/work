import assert from 'node:assert/strict';
import { fixture } from '../support/mobile.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import QRCode from 'qrcode';

const { webkit, chromium } = createRequire(import.meta.url)('playwright');

for (const [name, engine] of Object.entries({ webkit, chromium })) {
  test(
    'H5 ' + name + ' 应用内窗口在加载设备身份之前停止，重试也不启动 Worker',
    { skip: process.platform === 'win32' },
    async (t) => {
      const host = await fixture(t);
      const browser = await engine.launch();
      t.after(() => browser.close());
      for (const bridge of ['mygo', '__mygo', 'webkit']) {
        const page = await browser.newPage({ ignoreHTTPSErrors: true });
        await page.addInitScript((bridge) => {
          Object.defineProperty(window, bridge, { value: { runtime: {}, messageHandlers: {} } });
          window.workerStarts = 0;
          window.Worker = class {
            constructor() {
              window.workerStarts++;
              throw new Error('unexpected identity worker');
            }
          };
        }, bridge);
        await page.goto(host.url + '#pair=temporary');
        const warning = page.getByText(/请用独立的 Safari/);
        await warning.waitFor();
        assert.equal(page.url(), host.url);
        await page.getByRole('button', { name: '重新加载' }).click();
        await warning.waitFor();
        assert.equal(await page.evaluate(() => window.workerStarts), 0);
        await page.close();
      }
    },
  );
}

for (const [name, engine] of Object.entries({ webkit, chromium })) {
  for (const [operation, fault, message] of [
    [
      '写入',
      'IDBObjectStore.prototype.put = function () { throw new DOMException("cannot clone", "DataCloneError") };',
      /无法保存手机身份.*浏览器存储/,
    ],
    [
      '读取',
      'IDBFactory.prototype.open = function () { throw new DOMException("denied", "SecurityError") };',
      /无法读取手机身份.*浏览器存储/,
    ],
  ]) {
    test(
      'H5 ' + name + ' 手机身份' + operation + '失败显示存储提示，恢复后可重新加载',
      { timeout: 90000, skip: process.platform === 'win32' },
      async (t) => {
        const host = await fixture(t);
        const browser = await engine.launch();
        t.after(() => browser.close());
        const page = await browser.newPage({ ignoreHTTPSErrors: true });
        page.setDefaultTimeout(15000);
        const worker = '**/mobile/assets/worker-*.js';
        await page.route(worker, async (route) => {
          const asset = new URL(route.request().url()).pathname.split('/').at(-1);
          const js = await readFile(join(process.env.WORK_MOBILE_TEST_SITE || 'build/mobile/site', 'assets', asset), 'utf8');
          await route.fulfill({
            contentType: 'text/javascript',
            body: fault + js,
          });
        });
        await page.goto(host.url);
        await page.getByText(message).waitFor();
        assert.doesNotMatch(await page.locator('body').innerText(), /请检查网络/);
        await page.unroute(worker);
        await page.getByRole('button', { name: '重新加载' }).click();
        await page.getByRole('button', { name: '粘贴配对链接' }).click();
        await page.getByLabel('配对链接或异地授权').waitFor();
      },
    );
  }
}

for (const [name, engine] of Object.entries({ webkit, chromium }))
  test(
    'H5 ' + name + ' 真实配对、文件、Git、AI、终端与断线续接',
    { timeout: 180000, skip: process.platform === 'win32' },
    async (t) => {
      const host = await fixture(t);
      const browser = await engine.launch();
      const context = await browser.newContext({
        locale: 'zh-CN',
        isMobile: true,
        hasTouch: true,
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        ignoreHTTPSErrors: true,
      }); // httptest's temporary loopback certificate only
      const page = await context.newPage();
      const issues = [];
      const button = (label) => page.getByRole('button', { name: label, exact: true });
      const screenshot = async (key) => {
        if (process.env.WORK_MOBILE_SCREENSHOTS)
          await page.screenshot({ path: join(process.env.WORK_MOBILE_SCREENSHOTS, name + '-' + key + '.png') });
      };
      page.setDefaultTimeout(12000);
      page.on('pageerror', (e) => issues.push(e.message));
      page.on('request', (req) => {
        if (!req.url().startsWith(host.url) && !req.url().startsWith('blob:') && !req.url().startsWith('data:'))
          issues.push('external request');
        if (req.url().includes('work://pair') || req.url().includes('?')) issues.push('unexpected query');
      });
      t.after(async () => {
        await screenshot('end').catch(() => {});
        await browser.close();
        assert.deepEqual(issues, []);
      });
      const fit = async () =>
        page.waitForFunction(
          () => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight + 1,
          null,
          { timeout: 3500 },
        );
      const invite = await host.read('invite');
      assert.ok(invite.startsWith('work://pair/v1#'));
      const entry = host.url + '#pair=' + invite.split('#')[1];
      await page.goto(host.url);
      assert.equal(await page.title(), 'Work · 远程主机');
      assert.equal(await page.locator('meta[name="apple-mobile-web-app-title"]').getAttribute('content'), 'Work');
      await page.waitForFunction(() => !document.querySelector('button.action')?.disabled);
      await fit();
      await screenshot('home');
      await button('粘贴配对链接').click();
      await page.getByLabel('配对链接或异地授权').fill('work://pair/v1#invalid');
      await button('查看主机').click();
      await page.getByRole('alert').filter({ hasText: /无效/ }).waitFor();
      await button('返回').click();
      if (name === 'webkit') {
        await page.goto(entry);
        await page.waitForURL(host.url);
      } else {
        await button('扫描二维码').click();
        const png = await QRCode.toBuffer(entry, { scale: 8, margin: 4, errorCorrectionLevel: 'M' });
        await page.locator('input[type=file]').setInputFiles({ name: 'pair.png', mimeType: 'image/png', buffer: png });
      }
      await button('请求连接').waitFor();
      assert.equal(page.url(), host.url);
      await screenshot('confirm');
      await fit();
      await button('请求连接').click();
      await page.getByText('请在电脑上确认').waitFor();
      let id = 'waiting';
      for (let i = 0; i < 60 && id === 'waiting'; i++) {
        id = await host.act('approve');
        if (id === 'waiting') await pause(60);
      }
      assert.match(id, /^[0-9a-f]{64}$/);
      const project = () =>
        page
          .getByRole('button', { name: /手机工作区/ })
          .first()
          .click();
      const filter = page.getByLabel('筛选项目');
      await filter.fill('does-not-exist');
      await page.getByText('没有符合条件的项目').waitFor();
      await filter.fill('MAIN');
      await screenshot('projects');
      await project();
      await button('AI 对话').waitFor();
      await fit();
      await button('文件').click();
      await button('README.md').click();
      await button('预览').click();
      await page.getByRole('heading', { name: 'Work' }).waitFor();
      await button('代码自动换行').click();
      assert.equal(await button('代码自动换行').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('.reading img,.reading script').count(), 0);
      await button('关闭文件').click();
      await page.getByLabel('搜索项目').fill('定位命中');
      await button('搜索').click();
      await page.getByRole('button', { name: /行尾.txt.*定位命中/ }).click();
      await page.getByText(/第 2 行/).waitFor();
      const lineEditor = page.getByLabel('文件内容');
      assert.equal(await lineEditor.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd)), '定位命中');
      await lineEditor.fill('第二版\n测试\n');
      await button('保存').click();
      await page.getByText(/已同步/).waitFor();
      assert.equal(await host.act('savedCRLF'), '第二版\r\n测试\r\n');
      await button('关闭文件').click();
      await button('清空搜索').click();
      await page.getByLabel('搜索项目').fill('原始内容');
      await button('搜索').click();
      await page.getByRole('button', { name: /说明 文件.md.*原始内容/ }).waitFor();
      await button('清空搜索').click();
      await button('文档').click();
      await button('说明 文件.md').click();
      const editor = page.getByLabel('文件内容');
      assert.equal(await editor.inputValue(), '原始内容\n');
      await editor.fill('手机写入\n');
      await button('保存').click();
      await page.getByText('已同步', { exact: false }).waitFor();
      assert.equal(await host.act('saved'), '手机写入\n');
      await screenshot('file');
      await button('Git').click();
      await page.getByRole('button', { name: /modified.*说明 文件/ }).click();
      await page.getByText('+手机写入', { exact: true }).waitFor();
      await screenshot('diff');
      await button('暂存文件').click();
      await button('提交已暂存的 1 个文件').waitFor();
      await screenshot('git');
      await button('取消暂存 文档/说明 文件.md').click();
      await button('暂存 文档/说明 文件.md').waitFor();
      await button('文件').click();
      await editor.fill('手机草稿');
      await host.act('conflict');
      await button('保存').click();
      await page
        .getByRole('alert')
        .filter({ hasText: /修改|更改|变化|冲突|更新|变更/ })
        .waitFor();
      assert.equal(await editor.inputValue(), '手机草稿');
      assert.equal(await host.act('saved'), '电脑端已修改\n');
      await button('重新读取文件').click();
      await page.getByRole('alertdialog').getByRole('button', { name: '放弃并读取', exact: true }).click();
      await page.getByText(/已同步/).waitFor();
      await button('Git').click();
      await button('暂存 文档/说明 文件.md').click();
      await button('提交已暂存的 1 个文件').click();
      await page.getByLabel('提交说明').fill('手机提交');
      await host.act('stageExternal');
      await button('确认提交').click();
      await page.getByRole('alert').filter({ hasText: '暂存区或分支已变化' }).waitFor();
      assert.equal(await host.act('commitSubject'), 'fixture');
      await button('取消暂存 README.md').click();
      await button('提交已暂存的 1 个文件').click();
      assert.equal(await page.getByLabel('提交说明').inputValue(), '手机提交');
      await button('确认提交').click();
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      assert.equal(await host.act('commitSubject'), '手机提交');
      await button('终端').click();
      await button('新建终端').click();
      const command = page.getByLabel('终端命令');
      await command.fill('printf "CHECK_%s\\n" "$((30+12))"');
      await button('执行').click();
      const output = page.locator('.xterm-rows');
      await output.getByText('CHECK_42', { exact: false }).first().waitFor();
      await screenshot('terminal');
      await button('AI 对话').click();
      await page.getByLabel('推理强度').selectOption('high');
      await page.getByLabel('消息', { exact: true }).fill('你好，测试任务');
      await button('发送消息').click();
      await page
        .locator('[data-mobile-answer]')
        .getByText(/正在处理/)
        .or(page.locator('[data-mobile-answer]').filter({ hasText: /正在处理/ }))
        .first()
        .waitFor();
      await context.setOffline(true);
      await page.getByText(/写入已暂停/).waitFor();
      await button('终端').click();
      assert.ok(await command.isDisabled());
      await context.setOffline(false);
      await page.reload();
      await page
        .getByRole('button', { name: /办公室 Mac/ })
        .first()
        .click();
      await project();
      await page.locator('[data-mobile-answer]').filter({ hasText: '正在处理，已完成测试。' }).waitFor();
      await screenshot('chat');
      await button('终端').click();
      await output.getByText('CHECK_42', { exact: false }).first().waitFor();
      await command.fill('printf "BACK_%s\\n" "$((20+3))"');
      await button('执行').click();
      await output.getByText('BACK_23', { exact: false }).first().waitFor();
      await command.fill('printf "KEEP_%s\\n" "$((3+4))"');
      await host.act('pauseRelay');
      await page.getByText(/写入已暂停/).waitFor({ timeout: 30000 });
      assert.ok(await command.isDisabled());
      await host.act('resumeRelay');
      await button('重连').click();
      await page.waitForFunction(() => !document.querySelector('input[aria-label="终端命令"]')?.disabled, null, {
        timeout: 30000,
      });
      assert.equal(await output.getByText('KEEP_7', { exact: false }).count(), 0);
      assert.match(await command.inputValue(), /KEEP/);
      await button('执行').click();
      await output.getByText('KEEP_7', { exact: false }).first().waitFor();
      assert.equal(await output.getByText('BACK_23', { exact: false }).count(), 1);
      await button('切换项目').click();
      await button('返回').click();
      await screenshot('hosts');
      await page.setViewportSize({ width: 320, height: 568 });
      await page.emulateMedia({ colorScheme: 'dark' });
      await fit();
      await screenshot('dark');
      await page
        .getByRole('button', { name: /办公室 Mac/ })
        .first()
        .click();
      await project();
      await button('终端').click();
      await fit();
      await host.act('revoke');
      await page.getByText(/写入已暂停/).waitFor();
      assert.ok(await command.isDisabled());
      await button('切换项目').click();
      await button('返回').click();
      await button('管理 办公室 Mac').click();
      await button('移除主机').click();
      await page.getByRole('alertdialog').getByRole('button', { name: '移除', exact: true }).click();
      await button('扫描二维码').waitFor();
      await button('不在电脑旁？生成异地申请').click();
      await button('生成异地申请').click();
      await host.write('request', await page.getByLabel('异地申请', { exact: true }).inputValue());
      await host.act('grant');
      await button('粘贴电脑返回的授权').click();
      await page.getByLabel('配对链接或异地授权').fill(await host.read('grant'));
      await button('查看主机').click();
      await button('导入授权并连接').click();
      await project();
      assert.equal(await page.locator('[data-mobile-answer]').count(), 0);
      await host.act('revoke');
    },
  );

for (const [name, engine] of Object.entries({ webkit, chromium }))
  test('H5 ' + name + ' 异地申请过期、重新申请及授权连接', { timeout: 90000, skip: process.platform === 'win32' }, async (t) => {
    const host = await fixture(t);
    const browser = await engine.launch({ headless: process.env.WORK_MOBILE_NATIVE_WINDOW !== '1' });
    t.after(() => browser.close());
    const page = await browser.newPage({
      ignoreHTTPSErrors: true,
      isMobile: true,
      hasTouch: true,
      viewport: { width: 390, height: 844 },
    });
    page.setDefaultTimeout(12000);
    const button = (label) => page.getByRole('button', { name: label, exact: true });
    // Shorten only the displayed deadline. Leave actual signed links, storage,
    // device identity and the machine clock untouched.
    await page.addInitScript(() => {
      window.Worker = class extends Worker {
        constructor(...args) {
          super(...args);
          let deadline;
          let firstGrant = true;
          this.addEventListener('message', ({ data: { value } }) => {
            if (value?.requestRevision === 1 && value.requestExpires) {
              deadline ??= Math.floor(Date.now() / 1000) + 3;
              value.requestExpires = deadline;
            }
            if (value?.kind === 'invite' && value.expires) value.expires = Math.floor(Date.now() / 1000) + 3;
            if (firstGrant && value?.kind === 'grant' && value.expires) {
              value.expires = Math.floor(Date.now() / 1000) + 3;
              firstGrant = false;
            }
          });
        }
      };
    });
    await page.goto(host.url);
    await button('不在电脑旁？生成异地申请').click();
    await button('生成异地申请').click();
    const field = page.getByLabel('异地申请', { exact: true });
    const first = await field.inputValue();
    await page.getByText(/申请已过期/).waitFor({ timeout: 5500 });
    assert.equal(await button('复制申请').count(), 0);
    assert.equal(await field.count(), 0);
    assert.equal(await button('撤销申请').count(), 0);
    await button('生成异地申请').click();
    const request = await field.inputValue();
    assert.ok(request && request !== first, 'retry must replace the expired link');
    assert.equal(await page.getByText(/申请已过期/).count(), 0);
    await button('复制申请').waitFor();
    await host.write('request', request);
    await host.act('grant');
    await button('粘贴电脑返回的授权').click();
    const paste = async (key) => {
      await page.getByLabel('配对链接或异地授权').fill(await host.read(key));
      await button('查看主机').click();
    };
    await paste('invite');
    await button('请求连接').waitFor();
    await page.getByText(/配对链接已过期/).waitFor({ timeout: 5500 });
    assert.equal(await button('请求连接').count(), 0);
    assert.equal(await page.getByLabel('配对链接或异地授权').inputValue(), '');
    await paste('grant');
    await button('导入授权并连接').waitFor();
    await page.getByLabel('显示名称').fill('旧授权名称');
    await page.getByText(/异地授权已过期/).waitFor({ timeout: 5500 });
    assert.equal(await button('导入授权并连接').count(), 0);
    assert.equal(await page.getByLabel('配对链接或异地授权').inputValue(), '');
    await paste('grant');
    assert.equal(await page.getByLabel('显示名称').inputValue(), '');
    await button('导入授权并连接').click();
    await page
      .getByRole('button', { name: /手机工作区/ })
      .first()
      .waitFor();
    await host.act('revoke');
  });

test('H5 拒绝配对、撤销申请和设备隔离', { timeout: 90000, skip: process.platform === 'win32' }, async (t) => {
  const host = await fixture(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const open = () =>
    browser.newPage({ ignoreHTTPSErrors: true, isMobile: true, hasTouch: true, viewport: { width: 375, height: 667 } });
  const page = await open();
  const button = (label) => page.getByRole('button', { name: label, exact: true });
  const paste = async (link) => {
    await page.getByLabel('配对链接或异地授权').fill(link);
    await button('查看主机').click();
  };
  const invite = await host.read('invite');
  await page.goto(host.url + '#pair=' + invite.split('#')[1]);
  await button('请求连接').click();
  let id = 'waiting';
  for (let i = 0; i < 60 && id === 'waiting'; i++) {
    id = await host.act('reject');
    if (id === 'waiting') await pause(60);
  }
  assert.match(id, /^[0-9a-f]{64}$/);
  await page
    .getByRole('alert')
    .filter({ hasText: /未授权/ })
    .waitFor();
  assert.equal(await host.act('authorized'), 'ok');
  await button('返回').click();
  await button('不在电脑旁？生成异地申请').click();
  await button('生成异地申请').click();
  const request = await page.getByLabel('异地申请', { exact: true }).inputValue();
  await host.write('request', request);
  await host.act('grant');
  const grant = await host.read('grant');
  const other = await open();
  await other.goto(host.url + '#pair=' + grant.split('#')[1]);
  await other.getByRole('button', { name: '导入授权并连接' }).click();
  await other
    .getByRole('alert')
    .filter({ hasText: /申请不匹配/ })
    .waitFor();
  await other.close();
  await button('撤销申请').click();
  await button('粘贴配对链接').click();
  await paste(grant);
  await button('导入授权并连接').click();
  await page
    .getByRole('alert')
    .filter({ hasText: /申请不匹配/ })
    .waitFor();
  await host.act('revoke');
  await page.reload();
  await button('扫描二维码').waitFor();
  assert.equal(await page.getByText('办公室 Mac', { exact: true }).count(), 0);
});

test('H5 后置相机识别高密度配对码、停止取景并处理无效图片', { timeout: 90000, skip: process.platform === 'win32' }, async (t) => {
  const host = await fixture(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    ignoreHTTPSErrors: true,
    isMobile: true,
    hasTouch: true,
    viewport: { width: 360, height: 740 },
  });
  page.setDefaultTimeout(15000);
  const button = (label) => page.getByRole('button', { name: label, exact: true });
  const invite = await host.read('invite');
  const url = host.url + '#pair=' + invite.split('#')[1];
  const png = await QRCode.toDataURL(url, { scale: 8, margin: 4, errorCorrectionLevel: 'M' });
  await page.goto(host.url);
  await page.evaluate(async (data) => {
    const image = new Image();
    image.src = data;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 1440;
    canvas.height = 1080;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, 1440, 1080);
    const paint = () => ctx.drawImage(image, 320, 140, 800, 800);
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async ({ audio, video }) => {
        if (audio !== false || video.facingMode.ideal !== 'environment') throw new Error('expected back camera only');
        window.fakeFeed = canvas.captureStream(8);
        paint();
        const timer = setInterval(() => {
          if (window.fakeFeed.active) paint();
          else clearInterval(timer);
        }, 125);
        return window.fakeFeed;
      },
    });
  }, png);
  await button('扫描二维码').click();
  await button('请求连接').waitFor();
  assert.equal(await page.evaluate(() => window.fakeFeed.getVideoTracks()[0].readyState), 'ended');
  await button('取消').click();
  await page.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async () => {
        throw new Error('no camera');
      },
    });
  });
  await button('扫描二维码').click();
  await page.getByText('无法打开相机').waitFor();
  const album = page.locator('input[type=file]');
  await album.setInputFiles({ name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('invalid') });
  await page.getByRole('alert').filter({ hasText: '未识别到二维码' }).waitFor();
  const modules = QRCode.create(url, { errorCorrectionLevel: 'M' }).modules.size + 8;
  const scaled = await page.evaluate(
    async ({ png, modules }) => {
      const image = new Image();
      image.src = png;
      await image.decode();
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      return [modules * 2, modules * 4, 560].map((width) => {
        canvas.width = width;
        canvas.height = width;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(image, 0, 0, width, width);
        return canvas.toDataURL().split(',')[1];
      });
    },
    { png, modules },
  );
  for (const [i, data] of scaled.entries()) {
    if (i > 0) await button('扫描二维码').click();
    await album.setInputFiles({ name: 'pair.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') });
    await button('请求连接').waitFor();
    await button('取消').click();
  }
  assert.equal(await host.act('authorized'), 'ok');
});

test(
  'H5 标签页并发保存时保护已有申请，重新加载后可继续配对',
  { timeout: 90000, skip: process.platform === 'win32' },
  async (t) => {
    const host = await fixture(t);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const open = async () => {
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      await page.goto(host.url);
      await page.getByRole('button', { name: '不在电脑旁？生成异地申请' }).click();
      return page;
    };
    const first = await open();
    const other = await open();
    const generate = (page) => page.getByRole('button', { name: '生成异地申请', exact: true }).click();
    await generate(first);
    await host.write('request', await first.getByLabel('异地申请', { exact: true }).inputValue());
    await host.act('grant');
    await generate(other);
    await other
      .getByRole('alert')
      .filter({ hasText: /关闭其他 Work 标签页/ })
      .waitFor();
    await first.close();
    await other.reload();
    await other.getByRole('button', { name: '粘贴配对链接' }).click();
    await other.getByLabel('配对链接或异地授权').fill(await host.read('grant'));
    await other.getByRole('button', { name: '查看主机' }).click();
    await other.getByRole('button', { name: '导入授权并连接' }).click();
    await other.getByRole('button', { name: /手机工作区/ }).waitFor();
    await host.act('revoke');
  },
);

for (const [engineName, engine] of Object.entries({ webkit, chromium }))
  test(
    'H5 ' + engineName + ' 停止对话、切换终端和项目、横屏键盘与草稿隔离',
    { timeout: 120000, skip: process.platform === 'win32' },
    async (t) => {
      const host = await fixture(t);
      const browser = await engine.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        ignoreHTTPSErrors: true,
        isMobile: true,
        hasTouch: true,
        viewport: { width: 393, height: 852 },
        locale: 'zh-CN',
      });
      const button = (name) => page.getByRole('button', { name, exact: true });
      const issues = [];
      page.on('pageerror', (e) => issues.push(e.message));
      page.setDefaultTimeout(12000);
      await host.act('failNextWASM');
      await page.goto(host.url + '#pair=' + (await host.read('invite')).split('#')[1]);
      await page.getByText('连接服务不可用').waitFor();
      assert.equal(page.url(), host.url);
      await button('重新加载').click();
      await button('请求连接').click();
      let reply = 'waiting';
      for (let n = 0; n < 60 && reply === 'waiting'; n++) {
        reply = await host.act('approve');
        if (reply === 'waiting') await pause(60);
      }
      assert.match(reply, /^[0-9a-f]{64}$/);
      const originalProject = page.getByRole('button', { name: /手机工作区/ }).first();
      await originalProject.click();
      const msg = page.getByLabel('消息', { exact: true });
      await msg.fill('这轮请停止');
      await button('发送消息').click();
      await page.locator('[data-mobile-answer]').filter({ hasText: '正在处理' }).waitFor();
      await button('停止任务').click();
      await button('发送消息').waitFor();
      await page.getByRole('status').filter({ hasText: '已停止' }).waitFor();
      assert.equal(await page.getByText(/，已完成测试。/).count(), 0);
      await button('切换项目').click();
      await button('添加项目').click();
      const other = await host.read('otherProject');
      await mkdir(join(other, 'src10'));
      await mkdir(join(other, 'src2', '文档'), { recursive: true });
      for (const name of ['file10.ts', 'file2.ts']) await writeFile(join(other, 'src2', name), '');
      await writeFile(join(other, '.gitignore'), 'src10/\n');
      await page.getByLabel('项目绝对路径').fill(other);
      await button('添加并打开').click();
      await button('切换项目').filter({ hasText: '另一个 项目' }).waitFor();
      assert.equal(await host.act('localSelection'), 'ok');
      await button('文件').click();
      const entries = page.getByRole('group', { name: '目录内容' }).getByRole('button');
      const rootEntries = ['src2', 'src10', '.gitignore', '其他项目.txt'];
      await button('其他项目.txt').waitFor();
      assert.deepEqual(await entries.allTextContents(), rootEntries);
      await button('src2').click();
      await button('文档').waitFor();
      assert.deepEqual(await entries.allTextContents(), ['文档', 'file2.ts', 'file10.ts']);
      await mkdir(join(other, 'src2', 'utils'));
      await button('刷新目录').click();
      await button('utils').waitFor();
      assert.deepEqual(await entries.allTextContents(), ['utils', '文档', 'file2.ts', 'file10.ts']);
      await button('上一级').click();
      await button('其他项目.txt').waitFor();
      assert.deepEqual(await entries.allTextContents(), rootEntries);
      await button('其他项目.txt').click();
      const file = page.getByLabel('文件内容');
      await file.fill('未保存文本');
      await button('切换项目').click();
      await originalProject.click();
      await page.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click();
      await button('返回项目').click();
      assert.equal(await file.inputValue(), '未保存文本');
      await button('关闭文件').click();
      await page.getByRole('alertdialog').getByRole('button', { name: '放弃修改', exact: true }).click();
      await button('切换项目').click();
      await originalProject.click();
      await button('终端').click();
      await button('新建终端').click();
      const command = page.getByLabel('终端命令');
      const sessions = page.getByLabel('终端会话');
      const first = await sessions.inputValue();
      await command.fill('第一条草稿');
      await button('新建终端').click();
      await page.waitForFunction((id) => document.querySelector('select[aria-label="终端会话"]').value !== id, first);
      const second = await sessions.inputValue();
      assert.equal(await command.inputValue(), '');
      await command.fill('printf "SECOND_%s\n" "$((21*2))"');
      await button('执行').click();
      const output = page.locator('.xterm-rows');
      await output.getByText('SECOND_42', { exact: false }).first().waitFor();
      await sessions.selectOption(first);
      assert.equal(await output.getByText('SECOND_42', { exact: false }).count(), 0);
      assert.equal(await command.inputValue(), '第一条草稿');
      await command.fill('');
      await sessions.selectOption(second);
      await output.getByText('SECOND_42', { exact: false }).first().waitFor();
      await command.focus();
      await page.setViewportSize({ width: 740, height: 220 });
      await page.waitForFunction(() => Math.abs(document.querySelector('main').getBoundingClientRect().height - 220) < 2);
      const inside = async (locator, minimum = 36) => {
        const box = await locator.boundingBox();
        assert.ok(box && box.height >= minimum && box.y >= -1 && box.y + box.height <= 221, JSON.stringify(box));
      };
      if (process.env.WORK_MOBILE_SCREENSHOTS)
        await page.screenshot({ path: join(process.env.WORK_MOBILE_SCREENSHOTS, engineName + '-keyboard.png') });
      await inside(command);
      await inside(page.getByLabel('终端输出'), 60);
      await inside(button('执行'));
      await inside(button('收起键盘'));
      await button('收起键盘').click();
      await button('切换项目').waitFor();
      assert.ok(!(await command.evaluate((element) => element === document.activeElement)));
      await page.setViewportSize({ width: 393, height: 852 });
      await command.blur();
      await button('结束终端').click();
      await page.getByRole('alertdialog').getByRole('button', { name: '结束', exact: true }).click();
      await page.getByText('终端已结束', { exact: true }).waitFor();
      await sessions.selectOption(first);
      await command.fill('printf "FIRST_%s\n" "$((12*3))"');
      await button('执行').click();
      await output.getByText('FIRST_36', { exact: false }).first().waitFor();
      await button('AI 对话').click();
      await msg.fill('之前的任务草稿');
      await button('新对话').click();
      assert.equal(await msg.inputValue(), '');
      await msg.fill('新对话草稿');
      await button('对话任务').click();
      await page.getByRole('button', { name: /这轮请停止/ }).click();
      assert.equal(await msg.inputValue(), '之前的任务草稿');
      await button('新对话').click();
      assert.equal(await msg.inputValue(), '新对话草稿');
      await button('切换项目').click();
      await button('返回').click();
      await page.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click();
      await button('返回项目').click();
      assert.equal(await msg.inputValue(), '新对话草稿');
      await host.act('revoke');
      assert.deepEqual(issues, []);
    },
  );

async function openGit(t, engineName, engine, action, init) {
  const browser = await engine.launch({ headless: process.env.WORK_MOBILE_NATIVE_WINDOW !== '1' });
  const context = await browser.newContext({
    ignoreHTTPSErrors: true, // One-time local test server only.
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    locale: 'zh-CN',
  });
  const page = await context.newPage();
  const issues = [];
  page.on('pageerror', (e) => issues.push(e.message));
  page.setDefaultTimeout(13000);
  if (init) await page.addInitScript(init);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const screenshot = async (label) => {
    if (process.env.WORK_MOBILE_SCREENSHOTS)
      await page.screenshot({
        animations: 'disabled',
        path: join(
          process.env.WORK_MOBILE_SCREENSHOTS,
          engineName + (action === 'batchEdits' ? '-batch-' : '-commit-') + label + '.png',
        ),
      });
  };
  t.after(async () => {
    if (!t.passed) await screenshot('end').catch(() => {});
    await browser.close();
  });
  // Close the browser even when the host's shutdown assertion fails.
  const host = await fixture(t);
  t.after(() => assert.deepEqual(issues, []));
  await host.act(action);
  await page.goto(host.url + '#pair=' + (await host.read('invite')).split('#')[1]);
  await button('请求连接').click();
  let id = 'waiting';
  for (let i = 0; i < 60 && id === 'waiting'; i++) {
    id = await host.act('approve');
    if (id === 'waiting') await pause(60);
  }
  assert.match(id, /^[0-9a-f]{64}$/);
  await page
    .getByRole('button', { name: /手机工作区/ })
    .first()
    .click();
  await button('Git').click();
  return { host, page, button, context, screenshot };
}

for (const [engineName, engine] of Object.entries({ webkit, chromium }))
  test(
    'H5 ' + engineName + ' Git 分组折叠、批量暂存、取消暂存及安全丢弃 67 个更改',
    { timeout: 120000, skip: process.platform === 'win32' },
    async (t) => {
      const { host, page, button, context, screenshot } = await openGit(t, engineName, engine, 'batchEdits');
      const heading = (name) => page.getByRole('heading', { name, exact: true }).waitFor();
      const checkGroup = async (name, expanded) => {
        const toggle = page.getByRole('button', { name, exact: true, expanded });
        await toggle.waitFor();
        assert.equal(
          await toggle.evaluate((node) => document.getElementById(node.getAttribute('aria-controls'))?.hidden),
          !expanded,
        );
      };
      await heading('未暂存 · 67');
      const stageAll = button('全部暂存');
      const discardAll = button('全部丢弃');
      const confirmDiscard = button('确认丢弃');
      const list = page.getByRole('list', { name: '将丢弃的文件' });
      await checkGroup('未暂存 · 67', true);
      await screenshot('list');
      await page.setViewportSize({ width: 320, height: 568 });
      await page.waitForFunction(() => innerWidth === 320 && document.documentElement.scrollWidth <= innerWidth);
      const unstagedToggle = button('未暂存 · 67');
      for (const action of [unstagedToggle, stageAll, discardAll]) {
        const box = await action.boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= 320 && box.height >= 42);
        assert.equal(box.y, (await unstagedToggle.boundingBox()).y);
      }
      await button('暂存 文档/说明 文件.md').scrollIntoViewIfNeeded();
      const sticky = await stageAll.boundingBox();
      assert.ok(sticky && sticky.y >= 0 && sticky.y < 130);
      await screenshot('compact');
      await unstagedToggle.tap();
      await checkGroup('未暂存 · 67', false);
      assert.equal(await button('暂存 文档/说明 文件.md').count(), 0);
      assert.equal(await page.getByRole('dialog').count(), 0);
      // Keep the refresh interlock while entering the Git tab.
      await stageAll.click({ trial: true });
      assert.ok(await stageAll.isEnabled());
      assert.ok(await discardAll.isEnabled());
      await page.setViewportSize({ width: 390, height: 844 });
      // A change created after the list loaded must stay outside this batch.
      await host.act('batchLate');
      await stageAll.click();
      await heading('已暂存 · 67');
      await checkGroup('未暂存 · 1', false);
      await button('未暂存 · 1').tap();
      await button('暂存 README.md').waitFor();
      await host.act('batchOverlap');
      await button('刷新项目').click();
      await checkGroup('未暂存 · 25', true);
      // Collapse while scrolled toward the end of a long staged list. The
      // pinned header must remain reachable above the second long list.
      await button('取消暂存 文档/说明 文件.md').scrollIntoViewIfNeeded();
      const stagedToggle = button('已暂存 · 67');
      await stagedToggle.tap();
      await checkGroup('已暂存 · 67', false);
      await stagedToggle.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
      const pinned = await stagedToggle.boundingBox();
      assert.ok(pinned && pinned.y >= 0 && pinned.y < 130);
      await checkGroup('未暂存 · 25', true);
      await screenshot('folded');
      await button('未暂存 · 25').tap();
      await checkGroup('未暂存 · 25', false);
      await screenshot('closed');
      await button('文件').click();
      await button('Git').click();
      await checkGroup('已暂存 · 67', false);
      await checkGroup('未暂存 · 25', false);
      await button('未暂存 · 25').press('Enter');
      await checkGroup('未暂存 · 25', true);
      await page.getByRole('button', { name: /^modified example-00\.go/ }).click();
      await button('返回变更列表').click();
      await checkGroup('已暂存 · 67', false);
      await button('全部取消暂存').click();
      await heading('未暂存 · 68');
      await host.act('batchPartial');
      await button('刷新项目').click();
      await checkGroup('已暂存 · 1', false);
      await heading('未暂存 · 67');
      await button('已暂存 · 1').tap();
      await unstagedToggle.tap();
      await checkGroup('未暂存 · 67', false);
      // A collapsed group must still show the full discard confirmation.
      await discardAll.click();
      await confirmDiscard.waitFor();
      assert.equal(await list.getByRole('listitem').count(), 67);
      assert.match(await list.getByRole('listitem').first().innerText(), /移至废纸篓/);
      assert.match(await list.getByRole('listitem').nth(1).innerText(), /移至废纸篓/);
      await page.getByText('办公室 Mac · 手机工作区 · main', { exact: true }).waitFor();
      await page.getByText(/其中 2 个新增或未跟踪文件/).waitFor();
      await screenshot('confirm');
      await button('取消').click();
      await checkGroup('未暂存 · 67', false);
      await unstagedToggle.tap();
      await checkGroup('未暂存 · 67', true);
      assert.equal(await host.act('saved'), '磁盘编辑\n');
      // Reject the entire review if another path changes before confirmation.
      await discardAll.click();
      await confirmDiscard.waitFor();
      await host.act('batchLate');
      await confirmDiscard.click();
      await page
        .getByRole('alert')
        .filter({ hasText: /更改列表已变化/ })
        .waitFor();
      await heading('未暂存 · 68');
      assert.equal(await host.act('saved'), '磁盘编辑\n');
      await host.act('batchPartial');
      await button('刷新项目').click();
      await heading('未暂存 · 67');
      await discardAll.click();
      await confirmDiscard.waitFor();
      // Editing one file without changing its line statistics must still
      // invalidate the host review and leave the other 66 files untouched.
      await host.act('conflict');
      await confirmDiscard.click();
      await page
        .getByRole('alert')
        .filter({ hasText: /确认期间已变更/ })
        .waitFor();
      assert.equal(await host.act('saved'), '电脑端已修改\n');
      await heading('未暂存 · 67');
      await button('文件').click();
      await button('文档').click();
      await button('说明 文件.md').click();
      const file = page.getByLabel('文件内容');
      if (engineName === 'webkit') await file.fill('在手机上编辑的草稿');
      else assert.equal(await file.inputValue(), '电脑端已修改\n');
      await button('Git').click();
      await discardAll.click();
      await confirmDiscard.waitFor();
      await context.setOffline(true);
      await page.getByRole('alert').filter({ hasText: '连接已变化' }).waitFor();
      assert.ok(await confirmDiscard.isDisabled());
      assert.ok(await stageAll.isDisabled());
      assert.ok(await discardAll.isDisabled());
      await context.setOffline(false);
      await page.waitForFunction(() => navigator.onLine && !document.body.innerText.includes('网络已断开'));
      assert.ok(await confirmDiscard.isDisabled());
      await button('取消').click();
      await discardAll.click();
      await confirmDiscard.click();
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await discardAll.waitFor({ state: 'hidden' });
      await heading('已暂存 · 1');
      assert.equal(await host.act('batchCheck'), 'ok');
      assert.equal(await host.act('saved'), '暂存版本\n');
      await button('文件').click();
      if (engineName === 'webkit') {
        await page.getByRole('alert').filter({ hasText: '手机草稿仍在' }).waitFor();
        assert.equal(await file.inputValue(), '在手机上编辑的草稿');
      } else assert.equal(await file.inputValue(), '暂存版本\n');
      // The only other change during this merge is an unresolved conflict.
      await host.act('batchMerge');
      await button('Git').click();
      await heading('冲突 · 1');
      await heading('未暂存 · 1');
      assert.equal(await button('暂存 README.md').count(), 0);
      await button('冲突 · 1').tap();
      await checkGroup('冲突 · 1', false);
      const conflictRow = page.getByRole('button', { name: /^conflicted README\.md/ });
      assert.equal(await conflictRow.count(), 0);
      await stageAll.click();
      await heading('已暂存 · 1');
      await checkGroup('冲突 · 1', false);
      assert.ok(await button('提交已暂存的 1 个文件').isDisabled());
      await button('冲突 · 1').tap();
      await checkGroup('冲突 · 1', true);
      await conflictRow.waitFor();
      await button('全部取消暂存').click();
      await heading('未暂存 · 1');
      await discardAll.click();
      await confirmDiscard.waitFor();
      assert.equal(await list.getByRole('listitem').count(), 1);
      assert.match(await list.innerText(), /example-00\.go/);
      await confirmDiscard.click();
      await discardAll.waitFor({ state: 'hidden' });
      await heading('冲突 · 1');
      assert.equal(await host.act('batchMergeCheck'), 'ok');
      await host.act('revoke');
    },
  );

for (const [engineName, engine] of Object.entries({ webkit, chromium }))
  test(
    'H5 ' + engineName + ' AI 生成提交信息、停止与断线、保护手写草稿及暂存版本',
    { timeout: 120000, skip: process.platform === 'win32' },
    async (t) => {
      const { host, page, button, context, screenshot } = await openGit(t, engineName, engine, 'commitExample');
      const open = button('提交已暂存的 1 个文件');
      const confirm = button('确认提交');
      const editor = page.getByLabel('提交说明', { exact: true });
      const generate = button('AI 生成');
      const agent = page.getByLabel('提交信息智能体');
      const text = 'docs: 补充手机配对步骤\n\n说明如何在主机上确认配对。';
      const calls = [];
      async function invoked(expected) {
        calls.push(expected);
        for (let i = 0; i < 120 && (await host.read('generations')) !== calls.join('\n') + '\n'; i++) await pause(50);
        assert.equal(await host.read('generations'), calls.join('\n') + '\n');
      }
      await open.tap();
      await button('重试').waitFor();
      assert.ok(await generate.isDisabled());
      await editor.fill('手写说明');
      assert.ok(await confirm.isEnabled());
      await host.act('commitAgents');
      await button('重试').tap();
      await agent.waitFor();
      assert.deepEqual(await agent.locator('option').allTextContents(), ['Claude', 'Codex', 'Pi']);
      await agent.selectOption('codex');
      await generate.tap();
      await page.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(await editor.inputValue(), '手写说明');
      assert.equal(await host.read('generations'), '');
      await editor.fill('');
      await screenshot('ready');
      await generate.tap();
      await button('重新生成').waitFor();
      await invoked('codex');
      assert.equal(await editor.inputValue(), text);
      assert.equal(await host.act('commitSubject'), 'fixture');
      const prompt = await host.read('commit-prompt');
      assert.match(prompt, /\+补充手机配对步骤/);
      assert.doesNotMatch(prompt, /仅在工作区的修改|未跟踪|手写说明/);
      await screenshot('generated');
      await host.write('mode', 'block');
      await button('重新生成').tap();
      await invoked('codex');
      assert.ok(await confirm.isDisabled());
      assert.ok(await agent.isDisabled());
      await screenshot('running');
      await button('停止生成').tap();
      await button('重新生成').waitFor();
      assert.equal(await editor.inputValue(), text);
      await button('撤销生成').click();
      assert.equal(await editor.inputValue(), '');
      await agent.selectOption('pi');
      await generate.click();
      await invoked('pi');
      await editor.fill('正在编辑的说明');
      await generate.waitFor();
      assert.ok(await confirm.isEnabled());
      await host.write('mode', 'fail');
      await generate.click();
      await page.getByRole('alertdialog').getByRole('button', { name: '生成并替换', exact: true }).click();
      await invoked('pi');
      await page.getByRole('alert').filter({ hasText: '生成提交信息失败' }).waitFor();
      assert.equal(await editor.inputValue(), '正在编辑的说明');
      assert.ok(await confirm.isEnabled());
      await agent.selectOption('claude');
      await host.write('mode', 'success');
      await generate.click();
      await page.getByRole('alertdialog').getByRole('button', { name: '生成并替换', exact: true }).click();
      await button('重新生成').waitFor();
      await invoked('claude');
      await button('重新生成').click();
      await button('撤销生成').click();
      await invoked('claude');
      assert.equal(await editor.inputValue(), '正在编辑的说明');
      await host.write('mode', 'block');
      await generate.click();
      await page.getByRole('alertdialog').getByRole('button', { name: '生成并替换', exact: true }).click();
      await invoked('claude');
      await button('关闭').click();
      await open.click();
      assert.equal(await editor.inputValue(), '正在编辑的说明');
      await generate.click();
      await page.getByRole('alertdialog').getByRole('button', { name: '生成并替换', exact: true }).click();
      await invoked('claude');
      await context.setOffline(true);
      await page.getByText(/主机离线，重连前/).waitFor();
      assert.ok(await generate.isDisabled());
      assert.ok(await confirm.isDisabled());
      await context.setOffline(false);
      await page.waitForFunction(() => document.querySelector('select[aria-label="提交信息智能体"]')?.disabled === false);
      assert.equal(await editor.inputValue(), '正在编辑的说明');
      await host.write('mode', 'wait');
      await generate.click();
      await page.getByRole('alertdialog').getByRole('button', { name: '生成并替换', exact: true }).click();
      await invoked('claude');
      await host.act('stageExternal');
      await host.write('mode', 'success');
      await page.getByRole('alert').filter({ hasText: '仓库已发生变化' }).waitFor();
      assert.equal(await editor.inputValue(), '正在编辑的说明');
      await generate.click();
      await page.getByRole('alertdialog').getByRole('button', { name: '生成并替换', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: '暂存区或分支已变化' }).waitFor();
      assert.equal(await host.read('generations'), calls.join('\n') + '\n');
      await button('取消暂存 README.md').click();
      await open.click();
      assert.equal(await editor.inputValue(), '正在编辑的说明');
      await generate.click();
      await page.getByRole('alertdialog').getByRole('button', { name: '生成并替换', exact: true }).click();
      await button('重新生成').waitFor();
      await invoked('claude');
      assert.equal(await host.act('commitSubject'), 'fixture');
      // Reopening the sheet after other files were staged must not silently
      // promote the old AI draft to a message for the new index.
      await button('关闭').click();
      await button('暂存 README.md').click();
      await button('提交已暂存的 2 个文件').click();
      await page.getByText(/请修改说明或重新生成/).waitFor();
      assert.ok(await confirm.isDisabled());
      assert.equal(await editor.inputValue(), text);
      await page.setViewportSize({ width: 320, height: 568 });
      await page.emulateMedia({ colorScheme: 'dark' });
      const dialog = page.getByRole('dialog');
      assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
      await screenshot('outdated');
      await button('重新生成').tap();
      await invoked('claude');
      await button('撤销生成').waitFor();
      assert.ok(await confirm.isEnabled());
      await screenshot('narrow');
      await editor.fill('docs: 用户核对后修改的说明');
      await confirm.click();
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      assert.equal(await host.act('commitSubject'), 'docs: 用户核对后修改的说明');
      assert.equal(await host.act('saved'), '仅在工作区的修改\n');
      await host.act('revoke');
    },
  );

for (const [engineName, engine] of Object.entries({ webkit, chromium })) {
  test(
    'H5 ' + engineName + ' 过期差异与主机提交前的新增暂存都要重新核对',
    { timeout: 120000, skip: process.platform === 'win32' },
    async (t) => {
      const { host, page, button } = await openGit(t, engineName, engine, 'conflict');
      const file = page.getByRole('button', { name: /modified.*说明 文件/ });
      await file.click();
      await page.getByText('+电脑端已修改', { exact: true }).waitFor();
      await host.act('editAfterDiff');
      await button('暂存文件').click();
      await page.getByRole('alert').filter({ hasText: '重新核对' }).waitFor();
      assert.equal(await host.act('stagedFiles'), '');
      await file.click();
      await page.getByText('+B 版本', { exact: true }).waitFor();
      await button('暂存文件').click();
      await button('提交已暂存的 1 个文件').click();
      const summary = page.getByLabel('提交说明', { exact: true });
      await summary.fill('仅提交已看过的内容');
      await host.act('lateStage');
      await button('确认提交').click();
      await page.getByRole('alert').filter({ hasText: '重新核对' }).waitFor();
      assert.equal(await host.act('commitSubject'), 'fixture');
      await button('提交已暂存的 2 个文件').click();
      assert.equal(await summary.inputValue(), '仅提交已看过的内容');
      await host.act('revoke');
    },
  );

  test(
    'H5 ' + engineName + ' 手机丢回执按原任务恢复，未核对不重发也不覆盖后续草稿',
    { timeout: 120000, skip: process.platform === 'win32' },
    async (t) => {
      const { host, page, button, context } = await openGit(t, engineName, engine, 'dropReceipt');
      await button('AI 对话').click();
      await button('新对话').click();
      const editor = page.getByLabel('消息', { exact: true });
      const send = button('发送消息');
      const prompt = '这条只执行一次';
      await editor.fill(prompt);
      await send.click();
      await page.locator('[data-mobile-answer]').filter({ hasText: '已完成测试' }).waitFor();
      assert.equal(await host.act('turnCount'), '1');
      await button('新对话').click();
      assert.equal(await editor.inputValue(), '');
      await host.act('refuse');
      await editor.fill(prompt);
      await send.click();
      await page.getByRole('alert').filter({ hasText: '主机拒绝此任务' }).waitFor();
      assert.equal(await editor.inputValue(), prompt);
      assert.equal(await host.act('turnCount'), '1');
      await host.act('hideTasks');
      await host.act('dropReceipt');
      await send.click();
      await button('核对原任务').waitFor();
      assert.ok(await send.isDisabled());
      await button('核对原任务').click();
      await editor.fill('后写的新草稿');
      await context.setOffline(true);
      await page.waitForFunction(() => !navigator.onLine);
      await host.act('showTasks');
      await context.setOffline(false);
      await button('上条消息已接收，查看回复').waitFor();
      assert.equal(await editor.inputValue(), '后写的新草稿');
      await button('上条消息已接收，查看回复').click();
      await page.locator('[data-mobile-answer]').filter({ hasText: '已完成测试' }).waitFor();
      await button('新对话').click();
      assert.equal(await editor.inputValue(), '后写的新草稿');
      assert.equal(await host.act('turnCount'), '2');

      // Retyping the original text is a new draft, even when its bytes match.
      await host.act('hideTasks');
      await host.act('dropReceipt');
      await editor.fill(prompt);
      await send.click();
      await button('核对原任务').waitFor();
      await editor.fill('');
      await editor.fill(prompt);
      await host.act('showTasks');
      await button('核对原任务').click();
      await button('上条消息已接收，查看回复').waitFor();
      assert.equal(await editor.inputValue(), prompt);
      await button('上条消息已接收，查看回复').click();
      await page.locator('[data-mobile-answer]').filter({ hasText: '已完成测试' }).waitFor();
      await page.waitForFunction(() => document.querySelector('[aria-label="发送消息"]'));
      await host.act('hideTasks');
      await host.act('dropReceipt');
      await editor.fill('继续原对话');
      await send.click();
      await button('核对原任务').waitFor();
      assert.ok(await send.isDisabled());
      await button('新对话').click();
      assert.equal(await editor.inputValue(), prompt);
      assert.ok(await send.isEnabled());
      await host.act('showTasks');
      await button('刷新项目').click();
      await button('上条消息已接收，查看回复').waitFor();
      assert.equal(await editor.inputValue(), prompt);
      assert.equal(await host.act('turnCount'), '4');
      // An expired task may never reappear. Only explicit confirmation releases a retry.
      await host.act('hideTasks');
      await host.act('dropReceipt');
      await send.click();
      await button('停止核对').waitFor();
      await button('停止核对').click();
      await page.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click();
      assert.ok(await send.isDisabled());
      await button('停止核对').click();
      await page.getByRole('alertdialog').getByRole('button', { name: '停止核对', exact: true }).click();
      await button('停止核对').waitFor({ state: 'hidden' });
      assert.ok(await send.isEnabled());
      assert.equal(await editor.inputValue(), prompt);
      assert.equal(await host.act('turnCount'), '5');
      await host.act('revoke');
    },
  );
}

for (const [engineName, engine] of Object.entries({ webkit, chromium })) {
  const options = { timeout: 120000, skip: process.platform === 'win32' };
  test('H5 ' + engineName + ' 跨项目任务中心、审批核对、补丁按需读取和草稿保护', options, async (t) => {
    const { host, page, button, context, screenshot } = await openGit(t, engineName, engine, 'lightWorkspace');
    const editor = page.getByLabel('消息', { exact: true });
    const permissions = page.getByLabel('本轮权限');
    const dialog = page.getByRole('dialog');
    await button('AI 对话').click();
    assert.equal(await permissions.inputValue(), '');
    await permissions.selectOption('ask');
    await editor.fill('mobile-approval 允许后检查');
    await button('发送消息').click();
    await button('允许一次').waitFor();
    await page.getByText(/echo mobile-review/).waitFor();
    await screenshot('approval');
    await button('切换项目').click();
    await button('添加项目').click();
    const other = await host.read('otherProject');
    await page.getByLabel('项目绝对路径').fill(other);
    await button('添加并打开').click();
    await button('切换项目').filter({ hasText: '另一个 项目' }).waitFor();
    await editor.fill('另一项目的草稿');
    await button('任务中心').click();
    await page.getByText(/当前项目编排/).click();
    await page.getByText('暂无编排').waitFor();
    await page.getByText(/当前项目编排/).click();
    await dialog.getByRole('heading', { name: '待确认 · 1' }).waitFor();
    await dialog.getByRole('button', { name: /允许后检查/ }).click();
    await dialog.getByText(/src\/check.ts/).waitFor();
    await context.setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    await page.waitForFunction(() =>
      [...document.querySelectorAll('dialog button')].some((b) => b.textContent.includes('允许一次') && b.disabled),
    );
    await context.setOffline(false);
    await dialog.getByRole('button', { name: '允许一次' }).click();
    await dialog.getByText('操作已允许').waitFor();
    await dialog.getByText('未返回差异').waitFor();
    await dialog.getByText(/上下文 128/).waitFor();
    assert.equal(await dialog.getByRole('button', { name: '允许一次' }).count(), 0);
    assert.equal(await host.act('approvals'), '1');
    await button('关闭').click();
    assert.equal(await editor.inputValue(), '另一项目的草稿');
    assert.match(await button('切换项目').innerText(), /另一个 项目/);
    await host.act('seedChanges');
    await button('任务中心').click();
    await dialog.getByRole('button', { name: /审阅历史补丁/ }).click();
    await dialog.getByText(/早期内容已超出/).waitFor();
    await dialog.getByText('本轮文件变更 · 3').waitFor();
    const row = dialog.getByRole('button', { name: /src\/main.ts/ });
    assert.equal(await row.count(), 1);
    assert.equal(await dialog.locator('pre').count(), 0);
    await row.click();
    await dialog.getByText('+new code', { exact: true }).waitFor();
    await button('差异自动换行').click();
    await screenshot('changes');
    await button('下一项').click();
    await dialog.getByText(/补丁超出主机缓存/).waitFor();
    await button('下一段').click();
    await dialog
      .locator('[data-patch]')
      .getByText(/^2 \/ \d+$/)
      .waitFor();
    assert.ok((await dialog.locator('[data-patch] pre span.block > span').count()) <= 640);
    await button('上一段').click();
    assert.ok(await button('上一段').isDisabled());
    await button('本轮文件变更 · 3').click();
    assert.equal(await dialog.locator('pre').count(), 0);
    await button('全部任务').click();
    await dialog.getByRole('button', { name: /允许后检查/ }).click();
    await dialog.getByText('操作已允许').waitFor();
    assert.equal(await button('允许一次').count(), 0);
    await button('关闭').click();
    await permissions.selectOption('ask');
    await editor.fill('mobile-approval 拒绝后检查');
    await button('发送消息').click();
    await host.act('dropApprovalReceipt');
    await button('拒绝').click();
    await page.getByText('操作已拒绝').waitFor();
    await page.getByRole('alert').filter({ hasText: '审批回执丢失' }).waitFor();
    assert.equal(await permissions.inputValue(), '');
    assert.equal(await host.act('approvals'), '2');
    await button('任务中心').click();
    await page.getByLabel('按项目筛选任务').selectOption(other);
    assert.equal(await dialog.getByRole('button', { name: /允许后检查/ }).count(), 0);
    await dialog.getByRole('button', { name: /拒绝后检查/ }).click();
    await button('继续对话').click();
    await page.getByText('操作已拒绝').waitFor();
    await button('新对话').click();
    await permissions.selectOption('ask');
    await editor.fill('mobile-approval 停止后检查');
    await button('发送消息').click();
    await button('查看关联任务').click();
    await dialog.getByRole('button', { name: '停止任务' }).click();
    await dialog.getByText(/已停止/).waitFor();
    assert.equal(await dialog.getByRole('button', { name: '允许一次' }).count(), 0);
    assert.equal(await host.act('approvals'), '2');
    await host.act('revoke');
  });

  test('H5 ' + engineName + ' 手机审阅工具、图片计划、虚拟目录、终端搜索及快捷命令', options, async (t) => {
    const { host, page, button, screenshot } = await openGit(t, engineName, engine, 'reviewProject');
    const dialog = page.getByRole('dialog');
    await button('提交历史与分支对比').click();
    await dialog.getByRole('button', { name: /review change/ }).click();
    await dialog.getByText('+review version', { exact: true }).waitFor();
    await button('返回历史').click();
    await page.getByLabel('基础分支').selectOption('baseline');
    await button('对比').click();
    await dialog.getByText('+review version', { exact: true }).waitFor();
    await button('关闭').click();
    await button('多选暂存').click();
    await dialog.getByRole('checkbox', { name: /one.txt/ }).check();
    await button('暂存所选 1 个文件').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await host.act('stagedFiles'), 'one.txt');
    await button('文件').click();
    await button('long').click();
    await button('row-000.txt').waitFor();
    const files = page.getByRole('group', { name: '目录内容' });
    assert.ok((await files.getByRole('button').count()) < 80);
    await files.evaluate((el) => {
      el.parentElement.scrollTop = el.parentElement.scrollHeight;
    });
    await button('row-159.txt').waitFor();
    await button('row-159.txt').evaluate((el) => {
      const touch = new Event('touchstart', { bubbles: true });
      Object.defineProperty(touch, 'touches', { value: [{ clientX: 65, clientY: 226 }] });
      el.dispatchEvent(touch);
    });
    await dialog.getByRole('button', { name: '复制路径' }).waitFor();
    await button('row-159.txt').evaluate((el) => {
      const touch = new Event('touchend', { bubbles: true });
      Object.defineProperty(touch, 'changedTouches', { value: [{ clientX: 65, clientY: 226 }] });
      el.dispatchEvent(touch);
    });
    await button('关闭').click();
    await files.evaluate((el) => {
      const right = el.getBoundingClientRect().right - 2;
      for (const [type, x] of [
        ['touchstart', right],
        ['touchend', right - 120],
      ]) {
        const e = new Event(type, { bubbles: true });
        Object.defineProperty(e, type === 'touchstart' ? 'touches' : 'changedTouches', { value: [{ clientX: x, clientY: 180 }] });
        el.dispatchEvent(e);
      }
    });
    await button('long').waitFor();
    await button('README.md').click();
    await button('文件操作').click();
    await button('收藏文件').click();
    await button('关闭文件').click();
    await button('最近打开与收藏').click();
    await dialog.getByText('项目收藏').waitFor();
    await dialog.getByRole('button', { name: 'README.md', exact: true }).first().click();
    await button('关闭文件').click();
    await button('行尾.txt').click();
    await button('文件操作').click();
    await page.getByLabel('目标行号').fill('2');
    await button('跳转到行').click();
    await page.waitForFunction(() => document.querySelector('textarea[aria-label="文件内容"]').selectionStart === 4);
    await button('关闭文件').click();
    await button('文档').click();
    await button('说明 文件.md').click();
    const file = page.getByLabel('文件内容');
    await file.fill('手机保留草稿');
    await host.act('conflict');
    await button('保存').click();
    await button('对照电脑版本与草稿').click();
    await dialog.getByText(/电脑端已修改/).waitFor();
    await dialog.getByText(/手机保留草稿/).waitFor();
    await button('关闭').click();
    assert.equal(await file.inputValue(), '手机保留草稿');
    await button('AI 对话').click();
    await page.setViewportSize({ width: 320, height: 568 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '20px';
    });
    await button('计划模式').click();
    assert.ok(await page.getByLabel('本轮权限').isDisabled());
    const png = await QRCode.toBuffer('fixture image');
    await page.getByLabel('选择图片').setInputFiles({ name: 'input.png', mimeType: 'image/png', buffer: png });
    await button('移除图片 1').waitFor();
    await page.getByLabel('消息', { exact: true }).fill('mobile-image');
    await screenshot('images');
    await button('发送消息').click();
    await page.getByText('收到图片和计划模式').waitFor();
    await button('复制回答').waitFor();
    assert.equal(await button('计划模式').getAttribute('aria-pressed'), 'false');
    assert.equal(await button('移除图片 1').count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '';
    });
    await page.setViewportSize({ width: 834, height: 768 });
    await button('终端').click();
    await button('新建终端').click();
    await button('终端工具').click();
    await button('放大终端字体').click();
    await dialog.getByText(/14 px/).waitFor();
    const command = 'echo mobile_$((33+9))';
    await page.getByLabel('自定义快捷命令').fill(command);
    await button('添加').click();
    await button(command).click();
    assert.equal(await page.getByLabel('终端命令').inputValue(), command);
    const output = page.locator('.xterm-rows');
    assert.equal(await output.getByText('mobile_42').count(), 0);
    await button('执行').click();
    await output.getByText('mobile_42').first().waitFor();
    await button('终端工具').click();
    await page.getByLabel('搜索终端输出').fill('mobile_42');
    await button('查找').click();
    await dialog.locator('mark').getByText('mobile_42').first().waitFor();
    await screenshot('terminal-tools');
    await host.act('revoke');
  });

  test('H5 ' + engineName + ' 弱网延迟的旧项目详情和终端输出不会覆盖新页面或重复显示', options, async (t) => {
    // Delay real RPC replies at the worker boundary. Release them only after
    // switching projects or tabs so this race is deterministic even on CI.
    const { host, page, button } = await openGit(t, engineName, engine, 'lightWorkspace', () => {
      const held = new Map();
      const counts = (window.callCounts = {});
      window.Worker = class extends Worker {
        constructor(...args) {
          super(...args);
          this.addEventListener('message', (event) => {
            const id = event.data?.id;
            const method = held.get(id);
            if (!method) return;
            event.stopImmediatePropagation();
            held.delete(id);
            window[method + 'Ready'] = () => {
              delete window[method + 'Ready'];
              this.dispatchEvent(new MessageEvent('message', { data: event.data }));
            };
          });
        }
        postMessage(message, ...rest) {
          if (message?.cancel && message.id === window.terminalReadId) window.cancelledRead = true;
          const method = message?.request?.method;
          if (method) {
            counts[method] = (counts[method] || 0) + 1;
            if (counts[method] === 1 && (method === 'workspaceDetails' || method === 'terminalOutput')) {
              held.set(message.id, method);
              if (method === 'terminalOutput') window.terminalReadId = message.id;
            }
          }
          return super.postMessage(message, ...rest);
        }
      };
    });
    await page.waitForFunction(() => !!window.workspaceDetailsReady);
    await button('切换项目').click();
    await button('添加项目').click();
    await page.getByLabel('项目绝对路径').fill(await host.read('otherProject'));
    await button('添加并打开').click();
    await button('切换项目').filter({ hasText: '另一个 项目' }).waitFor();
    const editor = page.getByLabel('消息', { exact: true });
    await editor.fill('新工作区的输入');
    await page.waitForFunction(() => window.callCounts.workspaceDetails === 2);
    await page.evaluate(() => window.workspaceDetailsReady());
    await button('文件').click();
    await button('其他项目.txt').waitFor();
    assert.equal(await page.getByRole('alert').count(), 0);
    assert.match(await button('切换项目').innerText(), /另一个 项目/);
    await button('终端').click();
    await button('新建终端').click();
    await page.getByLabel('终端命令').fill('printf "TAB_%s\\n" "$((30+12))"');
    await button('执行').click();
    await page.waitForFunction(() => !!window.terminalOutputReady);
    await button('AI 对话').click();
    await page.waitForFunction(() => window.cancelledRead);
    await page.evaluate(() => window.terminalOutputReady());
    assert.equal(await editor.inputValue(), '新工作区的输入');
    assert.equal(await page.evaluate(() => window.callCounts.terminalOutput), 1);
    await button('终端').click();
    const output = page.locator('.xterm-rows');
    await output.getByText('TAB_42', { exact: false }).first().waitFor();
    assert.equal((await output.innerText()).split('TAB_42').length, 2);
    assert.equal(await page.evaluate(() => window.callCounts.terminalWrite), 1);
    await host.act('revoke');
  });

  test('H5 ' + engineName + ' 缺少新增接口的旧主机仍可使用已有面板及任务历史', options, async (t) => {
    const { host, page, button } = await openGit(t, engineName, engine, 'legacy');
    await page.getByText('工作区干净').waitFor();
    await button('文件').click();
    await button('README.md').click();
    await button('关闭文件').click();
    await button('终端').click();
    await button('新建终端').click();
    await page.getByLabel('终端命令').waitFor();
    await button('AI 对话').click();
    await page.getByLabel('消息', { exact: true }).fill('旧主机回归');
    await button('发送消息').click();
    await page.locator('[data-mobile-answer]').filter({ hasText: '已完成测试' }).waitFor();
    await button('对话任务').click();
    const history = page.getByRole('dialog', { name: '对话历史' });
    await history.getByText(/更新电脑端 Work 后可同步电脑对话/).waitFor();
    await history.getByRole('button', { name: /旧主机回归/ }).click();
    await history.waitFor({ state: 'hidden' });
    await button('切换项目').click();
    await button('任务中心').click();
    await page.getByText(/使用兼容模式/).waitFor();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /旧主机回归/ })
      .click();
    await page.getByRole('dialog').locator('[data-mobile-answer]').filter({ hasText: '已完成测试' }).waitFor();
    await host.act('revoke');
  });
}

for (const [engineName, engine] of Object.entries({ webkit, chromium })) {
  const options = { timeout: 120000, skip: process.platform === 'win32' };
  test('H5 ' + engineName + ' 同步电脑对话、授权接管、断线续读与历史上下文', options, async (t) => {
    const { host, page, button, context, screenshot } = await openGit(t, engineName, engine, 'seedChatHistory');
    const editor = page.getByLabel('消息', { exact: true });
    const history = page.getByRole('dialog', { name: '对话历史' });
    await button('AI 对话').click();
    await editor.fill('新对话草稿留在原处');
    await host.act('desktopChat');
    await page.getByRole('button', { name: /电脑待确认/ }).waitFor();
    await button('对话任务').click();
    await history.getByText('历史里的 Codex 问题').waitFor();
    assert.equal(await history.getByText('别的项目的对话').count(), 0);
    await screenshot('chat-history');
    await history.getByRole('button', { name: /继续检查桌面修改/ }).click();
    await page.getByText('上次对话的问题').waitFor();
    await page.getByText('先核对文件再运行检查。').waitFor();
    await page.getByText('正在核对电脑上的修改。').waitFor();
    assert.equal(await page.getByLabel('推理强度').inputValue(), 'high');
    assert.equal(await host.act('turnCount'), '0');
    // Paired devices receive control with the connection; opening a synced
    // conversation alone must still keep approval actions hidden.
    await page.getByText(/等待电脑确认/).waitFor();
    assert.equal(await button('允许一次').count(), 0);
    assert.equal(await button('停止任务').count(), 0);
    await button('接管对话').click();
    await editor.fill('phone-follow-up 请继续');
    await button('允许一次').waitFor();
    assert.ok(await button('停止任务').isEnabled());
    await page.getByText(/echo desktop-review/).waitFor();
    await context.setOffline(true);
    await page.getByText('写入已暂停', { exact: false }).waitFor();
    await context.setOffline(false);
    await button('允许一次').waitFor();
    assert.equal(await editor.inputValue(), 'phone-follow-up 请继续');
    assert.equal(await page.getByText('正在核对电脑上的修改。').count(), 1);
    await screenshot('chat-takeover');
    await button('允许一次').click();
    await page.locator('[data-mobile-answer]').filter({ hasText: '电脑已完成审核' }).waitFor();
    assert.equal(await host.act('desktopResult'), 'completed');
    await host.act('dropReceipt');
    await button('发送消息').click();
    await page.locator('[data-mobile-answer]').filter({ hasText: '已收到手机追问' }).waitFor();
    assert.equal(await host.act('turnCount'), '1');
    const prompt = JSON.parse(await host.read('phone-input')).message.content.at(-1).text;
    assert.match(
      prompt,
      /上次对话的问题.*先核对文件再运行检查。.*继续检查桌面修改.*正在核对电脑上的修改。电脑已完成审核。.*当前请求：phone-follow-up 请继续/s,
    );
    assert.doesNotMatch(prompt, /echo desktop-review|新对话草稿留在原处/);
    const mirrored = JSON.parse(await host.act('mobileContinuation'));
    assert.equal(mirrored.length, 1);
    assert.equal(mirrored[0].tabId, 'local-tab');
    assert.equal(mirrored[0].previousMessageId, 'reply-1');
    assert.equal(mirrored[0].prompt, 'phone-follow-up 请继续');
    await editor.fill('手机等待电脑时的草稿');
    await host.act('desktopAfterMobile');
    await page.getByText('电脑接续手机对话完成').waitFor();
    assert.equal(await host.act('desktopResult'), 'completed');
    assert.equal(await editor.inputValue(), '手机等待电脑时的草稿');
    await button('新对话').click();
    assert.equal(await editor.inputValue(), '新对话草稿留在原处');
    await button('对话任务').click();
    await history.getByRole('button', { name: /phone-follow-up 请继续/ }).click();
    await page.getByText('上次对话的问题').waitFor();
    await page.getByText('已收到手机追问').waitFor();
    await host.act('desktopChat');
    await page.getByRole('button', { name: /电脑待确认/ }).click();
    await button('接管对话').click();
    await button('允许一次').waitFor();
    await button('停止任务').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '停止', exact: true }).click();
    assert.equal(await host.act('desktopResult'), 'interrupted');
    await page.getByText(/claude · 已停止/).waitFor();
    await host.act('revoke');
  });

  test('H5 ' + engineName + ' 跟随电脑新一轮对话、离线暂停控制和保留草稿', options, async (t) => {
    const { host, page, button, context, screenshot } = await openGit(t, engineName, engine, 'seedChatHistory');
    const editor = page.getByLabel('消息', { exact: true });
    await page.setViewportSize({ width: 320, height: 630 });
    await host.act('desktopChat');
    await button('切换项目').click();
    const project = page.getByRole('button', { name: /1 个电脑对话待确认/ });
    await project.waitFor();
    assert.ok(await project.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await screenshot('chat-project');
    await project.click();
    await button('AI 对话').click();
    await page.getByRole('button', { name: /电脑待确认/ }).click();
    await page.getByText(/等待电脑确认/).waitFor();
    await button('接管对话').click();
    await editor.fill('phone-follow-up 请保留我的草稿');
    await host.act('dropApprovalReceipt');
    await button('允许一次').click();
    assert.equal(await host.act('desktopResult'), 'completed');
    await page.getByText(/claude · 已完成/).waitFor();
    await page.getByRole('alert').filter({ hasText: '审批回执丢失' }).waitFor();
    assert.equal(await host.act('approvals'), '1');
    await host.act('desktopFollowUp');
    await page.getByText('在电脑发出下一轮问题').waitFor();
    await button('允许一次').waitFor();
    assert.equal(await editor.inputValue(), 'phone-follow-up 请保留我的草稿');
    assert.equal(await page.getByText('继续检查桌面修改', { exact: true }).count(), 1);
    await screenshot('chat-follow');
    await context.setOffline(true);
    await page.getByText(/写入已暂停/).waitFor();
    assert.equal(await button('允许一次').count(), 0);
    assert.equal(await button('停止任务').count(), 0);
    assert.equal(await page.getByText(/echo desktop-review/).count(), 0);
    assert.ok(await button('发送消息').isDisabled());
    await context.setOffline(false);
    await button('允许一次').waitFor();
    await button('对话任务').click();
    const history = page.getByRole('dialog', { name: '对话历史' });
    await history.getByText('旧项目记录').waitFor();
    assert.ok(await history.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    assert.equal(await history.getByText('继续检查桌面修改').count(), 0);
    await history.getByText('在电脑发出下一轮问题').click();
    assert.equal(await editor.inputValue(), 'phone-follow-up 请保留我的草稿');
    await button('停止任务').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '停止', exact: true }).click();
    assert.equal(await host.act('desktopResult'), 'interrupted');
    await page.getByText(/claude · 已停止/).waitFor();
    await button('发送消息').click();
    await page.getByText('已收到手机追问').waitFor();
    const prompt = JSON.parse(await host.read('phone-input')).message.content.at(-1).text;
    assert.match(prompt, /电脑已完成审核。.*在电脑发出下一轮问题.*当前请求：phone-follow-up 请保留我的草稿/s);
    assert.equal(await host.act('turnCount'), '1');
    await host.act('revoke');
    await page.getByText(/写入已暂停/).waitFor();
    await editor.fill('撤销设备后保留的草稿');
    assert.ok(await button('发送消息').isDisabled());
  });

  test('H5 ' + engineName + ' 接管长问题，在电脑输出前停止并带原问题续聊', options, async (t) => {
    const { host, page, button } = await openGit(t, engineName, engine, 'seedChatHistory');
    await host.act('desktopLong');
    await host.act('chat-enable');
    await button('AI 对话').click();
    await page.getByRole('button', { name: /电脑待确认/ }).click();
    await page.getByText(/请检查最后一句/).waitFor();
    await button('接管对话').click();
    await button('允许一次').waitFor();
    await button('停止任务').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '停止', exact: true }).click();
    assert.equal(await host.act('desktopResult'), 'interrupted');
    await page.getByText(/claude · 已停止/).waitFor();
    assert.equal(await page.locator('[data-mobile-answer]').count(), 0);
    await page.getByLabel('消息', { exact: true }).fill('phone-follow-up 在手机上继续');
    await button('发送消息').click();
    await page.getByText('已收到手机追问').waitFor();
    const prompt = JSON.parse(await host.read('phone-input')).message.content.at(-1).text;
    assert.ok(prompt.includes('例子'.repeat(2000) + '请检查最后一句'));
    assert.doesNotMatch(prompt, /desktop-review-empty|echo desktop-review/);
    await host.act('revoke');
  });

  test('H5 ' + engineName + ' 电脑历史按项目筛选、拒绝过期续聊、恢复原 Codex 线程', options, async (t) => {
    const { host, page, button, screenshot } = await openGit(t, engineName, engine, 'seedChatHistory');
    const editor = page.getByLabel('消息', { exact: true });
    const history = page.getByRole('dialog', { name: '对话历史' });
    await button('AI 对话').click();
    await button('查看电脑对话').click();
    await history.getByText('旧项目记录').click();
    await page.getByText('旧记录的最后一句').waitFor();
    await button('接管对话').click();
    await host.act('changeChatLog');
    await editor.fill('这条不能发送');
    await button('发送消息').click();
    await page.getByRole('alert').filter({ hasText: '电脑上的对话已更新' }).waitFor();
    assert.equal(await host.act('turnCount'), '0');
    assert.equal(await editor.inputValue(), '这条不能发送');
    await button('对话任务').click();
    await history.getByText('旧项目记录').waitFor();
    await page.getByLabel('搜索对话历史').fill('codex');
    assert.equal(await history.getByText('旧项目记录').count(), 0);
    await history.getByText('历史里的 Codex 问题').click();
    await page.getByText('Codex 的历史答复').waitFor();
    await page.getByText('将在原 Codex 会话中继续。').waitFor();
    assert.equal(await page.getByLabel('AI 模型').inputValue(), 'codex:fixture');
    assert.equal(await page.getByLabel('推理强度').inputValue(), 'high');
    await screenshot('codex-replay');
    await button('接管对话').click();
    assert.equal(await editor.inputValue(), '');
    await editor.fill('从手机继续原线程');
    await host.act('lockChatThread');
    await button('发送消息').click();
    await page.getByRole('alert').filter({ hasText: '正在运行' }).waitFor();
    assert.equal(await host.act('turnCount'), '0');
    assert.equal(await editor.inputValue(), '从手机继续原线程');
    await host.act('unlockChatThread');
    await button('发送消息').click();
    await page.locator('[data-mobile-answer]').filter({ hasText: '已继续原线程' }).waitFor();
    const thread = JSON.parse(await host.read('codex-thread'));
    assert.equal(thread.method, 'thread/resume');
    assert.equal(thread.params.threadId, '01945678-1234-7000-9000-123456789012');
    assert.equal(thread.params.sandbox, 'read-only');
    const input = JSON.parse(await host.read('codex-input'));
    assert.equal(input.method, 'turn/start');
    assert.deepEqual(input.params.input, [{ type: 'text', text: '从手机继续原线程' }]);
    assert.equal(await host.act('turnCount'), '1');
    await host.act('revoke');
  });
}

for (const [engineName, engine] of Object.entries({ webkit, chromium })) {
  test('H5 ' + engineName + ' 草稿默认不落盘，开启后刷新恢复，关闭清除副本', { timeout: 120000 }, async (t) => {
    const { host, page, button, screenshot } = await openGit(t, engineName, engine, 'seedChatHistory');
    page.on('dialog', (dialog) => dialog.accept());
    const editor = page.getByLabel('消息', { exact: true });
    const reopen = async () => {
      await page.reload();
      await page
        .getByRole('button', { name: /办公室 Mac/ })
        .first()
        .click();
      await page
        .getByRole('button', { name: /手机工作区/ })
        .first()
        .click();
      await button('AI 对话').click();
      await editor.waitFor();
    };
    await button('AI 对话').click();
    await editor.fill('默认不保存的草稿');
    await reopen();
    assert.equal(await editor.inputValue(), '');
    await button('草稿恢复').click();
    const setting = page.getByRole('checkbox', { name: '保存文本草稿以便恢复' });
    assert.equal(await setting.isChecked(), false);
    await setting.check();
    await page.getByRole('dialog', { name: '草稿恢复' }).getByRole('button', { name: '关闭', exact: true }).click();
    await editor.fill('刷新后恢复的中文草稿🙂');
    await page.waitForFunction(() =>
      Object.entries(localStorage).some(
        ([key, value]) => key.startsWith('work-mobile-drafts-v1:') && value.includes('刷新后恢复的中文草稿'),
      ),
    );
    await reopen();
    assert.equal(await editor.inputValue(), '刷新后恢复的中文草稿🙂');
    assert.equal(await host.act('turnCount'), '0');
    await button('草稿恢复').click();
    assert.equal(await setting.isChecked(), true);
    assert.equal(await page.getByLabel('草稿文本 1').inputValue(), '刷新后恢复的中文草稿🙂');
    await page.setViewportSize({ width: 320, height: 630 });
    await screenshot('draft-recovery');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await setting.uncheck();
    assert.equal(
      await page.evaluate(() => Object.values(localStorage).some((value) => value.includes('刷新后恢复的中文草稿'))),
      false,
    );
    await page.getByRole('dialog', { name: '草稿恢复' }).getByRole('button', { name: '关闭', exact: true }).click();
    assert.equal(await editor.inputValue(), '刷新后恢复的中文草稿🙂');
    await reopen();
    assert.equal(await editor.inputValue(), '');
    await button('草稿恢复').click();
    await setting.check();
    await page.getByRole('dialog', { name: '草稿恢复' }).getByRole('button', { name: '关闭', exact: true }).click();
    await editor.fill('移除主机时清除这份草稿');
    await page.waitForFunction(() => Object.values(localStorage).some((value) => value.includes('移除主机时清除这份草稿')));
    await button('切换项目').click();
    await button('返回').click();
    await page.getByRole('alertdialog', { name: '离开项目' }).getByRole('button', { name: '放弃并离开', exact: true }).click();
    await page.getByRole('button', { name: '管理 办公室 Mac' }).click();
    await button('移除主机').click();
    await page.getByRole('alertdialog', { name: '移除主机' }).getByRole('button', { name: '移除', exact: true }).click();
    await page.getByRole('heading', { name: '连接你的电脑' }).waitFor();
    assert.equal(
      await page.evaluate(() => Object.values(localStorage).some((value) => value.includes('移除主机时清除这份草稿'))),
      false,
    );
    await host.act('revoke');
  });
}

for (const [engineName, engine] of Object.entries({ webkit, chromium })) {
  test('H5 ' + engineName + ' Apple 设计支持双外观、200% 文字、触控导航与可关闭的长表单', { timeout: 120000 }, async (t) => {
    const { host, page, button, screenshot } = await openGit(t, engineName, engine, 'lightWorkspace');
    await button('AI 对话').click();
    const model = page.getByLabel('AI 模型', { exact: true });
    await model.focus();
    assert.equal(await model.evaluate((el) => getComputedStyle(el.parentElement).outlineStyle), 'solid');
    const editor = page.getByLabel('消息', { exact: true });
    await editor.fill('放大文字后也要保留我的草稿');
    const navigation = page.getByRole('navigation', { name: '远程工作区' });
    const material = (el) => {
      const style = getComputedStyle(el);
      return style.backdropFilter || style.webkitBackdropFilter || 'none';
    };
    // WebKit can report neither value for prefers-reduced-transparency. A
    // missing signal must still allow glass on supported navigation surfaces.
    assert.match(await navigation.evaluate(material), /blur\(/);
    assert.match(await page.locator('.project-bar').evaluate(material), /blur\(/);
    assert.equal(await editor.evaluate(material), 'none');
    if (engineName === 'chromium') {
      const session = await page.context().newCDPSession(page);
      await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.workspace-tabs')).backdropFilter === 'none');
      assert.equal(
        await navigation.evaluate(
          (el) => getComputedStyle(el).backgroundColor === getComputedStyle(document.body).backgroundColor,
        ),
        true,
      );
      await session.send('Emulation.setEmulatedMedia', { features: [] });
      await page.waitForFunction(() =>
        getComputedStyle(document.querySelector('.workspace-tabs')).backdropFilter.includes('blur('),
      );
      await session.detach();
    }
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.waitForFunction(
        (dark) => getComputedStyle(document.body).backgroundColor === (dark ? 'rgb(28, 28, 30)' : 'rgb(255, 255, 255)'),
        colorScheme === 'dark',
      );
      const contrast = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const sample = (color) => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
          return [...ctx.getImageData(0, 0, 1, 1).data]
            .slice(0, 3)
            .map((value) => {
              const s = value / 255;
              return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            })
            .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
        };
        const ratio = (fg, bg) => {
          const a = sample(fg),
            b = sample(bg);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        };
        const primary = getComputedStyle(document.querySelector('button[aria-label="发送消息"]'));
        const action = document.createElement('button');
        action.className = 'action destructive';
        document.body.append(action);
        const destructive = getComputedStyle(action);
        const editor = getComputedStyle(document.querySelector('.message-form textarea'));
        const composer = getComputedStyle(document.querySelector('.message-form'));
        const result = {
          message: ratio(editor.color, composer.backgroundColor),
          primary: ratio(primary.color, primary.backgroundColor),
          destructive: ratio(destructive.color, destructive.backgroundColor),
          body: parseFloat(getComputedStyle(document.body).fontSize),
        };
        action.remove();
        return result;
      });
      assert.ok(contrast.message >= 4.5 && contrast.primary >= 4.5 && contrast.destructive >= 4.5, JSON.stringify(contrast));
      assert.ok(contrast.body >= 17, JSON.stringify(contrast));
      const send = button('发送消息');
      const sendBox = await send.boundingBox();
      assert.ok(sendBox);
      await page.mouse.move(sendBox.x + sendBox.width / 2, sendBox.y + sendBox.height / 2);
      await page.mouse.down();
      try {
        assert.equal(await send.evaluate((el) => el.matches(':active')), true);
        assert.equal(await send.evaluate((el) => getComputedStyle(el).opacity), '1');
      } finally {
        await page.mouse.move(0, 0);
        await page.mouse.up();
      }
      t.diagnostic(
        colorScheme + ' 主按钮 ' + contrast.primary.toFixed(2) + ':1，破坏操作 ' + contrast.destructive.toFixed(2) + ':1',
      );
      await screenshot('design-' + colorScheme);
    }
    await page.setViewportSize({ width: 320, height: 740 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    await editor.blur();
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);
    await page.waitForFunction(
      () =>
        getComputedStyle(document.documentElement).fontSize === '32px' &&
        document.querySelector('main').getBoundingClientRect().height <= innerHeight + 1,
    );
    const composer = await editor.boundingBox();
    assert.ok(composer && composer.y >= 0 && composer.y + composer.height <= 741, JSON.stringify(composer));
    const navBounds = await navigation.boundingBox();
    const sendBounds = await button('发送消息').boundingBox();
    assert.ok(
      navBounds && sendBounds && sendBounds.y + sendBounds.height <= navBounds.y,
      JSON.stringify({ navBounds, sendBounds }),
    );
    assert.equal(
      await button('发送消息').evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.bottom - 5));
      }),
      true,
    );
    assert.ok((await model.boundingBox())?.width >= 44);
    await screenshot('design-large-chat');
    assert.equal(await navigation.locator('[aria-current=page]').count(), 1);
    for (const item of await navigation.getByRole('button').all()) {
      const box = await item.boundingBox();
      assert.ok(box && box.width >= 44 && box.height >= 44 && box.x >= 0 && box.x + box.width <= 321, JSON.stringify(box));
    }
    await button('草稿恢复').click();
    const sheet = page.getByRole('dialog', { name: '草稿恢复' });
    assert.match(await sheet.evaluate(material), /blur\(/);
    const close = sheet.getByRole('button', { name: '关闭', exact: true });
    const before = await close.boundingBox();
    await sheet.locator('.mobile-sheet-body').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const after = await close.boundingBox();
    assert.ok(
      after && after.width >= 44 && after.height >= 44 && after.y >= 0 && after.y + after.height <= 741,
      JSON.stringify(after),
    );
    assert.equal(after.y, before.y);
    assert.equal(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
    await screenshot('design-large-sheet');
    await close.click();
    assert.equal(await editor.inputValue(), '放大文字后也要保留我的草稿');
    await page.emulateMedia({ contrast: 'more' });
    await page.waitForFunction(() => {
      const style = getComputedStyle(document.querySelector('.workspace-tabs'));
      return matchMedia('(prefers-contrast: more)').matches && (style.backdropFilter || style.webkitBackdropFilter) === 'none';
    });
    assert.equal(await navigation.locator('[aria-current=page]').evaluate((el) => getComputedStyle(el).outlineStyle), 'solid');
    await host.act('revoke');
  });
}
