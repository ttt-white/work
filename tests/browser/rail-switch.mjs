// Run after pnpm build:web, with Playwright and its WebKit browser installed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewPage } from './support/preview.mjs';

// Expose desktop-only navigation without connecting to a real project or scheduler.
function desktop(theme) {
  if (theme) localStorage.setItem('work-shell-preferences', JSON.stringify({ theme }));
  const workspace = { path: '', recent: [], files: [], branches: [], branch: '', changes: [] };
  window.mygo = {
    on: () => () => {},
    channel: () => () => {},
    async callWith(method) {
      switch (method.replace('AppService.', '')) {
        case 'SelectWorkspace':
        case 'Workspace':
        case 'WorkspaceDetails':
          return workspace;
        case 'Catalog':
          return { models: [], unavailable: [] };
        case 'GetAwakeStatus':
          return { mode: 'off', screen: false, active: false, revision: 1 };
        case 'ListAutomations':
          return { automations: [], runs: [], warning: '' };
        case 'ClaimAutomationTerminal':
          return { runId: '' };
        default:
          return [];
      }
    },
  };
}

// A screenshot taken after the transition misses both a one-frame jump and a remount at the same position.
function observeRail() {
  const nav = document.querySelector('nav[aria-label="应用导航"]');
  const items = [
    nav,
    ...document.querySelectorAll('[data-titlebar-left] button'),
    ...['workspaces', 'activity', 'automations', 'customize', 'account'].map((id) =>
      nav.querySelector(`[data-app-rail-item="${id}"]`),
    ),
  ];
  const bounds = items.map((item) => item.getBoundingClientRect());
  const result = { frames: 0, removed: 0, missing: 0, drift: 0, inactive: 0 };
  const observer = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.removedNodes) {
        if (items.some((item) => node.contains(item))) result.removed++;
      }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  let frame;
  function check() {
    result.frames++;
    items.forEach((item, i) => {
      const style = getComputedStyle(item);
      if (!item.isConnected || !item.offsetWidth || style.visibility !== 'visible' || style.opacity === '0') result.missing++;
      const rect = item.getBoundingClientRect();
      for (const key of ['x', 'y', 'width', 'height'])
        result.drift = Math.max(result.drift, Math.abs(rect[key] - bounds[i][key]));
    });
    if (nav.querySelectorAll('[aria-current=page]').length !== 1) result.inactive++;
    frame = requestAnimationFrame(check);
  }
  check();
  window.stopRailCheck = () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    return result;
  };
}

test('Work shows its name in the title bar and welcome screen and restores the previous theme', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop);
  await page.addInitScript(() => localStorage.setItem('chat-shell-preferences', JSON.stringify({ theme: 'dark' })));
  await page.goto(url);
  await page.locator('.app-layout[data-theme="dark"]').waitFor();
  assert.equal(await page.title(), 'Work');
  assert.equal(await page.locator('.app-titlebar-name').innerText(), 'Work');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('work-shell-preferences')).theme), 'dark');
  await page.locator('[data-tab-id]').hover();
  await page.locator('[data-tab-close-button]').click();
  await page.locator('[data-workspace-landing]').getByRole('heading', { name: 'Work', exact: true }).waitFor();
});

function tabAppearance(tabs) {
  return tabs.evaluateAll(async (items) => {
    await document.fonts.ready;
    const transitions = items.flatMap((tab) => tab.getAnimations({ subtree: true }));
    await Promise.all(transitions.map((animation) => animation.finished));
    return items.map((tab) => {
      const { backgroundColor, borderRadius, color, font, height, padding, width } = getComputedStyle(tab);
      const iconGap = getComputedStyle(tab.querySelector('.tab-item-icon')).marginRight;
      const closeOpacity = getComputedStyle(tab.querySelector('[data-tab-close-button]')).opacity;
      return { backgroundColor, borderRadius, color, font, height, padding, width, iconGap, closeOpacity };
    });
  });
}

test('collapsed workspace tabs share the title bar without changing their appearance or displacing the pane', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, 'light');
  await page.goto(url);
  const toggle = page.getByRole('button', { name: '切换侧边栏', exact: true });
  const tabs = page.locator('[data-tab-id]');
  const body = page.locator('[data-tab-group-body-id]');
  await page.locator('[data-chat-header-action="new-chat"]').click();
  await tabs.nth(1).waitFor();
  const appearance = await tabAppearance(tabs);
  const expanded = await body.boundingBox();
  await toggle.click();
  await page.locator('[data-shell-card-below-header]').waitFor();
  const header = await page.locator('[data-titlebar-left]').boundingBox();
  const strip = await page.locator('[data-tab-group-strip-id]').boundingBox();
  assert.equal(strip.y, header.y);
  assert.equal(strip.height, header.height);
  assert.deepEqual(await tabAppearance(tabs), appearance);
  assert.equal((await body.boundingBox()).y, expanded.y);
  const first = await tabs.first().boundingBox();
  assert.equal(first.x, 182);
  assert.equal(first.x, header.x + header.width + 6);
  assert.equal(first.y + first.height / 2, strip.y + (strip.height - 1) / 2);
  const forward = await page.getByRole('button', { name: '前进', exact: true }).boundingBox();
  assert.equal(forward.x + forward.width / 2, 153);
  await tabs.first().click();
  assert.equal(await tabs.first().getAttribute('data-active'), 'true');
  await page.getByRole('button', { name: '新标签页', exact: true }).click();
  const menu = page.getByRole('dialog', { name: '新建标签页' });
  await menu.getByRole('separator').first().waitFor();
  assert.ok(await menu.evaluate((el) => {
    const surface = el.closest('[data-slot="popover-content"]');
    return surface && surface.scrollWidth === surface.clientWidth;
  }), '新标签菜单不应横向溢出');
  await page.keyboard.press('Escape');
  await toggle.click();
  assert.deepEqual(await body.boundingBox(), expanded);
});

test('only the top left pane clears the collapsed controls with an auto-hidden rail', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, 'dark');
  await page.addInitScript(() => localStorage.setItem('work:app-rail', JSON.stringify({ autoHide: true })));
  await page.goto(url);
  const tab = page.locator('[data-tab-id]');
  await tab.waitFor();
  const appearance = await tabAppearance(tab);
  await page.getByRole('button', { name: '切换侧边栏', exact: true }).click();
  assert.deepEqual(await tabAppearance(tab), appearance);
  await page.locator('[data-chat-header-action="split-right"]').click();
  const landing = page.locator('[data-split-pane-landing]');
  await landing.waitFor();
  assert.equal((await landing.boundingBox()).y, 36);
  await landing.getByText(/新建 .* 智能体/).click();
  const strips = page.locator('[data-tab-group-strip-id]');
  await strips.nth(1).waitFor();
  const left = await strips.first().boundingBox();
  const right = await strips.nth(1).boundingBox();
  assert.equal(left.y, 0);
  assert.equal(right.y, left.y);
  assert.equal((await strips.first().locator('[data-tab-id]').boundingBox()).x, 182);
  assert.equal((await strips.nth(1).locator('[data-tab-id]').boundingBox()).x, right.x + 6);
});

test('expanding the sidebar keeps the selected tab in view when the strip overflows', async (t) => {
  const { page, url } = await previewPage(t);
  await page.setViewportSize({ width: 1080, height: 720 });
  await page.addInitScript(desktop, 'light');
  await page.goto(url);
  const toggle = page.getByRole('button', { name: '切换侧边栏', exact: true });
  await toggle.click();
  const newChat = page.locator('[data-chat-header-action="new-chat"]');
  for (let i = 0; i < 9; i++) await newChat.click();
  const last = page.locator('[data-tab-id]').last();
  const id = await last.getAttribute('data-tab-id');
  await toggle.click();
  await page.waitForFunction(() => {
    const strip = document.querySelector('[data-tab-strip-scroller]');
    const active = strip.querySelector('[data-active="true"]').getBoundingClientRect();
    return strip.scrollWidth > strip.clientWidth && active.right <= strip.getBoundingClientRect().right + 1;
  });
  assert.equal(await page.locator('[data-tab-id][data-active="true"]').getAttribute('data-tab-id'), id);
});

for (const theme of ['light', 'dark']) {
  test(`${theme} rail remains mounted and stationary through automation page switches`, async (t) => {
    const { page, url } = await previewPage(t);
    await page.addInitScript(desktop, theme);
    const loading = Promise.withResolvers();
    await page.route('**/page-*.js', async (route) => {
      await loading.promise;
      await route.continue();
    });
    await page.goto(url);
    const item = (id) => page.locator(`[data-app-rail-item="${id}"]`);
    const workspace = page.locator('#workspace-list-region');
    const heading = page.locator('[data-automations-page-title]');
    const finish = async (stage) => {
      const { frames, ...failures } = await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.stopRailCheck())))),
      );
      t.diagnostic(`${stage}: ${frames} frames, ${JSON.stringify(failures)}`);
      assert.ok(frames > 1);
      assert.deepEqual(failures, { removed: 0, missing: 0, drift: 0, inactive: 0 });
    };
    await workspace.waitFor();
    await item('automations').hover();
    await page.evaluate(observeRail);
    try {
      await item('automations').click();
      await page.getByText('正在加载自动化…').waitFor();
      assert.equal(await item('automations').getAttribute('aria-current'), 'page');
    } finally {
      loading.resolve();
    }
    await heading.waitFor();
    const titlebar = page.locator('[data-titlebar-left]');
    const back = titlebar.getByRole('button', { name: '后退' });
    const forward = titlebar.getByRole('button', { name: '前进' });
    await page.getByRole('button', { name: '运行', exact: true }).click();
    await back.click();
    await page.getByText('从模板开始', { exact: true }).waitFor();
    await back.click();
    await workspace.waitFor();
    await forward.click();
    await heading.waitFor();
    await forward.click();
    await page.getByText('暂无运行记录', { exact: true }).waitFor();
    await titlebar.getByRole('button', { name: '切换侧边栏' }).click();
    await workspace.waitFor();
    await forward.click();
    await heading.waitFor();
    await item('workspaces').click();
    await workspace.waitFor();
    for (let i = 0; i < 5; i++) {
      await item('automations').click();
      await heading.waitFor();
      await item('workspaces').click();
      await workspace.waitFor();
    }
    await item('automations').press('Enter');
    await heading.waitFor();
    assert.ok(await heading.evaluate((el) => document.activeElement === el));
    await finish('docked');

    await item('customize').click();
    await page.getByRole('menuitemcheckbox', { name: '自动隐藏导航栏' }).click();
    await page.mouse.click(820, 55);
    await page.waitForFunction(() => document.querySelector('nav[aria-label="应用导航"]').getBoundingClientRect().right <= 0);
    await page.mouse.move(3, 140);
    await page.waitForFunction(() => document.querySelector('nav[aria-label="应用导航"]').getBoundingClientRect().left === 6);
    await item('workspaces').hover();
    await page.evaluate(observeRail);
    await item('workspaces').click();
    await workspace.waitFor();
    await item('automations').click();
    await heading.waitFor();
    const floating = page.locator('[data-app-rail-auto-hide=peeking] > nav');
    await floating.waitFor();
    const surface = await floating.evaluate((nav) => {
      const bounds = nav.getBoundingClientRect();
      const x = bounds.x + bounds.width / 2;
      for (let y = bounds.top + 10; y < bounds.bottom - 10; y += 5) {
        if (!nav.contains(document.elementFromPoint(x, y))) throw new Error('Navigation obscured at y=' + y);
      }
      return getComputedStyle(nav).backgroundColor;
    });
    assert.equal(surface, theme === 'dark' ? 'rgb(42, 42, 42)' : 'rgb(245, 245, 245)');
    await finish('auto-hide');
  });
}

test('closing a long automation visit keeps the workspace and forward history reachable', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, 'light');
  await page.goto(url);
  await page.locator('[data-app-rail-item="automations"]').click();
  const main = page.getByRole('main', { name: '自动化' });
  const tab = (name) => main.getByRole('button', { name, exact: true });
  for (let i = 0; i < 26; i++) {
    await tab('运行').click();
    await tab('自动化').click();
  }
  await page.keyboard.press('Escape');
  await page.locator('#workspace-list-region').waitFor();
  const titlebar = page.locator('[data-titlebar-left]');
  await titlebar.getByRole('button', { name: '前进' }).click();
  await main.waitFor();
  await titlebar.getByRole('button', { name: '后退' }).click();
  await page.locator('#workspace-list-region').waitFor();
});

test('左侧齿轮单击或按回车直接打开设置，右键保留快捷操作', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, 'light');
  await page.goto(url);
  const gear = page.getByRole('toolbar', { name: '应用工具' }).getByRole('button', { name: '设置', exact: true });
  const settings = page.getByRole('navigation', { name: '设置导航' });
  const menu = page.getByRole('menu', { name: '设置快捷操作' });

  await gear.click();
  await settings.waitFor();
  assert.equal(await gear.getAttribute('aria-current'), 'page');
  assert.equal(await page.getByRole('menu').count(), 0);
  await page.getByRole('button', { name: '关闭设置' }).click();
  await settings.waitFor({ state: 'hidden' });

  await gear.press('ArrowDown');
  assert.ok(await page.locator('[data-app-rail-item=workspaces]:focus').count());
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await settings.waitFor();
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'hidden' });

  await gear.click({ button: 'right' });
  await menu.waitFor();
  assert.equal(await settings.isVisible(), false);
  await menu.getByRole('menuitem', { name: '使用深色外观' }).click();
  await page.locator('.app-layout[data-theme=dark]').waitFor();
  await gear.press('Shift+F10');
  await menu.getByRole('menuitem', { name: '键盘快捷键' }).click();
  await settings.locator('[data-settings-nav=shortcuts][data-active=true]').waitFor();
  await gear.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: '应用导航' }).click();
  await page.locator('#app-navigation:focus').waitFor();
});

test('左侧导航使用单一悬浮提示，拖动不触发点击，顺序支持键盘导航、重载和重置', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, 'light');
  await page.goto(url);
  const item = (id) => page.locator(`[data-app-rail-item="${id}"]`);
  const order = () => page.locator('[data-app-rail-item]').evaluateAll((buttons) => buttons.map((b) => b.dataset.appRailItem));
  const initial = ['workspaces', 'activity', 'automations', 'plugins', 'customize', 'account'];
  await item('plugins').waitFor();
  assert.deepEqual(await order(), initial);
  assert.equal(await item('plugins').locator('svg.lucide-blocks').count(), 1);
  for (const id of initial) {
    assert.equal(await item(id).getAttribute('title'), null);
    assert.ok(await item(id).getAttribute('aria-label'));
  }
  await item('workspaces').hover();
  await page.getByRole('tooltip').waitFor({state: 'attached'});
  assert.equal(await page.getByRole('tooltip').textContent(), await item('workspaces').getAttribute('aria-label'));
  assert.equal(await page.locator('[data-app-rail-hide-handle]').getAttribute('aria-label'), '隐藏导航栏');
  await page.evaluate(() => {
    window.shifts = [];
    document.addEventListener('transitionrun', (event) => {
      if (event.propertyName === 'transform') window.shifts.push(event.target.dataset.appRailItem);
    });
  });
  const startDrag = async (from, to) => {
    await item(from).hover();
    await page.mouse.down();
    const box = await item(to).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
    await item(from).and(page.locator('[data-dragging]')).waitFor();
    assert.ok(Math.abs((await item(from).boundingBox()).y - box.y) < 2);
    await page.waitForFunction((id) => {
      const button = document.querySelector('[data-app-rail-item="' + id + '"]');
      return Math.abs(new DOMMatrix(getComputedStyle(button).transform).m42) > 40;
    }, to);
  };
  await startDrag('workspaces', 'plugins');
  assert.ok(await page.evaluate(() => window.shifts.includes('plugins')));
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.waitForFunction(() => !document.getAnimations().some((animation) => animation.id === 'rail-settle'));
  assert.deepEqual(await order(), initial);
  assert.equal(await item('workspaces').getAttribute('aria-expanded'), 'true');
  await startDrag('activity', 'plugins');
  await page.mouse.move(200, 180);
  await page.mouse.up();
  await page.waitForFunction(() => !document.getAnimations().some((animation) => animation.id === 'rail-settle'));
  assert.deepEqual(await order(), initial);
  await startDrag('plugins', 'workspaces');
  await page.mouse.up();
  const sorted = ['plugins', 'workspaces', 'activity', 'automations', 'customize', 'account'];
  assert.deepEqual(await order(), sorted);
  assert.equal(await item('workspaces').getAttribute('aria-current'), 'page');
  await item('plugins').press('ArrowDown');
  assert.equal(await item('workspaces').evaluate((el) => document.activeElement === el), true);
  await page.reload();
  await item('workspaces').waitFor();
  assert.deepEqual(await order(), sorted);
  await startDrag('workspaces', 'automations');
  await page.mouse.up();
  assert.deepEqual(await order(), ['plugins', 'activity', 'automations', 'workspaces', 'customize', 'account']);
  assert.equal(await item('workspaces').getAttribute('aria-expanded'), 'true');
  await item('customize').click();
  await page.getByRole('menuitem', { name: '重置导航顺序' }).click();
  assert.deepEqual(await order(), initial);
  await item('workspaces').click();
  assert.equal(await item('workspaces').getAttribute('aria-expanded'), 'false');
});
