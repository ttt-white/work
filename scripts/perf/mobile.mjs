import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, webkit } from 'playwright';
import { fixture } from '../../tests/browser/support/mobile.mjs';
import { treeDigest } from './fingerprint.mjs';
import { option, report, samples, stats } from './report.mjs';

const engines = { webkit, chromium };
const count = samples(5);
const encoding = option('encoding', 'identity');
if (!['identity', 'br', 'gzip'].includes(encoding)) throw Error('Invalid --encoding');
process.env.WORK_MOBILE_TEST_ENCODING = encoding;
const idle = Number(option('idle', '65'));
const projects = Number(option('projects', String(count)));
const selected = option('engines', 'webkit,chromium').split(',');
if (
  selected.some((name) => !Object.hasOwn(engines, name)) ||
  !Number.isSafeInteger(idle) ||
  idle < 0 ||
  idle > 180 ||
  !Number.isSafeInteger(projects) ||
  projects < 0
)
  throw Error('Invalid mobile benchmark options');
if (process.platform === 'win32') throw Error('The local mobile test host requires a Unix shell');
const site = process.env.WORK_MOBILE_TEST_SITE || 'build/mobile/site';
const siteDigest = treeDigest(site);

// Instrument the worker boundary, not payloads. Never store pairing material,
// command text or conversation content in the performance report.
function instrument() {
  const calls = {};
  const outstanding = new Set();
  const profile = (window.mobileProfile = { calls, opened: 0, details: 0, peakSubscriptions: 0 });
  const observe = new MutationObserver(() => {
    if (
      !profile.interactiveMs &&
      [...document.querySelectorAll('button')].some((b) => !b.disabled && b.textContent === '请求连接')
    )
      profile.interactiveMs = performance.now();
    if (
      profile.selection &&
      document.querySelector('input[aria-label="筛选项目"]') &&
      document.querySelector('.grouped button.row:not(:disabled)')
    ) {
      profile.pickerMs = performance.now() - profile.selection;
      profile.opened++;
      profile.selection = 0;
    }
  });
  observe.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
  window.Worker = class extends Worker {
    constructor(...args) {
      super(...args);
      profile.workerStartMs = performance.now();
      this.addEventListener('message', ({ data }) => {
        outstanding.delete(data.id);
        if (data.id === 0) profile.workerReadyMs = performance.now();
        if (data.id === profile.detailsId) profile.details++;
      });
    }
    postMessage(message, ...rest) {
      if (message?.cancel) outstanding.delete(message.id);
      const req = message?.request;
      if (req) {
        const method = req.method || req.action;
        calls[method] = (calls[method] ?? 0) + 1;
        if (method === 'watchTaskStates') {
          outstanding.add(message.id);
          profile.peakSubscriptions = Math.max(profile.peakSubscriptions, outstanding.size);
        }
        if (method === 'selectWorkspace' && req.args[0] === '') profile.selection = performance.now();
        if (method === 'workspaceDetails') profile.detailsId = message.id;
      }
      return super.postMessage(message, ...rest);
    }
  };
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
async function measureHidden(page, seconds, panel) {
  await page
    .getByRole('button', { name: /手机工作区/ })
    .first()
    .click();
  await button(page, '终端').click();
  await button(page, '新建终端').click();
  await page.getByLabel('终端命令').fill('sleep 1; printf "RETURN_%s\\n" "$((21*2))"');
  await button(page, '执行').click();
  await button(page, 'AI 对话').click();
  await page.getByLabel('消息', { exact: true }).fill('检查后台读取');
  await button(page, '发送消息').click();
  await page.locator('[data-mobile-answer]').filter({ hasText: '正在处理' }).waitFor();
  if (panel === 'terminal') await button(page, '终端').click();
  const before = await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    return { ...window.mobileProfile.calls };
  });
  const keys = ['status', 'readTurn', 'terminalOutput', 'watchTaskStates', 'tasks'];
  for (const key of keys) assert.ok(before[key] > 0, 'Missing foreground sample ' + key);
  await delay(seconds * 1000);
  const after = await page.evaluate(() => {
    const prior = { ...window.mobileProfile.calls };
    delete document.hidden;
    delete document.visibilityState;
    document.dispatchEvent(new Event('visibilitychange'));
    return prior;
  });
  const calls = Object.fromEntries(keys.map((key) => [key, after[key] - before[key]]));
  for (const key of keys.slice(1)) assert.equal(calls[key], 0, 'Background read: ' + key);
  if (panel === 'terminal') await button(page, 'AI 对话').click();
  await page.locator('[data-mobile-answer]').filter({ hasText: '正在处理，已完成测试。' }).waitFor();
  await button(page, '终端').click();
  await page.locator('.xterm-rows').getByText('RETURN_42', { exact: false }).first().waitFor();
  const writes = await page.evaluate(() => [window.mobileProfile.calls.startTurn, window.mobileProfile.calls.terminalWrite]);
  assert.deepEqual(writes, [1, 1]);
  await button(page, '切换项目').click();
  return { panel, seconds, requests: calls.status, calls, resumed: true };
}

// Compare the same picker, worker, TLS connection and 10,000-file repository.
// Only the host's initial selection handler changes. Include RPC transfer,
// deserialization and rendering through the first enabled project button.
async function measurePicker(host, page) {
  await host.act('largeProject');
  const runs = { fullWorkspace: [], lightWorkspace: [] };
  for (let i = 0; i < projects; i++) {
    const phases = Object.keys(runs);
    if (i % 2) phases.reverse();
    for (const phase of phases) {
      await button(page, '返回').click();
      await host.act(phase);
      const previous = await page.evaluate(() => ({
        opened: window.mobileProfile.opened,
        details: window.mobileProfile.details,
      }));
      await page
        .getByRole('button', { name: /办公室 Mac/ })
        .first()
        .click();
      await page.waitForFunction(
        ({ opened, details }) => window.mobileProfile.opened > opened && window.mobileProfile.details > details,
        previous,
      );
      runs[phase].push(await page.evaluate(() => window.mobileProfile.pickerMs));
    }
  }
  const full = stats(runs.fullWorkspace),
    light = stats(runs.lightWorkspace);
  return { files: 10000, full, light, reductionPercent: +((1 - light.p50 / full.p50) * 100).toFixed(2), raw: runs };
}
async function run(browser, remaining) {
  const cleanups = [];
  try {
    const host = await fixture({ after: (fn) => cleanups.push(fn) });
    const context = await browser.newContext({
      locale: 'zh-CN',
      isMobile: true,
      hasTouch: true,
      viewport: { width: 390, height: 844 },
      ignoreHTTPSErrors: true,
    });
    cleanups.push(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    const errors = [];
    const resources = new Set();
    page.on('response', (response) => {
      const path = new URL(response.url()).pathname;
      if (!/\.(js|css|wasm)$/.test(path)) return;
      const headers = response.headers();
      const actual = headers['content-encoding'] ?? 'identity';
      if (actual !== encoding) errors.push(path + ' ' + response.status() + ': expected ' + encoding + ', got ' + actual);
      if (path.endsWith('.wasm') && headers['content-type'] !== 'application/wasm') errors.push('Unexpected WASM type ' + path);
      resources.add(path);
    });
    page.on('pageerror', (e) => errors.push(e.name));
    await page.addInitScript(instrument);
    const entry = host.url + '#pair=' + (await host.read('invite')).split('#')[1];
    const start = performance.now();
    await page.goto(entry).catch(() => {
      throw Error('Failed to load the mobile fixture');
    });
    const requestButton = button(page, '请求连接');
    await requestButton.waitFor();
    const request = performance.now();
    await requestButton.click();
    await page.getByText('请在电脑上确认').waitFor();
    const [startupRequests, startupBytes] = (await host.act('staticTraffic')).split(' ').map(Number);
    assert.ok(startupBytes > 0 && startupRequests > 0);
    assert.ok([...resources].some((path) => path.endsWith('.wasm')));
    assert.ok(![...resources].some((path) => /\/(workbench|markdown|jsQR)-/.test(path)), 'Lazy asset requested before pairing');
    let approved = false;
    for (let i = 0; i < 60 && !approved; i++) approved = (await host.act('approve')) !== 'waiting';
    assert.ok(approved, 'No pairing request reached the test host');
    const confirmed = performance.now();
    await page.getByLabel('筛选项目').waitFor();
    const end = performance.now();
    const { workerStartMs, workerReadyMs, interactiveMs } = await page.evaluate(() => window.mobileProfile);
    const result = {
      bootMs: request - start,
      interactiveMs,
      workerStartMs,
      workerReadyMs,
      startupRequests,
      startupBytes,
      requestMs: end - request,
      afterApprovalMs: end - confirmed,
      firstConnectionMs: end - start,
    };
    // Simulate locking the phone from each panel separately. A hidden terminal
    // under a chat tab alone cannot prove that a foreground terminal pauses.
    if (remaining === 2 && idle) result.terminalBackground = await measureHidden(page, idle, 'terminal');
    if (remaining === 1 && idle) result.background = await measureHidden(page, idle, 'chat');
    if (remaining === 1 && projects) result.project = await measurePicker(host, page);
    result.peakSubscriptions = await page.evaluate(() => window.mobileProfile.peakSubscriptions);
    assert.equal(result.peakSubscriptions, 1, 'Expected one foreground task subscription');
    assert.deepEqual(errors, []);
    return result;
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
}
const results = [];
try {
  for (const name of selected) {
    const browser = await engines[name].launch();
    const browserVersion = browser.version();
    const raw = [];
    try {
      for (let i = 0; i < count; i++) {
        const sample = await run(browser, count - i);
        raw.push(sample);
        console.log(name, i + 1, sample);
      }
    } finally {
      await browser.close();
    }
    const metrics = Object.fromEntries(
      Object.keys(raw[0])
        .filter((key) => typeof raw[0][key] === 'number')
        .map((key) => [key, stats(raw.map((r) => r[key]))]),
    );
    const project = raw.at(-1)?.project;
    const targets = {
      bootP50: metrics.bootMs.p50 <= (name === 'webkit' ? 250 : 220),
      projectP50: project ? project.reductionPercent >= 40 : null,
    };
    // The repository may change while a long benchmark runs. Identify the
    // actual static build under test and reject mixed samples from a rebuild.
    assert.equal(treeDigest(site), siteDigest, 'Mobile site changed during measurement');
    results.push({
      name,
      browserVersion,
      siteDigest,
      ...metrics,
      background: raw.at(-1)?.background,
      terminalBackground: raw.at(-2)?.terminalBackground,
      project,
      targets,
      raw,
    });
    console.log(name, metrics, targets);
    if (process.argv.includes('--enforce') && Object.values(targets).includes(false)) process.exitCode = 1;
  }
} finally {
  report(
    encoding === 'identity' ? 'mobile' : 'mobile-' + encoding,
    'Fresh mobile profile, local TLS, real worker, loopback pairing, automatic approval, simulated document visibility, static response bodies (' +
      encoding +
      '). Times in ms.',
    results,
  );
}
