import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewPage } from '../support/preview.mjs';
import { openWorkspace } from '../support/workspace.mjs';

import { desktop } from '../support/desktop.mjs';

async function open(t, theme = 'light', agent = 'codex') {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { leftSidebarView: 'workspaces', theme, agent });
  await page.goto(url);
  await page.locator('[data-sidebar-worktree-id="gamma"]').waitFor();
  const editor = page.locator('[data-active-group] [data-native-chat-dock-pinned] [data-native-chat-prompt-editor]');
  const row = (name) => page.locator('[data-sidebar-row-path="/' + name + '"]');
  const active = (name) => page.locator('[data-sidebar-active-path="/' + name + '"]').waitFor();
  const pick = async (query, key = 'Enter') => {
    await editor.focus();
    await page.keyboard.insertText(query);
    const option = page.getByRole('option', { selected: true });
    await option.waitFor();
    if (key === 'click') await option.click();
    else await editor.press(key);
  };
  return { page, editor, row, active, pick };
}

test('picked skills stay inline across workspace switches and send the original tokens and paths', async (t) => {
  const { page, editor, active, pick } = await open(t);
  await editor.fill('请用 ');
  await pick('$orch');
  const skill = editor.locator('[data-native-chat-skill="$orchestration"]');
  await skill.waitFor();
  assert.equal(await skill.locator('.truncate').innerText(), 'Orchestration');
  assert.ok(await skill.locator('svg').isVisible());
  await page.keyboard.insertText('请检查 ');
  await pick('$work', 'click');
  await editor.getByText('Create Pet (Work Pets)', { exact: true }).waitFor();
  await page.keyboard.insertText('配置');
  await page.locator('[data-worktree-agent-mark-stack]').waitFor();
  await openWorkspace(page, 'beta');
  await active('beta');
  assert.equal(await editor.locator('[data-native-chat-skill]').count(), 0);
  await openWorkspace(page, 'alpha');
  await active('alpha');
  await skill.waitFor();
  assert.equal(await editor.locator('[data-native-chat-skill]').count(), 2);
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  const request = await page.evaluate(() => window.requests[0]);
  assert.equal(request.prompt, '请用 $orchestration 请检查 $work-pets:create_pet 配置');
  assert.deepEqual(request.skills, [
    { name: 'orchestration', path: '/skills/orchestration/SKILL.md' },
    { name: 'work-pets:create_pet', path: '/skills/work-pets:create_pet/SKILL.md' },
  ]);
  assert.equal(await editor.locator('[data-native-chat-skill]').count(), 0);
});

function sidebarLayout(page) {
  return page
    .locator('[data-sidebar-row-path]')
    .evaluateAll((nodes) =>
      nodes.map((node) => [node.dataset.sidebarRowPath, node.getBoundingClientRect().top, node.offsetHeight]),
    );
}

test('a failed switch leaves the confirmed workspace selected and its card in place', async (t) => {
  const { page, active } = await open(t);
  const before = await sidebarLayout(page);
  await page.evaluate(() => {
    window.unavailablePath = '/beta';
  });
  await openWorkspace(page, 'beta');
  await page.getByText('工作区离线', { exact: true }).waitFor();
  await active('alpha');
  assert.deepEqual(await sidebarLayout(page), before);
  await openWorkspace(page, 'gamma');
  await active('gamma');
});

for (const theme of ['light', 'dark']) {
  test(theme + ' workspace switch keeps the sidebar stationary and fully visible while selecting', async (t) => {
    const { page, row, active } = await open(t, theme);
    const before = await sidebarLayout(page);
    await openWorkspace(page, 'beta');
    await active('beta');
    assert.deepEqual(await sidebarLayout(page), before, 'an automatic empty chat must not push other rows down');
    await row('alpha').hover();
    await page.evaluate(() => {
      window.delaySelection = true;
      const list = document.querySelector('#sidebar-project-list');
      const nodes = [
        ...list.querySelectorAll('[data-sidebar-row-path]'),
        document.querySelector('[aria-label="新建工作区"]'),
        document.querySelector('[data-titlebar-left] [aria-label="后退"]'),
      ];
      const positions = nodes.map((node) => node.getBoundingClientRect().top);
      const issues = new Set();
      let frame;
      const inspect = () => {
        nodes.forEach((node, i) => {
          if (!node.isConnected || node.getBoundingClientRect().top !== positions[i]) issues.add('replaced or moved');
          if (getComputedStyle(node).opacity !== '1') issues.add('dimmed');
        });
        if (list.querySelectorAll('[aria-current=page]').length !== 1) issues.add('lost selection');
        frame = requestAnimationFrame(inspect);
      };
      inspect();
      window.finishInspection = () => {
        cancelAnimationFrame(frame);
        return [...issues];
      };
    });
    await openWorkspace(page, 'alpha');
    await page.waitForFunction(() => window.selectNow);
    assert.equal(await row('gamma').getAttribute('aria-disabled'), null);
    await row('gamma').click();
    assert.equal(await row('gamma').getAttribute('aria-expanded'), 'true');
    await row('gamma').click({ button: 'right' });
    assert.equal(await page.getByRole('menuitem', { name: '打开工作区', exact: true }).getAttribute('aria-disabled'), 'true');
    await page.keyboard.press('Escape');
    await row('gamma').click();
    assert.equal(await row('gamma').getAttribute('aria-expanded'), 'false');
    assert.deepEqual(await page.evaluate(() => window.selections), ['/beta', '/alpha']);
    await active('beta');
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              window.selectNow();
              resolve();
            }),
          ),
        ),
    );
    await active('alpha');
    assert.equal(await row('gamma').getAttribute('aria-disabled'), null);
    assert.deepEqual(
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(window.finishInspection())))),
      [],
    );
  });
}

test('a picked skill is one editable unit and a matching literal stays plain', async (t) => {
  const { page, editor, pick } = await open(t);
  const skill = editor.locator('[data-native-chat-skill]');
  await editor.fill('示例 $audit 和 ');
  await pick('$au', 'Tab');
  await skill.waitFor();
  await editor.press('ControlOrMeta+z');
  await skill.waitFor({ state: 'detached' });
  assert.equal(await editor.innerText(), '示例 $audit 和 $au');
  await editor.press('ControlOrMeta+Shift+z');
  await skill.waitFor();
  await editor.press('Backspace'); // separator
  assert.equal(await page.getByRole('listbox', { name: '输入建议' }).count(), 0);
  await editor.press('ArrowLeft');
  await editor.press('Delete');
  await skill.waitFor({ state: 'detached' });
  await pick('$au', 'Tab');
  await skill.waitFor();
  await editor.press('ArrowLeft');
  await editor.press('ArrowLeft');
  await editor.press('ArrowRight');
  await editor.press('Backspace');
  await skill.waitFor({ state: 'detached' });
  await page.keyboard.insertText('结束');
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  const [request] = await page.evaluate(() => window.requests);
  assert.equal(request.prompt, '示例 $audit 和 结束');
  assert.equal(request.skills, undefined);
});

test('inserting a skill mid-sentence preserves the suffix and copies the original token', async (t) => {
  const { page, editor, pick } = await open(t);
  await editor.fill('请 👁️ 检查');
  await editor.press('ArrowLeft');
  await editor.press('ArrowLeft');
  await pick('$orch');
  await editor.locator('[data-native-chat-skill]').waitFor();
  await page.keyboard.insertText('先');
  await editor.press('ControlOrMeta+a');
  const copied = await editor.evaluate((element) => {
    const clipboardData = new DataTransfer();
    element.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData }));
    return clipboardData.getData('text/plain');
  });
  assert.equal(copied, '请 👁️ $orchestration 先检查');
  await editor.press('ArrowRight');
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  assert.equal(await page.evaluate(() => window.requests[0].prompt), copied);
});

async function selectAgent(page, name) {
  await page.getByRole('tab', { name, exact: true }).click();
  await page.locator('[data-agent-launch-picker] [cmdk-item]').first().click();
}

test('switching back in the model picker keeps the selected plugin skill and its path', async (t) => {
  const { page, editor, pick } = await open(t);
  await pick('$work');
  const pill = editor.locator('[data-native-chat-skill="$work-pets:create_pet"]');
  await pill.waitFor();
  await page.locator('[data-native-chat-model-picker]:visible').click();
  await selectAgent(page, 'Claude');
  assert.equal(await pill.getAttribute('data-inactive'), 'true');
  await selectAgent(page, 'Codex');
  await page.keyboard.press('Escape');
  await page.locator('[data-agent-launch-picker]').waitFor({ state: 'hidden' });
  assert.equal(await pill.count(), 1);
  assert.equal(await pill.getAttribute('data-inactive'), null);
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  const [request] = await page.evaluate(() => window.requests);
  assert.equal(request.agent, 'codex');
  assert.equal(request.prompt, '$work-pets:create_pet');
  assert.deepEqual(request.skills, [{ name: 'work-pets:create_pet', path: '/skills/work-pets:create_pet/SKILL.md' }]);
});

test('undo after switching keeps the skill inactive and sends only its token to the other agent', async (t) => {
  const { page, editor, pick } = await open(t);
  await editor.fill('请用 ');
  await pick('$orch');
  const pill = editor.locator('[data-native-chat-skill]');
  await pill.waitFor();
  await page.keyboard.insertText('测试');
  await page.locator('[data-native-chat-model-picker]:visible').click();
  await selectAgent(page, 'Claude');
  await page.keyboard.press('Escape');
  await page.locator('[data-agent-launch-picker]').waitFor({ state: 'hidden' });
  assert.equal(await pill.getAttribute('data-inactive'), 'true');
  await editor.press('ControlOrMeta+z');
  assert.equal(await pill.getAttribute('data-inactive'), 'true');
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  const [request] = await page.evaluate(() => window.requests);
  assert.equal(request.agent, 'claude');
  assert.equal(request.displayPrompt, '请用 $orchestration');
  assert.equal(request.skills, undefined);
});

test('canceling a switch keeps edits and the exact skill path without tagging identical typed text', async (t) => {
  const { page, editor } = await open(t);
  await editor.fill('示例 $audit 和 $au');
  await page.getByRole('option').filter({ hasText: '/home/audit/SKILL.md' }).click();
  const picker = page.locator('[data-native-chat-model-picker]:visible');
  await picker.click();
  await selectAgent(page, 'Claude');
  await page.keyboard.press('Escape');
  await page.locator('[data-agent-launch-picker]').waitFor({ state: 'hidden' });
  await editor.press('ControlOrMeta+a');
  await editor.press('ArrowLeft');
  await page.keyboard.insertText('前缀 ');
  await picker.click();
  await page.locator('[data-agent-launch-picker]').getByRole('button', { name: '取消' }).click();
  await page.keyboard.press('Escape');
  await page.locator('[data-agent-launch-picker]').waitFor({ state: 'hidden' });
  const pill = editor.locator('[data-native-chat-skill="$audit"]');
  assert.equal(await pill.count(), 1);
  assert.equal(await pill.getAttribute('data-inactive'), null);
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  const [request] = await page.evaluate(() => window.requests);
  assert.equal(request.prompt, '前缀 示例 $audit 和 $audit');
  assert.deepEqual(request.skills, [{ name: 'audit', path: '/home/audit/SKILL.md' }]);
});

test('a Pi skill survives a Markdown list edit, file completion and recall', async (t) => {
  const { page, editor, pick } = await open(t, 'dark', 'pi');
  const skill = editor.locator('[data-native-chat-skill="/skill:audit"]');
  await editor.fill('- ');
  await pick('/skill:au');
  await skill.waitFor();
  await page.keyboard.insertText('第一项');
  await editor.press('Shift+Enter');
  await pick('@main');
  assert.ok(await skill.isVisible());
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  assert.equal(await page.evaluate(() => window.requests[0].prompt), '当前请求：- /skill:audit 第一项\n- @main.ts');
  await editor.press('ArrowUp');
  await skill.waitFor();
  assert.equal(await skill.locator('.truncate').innerText(), 'Audit');
});

test('a queue edit removes only the selected occurrence of a same-name skill', async (t) => {
  const { page, editor, pick } = await open(t);
  await editor.fill('等待');
  await editor.press('Enter');
  await page.waitForFunction(() => window.finishTurn);
  await editor.fill('  请用 ');
  await pick('$au');
  await page.keyboard.insertText('$au');
  await page.getByRole('option').filter({ hasText: '/home/audit/SKILL.md' }).click();
  await page.keyboard.insertText('检查');
  await editor.press('Enter');
  const queued = page.locator('[data-queued-message-id]');
  await queued.hover();
  await queued.getByRole('button', { name: '编辑消息' }).click();
  const pills = queued.locator('[data-native-chat-skill]');
  await pills.nth(1).waitFor();
  await pills.first().click();
  await queued.locator('[data-native-chat-skill][data-selected=true]').waitFor();
  await page.keyboard.press('Backspace');
  assert.equal(await pills.count(), 1);
  await queued.getByRole('button', { name: '保存' }).click();
  await page.evaluate(() => window.finishTurn());
  await page.waitForFunction(() => window.requests.length === 2);
  const request = await page.evaluate(() => window.requests[1]);
  assert.equal(request.prompt, '请用  $audit 检查');
  assert.deepEqual(request.skills, [{ name: 'audit', path: '/home/audit/SKILL.md' }]);
});

test('同一项目双聊天刷新后分别恢复，清空当前草稿不删除另一份', async (t) => {
  const { page, editor, active, row } = await open(t);
  await editor.fill('第一份草稿');
  await row('alpha').hover();
  await page.getByRole('button', { name: '在 alpha 中新建会话', exact: true }).click();
  await editor.fill('第二份草稿');
  await page.reload();
  await active('alpha');
  const drafts = page.locator('[data-project-path="/alpha"] [data-sidebar-agent-tab]');
  await drafts.nth(1).waitFor();
  assert.equal(await drafts.count(), 2);
  assert.equal(await editor.innerText(), '第二份草稿');
  await drafts.filter({ hasText: '找回的草稿 1' }).click();
  assert.equal(await editor.innerText(), '第一份草稿');
  await drafts.filter({ hasText: '找回的草稿 2' }).click();
  assert.equal(await editor.innerText(), '第二份草稿');
  await editor.fill('');
  await page.reload();
  await active('alpha');
  await editor.waitFor();
  assert.equal(await editor.innerText(), '第一份草稿');
  assert.equal(await drafts.count(), 1);
  assert.equal(await page.evaluate(() => window.requests.length), 0);
});

test('发送中的草稿只在确认后移除，迟到的回复不清空新输入', async (t) => {
  const { page, editor, active } = await open(t);
  await editor.fill('等待');
  await editor.press('Enter');
  await page.waitForFunction(() => !!window.finishTurn);
  await editor.fill('新的文字');
  await page.evaluate(() => window.finishTurn());
  await page.getByText('完成', { exact: true }).first().waitFor();
  await page.reload();
  await active('alpha');
  await editor.waitFor();
  assert.equal(await editor.innerText(), '新的文字');
  assert.equal(await page.locator('[data-tab-id]').count(), 1);
});
