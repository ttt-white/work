import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir } from 'node:fs/promises';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';
import { activePane, splitPane } from '../support/panes.mjs';

const browser = process.env.WORK_PREVIEW_BROWSER === 'chromium' ? 'chromium' : 'webkit';
const editor = '[data-native-chat-prompt-editor]:visible';
const bar = '[data-chat-change-bar]:visible';
const status = '[data-native-chat-turn-status]';
const body = '[data-native-chat-turn-body]';
const scroller = '[data-native-chat-scroll]';
const panel = '#chat-change-panel';

function changesHost(fontSize) {
  const prefs = JSON.parse(localStorage.getItem('work-shell-preferences'));
  localStorage.setItem('work-shell-preferences', JSON.stringify({ ...prefs, chatFontSize: fontSize }));
  const service = window.mygo;
  const call = service.callWith.bind(service);
  const listeners = new Set();
  service.on = (name, cb) => {
    if (name === 'chat-changes-changed') listeners.add(cb);
    return () => listeners.delete(cb);
  };
  const notify = (scope) => listeners.forEach((fn) => fn(scope));
  window.changeCalls = [];
  window.edits = JSON.parse(sessionStorage.getItem('fixture-edits') ?? '{}');
  window.addEdit = (id, path, patch, options = {}) => {
    const { path: project, conversationId, changeTurn } = window.requests.at(-1);
    const rows = (window.edits[conversationId] ??= []);
    const next = {
      id,
      path,
      patch,
      at: Date.now(),
      turn: changeTurn,
      callId: id,
      kind: 'modified',
      hasPatch: !!patch,
      revision: 1,
      added: patch.split('\n').filter((line) => line.startsWith('+')).length,
      removed: patch.split('\n').filter((line) => line.startsWith('-')).length,
      ...options,
    };
    const index = rows.findIndex((row) => row.id === id);
    if (index >= 0) rows[index] = next;
    else rows.unshift(next);
    sessionStorage.setItem('fixture-edits', JSON.stringify(window.edits));
    notify({ path: project, conversationId });
  };
  window.fakeChange = notify;
  window.sendTool = (callId, state, detail) =>
    window.delta(
      '\x1eTOOL:' +
        JSON.stringify({
          kind: 'edit',
          label: '编辑',
          filePath: detail,
          detail,
          callId,
          state,
          diff: { path: detail, changeKind: 'modified', added: 91, removed: 27 },
        }),
    );
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text) => {
        window.copiedPatch = text;
      },
    },
  });
  service.callWith = async (method, args, ...rest) => {
    if (method === 'AppService.Chat') {
      window.requests.push(args[0]);
      window.delta = (delta) => args[1].listener({ delta });
      window.correctTurn = (changeTurn) => args[1].listener({ changeTurn });
      await new Promise((resolve) => {
        window.endChat = resolve;
      });
      return { usage: { tokens: 40, window: 32000 } };
    }
    if (method.startsWith('AppService.ChatChange')) {
      const [scope, id] = args;
      window.changeCalls.push({ method, scope, id });
      const rows = window.edits[scope.conversationId] ?? [];
      if (method === 'AppService.ChatChangeSummary')
        return {
          files: new Set(rows.map((row) => row.path)).size,
          edits: rows.length,
          added: rows.reduce((n, r) => n + r.added, 0),
          removed: rows.reduce((n, r) => n + r.removed, 0),
          truncated: rows.some((row) => row.truncated),
        };
      if (method === 'AppService.ChatChanges') return rows.map(({ patch: _patch, ...record }) => record);
      if (window.delayPatch === id)
        await new Promise((resolve) => {
          window.releasePatch = resolve;
        });
      return rows.find((row) => row.id === id)?.patch ?? '';
    }
    if (method === 'AppService.ForkChatChanges') {
      const [scope, target, through] = args;
      window.edits[target] = structuredClone(window.edits[scope.conversationId]?.filter((row) => row.turn <= through) ?? []);
      notify({ ...scope, conversationId: target });
      return;
    }
    if (method === 'AppService.PreviewChatRewind') return { version: 'v1', files: [{ path: 'main.ts', action: '恢复' }] };
    if (method === 'AppService.RestoreChatFiles') {
      window.restoredVersion = args[3];
      return;
    }
    if (method === 'AppService.RewindChatChanges') {
      const [scope, from, through, restored] = args;
      for (const row of window.edits[scope.conversationId] ?? [])
        if (row.turn >= from && row.turn <= through) Object.assign(row, { withdrawn: true, restored });
      sessionStorage.setItem('fixture-edits', JSON.stringify(window.edits));
      notify(scope);
      return;
    }
    return call(method, args, ...rest);
  };
}
async function start(t, theme, fontSize = 13, width = 1280) {
  const { page, url } = await previewPage(t);
  await page.setViewportSize({ width, height: 800 });
  await page.addInitScript(desktop, { theme, agent: 'codex' });
  await page.addInitScript(changesHost, fontSize);
  await page.goto(url);
  await page.locator(editor).first().waitFor();
  assert.equal(await page.locator(bar).count(), 0);
  return page;
}
async function send(page, text) {
  const previous = await page.evaluate(() => window.requests.length);
  const input = activePane(page).locator(editor);
  await input.fill(text);
  await input.press('Enter');
  await page.waitForFunction((n) => window.requests.length > n, previous);
}
async function snap(page, name) {
  if (!process.env.WORK_CHAT_LAYOUT_SHOTS) return;
  const dir = 'reports/ui/chat-layout';
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: dir + '/' + browser + '-' + name + '.png' });
}
async function geometry(page) {
  return page
    .locator(scroller)
    .first()
    .evaluate((el) => {
      const box = el.getBoundingClientRect();
      const row = el.querySelector('[data-native-chat-turn-body]');
      const status = el.querySelector('[data-native-chat-turn-status]');
      const text = Array.from(row.querySelectorAll('p')).find((p) => p.getBoundingClientRect().bottom > box.top);
      return {
        width: box.width,
        top: row.getBoundingClientRect().top,
        scroll: el.scrollTop,
        paragraph: text?.textContent?.slice(0, 7),
        height: status.getBoundingClientRect().height,
        overflow: status.scrollWidth - status.clientWidth,
        gap: row.getBoundingClientRect().top - status.getBoundingClientRect().bottom,
        slot: row.querySelector('[data-native-chat-action-slot]')?.getBoundingClientRect().height,
      };
    });
}
const stable = async (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))),
  );
const near = (a, b) => assert.ok(Math.abs(a - b) <= 2, `${a} vs ${b}${browser}`);
for (const [theme, size] of [
  ['light', 13],
  ['dark', 28],
]) {
  test('single-line streaming, stable body and a live change review ' + theme, async (t) => {
    const page = await start(t, theme, size);
    await send(page, '优化聊天组件');
    await page
      .getByText(/正在连接 Codex/)
      .first()
      .waitFor();
    assert.equal(await page.locator('[data-chat-change-bar]').count(), 0);
    await page.evaluate(() => window.delta('我检查了当前的消息渲染逻辑。'));
    await page.getByText('我检查了当前的消息渲染逻辑。', { exact: true }).first().waitFor();
    await stable(page);
    const before = await geometry(page);
    assert.equal(before.slot, 28);
    near(before.gap, 8);
    assert.ok(before.height >= 24);
    await page.evaluate(() => window.delta('\x1eREASONING:补丁只会记录一次。'));
    await page.getByText('正在思考', { exact: true }).waitFor();
    await page.evaluate(() => window.sendTool('a', 'running', 'src/chat-pane.tsx'));
    await page.getByText('正在编辑 chat-pane.tsx', { exact: true }).waitFor();
    await page.evaluate(() => {
      window.sendTool('a', 'completed', 'src/chat-pane.tsx');
      window.sendTool('a', 'completed', 'src/chat-pane.tsx');
      window.addEdit('a', 'src/chat-pane.tsx', '-const old = true;\n+const next = true;\n');
      window.addEdit('b', 'src/transcript.tsx', '');
      window.addEdit('c', 'src/chat.css', '+body {}\n');
      window.addEdit('d', 'src/chat-pane.tsx', '@@ -1,1 +1,2 @@\n-old\n+new\n+return <ChatPane />;\n');
    });
    await page.locator('[data-chat-change-bar][aria-label*="3 个文件 · 4 次修改"]').waitFor();
    await stable(page);
    const live = await geometry(page);
    near(before.top, live.top);
    near(live.height, before.height);
    near(live.gap, 8);
    assert.equal(
      await page
        .locator('[data-native-chat-turn-diff-rollup],[data-native-chat-diff-card],[data-native-chat-tool-run-members]')
        .count(),
      0,
    );
    assert.equal(await page.locator(status).getAttribute('aria-expanded'), 'false');
    assert.equal(await page.evaluate(() => window.changeCalls.filter((c) => c.method.endsWith('Patch')).length), 0);
    await page.evaluate(() => window.endChat());
    await page.locator('[data-native-chat-turn-status="settled"]').waitFor();
    await stable(page);
    const after = await geometry(page);
    near(live.top, after.top);
    near(before.height, after.height);
    assert.equal(after.overflow, 0);
    t.diagnostic(JSON.stringify({ before, live, after }));
    assert.match(await page.locator(status).innerText(), /已完成.*1 次工具调用/);
    await page.locator(bar).click();
    await page.locator('[data-chat-patch-scroll] pre').waitFor();
    assert.equal(await page.locator('[data-chat-change-group]').count(), 3);
    assert.equal(await page.locator('[data-chat-change-preview]').getAttribute('data-chat-change-preview'), 'd');
    near((await geometry(page)).width, after.width);
    await snap(page, theme + '-review');
    await page.getByRole('button', { name: '复制补丁', exact: true }).click();
    await page.waitForFunction(() => window.copiedPatch?.includes('return <ChatPane />'));
    await page.getByRole('button', { name: '下一项', exact: true }).click();
    await page.locator('[data-chat-change-preview="a"] pre').waitFor();
    await page.getByRole('button', { name: '上一项', exact: true }).click();
    await page.locator('[data-chat-change-preview="d"] pre').waitFor();
    await page.locator('[data-chat-change-group="src/transcript.tsx"]').click();
    await page.getByText('未返回差异', { exact: true }).waitFor();
    await page.getByRole('button', { name: '按轮次', exact: true }).click();
    assert.equal(await page.locator('[data-chat-change-group]').count(), 1);
    await page.keyboard.press('Escape');
    await page.locator(panel).waitFor({ state: 'hidden' });
    assert.ok(await page.locator(bar).evaluate((el) => el === document.activeElement));
    near((await geometry(page)).top, after.top);
    await page.locator(status).click();
    await page.locator('[data-native-chat-tool-run-members]').waitFor();
    assert.equal(await page.locator('[data-native-chat-tool-run-members] li').count(), 1);
    await page.getByText('补丁只会记录一次。').first().waitFor();
    assert.equal(await page.locator('[data-native-chat-diff-card]').count(), 0);
  });
}

for (const [wide, width] of [
  [true, 1450],
  [false, 720],
]) {
  test(
    'long streaming reply preserves reading position and selection ' + (wide ? 'in the sidebar' : 'in a drawer'),
    async (t) => {
      const page = await start(t, wide ? 'light' : 'dark', wide ? 13 : 28, width);
      await send(page, '检查每段的位置');
      const transcript = page.locator(scroller);
      await page.evaluate(() => {
        window.delta(
          Array.from(
            { length: 45 },
            (_, i) => '第 ' + (i + 1) + ' 段。这是一段用于观察长文本位置的说明。重复出现的说明会占据多行，便于核对阅读位置。',
          ).join('\n\n'),
        );
      });
      await page
        .locator(body)
        .getByText(/第 45 段/)
        .last()
        .waitFor({ timeout: 20000 });
      await stable(page);
      const distance = () => transcript.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
      near(await distance(), 0);
      await transcript.evaluate((el) => {
        const p = el.querySelectorAll('[data-native-chat-turn-body] p')[19];
        el.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true }));
        el.scrollTop += p.getBoundingClientRect().top - el.getBoundingClientRect().top;
      });
      await page.locator('[data-native-chat-jump-latest][data-shown="true"]').waitFor();
      const before = await geometry(page);
      assert.equal(await page.locator(bar).count(), 0);
      await page.evaluate(() => {
        window.addEdit('long', 'src/first.ts', Array.from({ length: 130 }, (_, i) => '-old' + i + '\n+new' + i).join('\n'));
      });
      await page.locator(bar).waitFor();
      await stable(page);
      near((await geometry(page)).scroll, before.scroll);
      assert.match(before.paragraph, /第 (19|20) 段/);
      await page.locator(bar).click();
      await page.locator('[data-chat-patch-scroll] pre').waitFor();
      assert.equal(await page.locator('[data-chat-change-drawer]').count(), wide ? 0 : 1);
      const panelOpen = await geometry(page);
      near(panelOpen.width, before.width);
      near(panelOpen.scroll, before.scroll);
      assert.equal(panelOpen.paragraph, before.paragraph);
      const diff = page.locator('[data-chat-patch-scroll]');
      await diff.evaluate((el) => (el.scrollTop = 420));
      await page.evaluate(() => {
        window.delta('\n\n第 46 段。还在回复。');
        window.addEdit('second', 'src/second.ts', '+more\n');
        window.addEdit('again', 'src/first.ts', '+most recent\n');
      });
      await page.locator('[data-chat-change-group="src/second.ts"]').waitFor();
      await page
        .locator(body)
        .getByText(/第 46 段/)
        .last()
        .waitFor();
      assert.equal(await page.locator('[data-chat-change-preview]').getAttribute('data-chat-change-preview'), 'long');
      near(await diff.evaluate((el) => el.scrollTop), 420);
      await snap(page, wide ? 'long' : 'drawer');
      await page.getByRole('button', { name: '关闭对话变更' }).click();
      await page.evaluate(() => window.endChat());
      await page.locator('[data-native-chat-turn-status="settled"]').waitFor();
      await stable(page);
      const done = await geometry(page);
      near(done.scroll, before.scroll);
      near(done.width, before.width);
      assert.equal(done.paragraph, before.paragraph);
      t.diagnostic(JSON.stringify({ before, panelOpen, done }));
      await page.locator('[data-native-chat-jump-latest]').click();
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-native-chat-scroll]');
        return el.scrollHeight - el.scrollTop - el.clientHeight <= 2;
      });
      await page.locator(bar).click();
      await page.locator('[data-chat-patch-scroll] pre').waitFor();
      await page.keyboard.press('Escape');
      near(await distance(), 0);
    },
  );
}

test('delayed patch reads, per-turn history, forks and session IDs', async (t) => {
  const page = await start(t, 'light');
  await send(page, '第一轮');
  await page.evaluate(() => {
    window.delta('确认第一次修改');
    window.addEdit('a', 'file.ts', '+first\n');
    window.endChat();
  });
  await page.locator('[data-native-chat-turn-status="settled"]').waitFor();
  await send(page, '第二轮');
  await page.evaluate(() => {
    window.delta('确认第二次修改');
    window.addEdit('b', 'file.ts', '-first\n+second\n');
    window.endChat();
  });
  await page.locator('[data-native-chat-turn-status="settled"]').nth(1).waitFor();
  const [a, b] = await page.evaluate(() => window.requests);
  assert.ok(a.conversationId);
  assert.equal(a.conversationId, b.conversationId);
  assert.equal(b.changeTurn, 2);
  assert.ok(!JSON.stringify(b).includes('+first'));
  await page.locator(bar).click();
  await page.locator('[data-chat-change-preview="b"] pre').waitFor();
  await page.evaluate(() => (window.delayPatch = 'a'));
  await page.locator('[data-chat-change-id="a"]').click();
  await page.waitForFunction(() => !!window.releasePatch);
  await page.locator('[data-chat-change-id="b"]').click();
  await page.locator('[data-chat-change-preview="b"] pre').waitFor();
  await page.evaluate(() => window.releasePatch());
  await stable(page);
  assert.match(await page.locator('[data-chat-patch-scroll]').innerText(), /second/);
  await page.getByRole('button', { name: '按轮次' }).click();
  assert.equal(await page.locator('[data-chat-change-group]').count(), 2);
  await page.keyboard.press('Escape');
  await page.locator('[data-native-chat-message-author="agent"]').first().hover();
  await page.getByRole('button', { name: '从此回复创建分支', exact: true }).first().click();
  await activePane(page).locator('[data-chat-change-bar][aria-label*="1 个文件 · 1 次修改"]').waitFor();
  await send(page, '分支轮次');
  const fork = await page.evaluate(() => window.requests.at(-1));
  assert.notEqual(fork.conversationId, a.conversationId);
  assert.equal(fork.changeTurn, 2);
  await page.evaluate(() => {
    window.delta('分支回复');
    window.endChat();
  });
  await activePane(page).locator('[data-native-chat-turn-status="settled"]').nth(1).waitFor();
});

test('split panes isolate change bars and long tool labels', async (t) => {
  const page = await start(t, 'dark', 28, 1500);
  await send(page, '左侧请求');
  await page.evaluate(() => {
    window.delta('分屏测试');
    window.addEdit('a', 'src/left.ts', '+left\n');
    window.sendTool('a', 'running', 'very-long-name-that-would-overflow-an-entire-chat-panel.ts');
  });
  await page.locator('[data-chat-change-bar][aria-label*="1 个文件"]').waitFor();
  await splitPane(page);
  await page
    .locator('[data-split-pane-landing]')
    .getByRole('option', { name: /新建 Codex 智能体/ })
    .click();
  await page.waitForFunction(() => document.querySelectorAll('[data-native-chat-prompt-editor]').length >= 2);
  await send(page, '右侧请求');
  await page.evaluate(() => {
    window.delta('右边的正文');
    window.addEdit('b', 'right.ts', '+right\n');
    window.addEdit('c', 'more.ts', '+more\n');
  });
  await activePane(page).locator('[data-chat-change-bar][aria-label*="2 个文件"]').waitFor();
  assert.equal(await page.locator(bar).count(), 2);
  for (const locator of [page.locator(bar), page.locator(status)]) {
    const sizes = await locator.evaluateAll((rows) => rows.map((el) => el.scrollWidth - el.clientWidth));
    assert.ok(
      sizes.every((x) => x <= 1),
      JSON.stringify(sizes),
    );
  }
  const widths = () => page.locator(scroller).evaluateAll((rows) => rows.map((el) => el.clientWidth));
  const before = await widths();
  await activePane(page).locator(bar).click();
  await page.locator('[data-chat-change-group="right.ts"]').waitFor();
  assert.equal(await page.locator('[data-chat-change-group="src/left.ts"]').count(), 0);
  assert.deepEqual(await widths(), before);
  await snap(page, 'split');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.endChat());
});

async function command(page, text) {
  const input = activePane(page).locator(editor);
  await input.fill(text);
  await input.press('Enter');
}

async function finishEdit(page, id, answer) {
  await page.evaluate(
    ({ id, answer }) => {
      window.sendTool(id, 'completed', 'main.ts');
      window.addEdit(id, 'main.ts', '+' + id + '-patch-only\n');
      window.delta(answer);
      window.endChat();
    },
    { id, answer },
  );
  await page.locator(body).getByText(answer, { exact: true }).first().waitFor();
  await page.locator('[data-native-chat-turn-status="active"]').waitFor({ state: 'hidden' });
}

test('reload, search, quote and compact reuse the conversation, clear and new start fresh', async (t) => {
  const page = await start(t, 'light');
  await send(page, '检查保存');
  await finishEdit(page, 'first', '可搜索的正文');
  const original = await page.evaluate(() => window.requests[0].conversationId);
  await page.waitForFunction(
    (id) =>
      JSON.parse(localStorage.getItem('work:conversations:v1') ?? '{}').tabs?.some(
        (tab) => tab.changeId === id && tab.hasChangeHistory && tab.messages.at(-1)?.markdown === '可搜索的正文',
      ),
    original,
  );
  assert.doesNotMatch(await page.evaluate(() => localStorage.getItem('work:conversations:v1')), /patch-only|"diffs"/);
  await page.reload();
  await page.locator('[data-chat-change-bar][aria-label*="1 个文件 · 1 次修改"]').waitFor();
  assert.equal(await page.evaluate(() => window.changeCalls.filter((c) => c.method.endsWith('Patch')).length), 0);
  await page.locator(bar).click();
  await page.getByText('+first-patch-only', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator(editor).focus();
  await page.keyboard.press((await page.evaluate(() => navigator.platform.includes('Mac'))) ? 'Meta+f' : 'Control+f');
  await page.locator('[data-native-chat-find-bar] input').fill('可搜索的正文');
  await page.locator('[data-native-chat-find-bar] [aria-live]').filter({ hasText: '1/1' }).waitFor();
  await page.getByRole('button', { name: '关闭查找' }).click();
  const reply = page.locator('[data-native-chat-message-author="agent"]').first();
  await reply.hover();
  await reply.locator('[data-native-chat-reply-action]').click();
  await page.getByRole('button', { name: '取消回复' }).click();
  await command(page, '/compact');
  await page
    .getByText(/下次发送仅附带最近 4 条/)
    .first()
    .waitFor();
  await send(page, '压缩之后');
  const second = await page.evaluate(() => window.requests.at(-1));
  assert.equal(second.changeTurn, 2);
  assert.equal(second.conversationId, original);
  assert.doesNotMatch(JSON.stringify(second), /patch-only/);
  await finishEdit(page, 'second', '已完成压缩后的一轮');
  await page.locator('[data-chat-change-bar][aria-label*="1 个文件 · 2 次修改"]').waitFor();
  const ids = new Set([original]);
  for (const reset of ['/clear', '/new']) {
    await command(page, reset);
    await page.locator(bar).waitFor({ state: 'hidden' });
    await send(page, '重新开始');
    const next = await page.evaluate(() => window.requests.at(-1));
    assert.ok(next.conversationId && !ids.has(next.conversationId));
    ids.add(next.conversationId);
    assert.equal(next.changeTurn, 1);
    assert.equal(await page.locator('[data-chat-change-bar]').count(), 0);
    await finishEdit(page, 'fresh', '已处理');
    await page.locator('[data-chat-change-bar][aria-label*="1 个文件 · 1 次修改"]').waitFor();
  }
});

test('rewinds keep the journal and distinguish restored files from removed messages', async (t) => {
  const page = await start(t, 'dark');
  for (const [index, restore] of [false, true].entries()) {
    await send(page, '测试回溯');
    assert.equal(await page.evaluate(() => window.requests.at(-1).changeTurn), index + 1);
    await finishEdit(page, 'edit-' + index, '本轮修改已保存');
    await page.locator('[data-native-chat-message-author="user"]').first().hover();
    await page.getByRole('button', { name: '回溯到此处', exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    if (restore) await dialog.getByRole('checkbox', { name: '同时回溯工作区文件' }).click();
    await dialog.getByRole('button', { name: restore ? '回溯对话和文件' : '回溯', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.locator(body).waitFor({ state: 'hidden' });
    await page.locator(bar).click();
    await page.locator('[data-chat-change-id="edit-0"]').getByText('已回溯对话，文件保留', { exact: true }).waitFor();
    if (restore) {
      await page.locator('[data-chat-change-id="edit-1"]').getByText('已撤回', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.restoredVersion), 'v1');
      await page.locator('[data-chat-change-bar][aria-label*="1 个文件 · 2 次修改"]').waitFor();
    }
    await page.keyboard.press('Escape');
  }
});

test('large patches keep a bounded DOM, refresh a corrected patch and copy the whole saved text', async (t) => {
  const page = await start(t, 'dark', 28, 720);
  await send(page, '检查大补丁');
  await page.evaluate(() => {
    window.delta('大补丁');
    window.largePatch = '-x\n+y\n'.repeat(40000) + '+last-line\n';
    window.addEdit('large', 'src/sub/main.ts', window.largePatch, { truncated: true });
  });
  await page.locator(bar).click();
  const diff = page.locator('[data-chat-patch-scroll]');
  await diff.locator('pre span').first().waitFor();
  await page.getByText('补丁过大，仅显示已保存的部分。').waitFor();
  assert.ok((await diff.locator('pre span').count()) < 600);
  await diff.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await diff.getByText('+last-line', { exact: true }).waitFor();
  assert.ok((await diff.locator('pre span').count()) < 600);
  const previous = await diff.evaluate((el) => el.scrollTop);
  await page.evaluate(() =>
    window.addEdit('large', 'src/sub/main.ts', window.largePatch.replace('last-line', 'corrected'), {
      revision: 2,
      truncated: true,
    }),
  );
  await diff.getByText('+corrected', { exact: true }).waitFor();
  near(await diff.evaluate((el) => el.scrollTop), previous);
  await page.getByRole('button', { name: '复制补丁', exact: true }).click();
  await page.waitForFunction(() => window.copiedPatch === window.largePatch.replace('last-line', 'corrected'));
  await page.evaluate(() => {
    window.addEdit('other', 'other.ts', '+other\n');
    window.endChat();
  });
  await page.locator('[data-chat-change-group="other.ts"]').waitFor();
  assert.equal(await page.evaluate(() => window.changeCalls.filter((c) => c.method.endsWith('Patch')).length), 2);
  near(await diff.evaluate((el) => el.scrollTop), previous);
});

test('the next request follows a turn assigned by the native journal in a second window', async (t) => {
  const page = await start(t, 'light');
  await send(page, '另一个窗口');
  await page.evaluate(() => {
    window.correctTurn(7);
    window.delta('继续');
    window.addEdit('a', 'first.ts', '+line\n', { turn: 7 });
    window.endChat();
  });
  await page.locator('[data-native-chat-turn-status="settled"]').waitFor();
  await send(page, '继续处理');
  assert.equal(await page.evaluate(() => window.requests.at(-1).changeTurn), 8);
  await finishEdit(page, 'b', '完成处理');
  await page.locator(bar).click();
  await page.getByRole('button', { name: '按轮次' }).click();
  assert.deepEqual(await page.locator('[data-chat-change-group]').evaluateAll((el) => el.map((x) => x.dataset.chatChangeGroup)), [
    '8',
    '7',
  ]);
});

test('unchanged and failed turns leave no space above the input, then the first edit is pinned', async (t) => {
  const page = await start(t, 'light');
  const height = () => page.locator('[data-native-chat-dock-pinned]').evaluate((el) => el.getBoundingClientRect().height);
  const empty = await height();
  await send(page, '只看不改');
  await page.evaluate(() => {
    window.sendTool('bad', 'failed', 'main.ts');
    window.delta('没有修改任何文件');
    window.endChat();
  });
  await page.locator('[data-native-chat-turn-status="settled"]').waitFor();
  await stable(page);
  assert.equal(await page.locator('[data-chat-change-bar]').count(), 0);
  assert.equal(await page.getByText('暂无变更', { exact: true }).count(), 0);
  near(await height(), empty);
  await snap(page, 'no-changes');
  await send(page, '第一次修改');
  await page.evaluate(() => window.delta('长回复\n\n'.repeat(65)));
  await page.locator(body).last().locator('p').nth(64).waitFor();
  await stable(page);
  const distance = () => page.locator(scroller).evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  near(await distance(), 0);
  await page.evaluate(() => window.addEdit('ok', 'main.ts', '+first\n'));
  await page.locator(bar).waitFor();
  await stable(page);
  near(await height(), empty + 36);
  near(await distance(), 0);
  await page.evaluate(() => window.endChat());
  await page.locator('[data-native-chat-turn-status="settled"]').nth(1).waitFor();
  assert.equal(await page.locator(bar).count(), 1);
});

test('review restores the existing Git draft and routes a file to the originating workspace', async (t) => {
  const page = await start(t, 'light', 13, 1450);
  await page.evaluate(() => {
    const base = window.mygo.callWith;
    window.mygo.callWith = async (method, args, ...rest) => {
      if (method === 'AppService.GitRemoteStatus')
        return { version: '1', branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0 };
      if (method === 'AppService.ResolveWorkspaceLink') {
        window.openedLink = args;
        return { path: args[1], directory: false };
      }
      if (method === 'AppService.ReadEditorDocument' || method === 'AppService.ReadEditorPreview') {
        window.openedDoc = args;
        return { kind: 'text', version: '1', content: 'const live = true;\n' };
      }
      return base(method, args, ...rest);
    };
  });
  await page.locator('[data-activity-item-id="changes"]').click();
  const git = page.locator('[data-source-control-panel]');
  const draft = git.getByRole('textbox', { name: '提交信息', exact: true });
  await draft.fill('保留这个提交草稿');
  await send(page, '改动');
  await finishEdit(page, 'edit', '提交前查看');
  await page.locator(bar).click();
  await page.locator('[data-chat-patch-scroll] pre').waitFor();
  await git.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '关闭对话变更', exact: true }).click();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), '保留这个提交草稿');
  assert.ok(await page.locator(bar).evaluate((el) => el === document.activeElement));
  await page.locator(bar).click();
  await page.locator(panel).getByRole('button', { name: '打开文件', exact: true }).click();
  await page.waitForFunction(() => !!window.openedDoc);
  assert.deepEqual(await page.evaluate(() => window.openedDoc.slice(0, 2)), ['/alpha', 'main.ts']);
  await page.locator(panel).waitFor({ state: 'hidden' });
  await draft.waitFor();
  assert.equal(await draft.inputValue(), '保留这个提交草稿');
});

test('the native journal survives the 80-message renderer cache and keeps original turn numbers', async (t) => {
  const page = await start(t, 'light');
  await send(page, '最初的修改');
  await finishEdit(page, 'early', '早期修改已保存');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('work:conversations:v1') ?? '{}').tabs?.[0].hasChangeHistory);
  await page.evaluate(() => {
    const key = 'work:conversations:v1';
    const data = JSON.parse(localStorage.getItem(key));
    const tab = data.tabs[0];
    tab.changeTurn = 70;
    tab.messages = Array.from({ length: 80 }, (_, index) => ({
      id: 'tail-' + index,
      role: index % 2 === 0 ? 'user' : 'assistant',
      changeTurn: 31 + Math.floor(index / 2),
      complete: true,
      agent: 'codex',
      timestamp: Date.now() - 100 + index,
      markdown: '缓存的最后 80 条 ' + index,
    }));
    sessionStorage.setItem('fixture-tail', JSON.stringify(data));
  });
  await page.addInitScript(() => localStorage.setItem('work:conversations:v1', sessionStorage.getItem('fixture-tail')));
  await page.reload();
  await page.locator(bar).click();
  await page
    .locator('[data-chat-change-id="early"]')
    .getByText(/第 1 轮/)
    .waitFor();
  await page.locator('[data-chat-patch-scroll]').getByText('+early-patch-only', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await send(page, '新的修改');
  assert.equal(await page.evaluate(() => window.requests[0].changeTurn), 71);
  await finishEdit(page, 'late', '新修改已保存');
  await page.locator('[data-chat-change-bar][aria-label*="1 个文件 · 2 次修改"]').waitFor();
  await page.locator(bar).click();
  await page.getByRole('button', { name: '按轮次' }).click();
  assert.deepEqual(
    await page.locator('[data-chat-change-group]').evaluateAll((rows) => rows.map((row) => row.dataset.chatChangeGroup)),
    ['71', '1'],
  );
});
