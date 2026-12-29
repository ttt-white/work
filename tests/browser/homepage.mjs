import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, devices, webkit } from 'playwright';
import { preview } from 'vite';
import { assets, releases, stable, version } from '../../scripts/release/catalog.mjs';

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

const publishedVersion = stable.test(version) ? version : undefined;
const names = assets(version.split('-')[0]);
const href = (name) => (publishedVersion ? releases + '/download/v' + publishedVersion + '/' + name : releases);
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
  assert.deepEqual(links.filter((link) => link.includes('/download/')).sort(), publishedVersion ? files.map(href).sort() : []);
  assert(links.includes(publishedVersion ? releases + '/tag/v' + publishedVersion : releases));
  assert.equal(await page.locator('#packages a:visible').count(), 12);
  assert(
    await page
      .locator('#packages a')
      .evaluateAll((links) => links.every((link) => link.ariaLabel.includes(link.textContent.trim()))),
  );
  assert.equal(await page.locator('#motion').isVisible(), false);
  assert.equal(await page.locator('[data-panel]:visible').count(), 3);
  assert.equal(await page.locator('img[src*=workspace], img[src*=board], img[src*=review]').count(), 0);
  assert.equal(
    await page.locator('.skyline img').evaluateAll((images) => images.filter((img) => img.naturalWidth === 900).length),
    3,
  );
  const brokenImages = await page
    .locator('img[src]:visible')
    .evaluateAll((images) => images.filter((img) => !img.naturalWidth).map((img) => img.src));
  assert.deepEqual(brokenImages, []);
  assert(await page.locator('.agents svg use').evaluateAll((icons) => icons.every((icon) => icon.getBBox().width > 0)));
  const response = await page.request.get(new URL('share.jpg', url).href);
  assert.equal(response.status(), 200);
  assert(response.headers()['content-type'].startsWith('image/jpeg'));
});

test('夜景支持鼠标视差、暂停和系统动态效果偏好', async (t) => {
  const page = await open(t, { viewport: { width: 1366, height: 768 }, reducedMotion: 'no-preference' });
  const motion = page.locator('#motion');
  const hero = page.locator('.hero');
  const running = () => hero.evaluate((el) => el.getAnimations({ subtree: true }).some((a) => a.playState === 'running'));
  assert.equal(await running(), true);
  assert.equal(await page.evaluate(() => document.fonts.check('800 72px "Work Display"', '多个智能体')), true);
  await page.mouse.move(1040, 300);
  await page.waitForFunction(
    () =>
      document.querySelector('.rooftop').getBoundingClientRect().left <
      document.querySelector('.city').getBoundingClientRect().left,
  );
  await motion.click();
  assert.equal(await running(), false);
  assert.equal(await motion.getAttribute('aria-label'), '开启动效');
  await motion.press('Enter');
  assert.equal(await running(), true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: '开启动效' }).waitFor();
  assert.equal(await running(), false);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.getByRole('button', { name: '暂停动效' }).waitFor();
  await page.locator('.secondary').click();
  await page.waitForURL('**/#workspace');
  await page.waitForFunction(() => document.querySelector('.shuttle').getAnimations()[0]?.playState === 'paused');
  await page.locator('header .identity').click();
  await page.waitForFunction(() => document.querySelector('.shuttle').getAnimations()[0]?.playState === 'running');
});

test('功能示意支持键盘切换，并且只展示当前能力', async (t) => {
  const page = await open(t);
  const scenes = page.locator('[data-scene]');
  assert.equal(await page.locator('[data-panel]:visible').count(), 1);
  assert.equal(await page.locator('#feature-agents .agent-lane').count(), 3);
  await scenes.nth(0).press('ArrowRight');
  assert(await page.locator('#feature-board').isVisible());
  assert.equal(await page.locator('#feature-board .board-column').count(), 3);
  assert.equal(await scenes.nth(1).getAttribute('aria-pressed'), 'true');
  await scenes.nth(1).press('End');
  assert(await page.locator('#feature-review').isVisible());
  assert(await page.locator('.diff-added').first().isVisible());
  await scenes.nth(2).press('Home');
  assert(await page.locator('#feature-agents').isVisible());
  assert.equal(await page.locator('[data-panel]:visible').count(), 1);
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

test('键盘和鼠标切换功能、协作阶段及帮助内容', async (t) => {
  const page = await open(t, { viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' });
  assert((await page.locator('.constellation i').count()) > 0);
  await page.locator('[data-scene="0"]').press('ArrowRight');
  assert(await page.locator('#feature-board').isVisible());
  await page.locator('[data-scene="2"]').click();
  assert(await page.locator('#feature-review').isVisible());
  await page.locator('[data-step="1"]').click();
  assert.match(await page.locator('output').textContent(), /并行开发/);
  await page.keyboard.press('ArrowDown');
  assert.match(await page.locator('output').textContent(), /确认合并/);
  for (const item of await page.locator('details').all()) {
    await item.locator('summary').click();
    assert(await item.locator('p').isVisible());
  }
});

test('手机横屏时导航保持在视口内，支持键盘进入和退出', async (t) => {
  const page = await open(t, { viewport: { width: 568, height: 320 } });
  const menu = page.locator('#menu');
  await menu.press('Enter');
  assert(
    await page
      .locator('#nav a')
      .first()
      .evaluate((link) => link === document.activeElement),
  );
  assert(await page.locator('#nav').evaluate((nav) => nav.getBoundingClientRect().bottom <= window.innerHeight));
  await page.keyboard.press('Escape');
  assert(await menu.evaluate((button) => button === document.activeElement));
  assert.equal(await page.locator('#nav').isVisible(), false);
});

for (const [name, engine, width] of [
  ['iPhone 13', webkit, 390],
  ['Pixel 7', chromium, 320],
]) {
  test(name + ' 移动导航、快捷下载和小屏布局', async (t) => {
    const page = await open(t, { ...devices[name], viewport: { width, height: 844 } }, engine);
    assert.equal(await page.locator('#quick').innerText(), '下载 Work');
    assert.equal(await page.locator('.constellation i').count(), 0);
    assert.equal(await page.locator('.hero').evaluate((el) => el.getAnimations({ subtree: true }).length), 0);
    for (const index of [1, 2, 0]) {
      await page.locator('[data-scene="' + index + '"]').tap();
      assert(await page.locator('[data-panel="' + index + '"]').isVisible());
      const clipped = await page
        .locator('[data-panel]:visible, [data-panel]:visible article')
        .evaluateAll((nodes) => nodes.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.innerText));
      assert.deepEqual(clipped, []);
    }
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
