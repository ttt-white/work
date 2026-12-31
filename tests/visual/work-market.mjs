// Render the production Work market with local catalog data and no network services.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { desktop } from '../browser/support/desktop.mjs';
import { sampleCatalog } from '../browser/support/plugin-catalog.mjs';
import { previewPage } from '../browser/support/preview.mjs';

const engine = process.env.WORK_PREVIEW_BROWSER === 'chromium' ? 'chromium' : 'webkit';
const output = process.env.WORK_PLUGIN_SHOTS ?? 'reports/ui/plugin-validation/market-' + engine;
const baseline = process.env.WORK_PLUGIN_BASELINE;
if (baseline) assert.notEqual(resolve(output), resolve(baseline), '截图输出目录必须与基准目录分开');

function snapshot(empty) {
  const { catalog, counts, url } = sampleCatalog();
  // Use the local theme previews. The browser suite separately exercises host image delivery.
  for (const { manifest } of catalog) {
    manifest.hasCover = false;
    manifest.images = [];
  }
  const current = structuredClone(catalog[0]);
  current.source = { kind: 'folder', path: '/plugins/local' };
  Object.assign(current.manifest, { key: 'local.night', name: '本地主题 · ' + 'NightSky'.repeat(12) });
  return {
    project: '/alpha',
    identity: 'alpha',
    epoch: '1',
    selected: {},
    logs: [],
    bundles: [],
    autoCheck: true,
    catalogs: empty ? [] : [{ url, ref: 'main', checked: 1, counts, releases: catalog }],
    installed: empty ? [] : [{ current, enabled: true, running: false, trusted: false, grants: [], settings: {} }],
  };
}

async function market(t, theme, { embedded = false, empty = false } = {}) {
  const { page, url } = await previewPage(t);
  const external = [];
  await page.context().route(/^https?:/, (route) => {
    const origin = new URL(route.request().url()).origin;
    if (origin === new URL(url).origin) return route.continue();
    external.push(origin);
    return route.abort();
  });
  t.after(() => assert.deepEqual(external, []));
  function localHost(data) {
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, ...args) => (method === 'PluginService.List' ? data : call(method, ...args));
  }
  await page.addInitScript({
    content:
      '(' +
      desktop.toString() +
      ')(' +
      JSON.stringify({ theme, agent: 'codex' }) +
      ');(' +
      localHost.toString() +
      ')(' +
      JSON.stringify(snapshot(empty)) +
      ');',
  });
  await page.goto(url);
  if (embedded) {
    await page.locator('[data-app-rail-item=account]').click();
    await page.locator('[data-settings-nav=plugins]').click();
  } else await page.locator('[data-app-rail-item=plugins]').click();
  const root = page.locator(embedded ? '[data-settings-section=plugins]' : '[data-plugins-page]');
  await root
    .locator(empty ? '[data-plugin-empty]' : '[data-plugin-row-name]')
    .first()
    .waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await mkdir(output, { recursive: true });
  async function capture(name, target = root) {
    const file = name + '-' + theme + '.png';
    await page.mouse.move(1, 1);
    await target.waitFor();
    await page.waitForFunction(
      () =>
        !document
          .getAnimations()
          .some((a) => (a.pending || a.playState === 'running') && a.effect?.getComputedTiming().iterations !== Infinity),
    );
    const overflow = await target.evaluate((el) => {
      const nodes = [el, ...el.querySelectorAll('[data-plugin-key], [data-plugin-details], [role=tabpanel]')];
      return nodes.filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.outerHTML.slice(0, 140));
    });
    assert.deepEqual(overflow, [], file + ' 出现横向溢出');
    const box = await target.boundingBox();
    const { width, height } = page.viewportSize();
    assert.ok(box && box.x >= -1 && box.x + box.width <= width + 1, file + ' 超出窗口');
    const top = Math.max(0, box.y);
    const clip = { ...box, y: top, height: Math.min(height, box.y + box.height) - top };
    assert.ok(clip.height > 0 && clip.width > 0, file + ' 不在可视范围内');
    const png = await page.screenshot({ path: join(output, file), clip, caret: 'hide' });
    if (baseline) {
      const expected = await readFile(join(baseline, file));
      const { different } = await compare(page, [expected, png]);
      assert.equal(different, 0, file + ' 有 ' + different + ' 个像素不同');
    }
  }
  return { page, root, capture };
}

// PNG encoding may differ even for identical images. Compare every decoded pixel.
async function compare(page, images) {
  return page.evaluate(
    async (pngs) => {
      const read = async (png) => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + png;
        await img.decode();
        const canvas = document.createElement('canvas');
        const width = (canvas.width = img.naturalWidth);
        const height = (canvas.height = img.naturalHeight);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        return { width, height, data: new Uint32Array(ctx.getImageData(0, 0, width, height).data.buffer) };
      };
      const [a, b] = await Promise.all(pngs.map(read));
      if (a.width !== b.width || a.height !== b.height) throw Error('截图尺寸不同');
      let different = 0;
      for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) different++;
      return { width: a.width, height: a.height, different };
    },
    images.map((b) => b.toString('base64')),
  );
}

for (const theme of ['light', 'dark']) {
  test('Work 插件市场在宽窗和窄窗之间切换，返回后保持搜索和焦点 · ' + theme, async (t) => {
    const { page, root, capture } = await market(t, theme);
    const search = root.getByRole('textbox', { name: '搜索插件' });
    for (const [width, height] of [
      [1600, 900],
      [1024, 720],
      [760, 620],
      [527, 429],
      [360, 640],
    ]) {
      await page.setViewportSize({ width, height });
      await capture('market-' + width);
      await search.fill('midnight');
      const row = root.locator('[data-plugin-key="demo.midnight-theme"] [data-plugin-row-name]');
      await row.waitFor();
      await capture('search-' + width);
      const before = await search.boundingBox();
      await row.click();
      await root.locator('[data-plugin-details="demo.midnight-theme"]').waitFor();
      await capture('detail-' + width);
      await root.getByRole('button', { name: '返回插件', exact: true }).click();
      await row.waitFor();
      assert.equal(await search.inputValue(), 'midnight');
      assert.equal(await row.evaluate((el) => el === document.activeElement), true);
      assert.deepEqual(await search.boundingBox(), before);
      await root.getByRole('button', { name: '清除搜索', exact: true }).click();
    }
  });

  test('Work 本地插件、菜单与安装来源 · ' + theme, async (t) => {
    const { page, root, capture } = await market(t, theme);
    await page.setViewportSize({ width: 527, height: 429 });
    await root.getByRole('button', { name: '筛选和排序' }).click();
    const filters = page.getByRole('dialog', { name: '筛选和排序' });
    await filters.getByRole('radio', { name: '已安装', exact: true }).click();
    await capture('filters', filters);
    await page.keyboard.press('Escape');
    await filters.waitFor({ state: 'detached' });
    await capture('installed');
    await root.getByRole('button', { name: /的更多操作/ }).click();
    await capture('local-menu', page.getByRole('menu'));
    await page.keyboard.press('Escape');
    await root.getByRole('button', { name: '添加插件' }).click();
    await capture('add', page.getByRole('menu'));
    await page.getByRole('menuitem', { name: /Git URL/ }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('仓库 URL').waitFor();
    await capture('git', dialog);
    await dialog.getByRole('tab', { name: '本地文件夹' }).click();
    await capture('folder', dialog);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await root.getByRole('button', { name: '插件设置' }).click();
    await capture('settings-menu', page.getByRole('menu'));
    await page.getByRole('menuitem', { name: /目录来源/ }).click();
    await dialog.getByRole('button', { name: /移除 开发测试目录/ }).waitFor();
    await capture('sources', dialog);
  });

  test('Work 插件空状态和空目录 · ' + theme, async (t) => {
    const { page, root, capture } = await market(t, theme, { empty: true });
    await page.setViewportSize({ width: 527, height: 429 });
    await capture('empty');
    await root.getByRole('button', { name: /添加目录/ }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('暂无来源').waitFor();
    await capture('empty-sources', dialog);
  });

  test('Work 设置页中的插件列表 · ' + theme, async (t) => {
    const { page, root, capture } = await market(t, theme, { embedded: true });
    for (const width of [1440, 800, 527, 360]) {
      await page.setViewportSize({ width, height: 800 });
      await root.getByRole('textbox', { name: '搜索插件' }).scrollIntoViewIfNeeded();
      await capture('embedded-' + width);
    }
  });
}
