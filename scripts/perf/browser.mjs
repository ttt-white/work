import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, statSync } from 'node:fs';
import { build, preview } from 'vite';
import { desktop } from '../../tests/browser/support/desktop.mjs';
import { option, report, stats, samples, MiB, initialFiles } from './report.mjs';

const { webkit } = createRequire(import.meta.url)('playwright');
const mode = process.argv[2];
const count = samples(mode === 'startup' ? 20 : 3);
const measureRenders = process.argv.includes('--renders');
const dir = option('dist', measureRenders ? 'build/perf-render' : 'dist');
// Inject counters only in a disposable production build, before JSX compilation.
const components = ['AppFrame', 'TitlebarLeft', 'StatusBar', 'Composer', 'Transcript'];
if (measureRenders) {
  const found = new Set();
  if (dir !== 'build/perf-render') throw Error('Render instrumentation must use its own output folder');
  await build({
    logLevel: 'error',
    build: { outDir: dir, reportCompressedSize: false },
    plugins: [
      {
        name: 'chat-render-counters',
        enforce: 'pre',
        transform(code, id) {
          if (!/\/src\/chat\/(?:app|features\/[^/]+\/components)\/.*\.tsx$/.test(id)) return;
          for (const key of components) {
            const start = code.indexOf('function ' + key + '(');
            if (start < 0) continue;
            const open = code.indexOf(') {', start);
            if (open < 0 || open > start + 400) throw Error('Could not instrument ' + key);
            found.add(key);
            code = code.slice(0, open + 3) + 'if(window.renderCounts)window.renderCounts.' + key + '++;' + code.slice(open + 3);
          }
          return code;
        },
      },
    ],
  });
  assert.equal(found.size, components.length);
}

const server = await preview({ configFile: false, build: { outDir: dir }, preview: { host: '127.0.0.1', port: 0, open: false } });
const url = server.resolvedUrls.local[0];
const browser = await webkit.launch({ executablePath: process.env.PLAYWRIGHT_WEBKIT_EXECUTABLE_PATH });
const results = [];
const tick = '[data-native-chat-prompt-editor]';
async function setup(scenario = {}) {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(12000);
  const requested = new Set();
  if (mode === 'startup')
    page.on('request', (req) => {
      const resource = new URL(req.url());
      if (resource.protocol === 'blob:' || !resource.pathname.endsWith('.js')) return;
      if (resource.origin !== new URL(url).origin) throw Error('External JS request: ' + resource.origin);
      requested.add(resource.pathname.slice(1));
    });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(desktop, { theme: 'light', agent: 'codex' });
  await page.addInitScript((s) => {
    if (s.n) {
      const messages = Array.from({ length: s.n }, (_, i) => ({
        id: 'm' + i,
        role: i % 2 ? 'assistant' : 'user',
        markdown: i % 2 ? '已经完成第 ' + i + ' 项检查。**结果** 正常，相关文件已记录。' : '请确认第 ' + i + ' 项的工作进度',
        timestamp: 1771110000100 + i * 1000,
        agent: 'codex',
      }));
      localStorage.setItem(
        'work:conversations:v1',
        JSON.stringify({ workspacePath: '/alpha', tabs: [{ id: 'tab0', activeAgent: 'codex', messages }], activeTabId: 'tab0' }),
      );
    }
    window.calls = {};
    window.draftWrites = 0;
    window.draftBytes = 0;
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.includes('draft')) {
        window.draftWrites++;
        window.draftBytes += value.length;
      }
      return write.call(this, key, value);
    };
    document.addEventListener('readystatechange', () => {
      if (document.readyState !== 'interactive' || !window.mygo) return;
      const call = window.mygo.callWith;
      window.mygo.callWith = async function (method, args, ...rest) {
        const key = method.replace('AppService.', '');
        window.calls[key] = (window.calls[key] ?? 0) + 1;
        if (['WorkspaceDetails', 'SelectWorkspace', 'Workspace'].includes(key) && s.files !== undefined) {
          const workspace = await call.apply(this, [method, args, ...rest]);
          return {
            ...workspace,
            files: Array.from({ length: key === 'SelectWorkspace' ? 0 : s.files }, (_, i) => 'src/file' + i + '.ts'),
          };
        }
        if (key === 'Chat') {
          window.activeTurn = args[1].listener;
          return await new Promise((r) => {
            window.resolveTurn = () => r({ usage: { tokens: 10, window: 32000 } });
          });
        }
        return await call.apply(this, [method, args, ...rest]);
      };
    });
    const twoFrames = (fn) => requestAnimationFrame(() => requestAnimationFrame(fn));
    const observer = new MutationObserver(() => {
      const editor = document.querySelector('[data-native-chat-prompt-editor]');
      if (!window.editorAt && editor?.isContentEditable && editor.getClientRects().length) {
        window.editorAt = performance.now();
        twoFrames(() => {
          window.readyAt = performance.now();
        });
      }
      if (s.n && !window.lastMessageAt) {
        const row = document.querySelector('[data-native-chat-row-key="m' + (s.n - 1) + '"]');
        if (row?.textContent.includes('结果') && row.getClientRects().length) {
          window.lastMessageAt = performance.now();
          twoFrames(() => {
            window.contentAt = performance.now();
          });
        }
      }
      if (window.editorAt && (!s.n || window.lastMessageAt)) observer.disconnect();
    });
    observer.observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
  }, scenario);

  const waitReady = () =>
    page.waitForFunction((restore) => window.readyAt > 0 && (!restore || window.contentAt > 0), !!scenario.n);
  await page.goto(url);
  await waitReady();
  return {
    page,
    requested,
    waitReady,
    editor: page.locator(tick).first(),
    done: async () => {
      await page.close();
      assert.deepEqual(errors, []);
    },
  };
}
async function startup(files, n) {
  const cold = [],
    warm = [],
    calls = [],
    editor = [],
    restored = [],
    warmRestored = [];
  const manifest = JSON.parse(readFileSync(dir + '/.vite/manifest.json', 'utf8'));
  const staticScripts = initialFiles(manifest);
  const scripts = new Set(staticScripts),
    observed = new Set();
  const total = (paths) => [...paths].reduce((sum, path) => sum + statSync(dir + '/' + path).size, 0);
  for (let i = 0; i < count; i++) {
    const { page, done, requested, waitReady } = await setup({ files, n });
    for (const kind of [cold, warm]) {
      if (kind === warm) {
        requested.clear();
        await page.reload();
        await waitReady();
      }
      const data = await page.evaluate(() => ({
        readyAt: window.readyAt,
        editorAt: window.editorAt,
        contentAt: window.contentAt,
        calls: window.calls,
        scripts: performance
          .getEntriesByType('resource')
          .map((r) => new URL(r.name).pathname.slice(1))
          .filter((path) => path.endsWith('.js')),
      }));
      kind.push(data.readyAt);
      calls.push(data.calls);
      if (kind === cold) editor.push(data.editorAt);
      if (n) (kind === cold ? restored : warmRestored).push(data.contentAt);
      for (const file of [...data.scripts, ...requested]) {
        scripts.add(file);
        observed.add(file);
      }
    }
    await done();
  }
  if (!observed.size) throw Error('No JS requests captured');
  const row = {
    files,
    messages: n,
    freshContext: stats(cold),
    reload: stats(warm),
    editable: stats(editor),
    ...(n ? { content: stats(restored), reloadedContent: stats(warmRestored) } : {}),
    staticJS: total(staticScripts),
    observedJS: total(observed),
    startupJS: total(scripts),
    scripts: [...scripts].sort(),
    firstCalls: calls[0],
  };
  results.push({ ...row, raw: { cold, warm, editor, restored, warmRestored, calls } });
  console.log(row);
  if (row.startupJS > (n ? 2.3 : 1.5) * MiB) process.exitCode = 1;
}
async function find(page, editor, n) {
  await editor.focus();
  const mac = await page.evaluate(() => navigator.platform.includes('Mac'));
  await page.keyboard.press(mac ? 'Meta+f' : 'Control+f');
  const bar = page.locator('[data-native-chat-find-bar]');
  await bar.waitFor();
  const timing = await page.evaluate(async (expected) => {
    const input = document.querySelector('[data-native-chat-find-bar] input');
    const status = document.querySelector('[data-native-chat-find-bar] [aria-live]');
    const rows = () => document.querySelectorAll('[data-native-chat-row-key]').length;
    const before = rows();
    let peak = before;
    const start = performance.now();
    let feedback;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '检查');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    while (performance.now() - start < 10000) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      peak = Math.max(peak, rows());
      if (input.value === '检查' && status.textContent !== '0/0') feedback ??= performance.now() - start;
      if (status.textContent.endsWith('/' + expected) && status.getAttribute('aria-busy') !== 'true')
        return { feedback, complete: performance.now() - start, peak, before, header: status.textContent };
    }
    throw new Error('Unexpected transcript result ' + status.textContent);
  }, n / 2);
  await page.keyboard.press('Escape');
  await bar.waitFor({ state: 'hidden' });
  return timing;
}
async function chat(n) {
  const runs = [];
  const frames = [];
  for (let i = 0; i < count; i++) {
    const { page, editor, done } = await setup({ n });
    const search = await find(page, editor, n);
    await editor.focus();
    const before = await page.evaluate(() => window.draftWrites);
    await page.keyboard.type('test1234567890');
    await page.evaluate(() => new Promise((r) => setTimeout(r, 400)));
    const writes = (await page.evaluate(() => window.draftWrites)) - before;
    await editor.press('Enter');
    await page.waitForFunction(() => !!window.activeTurn);
    const stream = await page.evaluate(
      async (components) => {
        window.renderCounts = Object.fromEntries(components.map((key) => [key, 0]));
        const frames = [],
          costs = [];
        let frame, last;
        const run = (now) => {
          if (last !== undefined) frames.push(now - last);
          last = now;
          frame = requestAnimationFrame(run);
        };
        frame = requestAnimationFrame(run);
        for (let i = 0; i < 100; i++) {
          const t = performance.now();
          for (let j = 0; j < 4; j++) window.activeTurn({ delta: '文字 ' });
          costs.push(performance.now() - t);
          await new Promise((r) => setTimeout(r, 10));
        }
        window.activeTurn({ delta: '检查结束' });
        window.resolveTurn();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        cancelAnimationFrame(frame);
        return { frames, costs, renders: window.renderCounts };
      },
      measureRenders ? components : [],
    );
    await page.getByText('检查结束', { exact: false }).first().waitFor();
    frames.push(...stream.frames);
    runs.push({ ...search, writes, renders: stream.renders, callbacks: stats(stream.costs), frames: stats(stream.frames) });
    await done();
  }
  const metric = (key) => stats(runs.map((r) => r[key]));
  const row = {
    messages: n,
    feedback: metric('feedback'),
    complete: metric('complete'),
    mounted: metric('peak'),
    writes: metric('writes'),
    frameMs: stats(frames),
  };
  if (measureRenders) row.renders = Object.fromEntries(components.map((key) => [key, stats(runs.map((r) => r.renders[key]))]));
  console.log(row);
  results.push({ ...row, runs });
  if (
    n === 1000 &&
    (row.feedback.p95 > 100 || row.complete.p95 > 200 || row.mounted.max > 40 || row.writes.max > 1 || row.frameMs.p95 > 20)
  )
    process.exitCode = 1;
}
try {
  if (mode === 'startup')
    for (const files of option('files', '0,300,30000').split(',').map(Number)) {
      for (const n of option('messages', '0,1000').split(',').map(Number)) {
        if (!Number.isSafeInteger(files) || files < 0 || files > 30000 || !Number.isSafeInteger(n) || n < 0 || n % 2 || n > 5000)
          throw Error('Invalid fixture size');
        await startup(files, n);
      }
    }
  else if (mode === 'chat') for (const n of option('messages', '100,1000,5000').split(',')) await chat(Number(n));
  else throw new Error('Expected startup or chat');
} finally {
  report(measureRenders ? 'renders' : mode, 'Vite production, WebKit with simulated desktop bridge (ms)', results);
  await browser.close();
  await server.close();
}
