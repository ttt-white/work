import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

function fixture(filePreview = false) {
  const base = window.mygo.callWith,
    listeners = new Map(),
    frames = new Map();
  window.mygo.on = (name, fn) => {
    const set = listeners.get(name) ?? new Set();
    set.add(fn);
    listeners.set(name, set);
    return () => set.delete(fn);
  };
  window.chatCalls = [];
  window.chatHold = false;
  window.chatConfigurationReplies = [];
  window.chatHoldConfiguration = false;
  const manifest = {
    key: 'local.knowledge-base',
    hash: 'chat-v1',
    id: 'knowledge-base',
    name: '知识库',
    version: '0.7.0',
    execution: 'trusted-worker',
    main: 'worker.mjs',
    pluginApi: 0,
    engine: '>=0.1.0',
    capabilities: ['storage:own', 'agent:launch'],
    problems: [],
    images: [],
    tasks: [],
    kinds: ['panels', 'leftSidebar'],
    items: [
      {
        kind: 'panels',
        id: 'knowledge',
        title: '知识库',
        entry: 'chat.json',
        frame: 'declarative',
        leftSidebarTitle: '知识库',
        leftSidebarEntry: 'chat.json',
        leftSidebarFrame: 'declarative',
      },
      { kind: 'panels', id: 'tools', title: '资料管理', entry: 'tools.html', frame: 'iframe' },
    ],
  };
  if (filePreview) manifest.capabilities.push('workspace:read');
  let granted = filePreview;
  window.revokePreview = () => {
    granted = false;
    listeners.get('plugins-changed')?.forEach((fn) => fn(true));
  };
  let chosen = { key: 'kb.model.v1', agent: 'pi', model: 'pi' },
    revision = 'model-one';
  const state = () => ({
    revision,
    model: chosen,
    modelLabel: chosen.agent + ' / ' + chosen.model,
    controls: [
      {
        id: 'system',
        label: '资料系统',
        value: '',
        options: [
          { value: '', label: '全部系统' },
          { value: 'CPS', label: 'CPS' },
        ],
      },
    ],
  });
  const result = (text) => ({
    markdown: text,
    citations: [{ id: '1', title: '[1] 工单原文', detail: 'CPS/生产.md L1–3', input: { path: 'CPS/生产.md' } }],
    warnings: [],
  });
  window.emitChat = (instance, requestId, text, sequence = 1) =>
    listeners.get('plugin-signaled')?.forEach((fn) =>
      fn({
        key: manifest.key,
        hash: manifest.hash,
        identity: 'alpha',
        epoch: '1',
        instance,
        type: 'panel.post',
        data: JSON.stringify({
          panel: 'knowledge',
          event: 'work.chat.delta',
          payload: { instance, requestId, sequence, reply: { result: result(text) } },
        }),
      }),
    );
  window.mygo.callWith = async (method, args, opts) => {
    if (!method.startsWith('PluginService.')) return base(method, args, opts);
    if (method === 'PluginService.List')
      return {
        project: '/alpha',
        identity: 'alpha',
        epoch: '1',
        logs: [],
        catalogs: [],
        bundles: [],
        selected: {},
        installed: [
          {
            current: { manifest, source: { kind: 'folder', path: '/fixture/kb' } },
            enabled: true,
            trusted: true,
            running: true,
            settings: {},
            grants: granted ? [{ capability: 'workspace:read' }] : [],
          },
        ],
      };
    if (method === 'PluginService.PreviewFile' || method === 'PluginService.ValidatePreviewFile') {
      if (!granted || args[3] !== 'CPS/生产.md' || !frames.has(args[2])) throw Error('文件引用已失效');
      return { kind: 'text', content: '## 已核验原文', size: 18, version: '1' };
    }
    if (method === 'PluginService.Asset')
      return args[3] === 'tools'
        ? '<p>测试资料管理</p>'
        : JSON.stringify({
            view: 'chat',
            extends: 'work.workspace.chat@0',
            title: '知识库',
            provider: 'knowledge',
            tools: 'tools',
          });
    if (method === 'PluginService.Methods') {
      frames.set(args[3], args[1]);
      return ['chat.provider', 'model.list', 'model.begin', 'model.generate'];
    }
    if (method === 'PluginService.DetachFrame') {
      frames.delete(args[0]);
      return;
    }
    if (method === 'PluginService.FrameCall') {
      const [, surface, instance, name, raw] = args;
      const params = JSON.parse(raw);
      window.chatCalls.push({ surface, instance, name, params });
      if (name === 'model.list') {
        if (window.chatHoldModels)
          await new Promise((resolve) => {
            window.finishChatModels = resolve;
          });
        return JSON.stringify([
          { agent: 'pi', model: 'pi', label: 'Pi' },
          { agent: 'claude', model: 'claude', label: 'Claude' },
        ]);
      }
      if (name === 'model.begin') return JSON.stringify({ selection: 'saved-selection' });
      if (name === 'model.generate') return JSON.stringify({ linked: true, id: instance });
      if (name !== 'chat.provider') throw Error('Unexpected method ' + name);
      const input = params.input;
      if (input.op === 'state' || input.op === 'configure') {
        if (input.op === 'configure') {
          chosen = input.model ? { key: 'kb.model.v1', ...input.model } : { key: 'kb.model.v1', agent: 'pi', model: 'local' };
          revision = 'model-two';
        }
        const reply = JSON.stringify({
          state: { ...state(), controls: [{ ...state().controls[0], value: input.controls?.system ?? '' }] },
        });
        if (window.chatHoldConfiguration)
          await new Promise((resolve) => window.chatConfigurationReplies.push({ input, resolve }));
        return reply;
      }
      if (input.op === 'submit')
        return JSON.stringify({ result: result('检索已核验'), generation: { prompt: 'INTERNAL_JSON_PROMPT' } });
      if (input.op === 'update') return JSON.stringify({ result: result('正在核验的原文片段 [1]') });
      if (input.op === 'complete') return JSON.stringify({ result: result('完整的核验答案 [1]') });
      if (input.op === 'document' && filePreview) return JSON.stringify({ preview: { title: '项目原文', path: input.input.path } });
      if (input.op === 'document') return JSON.stringify({ preview: { title: '工单原文', content: '1  工位可用才能开工' } });
      return '{}';
    }
    if (method === 'PluginService.GenerateModel') {
      args[1].listener('{"INTERNAL_RAW_MODEL":"');
      if (window.chatHold)
        await new Promise((resolve) => {
          window.finishChat = () => {
            args[1].listener('LATE_RAW"}');
            resolve();
          };
        });
      return '{"INTERNAL_RAW_MODEL":"done"}';
    }
    return '';
  };
}
for (const theme of ['light', 'dark'])
  test(theme + ' · shared native chat streams verified replies, retries, stops and isolates surfaces', async (t) => {
    const { page, url } = await previewPage(t);
    await page.addInitScript({
      content: 'if(window===window.top){(' + desktop + ')(' + JSON.stringify({ theme, agent: 'pi' }) + ');(' + fixture + ')()}',
    });
    await page.goto(url);
    await page.locator('[data-app-rail-item="panel:local.knowledge-base/knowledge"]').click();
    const chat = page.locator('[data-plugin-renderer="declarative-chat"][data-plugin-surface="leftSidebar"]');
    const input = chat.locator('[data-native-chat-prompt-editor]');
    await input.waitFor();
    await chat.locator('[data-plugin-chat-model-picker]').click();
    const modelMenu = page.locator('[data-agent-launch-picker]');
    await modelMenu.waitFor();
    async function alignedModelMenu() {
      await page.waitForFunction(() => {
        const menu = document.querySelector('[data-agent-launch-picker]')?.getBoundingClientRect();
        const button = document
          .querySelector('[data-plugin-surface=leftSidebar] [data-plugin-chat-model-picker]')
          ?.getBoundingClientRect();
        return menu && button && Math.abs(menu.x - button.x) <= 1 && menu.bottom <= button.y && button.y - menu.bottom <= 12;
      });
    }
    await alignedModelMenu();
    await page.setViewportSize({ width: 1440, height: 900 });
    await alignedModelMenu();
    await page.keyboard.press('Escape');
    await modelMenu.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1280, height: 800 });
    await input.fill('中文输入法');
    await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, keyCode: 229, bubbles: true });
    assert.equal(await page.evaluate(() => window.chatCalls.filter((c) => c.params.input?.op === 'submit').length), 0);
    await input.fill('中文问题');
    await input.press('Enter');
    await chat.getByText('完整的核验答案 [1]', { exact: true }).waitFor();
    assert.equal(await chat.locator('[data-native-chat-message-author="user"]').count(), 1);
    assert.equal(await chat.locator('iframe').count(), 0);
    assert(!(await chat.innerText()).includes('INTERNAL_RAW_MODEL'));
    assert(!(await chat.innerText()).includes('INTERNAL_JSON_PROMPT'));
    assert.equal(await chat.getByRole('button', { name: '添加附件', exact: true }).count(), 0);
    assert.equal(await chat.getByRole('button', { name: '从此回复创建分支', exact: true }).count(), 0);
    await chat.getByRole('button', { name: /工单原文/ }).click();
    const preview = page.getByRole('dialog', { name: '工单原文' });
    await preview.getByText('1  工位可用才能开工', { exact: true }).waitFor();
    await preview.getByRole('button', { name: '关闭', exact: true }).click();
    await input.fill('保留草稿');
    await chat.getByRole('button', { name: '重新回答', exact: true }).click();
    await chat.getByText('完整的核验答案 [1]', { exact: true }).waitFor();
    assert.equal(await input.innerText(), '保留草稿');
    assert.equal(await chat.locator('[data-native-chat-message-author="user"]').count(), 1);
    await page.evaluate(() => {
      window.chatHold = true;
    });
    await input.fill('等待核验');
    await input.press('Enter');
    await chat.getByText('正在核验的原文片段 [1]', { exact: true }).waitFor();
    const running = await page.evaluate(() => window.chatCalls.filter((c) => c.params.input?.op === 'submit').at(-1));
    await page.evaluate(
      ({ instance, params }) => window.emitChat(instance, params.input.requestId, '有效增量已核验', 1),
      running,
    );
    await chat.getByText('有效增量已核验', { exact: true }).waitFor();
    await page.evaluate(({ instance, params }) => {
      window.emitChat('wrong-instance', params.input.requestId, '错误实例', 2);
      window.emitChat(instance, 'wrong-request', '错误请求', 2);
      window.emitChat(instance, params.input.requestId, '重复序号', 1);
    }, running);
    await page.waitForTimeout(100);
    assert(!(await chat.innerText()).match(/错误实例|错误请求|重复序号/));
    await input.fill('下一条草稿');
    await chat.getByRole('button', { name: '停止生成', exact: true }).click();
    await page.waitForFunction(
      () => !document.querySelector('[data-plugin-surface="leftSidebar"] [data-native-chat-working="true"]'),
    );
    const last = await page.evaluate(() => window.chatCalls.filter((c) => c.params.input?.op === 'submit').at(-1));
    await page.evaluate(({ instance, params }) => {
      window.emitChat(instance, params.input.requestId, '迟到消息不应出现', 3);
      window.finishChat();
    }, last);
    await page.waitForTimeout(100);
    assert(!(await chat.innerText()).includes('迟到消息'));
    assert.equal(await input.innerText(), '下一条草稿');
    await chat.getByRole('combobox', { name: '资料系统', exact: true }).click();
    await page.getByRole('option', { name: 'CPS', exact: true }).click();
    assert((await chat.innerText()).includes('完整的核验答案'));
    await page.screenshot({ path: '/tmp/work-plugin-chat-page-' + theme + '.png' });
    await page.getByRole('button', { name: '关闭 知识库', exact: true }).click();
    // The same host ChatPane is used in the sidebar with its own independent request and draft.
    if (!(await page.locator('[data-right-sidebar-open]').count()))
      await page.getByRole('button', { name: '切换右侧边栏', exact: true }).first().click();
    await page.locator('[data-activity-item-id="panel:local.knowledge-base/knowledge"]').click();
    const side = page.locator('[data-plugin-renderer="declarative-chat"][data-plugin-surface="panels"]');
    await side.locator('[data-native-chat-prompt-editor]').waitFor();
    assert.equal(await side.locator('[data-native-chat-message-author="user"]').count(), 0);
    assert.equal((await side.locator('[data-native-chat-prompt-editor]').innerText()).trim(), '');
    await page.evaluate(() => {
      window.chatHold = false;
    });
    await side.locator('[data-native-chat-prompt-editor]').fill('侧栏独立问题');
    await side.locator('[data-native-chat-prompt-editor]').press('Enter');
    await side.getByText('完整的核验答案 [1]', { exact: true }).waitFor();
    assert.equal(await side.locator('[data-native-chat-message-author="user"]').count(), 1);
    await page.setViewportSize({ width: 1100, height: 780 });
    await page.screenshot({ path: '/tmp/work-plugin-chat-' + theme + '.png' });
    const calls = await page.evaluate(() => window.chatCalls);
    assert(calls.some((c) => c.name === 'model.begin'));
    assert(calls.every((c) => !['plugin.request', 'storage.set', 'commands.run'].includes(c.name)));
  });

test('插件共享内置预览 · 聊天引用支持项目原文，撤权时自动关闭', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript({
    content: 'if(window===window.top){(' + desktop + ')({agent:"pi"});(' + fixture + ')(true)}',
  });
  await page.goto(url);
  await page.locator('[data-app-rail-item="panel:local.knowledge-base/knowledge"]').click();
  const chat = page.locator('[data-plugin-renderer="declarative-chat"][data-plugin-surface="leftSidebar"]');
  const input = chat.locator('[data-native-chat-prompt-editor]');
  await input.fill('查询原文');
  await input.press('Enter');
  await chat.getByText('完整的核验答案 [1]', { exact: true }).waitFor();
  await chat.getByRole('button', { name: /工单原文/ }).click();
  const preview = page.getByRole('dialog', { name: '项目原文' });
  await preview.getByRole('heading', { name: '已核验原文' }).waitFor();
  await page.evaluate(() => window.revokePreview());
  await preview.waitFor({ state: 'detached' });
  assert.ok(await input.isVisible());
});

test('配置请求串行执行，旧响应不覆盖范围，隐藏后重新读取配置', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript({
    content: 'if(window===window.top){(' + desktop + ')({theme:"light",agent:"pi"});(' + fixture + ')()}',
  });
  await page.goto(url);
  await page.locator('[data-app-rail-item="panel:local.knowledge-base/knowledge"]').click();
  const chat = page.locator('[data-plugin-renderer="declarative-chat"][data-plugin-surface="leftSidebar"]');
  const editor = chat.locator('[data-native-chat-prompt-editor]');
  const scope = chat.getByRole('combobox', { name: '资料系统', exact: true });
  await scope.waitFor();
  await page.evaluate(() => {
    window.chatHoldConfiguration = true;
  });
  await scope.click();
  await page.getByRole('option', { name: 'CPS', exact: true }).click();
  await page.waitForFunction(() => window.chatConfigurationReplies.length === 1);
  await scope.click();
  await page.getByRole('option', { name: '全部系统', exact: true }).click();
  await editor.fill('配置完成后发送');
  assert.equal(await chat.getByRole('button', { name: '发送', exact: true }).isDisabled(), true);
  await editor.press('Enter');
  assert.equal(await page.evaluate(() => window.chatCalls.filter((c) => c.params.input?.op === 'submit').length), 0);
  assert.equal(await page.evaluate(() => window.chatConfigurationReplies.length), 1);
  await page.evaluate(() => window.chatConfigurationReplies[0].resolve());
  await page.waitForFunction(() => window.chatConfigurationReplies.length === 2);
  assert.match(await scope.innerText(), /全部系统/);
  assert.equal(await chat.getByRole('button', { name: '发送', exact: true }).isDisabled(), true);
  await page.evaluate(() => window.chatConfigurationReplies[1].resolve());
  await page.waitForFunction(
    () => !document.querySelector('[data-plugin-renderer="declarative-chat"] button[aria-label="发送"]')?.disabled,
  );
  await editor.press('Enter');
  await chat.getByText('完整的核验答案 [1]', { exact: true }).waitFor();
  assert.equal(
    await page.evaluate(() => window.chatCalls.find((c) => c.params.input?.op === 'submit').params.input.controls.system),
    '',
  );
  await scope.click();
  await page.getByRole('option', { name: 'CPS', exact: true }).click();
  await page.waitForFunction(() => window.chatConfigurationReplies.length === 3);
  await page.locator('[data-app-rail-item="workspaces"]').click();
  await page.evaluate(() => {
    window.chatHoldConfiguration = false;
    window.chatConfigurationReplies[2].resolve();
  });
  await page.locator('[data-app-rail-item="panel:local.knowledge-base/knowledge"]').click();
  await scope.waitFor();
  await page.waitForFunction(() => {
    const calls = window.chatCalls.filter((c) => c.params.input?.op === 'state');
    return calls.length >= 5 && calls.at(-1).params.input.controls === undefined;
  });
  assert.match(await scope.innerText(), /全部系统/);
});

test('模型修改与工具关闭刷新共用队列，保留最新范围和模型', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript({
    content: 'if(window===window.top){(' + desktop + ')({theme:"light",agent:"pi"});(' + fixture + ')()}',
  });
  await page.goto(url);
  await page.locator('[data-app-rail-item="panel:local.knowledge-base/knowledge"]').click();
  const chat = page.locator('[data-plugin-renderer="declarative-chat"][data-plugin-surface="leftSidebar"]');
  const scope = chat.getByRole('combobox', { name: '资料系统', exact: true });
  await scope.waitFor();
  await page.evaluate(() => {
    window.chatHoldConfiguration = true;
  });
  await scope.click();
  await page.getByRole('option', { name: 'CPS', exact: true }).click();
  await page.waitForFunction(() => window.chatConfigurationReplies.length === 1);
  await chat.getByRole('button', { name: 'pi / pi', exact: true }).click();
  const search = page.locator('[data-agent-launch-picker]').getByRole('combobox');
  await search.fill('claude');
  await search.press('Enter');
  await page.locator('[data-agent-launch-picker]').waitFor({ state: 'hidden' });
  await chat.getByRole('button', { name: '知识库资料与设置', exact: true }).click();
  const tools = page.getByRole('dialog', { name: '资料与设置', exact: true });
  await tools.waitFor();
  await tools.getByRole('button', { name: '关闭', exact: true }).click();
  assert.equal(await page.evaluate(() => window.chatConfigurationReplies.length), 1);
  await page.evaluate(() => window.chatConfigurationReplies[0].resolve());
  await page.waitForFunction(() => window.chatConfigurationReplies.length === 2);
  assert.deepEqual(await page.evaluate(() => window.chatConfigurationReplies[1].input), {
    op: 'configure',
    model: { agent: 'claude', model: 'claude' },
    controls: { system: 'CPS' },
  });
  await page.evaluate(() => window.chatConfigurationReplies[1].resolve());
  await chat.getByRole('button', { name: 'claude / claude', exact: true }).waitFor();
  assert.match(await scope.innerText(), /CPS/);
  // A newer scope intent also invalidates a model picker still loading its list.
  await page.evaluate(() => {
    window.chatHoldConfiguration = false;
    window.chatHoldModels = true;
  });
  await chat.getByRole('button', { name: 'claude / claude', exact: true }).click();
  await page.waitForFunction(() => typeof window.finishChatModels === 'function');
  await scope.click();
  await page.getByRole('option', { name: '全部系统', exact: true }).click();
  await page.evaluate(() => window.finishChatModels());
  await page.waitForTimeout(100);
  assert.equal(await page.locator('[data-agent-launch-picker]').count(), 0);
  assert.match(await scope.innerText(), /全部系统/);
});
