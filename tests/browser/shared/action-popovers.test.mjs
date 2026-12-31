import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

async function open(t, theme = 'light') {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme, agent: 'codex', leftSidebarView: 'workspaces' });
  await page.goto(url);
  await page.locator('[data-sidebar-active-path="/alpha"]').waitFor();
  return { page, url };
}
const popup = (page, title) =>
  page.locator('[data-action-popover]').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
async function nonmodal(page, surface, { reduced = false } = {}) {
  await surface.waitFor();
  const appearance = await surface.evaluate((el) => {
    const style = getComputedStyle(el);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    context.fillStyle = style.backgroundColor;
    context.fillRect(0, 0, 1, 1);
    return {
      material: document.documentElement.dataset.workMaterial,
      transparency: document.documentElement.getAttribute('data-work-transparency'),
      opacity: style.opacity,
      alpha: context.getImageData(0, 0, 1, 1).data[3],
      filter: style.backdropFilter || style.webkitBackdropFilter || 'none',
      supportsGlass:
        (CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)')) &&
        !matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)').matches,
    };
  });
  assert.equal(appearance.material, 'liquid');
  assert.equal(appearance.transparency, reduced ? 'reduced' : null);
  assert.equal(appearance.opacity, '1', 'Text and controls must stay opaque');
  if (!reduced && appearance.supportsGlass) {
    assert.ok(appearance.alpha >= 0.6 * 255 && appearance.alpha < 255, 'Glass needs a translucent, readable fill');
    assert.match(appearance.filter, /blur\([1-9]/);
  } else {
    assert.equal(appearance.alpha, 255, 'Solid popovers must cover content beneath them');
    assert.equal(appearance.filter, 'none');
  }
  assert.equal(await page.locator('[data-slot="dialog-overlay"], [data-radix-dialog-overlay]').count(), 0);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).pointerEvents), 'auto');
  try {
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[data-action-popover]')].every((el) => {
        const box = el.getBoundingClientRect();
        return box.x >= 7 && box.y >= 7 && box.right <= innerWidth - 7 && box.bottom <= innerHeight - 7;
      }),
    );
  } catch (error) {
    await page.screenshot({ path: '/tmp/action-popover-layout-failure.png' });
    throw new Error(
      JSON.stringify(
        await surface.evaluate((el) => ({
          rect: el.getBoundingClientRect().toJSON(),
          style: el.getAttribute('style'),
          wrapper: el.parentElement.outerHTML.slice(0, 1400),
        })),
      ),
      { cause: error },
    );
  }
  const box = await surface.boundingBox();
  const view = page.viewportSize();
  assert.ok(box.x >= 7 && box.y >= 7 && box.x + box.width <= view.width - 7 && box.y + box.height <= view.height - 7);
}
async function projectMenu(page, name = 'beta') {
  await page.locator('[data-project-path="/' + name + '"] > .app-project-header-wrap').hover();
  await page.getByRole('button', { name: name + ' 项目操作', exact: true }).click();
}
async function createMenu(page) {
  await page.getByRole('button', { name: '添加项目', exact: true }).click();
  await page.getByRole('menuitem', { name: /创建新项目/ }).click();
}
async function imeEnter(field) {
  return field.evaluate((input) => {
    let escaped = false;
    const track = () => {
      escaped = true;
    };
    const event = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
    window.addEventListener('keydown', track);
    input.dispatchEvent(event);
    window.removeEventListener('keydown', track);
    return event.defaultPrevented || !escaped;
  });
}

test('关闭透明效果后，液态玻璃表单使用实色背景且仍保持非模态', async (t) => {
  const { page } = await open(t);
  await page.locator('[data-app-rail-item=account]').click();
  await page.locator('[data-settings-nav=appearance]').click();
  await page.getByRole('switch', { name: '透明效果', exact: true }).click();
  await page.getByRole('button', { name: '关闭设置', exact: true }).click();
  await createMenu(page);
  const form = popup(page, '创建新项目');
  await nonmodal(page, form, { reduced: true });
  await form.locator('input:focus').waitFor();
  await page.keyboard.press('Escape');
  await form.waitFor({ state: 'detached' });
});

test('分组表单锚定项目，Esc 和外部点击丢弃草稿，保存后重命名与删除分别使用 Popover 和确认框', async (t) => {
  const { page } = await open(t);
  const show = async () => {
    await projectMenu(page);
    await page.getByRole('menuitem', { name: '来自项目的新组', exact: true }).click();
  };
  await show();
  let form = popup(page, '新建分组');
  await nonmodal(page, form);
  const anchor = await page.getByRole('button', { name: 'beta 项目操作', exact: true }).boundingBox();
  const box = await form.boundingBox();
  assert.ok(Math.abs(box.y - anchor.y - anchor.height) < 20);
  await form.locator('input:focus').waitFor();
  await form.locator('input').fill('尚未保存');
  await page.keyboard.press('Escape');
  await form.waitFor({ state: 'detached' });
  await show();
  assert.equal(await form.locator('input').inputValue(), 'beta 分组');
  await form.locator('input').fill('项目组');
  // An IME Enter must never submit a form.
  assert.equal(await imeEnter(form.locator('input')), true);
  await form.waitFor();
  await form.getByRole('button', { name: '创建', exact: true }).click();
  await page.locator('[data-project-group="项目组"] > .app-project-header-wrap').hover();
  await page.getByRole('button', { name: '项目组 的分组操作', exact: true }).click();
  await page.getByRole('menuitem', { name: /重命名/ }).click();
  form = popup(page, '重命名分组');
  await nonmodal(page, form);
  assert.equal(await form.locator('input').evaluate((el) => el.selectionEnd - el.selectionStart), 3);
  await form.locator('input').fill('丢弃的新名称');
  const outside = page.getByRole('button', { name: '新建工作区', exact: true });
  await outside.focus();
  await form.waitFor({ state: 'detached' });
  assert.equal(await outside.evaluate((node) => node === document.activeElement), true);
  await page.locator('[data-project-group="项目组"] > .app-project-header-wrap').hover();
  await page.getByRole('button', { name: '项目组 的分组操作', exact: true }).click();
  await page.getByRole('menuitem', { name: /删除分组/ }).click();
  await page.locator('[data-system-confirmation]').waitFor();
  assert.equal(await page.locator('[data-action-popover]').count(), 0);
});

test('工作区详情保留名称和备注，关闭丢弃、保存后重新打开读取已保存值', async (t) => {
  const { page } = await open(t);
  const show = async () => {
    await projectMenu(page, 'alpha');
    const operations = page.getByRole('menuitem', { name: /工作区操作/ });
    if (await operations.count()) await operations.click();
    await page.getByRole('menuitem', { name: /编辑详情/ }).click();
  };
  await show();
  const form = popup(page, '工作区详情');
  await nonmodal(page, form);
  await form.getByLabel('显示名称', { exact: true }).fill('工作区别名');
  await form.getByRole('button', { name: '添加备注', exact: true }).click();
  await form.getByLabel('备注', { exact: true }).fill('一条备注');
  await form.getByRole('button', { name: '保存', exact: true }).click();
  await form.waitFor({ state: 'detached' });
  await show();
  assert.equal(await form.getByLabel('显示名称', { exact: true }).inputValue(), '工作区别名');
  assert.equal(await form.getByLabel('备注', { exact: true }).inputValue(), '一条备注');
  await form.getByLabel('备注', { exact: true }).fill('丢弃');
  await page.keyboard.press('Escape');
  await show();
  assert.equal(await form.getByLabel('备注', { exact: true }).inputValue(), '一条备注');
});

test('项目创建嵌套目录选择后保持输入，忙碌时阻止关闭，失败可原地重试；克隆仍为弹框', async (t) => {
  const { page } = await open(t);
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.admissions = [];
    window.mygo.callWith = async (method, args, options) => {
      if (method === 'AppService.ProjectLocation' && args[0])
        return { createParent: '/chosen', cloneParent: '/chosen', gitAvailable: true };
      if (method === 'AppService.AdmitWorkspaceProjects') {
        window.admissions.push(args[0]);
        await new Promise((resolve) => {
          window.finishAdmission = resolve;
        });
        throw new Error('创建失败测试');
      }
      return call(method, args, options);
    };
  });
  await createMenu(page);
  const form = popup(page, '创建新项目');
  await nonmodal(page, form);
  await form.locator('input:focus').waitFor();
  await form.locator('#create-project-name').fill('sample');
  await form.getByRole('button', { name: /Git 仓库 ·/ }).click();
  await form.getByRole('button', { name: '选择父文件夹', exact: true }).click();
  assert.equal(await form.locator('#create-project-name').inputValue(), 'sample');
  assert.equal(await form.locator('#project-parent').inputValue(), '/chosen');
  await form.getByRole('button', { name: '创建项目', exact: true }).click();
  await page.waitForFunction(() => !!window.finishAdmission);
  await page.keyboard.press('Escape');
  await form.waitFor();
  await page.evaluate(() => window.finishAdmission());
  await form.getByRole('alert').filter({ hasText: '创建失败测试' }).waitFor();
  assert.equal(await form.locator('#create-project-name').inputValue(), 'sample');
  assert.equal(await page.evaluate(() => window.admissions.length), 1);
  await page.keyboard.press('Escape');
  await createMenu(page);
  assert.equal(await form.locator('#create-project-name').inputValue(), '');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '添加项目', exact: true }).click();
  await page.getByRole('menuitem', { name: /从 URL 克隆/ }).click();
  await page.locator('[data-slot=dialog-content][data-project-admission=clone]').waitFor();
  assert.equal(await page.locator('[data-action-popover]').count(), 0);
});

test('普通目录打开确认与非 Work 来源设置使用 Popover，未提交路径随关闭丢弃', async (t) => {
  const { page } = await open(t);
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.mygo.callWith = (method, args, options) =>
      method === 'AppService.PickProjectFolders'
        ? Promise.resolve([{ path: '/plain', git: false, repositories: [] }])
        : call(method, args, options);
  });
  await page.getByRole('button', { name: '添加项目', exact: true }).click();
  await page.getByRole('menuitem', { name: /浏览文件夹/ }).click();
  const folder = page.locator('[data-action-popover][data-project-admission=browse]');
  await nonmodal(page, folder);
  await folder.getByRole('heading', { name: '打开普通文件夹？' }).waitFor();
  await page.keyboard.press('Escape');
  await projectMenu(page);
  await page.getByRole('menuitem', { name: /非 Work 工作树|显示隐藏的工作树/ }).click();
  const visibility = popup(page, '非 Work 工作树');
  await nonmodal(page, visibility);
  await visibility.getByRole('button', { name: '添加位置', exact: true }).click();
  await visibility.getByLabel('工作树根目录', { exact: true }).fill('/unsaved');
  assert.equal(await imeEnter(visibility.getByLabel('工作树根目录', { exact: true })), true);
  await page.keyboard.press('Escape');
  await visibility.waitFor({ state: 'detached' });
  await projectMenu(page);
  await page.getByRole('menuitem', { name: /非 Work 工作树|显示隐藏的工作树/ }).click();
  assert.equal(await visibility.getByRole('button', { name: '添加位置', exact: true }).count(), 1);
});

test('Markdown 模板提交失败保留选择器，重试成功后关闭；外部关闭不创建文件', async (t) => {
  const { page } = await open(t);
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.markdownAttempts = [];
    window.mygo.callWith = async (method, args, options) => {
      if (method === 'AppService.MarkdownTemplates') return ['templates/notes.md'];
      if (method === 'AppService.CreateMarkdown') {
        window.markdownAttempts.push(args);
        if (window.markdownAttempts.length === 1) throw new Error('文档创建失败测试');
        return { path: 'notes.md' };
      }
      return call(method, args, options);
    };
  });
  const show = () =>
    page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent('work:markdown-command', {
          detail: { action: 'new', groupId: document.querySelector('[data-tab-group-id]').getAttribute('data-tab-group-id') },
        }),
      ),
    );
  await show();
  const form = page.locator('[data-action-popover][aria-label="新建 Markdown"]');
  await nonmodal(page, form);
  await form.locator('input:focus').waitFor();
  await page.keyboard.press('Escape');
  assert.deepEqual(await page.evaluate(() => window.markdownAttempts), []);
  await show();
  await form.getByRole('option').filter({ hasText: 'notes' }).click();
  await form.getByRole('alert').waitFor();
  assert.equal(await page.evaluate(() => window.markdownAttempts.length), 1);
  await form.getByRole('option').filter({ hasText: 'notes' }).click();
  await form.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.markdownAttempts.length), 2);
});

test('基础引用搜索保持非模态，并在深色矮窗口内完整可操作', async (t) => {
  const { page } = await open(t, 'dark');
  await page.locator('[data-activity-item-id=changes]').click();
  await page.locator('[data-source-control-panel]').waitFor();
  await page.getByRole('button', { name: '更多源代码管理操作', exact: true }).click();
  await page.getByRole('menuitem', { name: /更改基础引用/ }).click();
  const form = popup(page, '更改基础引用');
  await form.waitFor();
  await page.setViewportSize({ width: 1280, height: 480 });
  await nonmodal(page, form);
  await form.getByLabel('按名称搜索分支...').fill('missing');
  await page.keyboard.press('Escape');
  await form.waitFor({ state: 'detached' });
});

test('侧栏共用模块加载失败时，轻量操作用 Popover，危险操作保留模态重试', async (t) => {
  const { page, url } = await open(t);
  const manifest = JSON.parse(readFileSync(new URL('../../../dist/.vite/manifest.json', import.meta.url), 'utf8'));
  const asset = url + manifest['src/chat/features/sidebar/components/sidebar-dialogs.tsx'].file;
  await page.route(asset, (route) => route.abort());
  await projectMenu(page);
  await page.getByRole('menuitem', { name: '来自项目的新组', exact: true }).click();
  const error = page.getByRole('alert').filter({ hasText: '工作区设置加载失败' });
  await error.waitFor();
  assert.equal(await page.locator('[data-action-popover]').count(), 1);
  assert.equal(await page.locator('[data-slot=dialog-overlay]').count(), 0);
  await page.keyboard.press('Escape');
  await error.waitFor({ state: 'detached' });
  await projectMenu(page);
  await page.getByRole('menuitem', { name: '删除项目', exact: true }).click();
  await error.waitFor();
  assert.equal(await page.locator('[data-action-popover]').count(), 0);
  assert.equal(await page.locator('[data-slot=dialog-overlay]').count(), 1);
  await page.unroute(asset);
  await error.getByRole('button', { name: '重试', exact: true }).click();
  await page.locator('[data-system-confirmation]').waitFor();
});

test('资源管理器添加目录保留路径检查，检查后的普通目录仍在同一个 Popover', async (t) => {
  const { page } = await open(t);
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.mygo.callWith = (method, args, options) => {
      if (method === 'AppService.Workspace' || method === 'AppService.WorkspaceDetails')
        return call(method, args, options).then((workspace) => ({ ...workspace, branch: '' }));
      if (method === 'AppService.ListWorkspaceDirectory')
        return Promise.resolve(args[1] ? [] : [{ path: 'child', directory: true, identity: 'child', version: '1' }]);
      if (method === 'AppService.ReviewWorkspaceFolder')
        return Promise.resolve({ path: '/alpha/child', projectPath: '/alpha/child', git: false });
      return call(method, args, options);
    };
  });
  await page.getByRole('button', { name: '刷新工作区与会话历史', exact: true }).click();
  await page.locator('[data-left-view=files]').click();
  const dir = page.locator('[data-tree-dir=child]');
  await dir.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /添加为项目/ }).click();
  const surface = page.locator('[data-action-popover]');
  await nonmodal(page, surface);
  await surface.getByRole('button', { name: '添加项目', exact: true }).click();
  await surface.getByRole('heading', { name: '作为文件夹打开', exact: true }).waitFor();
  assert.equal(await surface.count(), 1);
  await page.keyboard.press('Escape');
  await surface.waitFor({ state: 'detached' });
});
