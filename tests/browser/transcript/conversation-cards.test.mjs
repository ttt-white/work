import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activePane, splitPane } from '../support/panes.mjs';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

const scroll = '[data-native-chat-scroll]';
const editor = '[data-native-chat-prompt-editor]';
const toggle = '[data-native-chat-user-message-fold-toggle]';
const status = '[data-native-chat-turn-status]';
const jump = '[data-native-chat-jump-latest]';
const folded = '[data-native-chat-user-folded]';
const body = '[data-native-chat-turn-body]';
const row = (id) => '[data-native-chat-message-id="' + id + '"]';
const user = (id, markdown, extra) => ({ id, role: 'user', agent: 'codex', markdown, timestamp: Date.now(), ...extra });
const reply = (id, markdown, extra) => ({ ...user(id, markdown), role: 'assistant', ...extra });
const history = (size) =>
  Array.from({ length: size }, (_, i) => (i % 2 ? reply('a' + i, '结果 ' + i) : user('u' + i, '第 ' + i + ' 轮')));
const paragraphs = '检查分屏下的文字排版。\n\n'.repeat(34);
const sentence = '请帮忙检查多轮对话在窄屏上的换行情况，保留测试覆盖和结果说明。';
const file = { kind: 'file', id: 'f', name: '计划.txt', text: '示例', dataUrl: '' };
const pixel =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const quote = (messageId, excerpt) => ({ messageId, excerpt, author: 'agent', label: 'Codex' });

async function chat(t, messages, { width = 1024, height = 760, theme = 'light', font = 13, reduce = false, setup } = {}) {
  const { page, url } = await previewPage(t);
  await page.setViewportSize({ width, height });
  if (reduce) await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(desktop, { theme, agent: 'codex' });
  await page.addInitScript(
    ({ messages, font }) => {
      const prefs = JSON.parse(localStorage.getItem('work-shell-preferences'));
      localStorage.setItem('work-shell-preferences', JSON.stringify({ ...prefs, chatFontSize: font }));
      localStorage.setItem(
        'work:conversations:v1',
        JSON.stringify({
          workspacePath: '/alpha',
          tabs: [{ id: 'tab0', activeAgent: 'codex', messages }],
          activeTabId: 'tab0',
        }),
      );
    },
    { messages, font },
  );
  if (setup) await page.addInitScript(setup);
  await page.goto(url);
  await page.locator(scroll).first().waitFor();
  return page;
}

async function find(page) {
  await page.locator(editor).first().focus();
  await page.keyboard.press((await page.evaluate(() => navigator.platform.includes('Mac'))) ? 'Meta+f' : 'Control+f');
  const bar = page.locator('[data-native-chat-find-bar]');
  await bar.waitFor();
  return bar.locator('input');
}

async function activeMatch(page, id) {
  await page.waitForFunction((id) => {
    const range = CSS.highlights?.get('native-chat-find-active-match')?.values().next().value;
    const start = range?.startContainer.parentElement;
    if (start?.closest('[data-native-chat-message-id]')?.dataset.nativeChatMessageId !== id) return false;
    const viewport = start.closest('[data-native-chat-scroll]').getBoundingClientRect();
    const prompt = start.closest('[data-native-chat-prompt-limit]')?.getBoundingClientRect();
    const match = range.getBoundingClientRect();
    return match.top >= viewport.top - 1 && match.bottom <= viewport.bottom + 1 && (!prompt || match.bottom <= prompt.bottom + 1);
  }, id);
}

const top = (locator) =>
  locator.evaluate((el) => el.getBoundingClientRect().top - el.closest('[data-native-chat-scroll]').getBoundingClientRect().top);
const visible = (page, selector) =>
  page.waitForFunction((selector) => {
    const el = document.querySelector(selector);
    if (!el) return false;
    const bounds = el.getBoundingClientRect(),
      view = el.closest('[data-native-chat-scroll]').getBoundingClientRect();
    return bounds.bottom > view.top && bounds.top < view.bottom && bounds.height > 0;
  }, selector);

test('prompt height follows actual wrapping and keeps a current search hit visible after resizing', async (t) => {
  const page = await chat(
    t,
    [
      user('short', '开头' + '\n'.repeat(35) + '<skill name="test">两行</skill>', {
        images: [file],
        replyQuote: quote('absent', '附带引用'),
      }),
      user('wrap', sentence.repeat(10) + '尾部关键字'),
      reply('end', '收到。'),
    ],
    { width: 1500 },
  );
  const short = page.locator(row('short'));
  const prompt = page.locator(row('wrap'));
  await prompt.waitFor();
  assert.equal(await short.locator(toggle).count(), 0);
  assert.ok(await short.locator('.native-chat-markdown').evaluate((el) => el.clientHeight < 80));
  assert.equal(await prompt.locator(toggle).count(), 0);
  const field = await find(page);
  await field.fill('尾部关键字');
  await activeMatch(page, 'wrap');
  await page.setViewportSize({ width: 680, height: 760 });
  await prompt.locator(toggle).waitFor();
  await activeMatch(page, 'wrap');
  assert.equal(await prompt.locator(toggle).getAttribute('aria-expanded'), 'true');
  await field.fill('');
  await prompt.locator(folded).waitFor();
  await field.fill('显示完整消息');
  await page.getByText('无结果', { exact: true }).waitFor();
  await field.press('Escape');
  await page.setViewportSize({ width: 1500, height: 760 });
  await prompt.locator(toggle).waitFor({ state: 'detached' });
});

test('a search hit underneath the fade is readable and closing it leaves the toggle below the search bar', async (t) => {
  const markdown = Array.from({ length: 50 }, (_, i) => (i === 7 ? '[第八行](https://example.org/)' : '正文')).join('  \n');
  const page = await chat(t, [user('edge', markdown), reply('after', paragraphs)], { width: 810 });
  const prompt = page.locator(row('edge'));
  const button = prompt.locator(toggle);
  await prompt.locator(folded).waitFor();
  await prompt.locator('a').focus();
  assert.equal(await prompt.locator('[data-native-chat-prompt-limit] + div').evaluate((el) => getComputedStyle(el).opacity), '0');
  const field = await find(page);
  await field.fill('第八行');
  await prompt.locator(toggle + '[aria-expanded="true"]').waitFor();
  await activeMatch(page, 'edge');
  await button.click();
  await prompt.locator(folded).waitFor();
  const bar = await page.locator('[data-native-chat-find-bar]').boundingBox();
  assert.ok((await button.boundingBox()).y >= bar.y + bar.height);
  await field.press('Enter');
  await prompt.locator(toggle + '[aria-expanded="true"]').waitFor();
  await activeMatch(page, 'edge');
  await field.press('Escape');
  await prompt.locator(folded).waitFor();
});

test('a late Markdown image moves the current match below a fold without resizing the pane', async (t) => {
  const page = await chat(t, [user('picture', '![示例](' + pixel + ')\n\n图后关键字\n\n' + paragraphs), reply('a', '检查完成')]);
  const prompt = page.locator(row('picture'));
  await prompt.locator(folded).waitFor();
  const field = await find(page);
  await field.fill('图后关键字');
  await activeMatch(page, 'picture');
  assert.equal(await prompt.locator(toggle).getAttribute('aria-expanded'), 'false');
  // Decode a taller replacement in the same image without modifying the text or the container.
  await prompt.locator('img').evaluate((image) => {
    const canvas = document.createElement('canvas');
    canvas.height = 520;
    image.src = canvas.toDataURL();
  });
  await prompt.locator(toggle + '[aria-expanded="true"]').waitFor();
  await activeMatch(page, 'picture');
  await field.press('Escape');
  await prompt.locator(folded).waitFor();
  await visible(page, toggle);
});

for (const font of [13, 28])
  test('only the rendered question folds, with accessible controls at ' + font + 'px', async (t) => {
    const markup =
      '[可见链接](https://example.org/)\n\n' +
      paragraphs +
      '[末尾链接](https://example.org/end)\n\n~~~js\nconst answer = 42;\n~~~';
    const page = await chat(t, [user('question', markup, { images: [file] }), reply('answer', paragraphs + '完整回复')], {
      width: 780,
      height: 850,
      font,
      theme: font === 13 ? 'light' : 'dark',
    });
    const prompt = page.locator(row('question'));
    await prompt.locator(folded).waitFor();
    const button = prompt.locator(toggle);
    const height = await prompt
      .locator('[data-native-chat-prompt-limit]')
      .evaluate((el) => el.clientHeight / parseFloat(getComputedStyle(el.firstElementChild).lineHeight));
    assert.ok(Math.abs(height - 8) < 0.1);
    assert.equal(await page.locator(body).locator(toggle).count(), 0);
    assert.ok(
      await page
        .locator(body)
        .locator('.native-chat-markdown')
        .evaluate((el) => el.innerText.endsWith('完整回复') && el.scrollHeight <= el.clientHeight + 1),
    );
    assert.equal(await page.locator('[data-native-chat-action-slot]').evaluate((el) => el.clientHeight), 28);
    assert.equal(
      await prompt
        .locator('a')
        .last()
        .evaluate((el) => {
          el.focus();
          return document.activeElement === el;
        }),
      false,
    );
    assert.ok(
      await prompt
        .getByRole('button', { name: '复制代码' })
        .evaluate((el) => el.inert && (el.focus(), el !== document.activeElement)),
    );
    await prompt.locator('a').first().focus();
    await page.keyboard.press('Tab');
    // WebKit with keyboard navigation disabled skips ordinary buttons on Tab.
    assert.ok(await page.evaluate(() => !document.activeElement.closest('[inert], [data-native-chat-prompt-limit]')));
    await button.focus();
    const y = await top(prompt);
    await button.press('Enter');
    assert.equal(await button.getAttribute('aria-expanded'), 'true');
    assert.ok(Math.abs((await top(prompt)) - y) < 2);
    assert.ok(await prompt.getByRole('button', { name: '复制代码' }).evaluate((el) => !el.inert));
    await button.click();
    await visible(page, toggle);
    assert.equal(await button.getAttribute('aria-expanded'), 'false');
    const field = await find(page);
    await field.fill('末尾链接');
    await activeMatch(page, 'question');
    assert.equal(await button.getAttribute('aria-expanded'), 'true');
    await field.fill('answer = 42');
    await activeMatch(page, 'question');
    await field.press('Escape');
    await prompt.locator(folded).waitFor();
    await visible(page, toggle);
  });

for (const size of [64, 65])
  test('manual and temporary prompt expansion survive find navigation across ' + size + ' rows', async (t) => {
    const messages = history(size);
    messages[4] = user('early', paragraphs + '尾部锚点');
    messages[58] = user('late', paragraphs + '尾部锚点');
    const page = await chat(t, messages, { reduce: true });
    const field = await find(page);
    await field.fill('尾部锚点');
    await activeMatch(page, 'late');
    const expanded = page.locator(toggle + '[aria-expanded="true"]');
    assert.equal(await expanded.count(), 1);
    await field.press('Enter');
    await activeMatch(page, 'early');
    assert.equal(await expanded.count(), 1);
    // A virtualizer correction on a subsequent frame must not recenter the whole message.
    if (size > 64) {
      for (const id of ['late', 'early', 'late', 'early']) {
        await field.press('Enter');
        await activeMatch(page, id);
      }
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await activeMatch(page, 'early');
    }
    await field.press('Escape');
    await visible(page, row('early') + ' ' + toggle);
    await page.locator(row('early')).locator(toggle).click();
    await page.locator(editor).first().focus();
    await page.locator(jump).click();
    await visible(page, row(messages.at(-1).id));
    if (size > 64) await page.locator(row('early')).waitFor({ state: 'detached' });
    const second = await find(page);
    await second.fill('尾部锚点');
    await activeMatch(page, 'late');
    await second.press('Shift+Enter');
    await activeMatch(page, 'early');
    await second.fill('');
    await second.press('Escape');
    assert.equal(await page.locator(row('early')).locator(toggle).getAttribute('aria-expanded'), 'true');
    assert.equal(await expanded.count(), 1);
  });

function commands() {
  const lines = Array.from({ length: 24 }, (_, index) => ({ kind: 'run', label: 'bash', command: 'echo ' + index }));
  lines[0] = { kind: 'read', label: 'read', filePath: 'main.ts', output: '独立文件输出' };
  lines[1].output = '未展开的输出\n' + '执行中\n'.repeat(25);
  Object.assign(lines[8], { lifecycle: 'failed', output: '第一处错误' });
  Object.assign(lines[13], { lifecycle: 'interrupted', isError: true });
  lines[22].isError = true;
  const run = { title: '执行命令', lines };
  return reply('tools', '检查完毕。', {
    workedSeconds: 3752,
    toolRun: run,
    blocks: [
      { kind: 'tool-run', run: { ...run, lines: lines.slice(0, 12) } },
      { kind: 'reasoning', text: '中间记录' },
      { kind: 'tool-run', run: { ...run, lines: lines.slice(12) } },
      { kind: 'text', text: '检查完毕。' },
    ],
  });
}

for (const reduce of [true, false])
  test('24 ordered calls hold position and navigate failures across blocks, reduced motion ' + reduce, async (t) => {
    const page = await chat(t, [user('prompt', '检查执行结果'), commands()], {
      reduce,
      width: reduce ? 680 : 1080,
      font: reduce ? 28 : 13,
      theme: reduce ? 'dark' : 'light',
    });
    const summary = page.locator(status);
    assert.match(await summary.getAttribute('aria-label'), /2 个工具失败.*1 个工具中断/);
    if (reduce) assert.match(await summary.innerText(), /失败 2\s*中断 1/);
    assert.ok(await summary.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    const before = await top(summary);
    await summary.click();
    const rows = page.locator('[data-native-chat-tool-run-members] li');
    await rows.last().waitFor();
    await summary.evaluate(async (el) => {
      const panel = el.nextElementSibling;
      await Promise.all(panel.getAnimations().map((animation) => animation.finished));
    });
    assert.ok(Math.abs((await top(summary)) - before) < 2);
    assert.equal(await rows.count(), 24);
    assert.equal(await rows.locator('[data-native-chat-tool-line-failed]').count(), 2);
    assert.equal(await rows.locator('[data-native-chat-tool-line-interrupted]').count(), 1);
    assert.equal(await page.locator('[data-native-chat-tool-run-state]').count(), 2);
    const fileToggle = rows.first().getByRole('button', { name: '工具详情 main.ts' });
    const link = rows.first().locator('[data-file-action-link]');
    assert.equal(await link.evaluate((el) => !!el.closest('button')), false);
    await link.click();
    await page.keyboard.press('Escape');
    assert.equal(await fileToggle.getAttribute('aria-expanded'), 'false');
    await fileToggle.click();
    await rows.first().getByText('独立文件输出').waitFor();
    await fileToggle.click();
    const next = page.getByRole('button', { name: /定位失败/ });
    assert.equal(await next.count(), 1);
    for (const index of [8, 22, 8]) {
      await next.press('Enter');
      const landed = rows.nth(index).locator('[data-native-chat-tool-landed]');
      await landed.waitFor();
      await visible(page, '[data-native-chat-tool-landed]');
      assert.equal(await landed.evaluate((el) => el === document.activeElement), true);
      assert.ok(await landed.evaluate((el) => getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)'));
      if (index === 8) {
        assert.equal(await landed.getAttribute('aria-expanded'), 'true');
        await rows.nth(index).getByText('第一处错误').waitFor();
      } else assert.equal(await rows.nth(index).locator('[data-native-chat-tool-detail]').count(), 0);
    }
    await page.locator('[data-native-chat-tool-landed]').waitFor({ state: 'detached' });
    const field = await find(page);
    await field.fill('未展开的输出');
    await page.getByText('无结果', { exact: true }).waitFor();
    const command = rows.nth(1).getByRole('button');
    await command.scrollIntoViewIfNeeded();
    const anchor = await top(command);
    await command.press('Enter');
    await page.locator('[data-native-chat-find-bar]').getByText('1/1').waitFor();
    assert.ok(Math.abs((await top(command)) - anchor) < 2);
    await command.click();
    await page.getByText('无结果', { exact: true }).waitFor();
    await field.press('Escape');
    await summary.click();
    await visible(page, status);
    assert.ok(await next.evaluate((el) => !!el.closest('[inert]')));
  });

test('reasoning-only blocks use aggregate errors and interrupted calls never offer failure navigation', async (t) => {
  const tool = { kind: 'run', label: 'bash', command: 'pnpm test' };
  const page = await chat(t, [
    reply('a', '结果一', {
      blocks: [{ kind: 'reasoning', text: '进度' }],
      toolRun: { title: '运行', lines: [{ ...tool, lifecycle: 'failed' }] },
    }),
    reply('b', '结果二', { toolRun: { title: '运行', lines: [{ ...tool, lifecycle: 'interrupted' }] } }),
  ]);
  await page.locator(status).first().click();
  await page.locator(status).last().click();
  await page.locator(row('a')).getByRole('button', { name: '定位失败' }).waitFor();
  await page.locator(row('b')).locator('[data-native-chat-tool-line-interrupted]').waitFor();
  assert.equal(await page.getByRole('button', { name: /定位失败/ }).count(), 1);
  await page.getByRole('button', { name: '定位失败' }).click();
  await page.locator(row('a')).locator('[data-native-chat-tool-landed]').waitFor();
});

test('sent quotes reveal a virtualized original on Enter, while missing originals remain plain text', async (t) => {
  const messages = history(1000);
  messages[3] = reply('original', '最早的答复\n\n' + paragraphs);
  messages[996] = user('missing', '继续', { replyQuote: quote('removed', '旧摘要仍在') });
  messages[998] = user('quoted', '跟进', { replyQuote: quote('original', '最早的答复\n后续内容') });
  const page = await chat(t, messages, { reduce: true });
  const missing = page.locator(row('missing'));
  await missing.getByText('旧摘要仍在').waitFor();
  assert.equal(await missing.getByRole('button', { name: /显示原消息/ }).count(), 0);
  assert.equal(await page.locator(row('original')).count(), 0);
  await page
    .locator(row('quoted'))
    .getByRole('button', { name: /显示原消息/ })
    .press('Enter');
  await visible(page, row('original') + '[data-native-chat-reply-landed]');
  assert.ok(await page.locator(row('original')).evaluate((el) => el === document.activeElement));
  assert.ok((await page.locator('[data-native-chat-row-key]').count()) <= 40);
  await page.locator('[data-native-chat-reply-landed]').waitFor({ state: 'detached' });
  await visible(page, row('original'));
  assert.ok(Math.abs((await top(page.locator(row('original')))) - 24) < 3);
});

for (const kind of ['file', 'image'])
  test('reply arrow reaches an attachment-only ' + kind + ' prompt outside the window', async (t) => {
    const messages = history(80);
    messages[78] = user('attached', '', {
      images: kind === 'file' ? [file] : [{ kind: 'image', id: 'i', name: '图片.png', dataUrl: pixel }],
    });
    messages[79] = reply('last', paragraphs + '附件已读。');
    const page = await chat(t, messages, { reduce: kind === 'file' });
    const arrow = page.locator(row('last')).getByRole('button', { name: '跳转至对应用户消息' });
    if (kind === 'file') await arrow.press('Enter');
    else await arrow.click();
    await visible(page, row('attached') + '[data-native-chat-reply-landed]');
    if (kind === 'file') assert.ok(await page.locator(row('attached')).evaluate((el) => el === document.activeElement));
    assert.equal(await page.locator(row('attached')).locator(toggle).count(), 0);
  });

const clipboardError = '复制失败，请选中文本手动复制';
const source = 'const first = 1;\nconst second = 2;';
const answer = '正文\n\n~~~js\n' + source + '\n~~~';
function clipboardHost() {
  window.writes = [];
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text) => {
        window.writes.push(text);
        if (window.deny) throw new DOMException('Permission denied', 'NotAllowedError');
      },
    },
  });
}
async function contextCopy(page, label) {
  await page.locator('[data-native-chat-code-content]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: label, exact: true }).click();
}

test('message and code copy show confirmation and preserve Windows line endings from buttons and menus', async (t) => {
  const page = await chat(t, [user('u', '复制示例'), reply('a', answer)], { setup: clipboardHost });
  const turn = page.locator(row('a'));
  await turn.getByRole('button', { name: '复制代码' }).click();
  await turn.locator('[data-native-chat-code-block]').getByRole('button', { name: '已复制' }).waitFor();
  await turn.getByRole('button', { name: '复制消息' }).click();
  await turn.locator('[data-native-chat-reply-actions]').getByRole('button', { name: '已复制' }).waitFor();
  await contextCopy(page, '复制代码');
  await contextCopy(page, '复制消息');
  const windows = source.replaceAll('\n', '\r\n');
  assert.deepEqual(await page.evaluate(() => window.writes), [windows, answer, windows, answer]);
  await turn.getByRole('button', { name: '复制代码' }).waitFor();
  await turn.getByRole('button', { name: '复制消息' }).waitFor();
  assert.equal(await page.getByText(clipboardError).count(), 0);
});

for (const action of ['复制消息', '复制代码', '右键菜单'])
  test('copy reports a missing or denied clipboard via ' + action, async (t) => {
    const page = await chat(t, [user('u', '复制示例'), reply('a', answer)], { setup: clipboardHost });
    await page.evaluate((missing) => {
      window.deny = true;
      if (missing) Object.defineProperty(navigator, 'clipboard', { value: undefined });
    }, action === '复制消息');
    const turn = page.locator(row('a'));
    if (action === '右键菜单') await contextCopy(page, '复制代码');
    else await turn.getByRole('button', { name: action }).click();
    await page.getByText(clipboardError, { exact: true }).waitFor();
    assert.equal(await turn.getByRole('button', { name: '已复制' }).count(), 0);
  });

function streamingHost() {
  const service = window.mygo,
    call = service.callWith.bind(service);
  service.callWith = async (method, args, ...rest) => {
    if (method !== 'AppService.Chat') return call(method, args, ...rest);
    window.requests.push(args[0]);
    window.delta = (delta) => args[1].listener({ delta });
    await new Promise((resolve) => {
      window.finish = resolve;
    });
    return { usage: { tokens: 25, window: 32000 } };
  };
}
async function send(page, text) {
  const input = activePane(page).locator(editor);
  const n = await page.evaluate(() => window.requests.length);
  await input.fill(text);
  await input.press('Enter');
  await page.waitForFunction((previous) => window.requests.length > previous, n);
}
async function atEnd(page) {
  await page.waitForFunction((selector) => {
    const el = document.querySelector(selector);
    return el.scrollHeight - el.scrollTop - el.clientHeight < 3;
  }, scroll);
}

test('expanding a question suspends stream following until jump, manual bottom scroll or local send', async (t) => {
  const page = await chat(t, history(6), { reduce: true, setup: streamingHost });
  await send(page, paragraphs + '刚发出的提问');
  const prompt = page.locator('[data-native-chat-message-author="user"]').last();
  await prompt.locator(folded).waitFor();
  await atEnd(page);
  const initial = await top(prompt);
  await prompt.locator(toggle).click();
  await page.locator(jump + '[data-shown="true"]').waitFor();
  const patch = async (label) => {
    await page.evaluate((text) => window.delta(text), paragraphs + label + '\n\n');
    await page.locator(body).last().getByText(label, { exact: true }).waitFor();
  };
  await patch('第一段完成');
  assert.ok(Math.abs((await top(prompt)) - initial) < 3);
  await page.locator(jump).click();
  await atEnd(page);
  await patch('第二段完成');
  await atEnd(page);
  const viewport = await page.locator(scroll).boundingBox();
  await page.mouse.move(viewport.x + 16, viewport.y + viewport.height / 2);
  await page.mouse.wheel(0, -370);
  await page.locator(jump + '[data-shown="true"]').waitFor();
  await page.mouse.wheel(0, 900);
  await page.locator(jump + '[data-shown="false"]').waitFor({ state: 'attached' });
  await patch('手动回到底部');
  await atEnd(page);
  await page.evaluate(() => window.finish());
  await page.locator(status + '[data-native-chat-turn-status="active"]').waitFor({ state: 'detached' });
  await page.mouse.wheel(0, -640);
  await page.locator(jump + '[data-shown="true"]').waitFor();
  await send(page, '新一轮');
  await atEnd(page);
  await patch('发送后跟随');
  await atEnd(page);
  await page.evaluate(() => window.finish());
});

test('quote navigation stays within the originating split pane', async (t) => {
  const page = await chat(
    t,
    [
      reply('origin', '左边的原文'),
      user('middle', '中间提问'),
      reply('long', paragraphs),
      user('quote', '左侧继续', { replyQuote: quote('origin', '左边的原文') }),
    ],
    { width: 1440, reduce: true },
  );
  await splitPane(page);
  await page
    .locator('[data-split-pane-landing]')
    .getByRole('option', { name: /新建 Codex 智能体/ })
    .click();
  await page.waitForFunction(() => document.querySelectorAll('[data-native-chat-prompt-editor]').length >= 2);
  await send(page, '右边的提问');
  const right = page.locator('[data-native-chat-root]').filter({ hasText: '右边的提问' });
  await right.locator('[data-native-chat-reply-actions]').waitFor();
  const initial = await right.locator(scroll).evaluate((el) => el.scrollTop);
  await page
    .locator(row('quote'))
    .getByRole('button', { name: /显示原消息/ })
    .click();
  await visible(page, row('origin') + '[data-native-chat-reply-landed]');
  assert.equal(await right.locator('[data-native-chat-reply-landed]').count(), 0);
  assert.equal(await right.locator(scroll).evaluate((el) => el.scrollTop), initial);
  assert.equal(await page.locator(row('origin')).getByRole('button', { name: '跳转至对应用户消息' }).count(), 0);
});
