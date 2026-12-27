// Run explicitly alongside Orca's local component fixture server. See docs/work-plugin.md.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { desktop } from '../browser/support/desktop.mjs';
import { previewPage } from '../browser/support/preview.mjs';

const output = process.env.WORK_PLUGIN_SHOTS ?? 'build/plugin-validation/parity';
const reference = new URL('http://127.0.0.1/fixtures.html');
reference.port = process.env.WORK_ORCA_FIXTURE_PORT ?? '19331';
const viewport = { width: 1800, height: 930 };
const root = (page) => page.locator('[data-plugins-page], [data-settings-section=plugins]');
const button = (page, name) => page.getByRole('button', { name, exact: true });

// Feed both renderers the very same listings and timestamps. No plugin packages
// or accounts are needed. Keep markup, typography and artwork under test.
async function catalogsFrom(page) {
  return page.evaluate(async () => {
    const api = window.api.plugins;
    const [sources, listings, counts] = await Promise.all([
      api.listMarketplaces(),
      api.listMarketplacePlugins(),
      api.getInstallCounts(),
    ]);
    return sources.map(({ id, source, marketplace }) => ({
      ...source,
      commit: marketplace.resolvedCommit,
      counts,
      checked: 1,
      warning: '',
      releases: listings
        .filter((l) => l.marketplaceSourceId === id)
        .map((l) => ({
          source: { ...l.source, kind: 'catalog', catalog: source.url, commit: l.release?.commit ?? '', path: '' },
          manifest: {
            version: l.version,
            key: l.pluginKey,
            name: l.name,
            description: l.description,
            hash: l.release?.contentHash ?? l.pluginKey,
            problems: [],
            images: [],
            items: [],
            kinds: [],
            tasks: [],
            capabilities: [],
            listing: {
              name: l.marketplaceName,
              categories: l.categories,
              fileTypes: [],
              themePreview: l.release?.themePreview ?? [],
              contributes: [],
              addedAt: l.addedAt ? Date.parse(l.addedAt) : 0,
            },
            execution: l.release?.execution ?? 'sandboxed-ui',
            engine: l.release?.minimumOrca ? '>=' + l.release.minimumOrca : '',
          },
        })),
    }));
  });
}

async function settle(page) {
  await page.mouse.move(page.viewportSize().width - 1, 1);
  await page.evaluate(async () => {
    await document.fonts.ready;
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const section = document.querySelector('[data-plugins-page] > section');
    // A closing menu can restore focus after the dialog has mounted and
    // start a second transition. Observe the complete sequence before capture.
    for (let stable = 0, elapsed = 0; stable < 3; elapsed++) {
      if (elapsed > 180) throw Error('等候插件目录滚动与过渡动画停止超时');
      const top = section?.scrollTop;
      const focus = document.activeElement;
      await frame();
      const moving = document
        .getAnimations()
        .some((a) => (a.pending || a.playState === 'running') && a.effect?.getComputedTiming().iterations !== Infinity);
      stable = !moving && focus === document.activeElement && section?.scrollTop === top ? stable + 1 : 0;
    }
  });
}

// Verify the actual product and policy wording before changing only the text
// nodes of the reference page for a second, unmasked comparison. Both original
// screenshots are saved. Never change Work or allow a rectangular tolerance.
async function matchReferenceText(orca, work, name) {
  const embedded = name.startsWith('local-settings');
  const gitHelp = '粘贴仓库、发行版或标签链接。未指定 #tag 或 #commit 时，Orca 使用最新的版本标签';
  const copy = embedded
    ? [['打开方式（在 Orca 文本字段中输入时除外）', '打开方式（在 Work 文本字段中输入时除外）']]
    : name === 'git'
      ? [[gitHelp, gitHelp.replace('Orca', 'Work')]]
      : [
          ['自动更新插件', '每天自动检查插件更新'],
          ['仅在需要新访问权限时再次询问', '由你手动安装更新'],
        ];
  const host = (page) =>
    embedded ? root(page) : name === 'git' ? page.getByRole('dialog') : page.getByRole('menuitemcheckbox').nth(1);
  for (const [before, after] of copy) {
    const verify = (node, { text, replacement }) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      const matches = [];
      while (walker.nextNode()) {
        if (walker.currentNode.textContent.trim() === text) matches.push(walker.currentNode);
      }
      if (matches.length !== 1) throw Error('文案未匹配唯一节点 ' + text);
      if (replacement) matches[0].textContent = matches[0].textContent.replace(text, replacement);
    };
    await host(work).evaluate(verify, { text: after });
    await host(orca).evaluate(verify, { text: before, replacement: after });
  }
  await settle(orca);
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

for (const [id, theme] of [
  ['fold', 'dark'],
  ['fold', 'light'],
  ['sources', 'dark'],
  ['medium', 'dark'],
  ['narrow', 'light'],
  ['fold1600', 'light'],
  ['small', 'light'],
  ['small', 'dark'],
  ['local-wide', 'light'],
  ['local-narrow', 'dark'],
  ['local-longName', 'light'],
  ['local-empty', 'dark'],
  ['local-settingsWide', 'light'],
  ['local-settingsNarrow', 'dark'],
]) {
  test('Orca 插件市场逐像素对照 · ' + id + ' ' + theme, { timeout: 90000 }, async (t) => {
    await mkdir(output, { recursive: true });
    const { page: work, url } = await previewPage(t);
    const orca = await work.context().newPage();
    // Only the two local fixture servers may supply assets for this comparison.
    await work.context().route(/^https?:/, (route) => {
      const origin = new URL(route.request().url()).origin;
      return origin === reference.origin || origin === new URL(url).origin ? route.continue() : route.abort();
    });
    orca.setDefaultTimeout(30000);
    const pair = [orca, work];
    const both = (fn) => Promise.all(pair.map(fn));
    const embedded = id.startsWith('local-settings');
    // Keep the translucent dialog over the same marketplace surface in both shells.
    const size = id === 'local-wide' ? { width: 1120, height: 728 } : embedded ? { ...viewport, height: 2200 } : viewport;
    await both((page) => page.setViewportSize(size));
    const fixture = new URL(reference);
    const local = id.startsWith('local-');
    fixture.searchParams.set(
      'id',
      local
        ? 'plugins/PluginsPage:' + id.slice(6)
        : 'plugins/PluginsCatalogPage:' + (id === 'small' || id === 'sources' ? 'fold' : id),
    );
    fixture.searchParams.set('theme', theme);
    await orca.goto(fixture.href);
    const ready = (page) =>
      page
        .locator(
          embedded
            ? '[data-settings-section=plugins] [data-plugin-row-name]'
            : local
              ? '[data-rail-page-count]'
              : '[data-plugin-group="popular"] li',
        )
        .first()
        .waitFor();
    await ready(orca);
    if (id === 'sources') {
      // Work has no mandatory source. Supply the same removable subscription
      // to both hosts, exercising the real refresh and remove controls.
      await orca.evaluate(async () => {
        const api = window.api.plugins;
        const sources = (await api.listMarketplaces()).filter((s) => !s.official);
        const listings = (await api.listMarketplacePlugins()).filter((l) => sources.some((s) => s.id === l.marketplaceSourceId));
        api.listMarketplaces = api.refreshMarketplaces = async () => sources;
        api.listMarketplacePlugins = async () => listings;
      });
      await button(orca, '刷新目录').click();
      await settle(orca);
    }
    const state = {
      installed: local
        ? await orca.evaluate(async () =>
            (await window.api.plugins.list()).map((plugin) => ({
              current: {
                source: { kind: 'folder', path: plugin.pluginKey },
                manifest: {
                  key: plugin.pluginKey,
                  hash: plugin.pluginKey,
                  version: plugin.version,
                  name: plugin.name,
                  description: plugin.description ?? '',
                  execution: 'sandboxed-ui',
                  problems: [],
                  kinds: [],
                  tasks: [],
                  items: [],
                  capabilities: [],
                  images: [],
                },
              },
              enabled: plugin.status !== 'disabled',
              running: false,
              trusted: false,
              grants: [],
              settings: {},
            })),
          )
        : [],
      bundles: [],
      catalogs: local ? [] : await catalogsFrom(orca),
      selected: {},
      logs: [],
      project: '/alpha',
      identity: 'alpha',
      epoch: '1',
      autoCheck: true,
    };
    function installSnapshot(data) {
      const nativeCall = window.mygo.callWith;
      window.mygo.callWith = (method, ...args) => (method === 'PluginService.List' ? data : nativeCall(method, ...args));
    }
    await work.addInitScript({
      content: `(${desktop})(${JSON.stringify({ theme, agent: 'codex' })}); (${installSnapshot})(${JSON.stringify(state)});`,
    });
    await work.goto(url);
    if (embedded) {
      await work.locator('[data-app-rail-item=account]').click();
      await work.getByRole('menuitem', { name: /^设置/ }).click();
      await work.locator('[data-settings-nav=plugins]').click();
    } else await work.locator('[data-app-rail-item=plugins]').click();
    await ready(work);
    await work.locator('[data-plugin-loading]').waitFor({ state: 'detached' });
    // Match the outer host slot and screen coordinates for portaled menus.
    // In the small-window cases use the actual dimensions left by Work's shell.
    const resize = (el, { width, height }) =>
      Object.assign(el.parentElement.style, { flex: 'none', width: width + 'px', height: height + 'px' });
    if (id === 'small') {
      await both((page) => page.setViewportSize({ width: 527, height: 429 }));
      await root(orca).evaluate(resize, await root(work).boundingBox());
    } else if (embedded) {
      await root(work).evaluate(
        (el, { width }) => {
          const host = el.parentElement;
          const style = getComputedStyle(host);
          Object.assign(host.style, {
            maxWidth: 'none',
            marginLeft: 0,
            width: width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + 'px',
          });
        },
        await root(orca).boundingBox(),
      );
    } else await root(work).evaluate(resize, await root(orca).boundingBox());
    if (!embedded)
      await root(orca).evaluate(
        (el, target) => {
          const { x, y } = el.getBoundingClientRect();
          Object.assign(el.style, { position: 'relative', left: target.x - x + 'px', top: target.y - y + 'px' });
        },
        await root(work).boundingBox(),
      );
    // Settings has different outer scroll hosts. Start both Chromium raster
    // layers at the section origin so antialiasing uses the same tile grid.
    if (embedded && process.env.WORK_PREVIEW_BROWSER === 'chromium')
      await both((page) => root(page).evaluate((el) => (el.style.willChange = 'transform')));
    const capture = async (name, dialog = false) => {
      await both(settle);
      const clips = await both((page) => (dialog ? page.getByRole('dialog') : root(page)).boundingBox());
      const images = await both((page, i) =>
        page.screenshot({ path: join(output, (i ? 'work-' : 'orca-') + name + '.png'), clip: clips[i] }),
      );
      const stats = await compare(work, images);
      let unexpected = stats.different;
      if (name === 'settings' || name === 'git' || embedded) {
        await matchReferenceText(orca, work, name);
        const reference = await orca.screenshot({ clip: await (dialog ? orca.getByRole('dialog') : root(orca)).boundingBox() });
        unexpected = (await compare(work, [reference, images[1]])).different;
      }
      t.diagnostic(name + ' ' + JSON.stringify({ ...stats, unexpected }));
      assert.equal(unexpected, 0, name + ' 出现非预期差异');
    };
    await capture(id + '-' + theme);
    const open = (label) => both((page) => button(page, label).click());
    const close = async () => {
      await both((page) => page.keyboard.press('Escape'));
      await both(settle);
    };
    const tab = (name) => both((page) => page.getByRole('tab', { name }).click());
    const search = (text) => both((page) => page.getByRole('textbox', { name: '搜索插件' }).fill(text));
    if (id === 'sources' || id === 'local-wide') {
      await open('插件设置');
      await both((page) => page.getByRole('menuitem', { name: /目录来源/ }).click());
      if (id === 'sources') {
        await both((page) => button(page, '移除 Orca Community Plugins').waitFor());
        await capture('sources', true);
        await close();
        await both((page) => page.locator('[data-plugin-group=themes]').evaluate((el) => el.scrollIntoView({ block: 'center' })));
        await capture('source-cards');
        return;
      }
      await both((page) => page.getByRole('dialog').getByText('暂无来源').waitFor());
      await capture('local-empty-sources', true);
      await close();
      await tab(/已安装/);
      await capture('local-installed');
      await tab(/未安装/);
      await capture('local-available');
      await tab(/全部/);
      await open('Example Theme 的更多操作');
      await capture('local-menu');
      return;
    }
    if (id === 'fold' && theme === 'light') {
      await tab(/未安装/);
      await capture('available');
      await open('查看全部：热门');
      await capture('popular');
      await both((page) => page.getByRole('combobox', { name: '插件排序' }).click());
      await capture('sort');
      await both((page) => page.getByRole('option', { name: '名称' }).click());
      await capture('alphabetical');
      await open('所有插件');
      await open('语言');
      await capture('languages');
      await search('Rust');
      await capture('results');
      return;
    }
    if (id !== 'fold' || theme !== 'dark') return;
    for (const [label, name] of [
      ['添加插件', 'add'],
      ['插件设置', 'settings'],
      ['按目录筛选', 'filters'],
    ]) {
      await open(label);
      await capture(name);
      await close();
    }
    await open('添加插件');
    await both((page) => page.getByRole('menuitem', { name: /Git URL/ }).click());
    await both((page) => page.getByRole('dialog').waitFor());
    await capture('git', true);
    await close();
    await search('unknownXXXXX');
    await capture('empty');
    await search('');
    await tab(/已安装/);
    await capture('installed');
    await tab(/全部/);
    await both((page) => page.getByRole('button', { name: /查看全部.*主题/ }).click());
    await capture('themes');
    await both((page) => page.locator('[data-plugin-row-name]').first().click());
    await capture('detail');
  });
}
