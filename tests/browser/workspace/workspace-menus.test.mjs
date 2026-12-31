import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';
import { openWorkspace } from '../support/workspace.mjs';

async function open(t, { theme = 'light', manyWorktrees = false } = {}) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme, agent: 'codex', leftSidebarView: 'workspaces' });
  if (manyWorktrees) {
    await page.addInitScript(() => {
      localStorage.setItem('work:worktree-visibility:v1', JSON.stringify({ roots: [], enabled: { other: true } }));
      const call = window.mygo.callWith;
      window.mygo.callWith = async (...args) => {
        const result = await call(...args);
        if (args[0] !== 'AppService.ListWorktrees') return result;
        return {
          ...result,
          worktrees: [
            ...result.worktrees,
            ...Array.from({ length: 28 }, (_, i) => ({
              ...result.worktrees[0],
              id: result.repositoryPath + '-topic-' + i,
              path: result.repositoryPath + '/topic-' + i,
              name: 'feature/topic-' + i,
              branch: 'feature/topic-' + i,
              primary: false,
            })),
          ],
        };
      };
    });
  }
  await page.goto(url);
  await page.locator('[data-sidebar-active-path="/alpha"]').waitFor();
  const bar = page.locator('[data-native-chat-workspace]');
  const project = bar.getByRole('button', { name: /^选择项目：/ });
  const branch = bar.getByRole('button', { name: /^切换分支：/ });
  await branch.waitFor();
  return { page, project, branch };
}

async function assertJumpLayout(page, { compact = false } = {}) {
  const palette = page.locator('[data-workspace-jump]');
  // Let cmdk's ResizeObserver update its list height before measuring the real layout.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const layout = await palette.evaluate((node) => {
    const box = (element) => {
      const { x, y, width, height, right, bottom } = element.getBoundingClientRect();
      return { x, y, width, height, right, bottom, clientWidth: element.clientWidth, scrollWidth: element.scrollWidth };
    };
    const field = node.querySelector('[data-slot=command-search-field]');
    const input = field.querySelector('input');
    const header = node.querySelector('[data-cmdk-input-wrapper]');
    const filter = header.querySelector('button');
    return {
      viewport: { width: innerWidth, height: innerHeight },
      palette: box(node),
      header: box(header),
      field: box(field),
      input: box(input),
      icon: box(field.querySelector('svg')),
      filter: box(filter),
      list: box(node.querySelector('[data-slot=command-list]')),
      footer: box(node.querySelector('[data-slot=palette-footer]')),
      radius: parseFloat(getComputedStyle(field).borderRadius),
      focused: input === document.activeElement,
      fieldShadow: getComputedStyle(field).boxShadow,
      inputShadow: getComputedStyle(input).boxShadow,
      inputOutline: getComputedStyle(input).outlineStyle,
      headerShadow: getComputedStyle(header).boxShadow,
    };
  });
  const { viewport, palette: dialog, header, field, input, icon, filter, list, footer } = layout;
  assert.ok(Math.abs(dialog.x + dialog.width / 2 - viewport.width / 2) <= 1, '弹框应水平居中：' + JSON.stringify(layout));
  assert.ok(Math.abs(dialog.y + dialog.height / 2 - viewport.height / 2) <= 1, '弹框应垂直居中：' + JSON.stringify(layout));
  assert.ok(dialog.x >= 8 && dialog.right <= viewport.width - 8, '弹框左右保留视口安全边距');
  assert.ok(dialog.y >= 8 && dialog.bottom <= viewport.height - 8, '弹框上下保留视口安全边距');
  if (!compact) assert.ok(dialog.width >= 480 && dialog.width <= 760, '桌面搜索弹框保持适中的可读宽度');
  assert.ok(field.x - dialog.x >= 8 && field.y - dialog.y >= 8, '搜索字段应内缩，焦点反馈不能贴住弹框边缘');
  assert.ok(field.height >= 40 && layout.radius >= 6, '搜索字段具有独立的高度与圆角');
  assert.ok(input.width > 80 && input.right < filter.x, '输入文字仍有可用宽度，筛选按钮不覆盖输入：' + JSON.stringify(layout));
  assert.ok(field.right <= filter.x && filter.right <= dialog.right - 8, '筛选按钮与搜索字段相互独立且不溢出');
  assert.ok(input.x - icon.right >= 4 && input.x - icon.right <= 16, '搜索图标与文字保持紧凑且清晰的间隔');
  assert.ok(Math.abs(icon.y + icon.height / 2 - input.y - input.height / 2) <= 1, '图标与输入文字垂直对齐');
  assert.ok(Math.abs(filter.y + filter.height / 2 - field.y - field.height / 2) <= 1, '筛选按钮与搜索字段垂直对齐');
  assert.ok(list.height >= 40 && list.bottom <= footer.y + 1, '列表具有可用高度且不会覆盖快捷键提示');
  assert.ok(footer.bottom <= dialog.bottom - 1, '快捷键提示始终留在弹框内');
  for (const [name, element] of Object.entries({ dialog, header, field, list, footer })) {
    assert.ok(element.scrollWidth <= element.clientWidth + 1, name + ' 不应横向溢出：' + JSON.stringify(element));
  }
  assert.equal(layout.focused, true);
  assert.notEqual(layout.fieldShadow, 'none', '只有搜索字段绘制焦点圈');
  assert.equal(layout.inputShadow, 'none');
  assert.equal(layout.inputOutline, 'none');
  assert.equal(layout.headerShadow, 'none');
  return layout;
}

async function jumpScreenshot(page, name) {
  if (!process.env.WORK_APPLE_SHOTS) return;
  await mkdir(process.env.WORK_APPLE_SHOTS, { recursive: true });
  await page.screenshot({ path: process.env.WORK_APPLE_SHOTS + '/workspace-jump-' + name + '.png', animations: 'disabled' });
}

test('标签页颜色在同一行完整显示，首尾选中框不被裁切且可清除颜色', async (t) => {
  const { page } = await open(t);
  const tab = page.locator('[data-tab-id]').first();
  const menu = page.getByRole('menu', { name: '标签页菜单' });
  const track = menu.locator('[data-tab-color-track]');
  const dot = tab.locator('[data-tab-color-dot]');
  for (const [width, current, next] of [
    [1280, '无颜色', '灰色'],
    [320, '灰色', '无颜色'],
  ]) {
    await page.setViewportSize({ width, height: 800 });
    await tab.click({ button: 'right' });
    const selected = track.getByRole('menuitemradio', { name: current, checked: true });
    if (current === '无颜色') {
      await selected.hover();
    } else {
      await page.keyboard.press('End');
      await selected.and(page.locator(':focus-visible')).waitFor();
    }
    await menu.getByText(current, { exact: true }).waitFor();
    const swatches = track.getByRole('menuitemradio');
    assert.equal(await swatches.count(), 9);
    const bounds = await track.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width, '窄窗口内整排色块不能超出视口');
    const boxes = await swatches.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().toJSON()));
    for (const box of boxes) {
      assert.ok(box.width > 0 && box.width === box.height, '圆形色块应等宽等高');
      assert.equal(box.y, boxes[0].y);
      assert.ok(box.left >= bounds.x && box.right <= bounds.x + bounds.width, '无需横向滚动即可看到全部颜色');
    }
    const ring = await selected.evaluate((item) => {
      const style = getComputedStyle(item);
      return parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    });
    const box = await selected.boundingBox();
    assert.ok(ring > 0, '鼠标悬停和键盘聚焦时均保留选中外圈');
    assert.ok(box.x - ring >= bounds.x && box.x + box.width + ring <= bounds.x + bounds.width, '选中框左右完整');
    assert.ok(box.y - ring >= bounds.y && box.y + box.height + ring <= bounds.y + bounds.height, '选中框上下完整');
    await track.getByRole('menuitemradio', { name: next }).click();
    await menu.waitFor({ state: 'hidden' });
    await dot.waitFor({ state: next === '无颜色' ? 'detached' : 'visible' });
  }
});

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

test('工作树名称自动聚焦、显示焦点反馈且切换焦点不改变布局', async (t) => {
  const { page } = await open(t);
  await page.getByRole('button', { name: '新建工作区', exact: true }).click();
  const field = page.locator('[data-workspace-name-input]');
  await page.locator('[data-workspace-name-input]:focus').waitFor();
  const decoration = () =>
    field.evaluate((el) => {
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      return { border: style.borderColor, shadow: style.boxShadow, width: box.width, height: box.height };
    });
  const focused = await decoration();
  await page.locator('[data-worktree-popover] [data-cancel]').focus();
  assert.ok(await field.evaluate((el) => el !== document.activeElement));
  const blurred = await decoration();
  assert.notEqual(blurred.border, focused.border);
  assert.notEqual(blurred.shadow, focused.shadow);
  assert.deepEqual([blurred.width, blurred.height], [focused.width, focused.height]);
  await field.focus();
  await page.waitForFunction(({ border, shadow }) => {
    const style = getComputedStyle(document.querySelector('[data-workspace-name-input]'));
    return style.borderColor === border && style.boxShadow === shadow;
  }, focused);
  await page.keyboard.insertText('feature/test');
  assert.equal(await field.inputValue(), 'feature/test');
});

for (const theme of ['light', 'dark']) {
  test(theme + ' 工作区跳转弹框居中且宽度适中，窄窗放大文字与矮窗保留输入及滚动列表', async (t) => {
    const { page } = await open(t, { theme, manyWorktrees: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    const trigger = page.getByRole('button', { name: '搜索工作树和标签页', exact: true });
    await trigger.focus();
    await trigger.press('Enter');
    const palette = page.locator('[data-workspace-jump]');
    const input = palette.getByRole('combobox', { name: '跳转到...', exact: true });
    const list = palette.locator('[data-slot=command-list]');
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '跳转到...');
    await assertJumpLayout(page);
    await jumpScreenshot(page, theme);
    await input.fill('no-such-workspace-result');
    await palette.getByText('创建工作树“no-such-workspace-result”', { exact: true }).waitFor();
    await assertJumpLayout(page);
    await input.fill('topic');
    await page.waitForFunction(() => document.querySelectorAll('[data-workspace-jump] [data-jump-kind=workspace]').length > 10);
    await assertJumpLayout(page);
    const selected = await input.getAttribute('aria-activedescendant');
    await input.press('ArrowDown');
    await page.waitForFunction((before) => {
      const input = document.querySelector('[data-workspace-jump] input');
      const active = input.getAttribute('aria-activedescendant');
      return active && active !== before && !!document.getElementById(active);
    }, selected);
    await input.press('Escape');
    await palette.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '搜索工作树和标签页');
    assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);
    await trigger.click();
    await input.fill('topic');
    await page.waitForFunction(() => document.querySelectorAll('[data-workspace-jump] [data-jump-kind=workspace]').length > 10);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    await jumpScreenshot(page, theme + '-narrow-200');
    await assertJumpLayout(page, { compact: true });
    const stationary = await palette
      .locator('[data-cmdk-input-wrapper], [data-slot=palette-footer]')
      .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().y));
    assert.ok(await list.evaluate((node) => node.scrollHeight > node.clientHeight), '长结果只在列表中滚动');
    await list.evaluate((node) => (node.scrollTop = node.scrollHeight));
    await page.waitForFunction(() => document.querySelector('[data-workspace-jump] [data-slot=command-list]').scrollTop > 0);
    const scrolled = await palette
      .locator('[data-cmdk-input-wrapper], [data-slot=palette-footer]')
      .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().y));
    assert.deepEqual(scrolled, stationary, '列表滚动不移动搜索输入和快捷键提示');
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '';
    });
    await page.setViewportSize({ width: 640, height: 420 });
    await input.focus();
    await jumpScreenshot(page, theme + '-short');
    await assertJumpLayout(page, { compact: true });
    await page.keyboard.press('Escape');
    await palette.waitFor({ state: 'detached' });
  });
}

test('工作区搜索焦点仅围绕输入区域，筛选按钮保留独立焦点及返回搜索', async (t) => {
  const { page } = await open(t);
  await page.getByRole('button', { name: '搜索工作树和标签页', exact: true }).click();
  const palette = page.locator('[data-workspace-jump]');
  const input = palette.getByRole('combobox', { name: '跳转到...', exact: true });
  const field = palette.locator('[data-slot=command-search-field]');
  const wrapper = palette.locator('[data-cmdk-input-wrapper]');
  const filter = palette.getByRole('button', { name: '筛选结果', exact: true });
  await input.waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '跳转到...');
  const decoration = (locator) => locator.evaluate((node) => getComputedStyle(node).boxShadow);
  const focused = await decoration(field);
  const header = await decoration(wrapper);
  const fieldBox = await field.boundingBox();
  const buttonBox = await filter.boundingBox();
  assert.ok(fieldBox.x + fieldBox.width <= buttonBox.x);
  assert.equal(await filter.evaluate((node) => node.closest('[data-slot=command-search-field]')), null);
  await input.press('ArrowLeft');
  await filter.focus();
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '筛选结果');
  assert.equal(await filter.evaluate((node) => node === document.activeElement && node.matches(':focus-visible')), true);
  const blurred = await decoration(field);
  assert.notEqual(blurred, focused);
  assert.notEqual(await decoration(filter), 'none');
  assert.equal(await decoration(wrapper), header);
  const composingPrevented = await filter.evaluate(
    (node) =>
      !node.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 229,
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
  );
  assert.equal(composingPrevented, true);
  const filterInput = page.getByRole('combobox', { name: '筛选项目...', exact: true });
  assert.equal(await filterInput.count(), 0);
  for (const key of ['Enter', 'Space']) {
    await filter.focus();
    await filter.press(key);
    await filterInput.waitFor();
    assert.ok(await palette.isVisible());
    await page.keyboard.press('Escape');
    await filterInput.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '跳转到...');
  }
  await input.focus();
  await input.press('Tab');
  await filterInput.waitFor();
  await page.keyboard.press('Escape');
  await filterInput.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '跳转到...');
  assert.equal(await decoration(field), focused);
  assert.equal(await decoration(wrapper), header);
  await page.keyboard.press('Escape');
  await palette.waitFor({ state: 'detached' });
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
