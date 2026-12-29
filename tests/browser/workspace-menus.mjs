import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from './support/desktop.mjs';
import { previewPage } from './support/preview.mjs';
import { openWorkspace } from './support/workspace.mjs';

async function open(t) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme: 'light', agent: 'codex', leftSidebarView: 'workspaces' });
  await page.goto(url);
  await page.locator('[data-sidebar-active-path="/alpha"]').waitFor();
  const bar = page.locator('[data-native-chat-workspace]');
  const project = bar.getByRole('button', { name: /^选择项目：/ });
  const branch = bar.getByRole('button', { name: /^切换分支：/ });
  await branch.waitFor();
  return { page, project, branch };
}

test('快速交替点击项目和分支时，只保留最后打开的菜单及其搜索焦点', async (t) => {
  const { page, project, branch } = await open(t);
  const menu = page.locator('[data-slot="popover-content"]');
  for (let i = 0; i < 6; i++) {
    const target = i % 2 ? branch : project;
    const label = i % 2 ? '搜索分支' : '搜索最近项目';
    await target.click();
    await menu.locator('input[aria-label="' + label + '"]:focus').waitFor();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await menu.count(), 1);
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), label);
  }
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await page.locator('[aria-label="切换分支：main"]:focus').waitFor();
});

test('小窗口中项目和分支列表按整行滚动，键盘与搜索能找回选中项', async (t) => {
  const { page, project, branch } = await open(t);
  await page.setViewportSize({ width: 1100, height: 505 });
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.mygo.callWith = async (...args) => {
      const result = await call(...args);
      if (!result?.recent) return result;
      const rows = Array.from({ length: 24 }, (_, i) => ({ name: 'topic-' + i }));
      return {
        ...result,
        recent: [
          result.recent.find((row) => row.path === result.path),
          ...rows.map(({ name }) => ({ name, path: '/' + name, branch: 'main' })),
        ],
        branches: rows.map(({ name }) => ({ name, remote: false })),
      };
    };
  });
  await openWorkspace(page, 'beta');
  await page.locator('[data-sidebar-active-path="/beta"]').waitFor();
  const viewport = page.locator('[data-slot="command-scroll"]');
  const top = () => viewport.evaluate((el) => el.scrollTop);
  for (const trigger of [project, branch]) {
    await trigger.click();
    const search = page.locator('[cmdk-input]:focus');
    const action = page.locator('[cmdk-item]').filter({ hasText: /打开项目文件夹|新建分支/ });
    await search.waitFor();
    const y = (await action.boundingBox()).y;
    await viewport.evaluate((el) => (el.scrollTop = el.scrollHeight));
    assert.ok((await top()) > 0);
    assert.ok(Math.abs((await action.boundingBox()).y - y) < 1);
    assert.ok(
      await viewport.evaluate((el) => {
        const row = el.querySelector('[cmdk-item]').offsetHeight;
        return el.scrollTop % row === 0 && el.clientHeight % row === 0;
      }),
    );
    await search.press('Home');
    assert.equal(await top(), 0);
    await viewport.hover();
    await page.mouse.wheel(0, 93);
    await page.waitForFunction(() => {
      const list = document.querySelector('[data-slot="command-scroll"]');
      return list.scrollTop > 0 && list.scrollTop % list.querySelector('[cmdk-item]').offsetHeight === 0;
    });
    await search.press('End');
    assert.equal(await action.getAttribute('aria-selected'), 'true');
    await search.press('ArrowUp');
    assert.match(await viewport.locator('[aria-selected="true"]').innerText(), /topic-23/);
    await search.fill('topic');
    await viewport.getByText('topic-0', { exact: true }).waitFor();
    assert.equal(await top(), 0);
    await search.fill('no-such-match');
    await viewport.getByText(/未找到匹配/).waitFor();
    await search.press('Escape');
    await viewport.waitFor({ state: 'detached' });
  }
});

test('长分支列表单独滚动，从当前分支新建时验证名称并保留工作区改动', async (t) => {
  const { page, branch } = await open(t);
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.switches = [];
    let current = 'feature/active';
    window.mygo.callWith = async (method, args, options) => {
      if (method === 'AppService.SwitchBranch') {
        window.switches.push(args);
        current = args[2];
        method = 'AppService.Workspace';
      }
      const result = await call(method, args, options);
      if (!result?.recent) return result;
      return {
        ...result,
        branch: current,
        branches: [
          { name: current, remote: false },
          { name: 'main', remote: false },
          ...Array.from({ length: 32 }, (_, i) => ({ name: 'origin/topic-' + i, remote: true })),
        ],
        changes: [{ path: 'main.ts', status: 'modified', staged: false }],
      };
    };
  });
  await openWorkspace(page, 'beta');
  await page.locator('[data-sidebar-active-path="/beta"]').waitFor();
  await branch.click();
  const viewport = page.locator('[data-slot="command-scroll"]');
  const create = page.getByRole('option', { name: /新建分支/ });
  await page.getByText('远程分支', { exact: true }).waitFor();
  assert.equal(await page.getByRole('option', { name: 'main', exact: true }).getAttribute('aria-disabled'), 'true');
  await viewport.evaluate((el) => (el.scrollTop = el.scrollHeight));
  const last = page.getByRole('option', { name: 'origin/topic-31', exact: true });
  await last.waitFor();
  const listBox = await viewport.boundingBox();
  const lastBox = await last.boundingBox();
  assert.ok(
    await viewport.evaluate((el) => el.scrollTop > 0 && !el.contains(document.querySelector('[data-value="new-branch"]'))),
  );
  assert.ok(lastBox.y + lastBox.height <= listBox.y + listBox.height + 1);
  assert.ok(listBox.y + listBox.height <= (await create.boundingBox()).y);
  await create.click();
  const name = page.getByRole('textbox', { name: '新分支名称' });
  const submit = page.getByRole('button', { name: '创建并切换' });
  assert.ok(await submit.isDisabled());
  for (const bad of ['main', 'bad..name', 'topic-12']) {
    await name.fill(bad);
    assert.ok(await submit.isDisabled());
    assert.equal(await name.getAttribute('aria-invalid'), 'true');
  }
  await name.fill('feature/新分支');
  await name.press('Enter');
  await page.getByRole('button', { name: '切换分支：feature/新分支' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.switches), [['/beta', 'feature/active', 'feature/新分支', 'create']]);
});

test('工作树名称自动聚焦且边框、阴影保持不变', async (t) => {
  const { page } = await open(t);
  await page.getByRole('button', { name: '新建工作区', exact: true }).click();
  const field = page.locator('[data-workspace-name-input]');
  await page.locator('[data-workspace-name-input]:focus').waitFor();
  const decoration = () =>
    field.evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.borderColor, style.boxShadow, style.outlineStyle];
    });
  const focused = await decoration();
  await page.locator('[data-worktree-popover] [data-cancel]').focus();
  assert.ok(await field.evaluate((el) => el !== document.activeElement));
  assert.deepEqual(await decoration(), focused);
  await field.click();
  await page.keyboard.insertText('feature/test');
  assert.equal(await field.inputValue(), 'feature/test');
});

test('听写开关同步控制输入栏的麦克风及其占位', async (t) => {
  const { page } = await open(t);
  const control = page.locator('[data-composer-control="dictation"]');
  assert.equal(await control.count(), 0);
  for (const enabled of [true, false]) {
    await page.locator('[data-app-rail-item="account"]').click();
    await page.locator('[data-settings-nav="chat-voice"]').click();
    await page.getByRole('switch', { name: '听写', exact: true }).click();
    await page.getByRole('button', { name: '关闭设置' }).click();
    await control.waitFor({ state: enabled ? 'visible' : 'detached' });
    assert.equal(await page.locator('[data-dictation-button]').count(), Number(enabled));
  }
});
