import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

async function windowsPage(t, side = false) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { leftSidebarView: 'workspaces', theme: 'light', agent: 'codex' });
  await page.addInitScript((side) => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    localStorage.setItem('work:activity-bar', JSON.stringify({ side }));
  }, side);
  await page.goto(url);
  await page.locator('[data-sidebar-worktree-id="gamma"]').waitFor();
  await page.locator('.app-layout[data-windows]').waitFor();
  return page;
}

async function captionWidth(page, width) {
  await page.evaluate((width) => {
    document.documentElement.style.setProperty('--mygo-titlebar-inset-left', '0px');
    document.documentElement.style.setProperty('--mygo-titlebar-inset-right', width + 'px');
  }, width);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

for (const side of [false, true]) {
  test('Windows reserves native caption controls with the activity bar at the ' + (side ? 'side' : 'top'), async (t) => {
    const page = await windowsPage(t, side);
    const toggle = page.getByRole('button', { name: '切换右侧边栏', exact: true });
    const strip = page.locator('.workbench-pane-header[data-top-right]');
    const activity = page.locator('[data-activity-bar="' + (side ? 'side' : 'top') + '"]');
    await activity.waitFor();
    const checkToggle = async (width) => {
      const box = await toggle.boundingBox();
      const gap = page.viewportSize().width - box.x - box.width;
      assert.ok(gap >= width && gap <= width + (side && width === 0 ? 60 : 22), 'caption gap = ' + gap);
    };
    await captionWidth(page, 138);
    assert.equal((await page.locator('.app-titlebar-traffic-pad').boundingBox()).width, 8);
    await checkToggle(138);
    if (side) assert.ok((await activity.getByRole('tab').first().boundingBox()).y >= 36);
    assert.equal(await toggle.getAttribute('aria-keyshortcuts'), 'Control+L');
    await page.keyboard.press('Control+l');
    await activity.waitFor({ state: 'detached' });
    await checkToggle(138);
    assert.equal(await strip.evaluate((el) => getComputedStyle(el).paddingRight), '174px');
    // The native inset disappears on entry into fullscreen.
    await captionWidth(page, 0);
    await checkToggle(0);
    assert.equal(await strip.evaluate((el) => getComputedStyle(el).paddingRight), '36px');
    await toggle.click();
    await activity.waitFor();
    await checkToggle(0);
    if (side) assert.ok((await activity.getByRole('tab').first().boundingBox()).y < 36);
  });
}

test('Windows IME confirmation and keyCode 229 do not send drafts or trigger shortcuts', async (t) => {
  const page = await windowsPage(t);
  const input = page.locator('[data-native-chat-prompt-editor]:visible').first();
  await input.fill('中文输入');
  await input.evaluate((el) => {
    for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
      for (const key of ['Enter', 'l']) {
        const event = new KeyboardEvent('keydown', { key, ctrlKey: key === 'l', bubbles: true, cancelable: true, ...ime });
        if (ime.keyCode) Object.defineProperty(event, 'keyCode', { value: ime.keyCode });
        el.dispatchEvent(event);
      }
    }
  });
  assert.equal(await input.textContent(), '中文输入');
  assert.ok(await page.locator('[data-right-sidebar-open]').isVisible());
  assert.equal(await page.evaluate(() => window.requests.length), 0);
  await input.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
});

test('Windows port list keeps external services read-only and requires confirmation before stopping a local service', async (t) => {
  const page = await windowsPage(t);
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    const port = (n, workspace) => ({
      workspace,
      canStop: Boolean(workspace),
      pid: 1000 + n,
      port: n,
      address: 'localhost:' + n,
      identity: 'process-' + n,
      process: 'node.exe',
      repository: '',
      worktreeId: '',
    });
    window.stopped = [];
    window.mygo.callWith = (method, args, ...rest) => {
      if (method.endsWith('WorkspacePorts')) return Promise.resolve([port(3100, '/alpha'), port(4100, '')]);
      if (method.endsWith('StopWorkspacePort')) {
        window.stopped.push(args[0]);
        return Promise.resolve();
      }
      return call(method, args, ...rest);
    };
  });
  await page.locator('[data-ports-trigger]').click();
  await page.locator('[data-workspace-port="3100"]').waitFor();
  await page.locator('[data-external-ports]').click();
  const stop = (n) => page.locator('[data-workspace-port="' + n + '"]').getByRole('button', { name: '停止进程' });
  assert.ok(await stop(4100).isDisabled());
  await stop(3100).click();
  await page.getByText('停止占用端口 3100 的进程？').waitFor();
  const confirmation = page.locator('[data-system-confirmation]');
  await confirmation.getByRole('button', { name: '取消' }).click();
  await confirmation.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.stopped.length), 0);
  await stop(3100).click();
  await confirmation.getByRole('button', { name: '停止进程', exact: true }).click();
  await page.waitForFunction(() => window.stopped.length === 1);
  assert.deepEqual(await page.evaluate(() => window.stopped.map((x) => [x.port, x.identity])), [[3100, 'process-3100']]);
});

test('Windows resource panel preserves partial samples and disables foreign terminal controls', async (t) => {
  const page = await windowsPage(t);
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.startedAt = Date.now() - 5000;
    window.closedSessions = [];
    const session = (id, otherWindow) => ({
      id,
      otherWindow,
      kind: 'pty',
      pid: otherWindow ? 101 : 102,
      process: id + '.exe',
      work: 'running',
      agent: '',
      tabId: '',
      startedAt: window.startedAt,
      attached: true,
      workspace: '/alpha',
      directory: '/alpha',
      metrics: otherWindow ? null : { cpu: 14, memory: 42 * 1048576 },
    });
    window.mygo.callWith = (method, args, ...rest) => {
      if (method.endsWith('EndResourceSessions')) {
        window.closedSessions.push(args[0]);
        return Promise.resolve();
      }
      if (method.endsWith('DesktopResources') && args[0]) {
        return Promise.resolve({
          sessions: [session('node', false), session('python', true)],
          app: [],
          capacity: 8 * 1024 ** 3,
          observedAt: Date.now(),
          warning: '部分进程资源暂不可用，请稍后刷新或检查权限',
        });
      }
      return call(method, args, ...rest);
    };
  });
  await page.locator('[data-resource-manager-trigger]').click();
  const panel = page.locator('[data-resource-panel]');
  await panel.getByRole('alert').filter({ hasText: '部分进程资源' }).waitFor();
  await panel.locator('[data-resource-session="node"]').getByText('42 MB').waitFor();
  await panel.locator('[data-resource-session="node"]').getByText('14%').waitFor();
  assert.equal(await panel.locator('[data-resource-session="python"] button[aria-label^="终止会话"]').count(), 0);
  await panel.getByRole('tab', { name: /PTY/ }).click();
  await panel.locator('[data-pty-group]').first().waitFor();
  for (const group of await panel.locator('[data-pty-group]').all()) await group.click();
  assert.ok(await panel.getByRole('button', { name: '结束 python.exe', exact: true }).isDisabled());
  const end = panel.getByRole('button', { name: '结束 node.exe', exact: true });
  assert.ok(await end.isEnabled());
  await panel.locator('[data-pty-row="node"]').hover();
  await end.click();
  const confirmation = page.locator('[data-system-confirmation]');
  await confirmation.waitFor();
  await page.evaluate(() => {
    window.startedAt += 1;
  });
  await confirmation.getByRole('button', { name: '终止会话' }).click();
  await confirmation.getByRole('alert').filter({ hasText: '会话已变化' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.closedSessions), []);
  await confirmation.getByRole('button', { name: '取消' }).click();
  await confirmation.waitFor({ state: 'detached' });
  await end.waitFor();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached' });
});
