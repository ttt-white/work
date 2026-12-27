import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, devices, webkit } from 'playwright';
import { preview } from 'vite';
import { assets, releases, version } from '../../scripts/release/catalog.mjs';

let server, url;
before(async () => {
  url = process.env.WORK_HOMEPAGE_URL;
  if (url) return;
  server = await preview({
    configFile: false,
    base: '/work/',
    build: { outDir: resolve('build/homepage') },
    preview: { host: '127.0.0.1', port: 0, open: false },
  });
  url = server.resolvedUrls.local[0];
});
after(async () => server?.close());

async function open(t, options = {}, engine = chromium) {
  const browser = await engine.launch();
  const page = await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce', ...options });
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(response.url());
  });
  t.after(async () => {
    await browser.close();
    assert.deepEqual(problems, []);
  });
  page.setDefaultTimeout(10000);
  await page.goto(url);
  await page.waitForSelector('h1');
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  return page;
}

const names = assets();
const href = (name) => releases + '/download/v' + version + '/' + name;
test('官网静态内容、全部架构和工具包在禁用脚本时仍可用', async (t) => {
  const page = await open(t, { javaScriptEnabled: false });
  const links = await page.locator('a').evaluateAll((items) => items.map((a) => a.getAttribute('href')));
  assert.equal(
    links.some((link) => !link || link.includes('{{') || link.includes('undefined')),
    false,
  );
  for (const link of links) {
    if (link.startsWith('#')) assert.equal(await page.locator(link).count(), 1, link);
    else assert(link.startsWith('https://github.com/ttt-white/work'), link);
  }
  const files = [
    ...Object.values(names.desktop),
    ...Object.values(names.cli),
    names.plugin,
    names.relay,
    names.sums,
    'install.sh',
  ];
  assert.deepEqual(links.filter((link) => link.includes('/download/')).sort(), files.map(href).sort());
  assert(links.includes(releases + '/tag/v' + version));
  const response = await page.request.get(new URL('share.jpg', url).href);
  assert.equal(response.status(), 200);
  assert(response.headers()['content-type'].startsWith('image/jpeg'));
});

for (const [os, title, userAgent] of [
  ['darwin', 'macOS', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'],
  ['windows', 'Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'],
  ['linux', 'Linux', 'Mozilla/5.0 (X11; Linux x86_64)'],
])
  test(title + ' 快速下载与全部平台选择', async (t) => {
    const page = await open(t, { userAgent });
    const quick = page.locator('#quick');
    assert.equal(await quick.innerText(), '下载 ' + title + ' 版');
    await quick.click();
    const chooser = page.locator('#chooser');
    assert(await chooser.isVisible());
    const links = await chooser.locator('.options a').evaluateAll((items) => items.map((a) => a.href));
    assert.deepEqual(links.sort(), ['arm64', 'amd64'].map((arch) => href(names.desktop[os + '-' + arch])).sort());
    await page.keyboard.press('Escape');
    await chooser.waitFor({ state: 'hidden' });
    await page.locator('[data-type=cli]').click();
    assert.equal(await page.locator('[data-mode=cli]:visible a').count(), 6);
    assert.equal(await page.locator('[data-mode=desktop]:visible').count(), 0);
    assert(await page.locator('[data-guide=cli]').isVisible());
    await quick.click();
    await chooser.locator('a[data-close]').click();
    await page.waitForURL('**/#downloads');
    assert.equal(await page.locator('#packages [data-mode=desktop]:visible a').count(), 6);
    assert.equal(await page.locator('[data-guide=cli]').isVisible(), false);
  });

test('键盘和鼠标切换预览、放大、协作阶段及帮助内容', async (t) => {
  const page = await open(t, { viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' });
  assert((await page.locator('.constellation i').count()) > 0);
  await page.locator('[data-scene="0"]').press('ArrowRight');
  assert(await page.locator('[data-shot="1"]').isVisible());
  await page.locator('#zoom').click();
  const lightbox = page.locator('#lightbox');
  assert(await lightbox.isVisible());
  for (const file of ['board.webp', 'review.webp', 'workspace.webp']) {
    assert((await lightbox.locator('img').getAttribute('src')).endsWith(file));
    await lightbox.locator('img').evaluate((img) => img.decode());
    await page.keyboard.press('ArrowRight');
  }
  await lightbox.locator('[data-delta="-1"]').click();
  await lightbox.locator('[data-close]').click();
  assert(await page.locator('[data-shot="0"]').isVisible());
  await page.locator('[data-step="1"]').click();
  assert.match(await page.locator('output').textContent(), /并行开发/);
  await page.keyboard.press('ArrowDown');
  assert.match(await page.locator('output').textContent(), /确认合并/);
  for (const item of await page.locator('details').all()) {
    await item.locator('summary').click();
    assert(await item.locator('p').isVisible());
  }
});

for (const [name, engine, width] of [
  ['iPhone 13', webkit, 390],
  ['Pixel 7', chromium, 320],
]) {
  test(name + ' 移动导航、快捷下载和小屏布局', async (t) => {
    const page = await open(t, { ...devices[name], viewport: { width, height: 844 } }, engine);
    assert.equal(await page.locator('#quick').innerText(), '下载 Work');
    assert.equal(await page.locator('.constellation i').count(), 0);
    await page.locator('#menu').tap();
    assert(await page.locator('#nav').isVisible());
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#menu').getAttribute('aria-expanded'), 'false');
    await page.locator('#menu').tap();
    await page.locator('#nav a[href="#workflow"]').tap();
    await page.waitForURL('**/#workflow');
    assert.equal(await page.locator('#nav').isVisible(), false);
    await page.locator('[data-step="1"]').tap();
    const clipped = await page
      .locator('.workers>div, .shot-tabs, .kits a, .hero-actions, #packages article')
      .evaluateAll((nodes) => nodes.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.innerText));
    assert.deepEqual(clipped, []);
    await page.locator('#quick').tap();
    await page.waitForURL('**/#downloads');
    await page.locator('[data-type=cli]').tap();
    assert.equal(await page.locator('[data-mode=cli]:visible a').count(), 6);
  });
}
