import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewPage } from '../support/preview.mjs';
import { openWorkspace } from '../support/workspace.mjs';
import { desktop } from '../support/desktop.mjs';

async function history(t, size, disableWorker = false) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme: 'light', agent: 'codex' });
  await page.addInitScript(
    ({ size, disableWorker }) => {
      if (disableWorker)
        window.Worker = class {
          constructor() {
            throw Error('Workers unavailable');
          }
        };
      const messages = Array.from({ length: size }, (_, i) => ({
        id: 'm' + i,
        role: i % 2 ? 'assistant' : 'user',
        agent: 'codex',
        timestamp: 1770000000000 + i * 1000,
        markdown: '普通文字 ' + i,
      }));
      messages[1].markdown = '```js\nconst waypoint = "Σς";\n```';
      messages[3].markdown = '[可见链接](https://hidden.example/)';
      messages[5].reasoning = '未展开的秘密';
      messages[Math.floor(size / 2)].markdown = '“WayPoint”';
      messages[size - 1].markdown = '**WAYPOINT**';
      messages[6].markdown = '可见内容\n\n'.repeat(15) + '折叠提问末尾';
      if (size >= 100) {
        for (let i = 20; i < 44; i += 2)
          messages[i].markdown = (i % 4 === 0 ? '可见候选\n\n' : '') + '描述\n\n'.repeat(16) + '隐藏候选 可见候选';
        messages[61].markdown = '**可见候选**';
      }
      localStorage.setItem(
        'work:conversations:v1',
        JSON.stringify({ workspacePath: '/alpha', tabs: [{ id: 'tab0', activeAgent: 'codex', messages }], activeTabId: 'tab0' }),
      );
    },
    { size, disableWorker },
  );
  await page.goto(url);
  const editor = page.locator('[data-native-chat-prompt-editor]').first();
  await editor.focus();
  await page.keyboard.press((await page.evaluate(() => navigator.platform.includes('Mac'))) ? 'Meta+f' : 'Control+f');
  const bar = page.locator('[data-native-chat-find-bar]');
  await bar.waitFor();
  const field = bar.locator('input');
  const status = async (value) =>
    page.waitForFunction(
      (text) => document.querySelector('[data-native-chat-find-bar] [aria-live]')?.textContent === text,
      value,
    );
  const active = async (id) =>
    page.waitForFunction((id) => {
      const selection = CSS.highlights?.get('native-chat-find-active-match');
      const range = selection?.values().next().value;
      if (!range) return false;
      const viewport = document.querySelector('[data-native-chat-scroll]').getBoundingClientRect();
      const box = range.getBoundingClientRect();
      return (
        range.startContainer.parentElement.closest('[data-native-chat-row-key]')?.dataset.nativeChatRowKey === id &&
        box.top >= viewport.top - 1 &&
        box.bottom <= viewport.bottom + 1
      );
    }, id);
  return { page, bar, field, status, active, editor };
}

for (const fallback of [false, true])
  test('long transcript navigation, wrap and stale queries ' + (fallback ? 'without Workers' : 'in Worker'), async (t) => {
    const { page, field, status, active, editor } = await history(t, 1000, fallback);
    await field.fill('waypoint');
    await status('3/3');
    await active('m999');
    for (const [key, position, id] of [
      ['Enter', '1/3', 'm1'],
      ['Enter', '2/3', 'm500'],
      ['Shift+Enter', '1/3', 'm1'],
      ['Shift+Enter', '3/3', 'm999'],
    ]) {
      await field.press(key);
      await status(position);
      await active(id);
      assert.ok((await page.locator('[data-native-chat-row-key]').count()) <= 40);
    }
    await field.fill('普通');
    await field.fill('"σσ"');
    await status('1/1');
    await active('m1');
    await page.locator('[data-native-chat-code-block] .hljs-keyword').first().waitFor();
    await field.fill('"waypoint"');
    await status('1/1');
    await active('m500');
    for (const term of ['未展开的秘密', 'hidden.example']) {
      await field.fill('waypoint');
      await page.waitForFunction(() =>
        document.querySelector('[data-native-chat-find-bar] [aria-live]')?.textContent.endsWith('/3'),
      );
      await field.fill(term);
      await status('无结果');
    }
    await field.fill('折叠提问末尾');
    await status('1/1');
    await active('m6');
    await page.locator('[data-native-chat-row-key="m6"] [data-native-chat-user-message-fold-toggle="collapse"]').waitFor();
    await field.fill('waypoint');
    await page.waitForFunction(() =>
      document.querySelector('[data-native-chat-find-bar] [aria-live]')?.textContent.endsWith('/3'),
    );
    await page.locator('[data-native-chat-user-message-fold-toggle="collapse"]').waitFor({ state: 'detached' });
    const top = () => page.locator('[data-native-chat-scroll]').evaluate((el) => el.scrollTop);
    const before = await top();
    await field.press('Escape');
    await page.locator('[data-native-chat-find-bar]').waitFor({ state: 'hidden' });
    assert.ok(Math.abs((await top()) - before) < 3);
    assert.ok(await editor.evaluate((el) => el === document.activeElement));
  });

test('find indexes folded prompts and opens only the active hidden match', async (t) => {
  const { page, field, status, active } = await history(t, 1000);
  await field.fill('可见候选');
  await status('19/19');
  await active('m61');
  await field.press('Enter');
  await status('1/19');
  await active('m20');
  await field.press('Enter');
  await status('2/19');
  await active('m20');
  const expanded = page.locator('[data-native-chat-user-message-fold-toggle="collapse"]');
  await expanded.waitFor();
  assert.equal(await expanded.count(), 1);
  await field.press('Enter');
  await status('3/19');
  await active('m22');
  assert.equal(await expanded.count(), 1);
  await field.fill('隐藏候选');
  await page.waitForFunction(() =>
    document.querySelector('[data-native-chat-find-bar] [aria-live]')?.textContent.endsWith('/12'),
  );
  await field.fill('可见候选');
  await field.fill('waypoint');
  await page.waitForFunction(() => document.querySelector('[data-native-chat-find-bar] [aria-live]')?.textContent.endsWith('/3'));
  assert.ok((await page.locator('[data-native-chat-row-key]').count()) <= 40);
});

test('short transcript keeps DOM-only search and clear state', async (t) => {
  const { field, status } = await history(t, 24);
  await field.fill('waypoint');
  await status('3/3');
  await field.fill('');
  await status('0/0');
});
test('all local grammars, module worker and window fallback work without external requests', async (t) => {
  const { page, url } = await previewPage(t);
  const { default: hljs } = await import('highlight.js');
  const { readdirSync } = await import('node:fs');
  const worker = readdirSync('dist/assets').find((name) => /^highlight\.worker-.*\.js$/.test(name));
  assert.ok(worker);
  const external = [];
  await page.route('**/*', (route) => {
    const target = new URL(route.request().url());
    if (target.origin === new URL(url).origin || target.protocol === 'blob:' || target.protocol === 'data:')
      return route.continue();
    external.push(target.origin);
    return route.abort();
  });
  await page.goto(url);
  const names = hljs.listLanguages();
  assert.ok(names.length >= 194);
  const result = await page.evaluate(
    async ({ worker, names }) => {
      const src = '/assets/' + worker;
      const { highlight } = await import(src);
      const missing = [];
      for (const name of names) {
        if (typeof (await highlight('const x = 1;', name)) !== 'string') missing.push(name);
      }
      const code = 'const answer = 1;\n'.repeat(1024);
      const fallback = await highlight(code, 'JS');
      const background = await new Promise((resolve, reject) => {
        const w = new Worker(src, { type: 'module' });
        const timer = setTimeout(() => {
          w.terminate();
          reject(new Error('code worker timeout'));
        }, 15000);
        w.onerror = (e) => {
          clearTimeout(timer);
          w.terminate();
          reject(new Error(e.message));
        };
        w.onmessage = (e) => {
          clearTimeout(timer);
          w.terminate();
          resolve(e.data.html);
        };
        w.postMessage({ id: 1, code, language: 'JS' });
      });
      return {
        missing,
        equal: fallback === background,
        highlighted: fallback.includes('hljs-keyword'),
        unknown: await highlight('test', 'no-such-language'),
      };
    },
    { worker, names },
  );
  assert.deepEqual(result, { missing: [], equal: true, highlighted: true, unknown: null });
  assert.deepEqual(external, []);
});

test('draft updates from a peer do not replace unsaved local text and blur commits the pending edit', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme: 'light', agent: 'codex' });
  await page.goto(url);
  const editor = page.locator('[data-native-chat-prompt-editor]').first();
  await editor.waitFor();
  await editor.evaluate((node) => node.blur());
  const values = () =>
    page.evaluate(() =>
      Object.keys(localStorage)
        .filter((key) => key.startsWith('work:session-draft:v2:'))
        .map((key) => JSON.parse(localStorage.getItem(key)).text)
        .sort(),
    );
  const blur = (page) => page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await editor.fill('original');
  await blur(page);
  assert.deepEqual(await values(), ['original']);
  await editor.evaluate((el) => el.blur());
  const peer = await page.context().newPage();
  await peer.addInitScript(desktop, { theme: 'light', agent: 'codex' });
  await peer.goto(url);
  const other = peer.locator('[data-native-chat-prompt-editor]').first();
  await other.getByText('original').waitFor();
  await other.fill('from peer');
  await blur(peer);
  await editor.getByText('from peer').waitFor();
  // Keep the first window's local write pending until the replacement arrives.
  await page.evaluate(() => {
    const set = window.setTimeout;
    window.setTimeout = (f, n, ...args) => set(f, n === 300 ? 1900 : n, ...args);
    window.observedRemoval = new Promise((resolve) =>
      window.addEventListener('storage', (e) => {
        if (e.key?.startsWith('work:session-draft:v2:') && e.newValue === null) resolve();
      }),
    );
  });
  await editor.fill('my pending draft');
  await other.fill('conflict');
  await blur(peer);
  await page.evaluate(() => window.observedRemoval);
  assert.equal(await editor.innerText(), 'my pending draft');
  await blur(page);
  assert.deepEqual(await values(), ['conflict', 'my pending draft']);
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  await page.waitForFunction(
    () => Object.keys(localStorage).filter((key) => key.startsWith('work:session-draft:v2:')).length === 1,
  );
  assert.deepEqual(await values(), ['conflict']);
});

test('Git line counts start on demand and stale results cannot move across projects', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { leftSidebarView: 'workspaces', theme: 'light', agent: 'codex' });
  await page.addInitScript(() => {
    document.addEventListener('readystatechange', () => {
      if (document.readyState !== 'interactive') return;
      const call = window.mygo.callWith;
      const change = { path: 'main.ts', status: 'modified', staged: false, added: 0, removed: 0, reviewVersion: 'proof' };
      window.statsRequests = [];
      window.mygo.callWith = async (method, args, ...opts) => {
        if (method === 'AppService.SourceControlComparison')
          return { base: 'main', entries: [], tracked: [], head: '', commits: [], branchHistory: false };
        if (method === 'AppService.WorkspaceChangeStats') {
          window.statsRequests.push(args[0]);
          if (args[0] === '/alpha')
            await new Promise((r) => {
              window.releaseStats = r;
            });
          return [{ ...change, reviewVersion: '', added: args[0] === '/alpha' ? 12 : 42 }];
        }
        const data = await call(method, args, ...opts);
        if (method === 'AppService.WorkspaceDetails') return { ...data, lineStatsPending: true, changes: [change] };
        return data;
      };
    });
  });
  await page.goto(url);
  await page.locator('[data-sidebar-worktree-id=gamma]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.statsRequests), []);
  await page.keyboard.press('ControlOrMeta+Shift+g');
  await page.waitForFunction(() => window.statsRequests?.length > 0);
  assert.deepEqual(await page.evaluate(() => window.statsRequests), ['/alpha']);
  await page.waitForFunction(() => !!window.releaseStats);
  await openWorkspace(page, 'beta');
  await page.locator('[aria-label="新增 42 行，删除 0 行"]').first().waitFor();
  await page.evaluate(() => {
    window.releaseStats();
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  assert.equal(await page.locator('[aria-label="新增 12 行，删除 0 行"]').count(), 0);
  assert.ok(await page.locator('[aria-label="新增 42 行，删除 0 行"]').first().isVisible());
  assert.deepEqual(await page.evaluate(() => window.statsRequests), ['/alpha', '/beta']);
});
test(
  'Monaco module workers provide offline completions and diagnostics and release disposable models',
  { timeout: 30000 },
  async (t) => {
    const { page, url } = await previewPage(t);
    const { readdirSync } = await import('node:fs');
    const files = readdirSync('dist/assets');
    const src = files.find((name) => /^monaco-[\w-]{8}\.js$/.test(name));
    assert.ok(src);
    for (const worker of ['editor', 'html', 'css', 'json', 'ts'])
      assert.equal(files.filter((name) => name.startsWith(worker + '.worker-')).length, 1, worker);
    const external = [];
    await page.context().route('**/*', (route) => {
      const target = new URL(route.request().url());
      if (target.origin === new URL(url).origin || target.protocol === 'blob:' || target.protocol === 'data:')
        return route.continue();
      external.push(target.origin);
      return route.abort();
    });
    await page.goto(url);
    const result = await page.evaluate(async (src) => {
      const module = await import('/assets/' + src);
      const monaco = Object.values(module).find((x) => x?.editor?.createModel);
      const { editor, Uri } = monaco;
      const before = editor.getModels().length;
      const check = async (language, value, fn) => {
        const model = editor.createModel(
          value,
          language,
          Uri.parse('file:///test.' + (language === 'typescript' ? 'ts' : language)),
        );
        const url = model.uri.toString();
        const delegate = MonacoEnvironment.getWorker('', language);
        delegate.postMessage('ignore');
        if (language !== 'plaintext')
          delegate.postMessage({
            languageSettings: {},
            languageId: language,
            compilerOptions: {},
            extraLibs: {},
            options: {},
            enableSchemaRequest: false,
          });
        const client = editor.createWebWorker({ worker: Promise.resolve(delegate) });
        try {
          const proxy = await client.withSyncedResources([model.uri]);
          return await fn(proxy, url, value.length);
        } finally {
          client.dispose();
          model.dispose();
        }
      };
      const passes = [];
      for (let i = 0; i < 2; i++) {
        passes.push(
          await check('typescript', 'const thing = { answer: 42 }; thing.', async (proxy, url, at) => {
            const resp = await proxy.getCompletionsAtPosition(url, at, {});
            return !!resp?.entries.some((x) => x.name === 'answer');
          }),
        );
        passes.push(await check('json', '{"invalid": }', async (proxy, url) => (await proxy.doValidation(url)).length > 0));
        passes.push(await check('css', '.a{color:}', async (proxy, url) => (await proxy.doValidation(url)).length > 0));
        passes.push(
          await check('html', '<di', async (proxy, url) =>
            (await proxy.doComplete(url, { line: 0, character: 3 })).items.some((item) => item.label === 'div'),
          ),
        );
        passes.push(await check('plaintext', 'hello', async () => true));
      }
      return { passes, remaining: editor.getModels().length - before };
    }, src);
    assert.deepEqual(result, { passes: Array(10).fill(true), remaining: 0 });
    assert.deepEqual(external, []);
  },
);

test('deferred workspace options, project search and Markdown picker preserve keyboard focus', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { leftSidebarView: 'workspaces', theme: 'light', agent: 'codex' });
  await page.goto(url);
  await page.locator('[data-native-chat-prompt-editor]').first().waitFor();
  const options = page.getByRole('button', { name: /^工作区选项/ }).first();
  await options.focus();
  await page.keyboard.press('ArrowDown');
  const menu = page.locator('[data-workspace-options]');
  await menu.waitFor();
  await page.waitForFunction(() => document.activeElement?.closest('[data-workspace-options]') != null);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '选择项目：alpha' }).first().press('Enter');
  const input = page.getByPlaceholder('搜索最近项目…');
  await input.waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '搜索最近项目');
  await page.keyboard.type('beta');
  await page.getByRole('option', { name: /beta/ }).first().waitFor();
  await page.keyboard.press('Escape');
  await input.waitFor({ state: 'hidden' });
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.mygo.callWith = function (method, ...args) {
      if (method === 'AppService.MarkdownTemplates') return Promise.resolve(['templates/notes.md']);
      return call.call(this, method, ...args);
    };
    window.dispatchEvent(new CustomEvent('work:markdown-command', { detail: { action: 'new', groupId: 'group0' } }));
  });
  const picker = page.getByPlaceholder('搜索模板…');
  await picker.waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '搜索模板');
  await page.keyboard.type('notes');
  await page.getByRole('option', { name: /notes/ }).first().waitFor();
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'hidden' });
});

test('Vite development server keeps the module worker and main thread grammars usable', { timeout: 45000 }, async (t) => {
  const { createServer } = await import('vite');
  const server = await createServer({
    // The fixture plugin changes Vite's optimizer hash even when NODE_ENV matches the workbench.
    cacheDir: 'node_modules/.vite/highlight-test',
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, strictPort: false, open: false, hmr: false },
    plugins: [
      {
        name: 'isolated-highlighting-fixture',
        configureServer(server) {
          server.middlewares.use('/code-fixture', (_req, res) => {
            res.setHeader('Content-Type', 'text/html');
            res.end('<!doctype html><title>Code</title>');
          });
        },
      },
    ],
  });
  t.after(() => server.close());
  await server.listen();
  const { page } = await previewPage(t);
  await page.goto(server.resolvedUrls.local[0] + 'code-fixture');
  const values = await page.evaluate(async () => {
    const { highlightAsync } = await import('/src/chat/features/editor/lib/highlight-async.ts');
    const code = 'const answer = 42;\n';
    const short = await highlightAsync(code, 'JS');
    const long = await highlightAsync(code.repeat(1024), 'JS');
    return [short?.includes('hljs-keyword'), long === short?.repeat(1024)];
  });
  assert.deepEqual(values, [true, true]);
});
