import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from './support/desktop.mjs';
import { previewPage } from './support/preview.mjs';

function setup() {
  const old = window.mygo.callWith;
  window.usageCalls = [];
  window.usageMode = 'ready';
  const totals = {
    total: 150000,
    input: 120000,
    uncached: 20000,
    output: 30000,
    cacheRead: 100000,
    cacheWrite: 0,
    requests: 0,
    records: 2,
    known: { total: 2, input: 2, uncached: 2, output: 2, cacheRead: 2, cacheWrite: 2 },
    cacheRecords: 2,
    cacheHitRate: 83.333,
  };
  window.mygo.callWith = async (method, args, opts) => {
    if (method === 'AppService.RefreshUsageSources') {
      window.usageCalls.push(['scan']);
      return { scanning: false, updatedAt: Date.now(), error: '' };
    }
    if (method === 'AppService.ReadUsageStats') {
      const [q] = args;
      window.usageCalls.push(['read', structuredClone(q)]);
      if (window.usageMode === 'error') throw Error('假数据库无法读取');
      if (window.usageMode === 'delay')
        await new Promise((resolve) => {
          window.finishUsage = resolve;
        });
      const empty = window.usageMode === 'empty';
      const keys = window.usageMany
        ? Array.from({ length: 19 }, (_, i) => (q.group === 'project' ? '/project-' + i : 'agent-' + i))
        : q.group === 'source'
          ? ['local', 'work']
          : q.group === 'model'
            ? ['demo', '=unsafe']
            : q.group === 'tokenType'
              ? ['uncached', 'cacheRead']
              : ['pi', 'claude'];
      const data = {
        totals: empty ? { ...totals, total: 0, records: 0, known: {}, cacheHitRate: -1 } : totals,
        legacy: { ...totals, total: 99, records: 1 },
        groups: empty
          ? []
          : keys.map((key, i) => ({ key, totals: { ...totals, total: i ? 50000 : 100000 }, share: i ? 33.333 : 66.667 })),
        series: Array.from({ length: 7 }, (_, i) => ({
          date: '2026-12-' + (23 + i),
          total: 150000,
          values: Object.fromEntries(
            keys.map((key, index) => [key, window.usageMany ? Math.round(150000 / keys.length) : index ? 50000 : 100000]),
          ),
        })),
        sources: [
          { agent: 'pi', label: 'Pi', status: 'ready', detail: '已接入本机历史', files: 2, records: 2 },
          { agent: 'cursor', label: 'Cursor', status: 'unsupported', detail: '历史格式尚无可验证的解析器', files: 1, records: 0 },
          { agent: 'hermes', label: 'Hermes', status: 'no-history', detail: '未发现本机历史记录', files: 0, records: 0 },
        ],
        scan: { scanning: false, updatedAt: Date.now(), error: '' },
        agents: ['pi', 'claude'],
        models: ['demo', '=unsafe'],
        projects: ['/alpha', '/beta'],
        start: q.start || '2026-12-23',
        end: q.end || '2026-12-29',
        grain: 'day',
        timezone: 'Asia/Shanghai',
        undated: 1,
        warning: '',
      };
      return structuredClone(data);
    }
    if (method === 'AppService.ExportMetrics') {
      window.usageCalls.push(['export', ...args]);
      return true;
    }
    return old(method, args, opts);
  };
}
async function openUsage(t, theme = 'light') {
  const { page, url } = await previewPage(t);
  await page.addInitScript({ content: '(' + desktop + ')(' + JSON.stringify({ theme, agent: 'codex' }) + ');(' + setup + ')()' });
  await page.goto(url);
  await page.locator('[data-app-rail-item="activity"]').click();
  await page.getByRole('button', { name: '成本与用量', exact: true }).click();
  await page.getByRole('tab', { name: '用量', exact: true }).waitFor();
  const pane = page.locator('#agent-usage');
  return { page, pane };
}
async function choose(page, pane, label, option) {
  await pane.getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}
test('活动入口打开用量 Tab，筛选、真实请求未知与 CSV 导出', async (t) => {
  const { page, pane } = await openUsage(t);
  await pane.getByRole('table', { name: '用量排行' }).waitFor();
  assert.equal(await page.getByRole('tab', { name: '用量', exact: true }).getAttribute('aria-selected'), 'true');
  const initial = await page.evaluate(() => window.usageCalls.filter(([name]) => name === 'read')[0][1]);
  assert.equal(initial.period, '7');
  await pane.getByText('83.3%', { exact: true }).waitFor();
  const request = pane.getByLabel('用量指标').locator('> div').filter({ hasText: '模型请求' });
  assert.match(await request.innerText(), /未知/);
  await pane.getByText('格式暂不支持', { exact: true }).waitFor();
  await pane.getByText('无本机历史', { exact: true }).waitFor();
  await choose(page, pane, '用量智能体', 'Pi');
  await choose(page, pane, '用量模型', 'demo');
  await choose(page, pane, '用量项目', '/alpha');
  await choose(page, pane, '用量来源', '本机历史');
  await choose(page, pane, '用量分组', '模型');
  await pane.getByRole('button', { name: '导出 CSV', exact: true }).click();
  await pane.getByText('CSV 已导出', { exact: true }).waitFor();
  const calls = await page.evaluate(() => window.usageCalls);
  const last = calls.filter(([name]) => name === 'read').at(-1)[1];
  assert.deepEqual([last.agent, last.model, last.project, last.source, last.group], ['pi', 'demo', '/alpha', 'local', 'model']);
  const csv = calls.find(([name]) => name === 'export')[2];
  assert.match(csv, /实际请求数/);
  assert.match(csv, /未知/);
  assert.match(csv, /'=unsafe/);
  assert.match(csv, /Asia\/Shanghai/);
  await pane.getByText('自定义', { exact: true }).click();
  await pane.getByLabel('用量开始日期').fill('2026-12-01');
  await pane.getByLabel('用量结束日期').fill('2026-12-10');
  await pane.getByText(/2026-12-01 — 2026-12-10/).waitFor();
  const scansBefore = await page.evaluate(() => window.usageCalls.filter(([name]) => name === 'scan').length);
  await page.getByRole('tab', { name: '管理', exact: true }).click();
  await pane.waitFor({ state: 'hidden' });
  await page.getByRole('tab', { name: '用量', exact: true }).click();
  await pane.getByRole('table', { name: '用量排行' }).waitFor();
  assert.equal(await pane.getByRole('combobox', { name: '用量智能体', exact: true }).innerText(), 'Pi');
  assert.equal(await pane.getByLabel('用量开始日期').inputValue(), '2026-12-01');
  assert.equal(await page.evaluate(() => window.usageCalls.filter(([name]) => name === 'scan').length), scansBefore);
});
test('用量加载错误可重试，空结果明确显示来源状态', async (t) => {
  const { page, pane } = await openUsage(t);
  await pane.getByRole('table', { name: '用量排行' }).waitFor();
  await page.evaluate(() => {
    window.usageMode = 'error';
  });
  await pane.getByRole('button', { name: '刷新用量', exact: true }).click();
  await pane.getByRole('alert').filter({ hasText: '假数据库无法读取' }).waitFor();
  await page.evaluate(() => {
    window.usageMode = 'empty';
  });
  await pane.getByRole('button', { name: '重试', exact: true }).click();
  await pane.getByText(/当前范围暂无可统计用量/).waitFor();
  await pane.getByText('无本机历史', { exact: true }).waitFor();
});
test('用量界面适配深浅主题和窄窗口', async (t) => {
  for (const theme of ['light', 'dark']) {
    const { page, pane } = await openUsage(t, theme);
    await pane.getByRole('table', { name: '用量排行' }).waitFor();
    await page.screenshot({ path: '/tmp/work-usage-' + theme + '.png' });
    await page.setViewportSize({ width: 760, height: 900 });
    const dimensions = await pane.evaluate((el) => ({ width: el.clientWidth, scroll: el.scrollWidth }));
    assert.ok(dimensions.scroll <= dimensions.width + 1, JSON.stringify(dimensions));
    await page.screenshot({ path: '/tmp/work-usage-' + theme + '-narrow.png' });
  }
});

test('切换日期保留布局，柱状图悬浮及键盘聚焦显示当前时间段明细', async (t) => {
  const { page, pane } = await openUsage(t);
  await pane.getByRole('table', { name: '用量排行' }).waitFor();
  const metrics = pane.getByLabel('用量指标');
  const before = await metrics.boundingBox();
  await page.evaluate(() => {
    window.usageMode = 'delay';
  });
  await pane.getByText('近 30 天', { exact: true }).click();
  await page.waitForFunction(() => typeof window.finishUsage === 'function');
  const during = await metrics.boundingBox();
  assert.equal(during.y, before.y);
  assert.equal(during.height, before.height);
  assert.equal(await pane.getByText('正在更新筛选结果，暂时保留上次统计…', { exact: true }).count(), 0);
  assert.equal(await pane.getByRole('button', { name: '导出 CSV', exact: true }).isDisabled(), true);
  await page.evaluate(() => {
    window.usageMode = 'ready';
    window.finishUsage();
  });
  await page.waitForFunction(() => document.querySelector('#agent-usage')?.getAttribute('aria-busy') === 'false');
  assert.equal((await metrics.boundingBox()).y, before.y);
  const bars = pane.locator('[data-usage-bar]');
  await bars.nth(0).hover();
  const tooltip = page.locator('[data-usage-tooltip][data-positioned]');
  await tooltip.waitFor();
  assert.match(await tooltip.innerText(), /2026-12-23/);
  assert.match(await tooltip.innerText(), /150,000 Token/);
  assert.match(await tooltip.innerText(), /Pi[\s\S]*100,000/);
  assert.match(await tooltip.innerText(), /Claude[\s\S]*50,000/);
  await bars.nth(1).hover();
  await tooltip.filter({ hasText: '2026-12-24' }).waitFor();
  assert.equal(await tooltip.count(), 1);
  await page.screenshot({ path: '/tmp/work-usage-tooltip.png' });
  await page.mouse.move(0, 0);
  await tooltip.waitFor({ state: 'hidden' });
  await bars.nth(2).focus();
  await tooltip.filter({ hasText: '2026-12-25' }).waitFor();
  await page.keyboard.press('Escape');
  await tooltip.waitFor({ state: 'hidden' });
  await page.getByRole('tab', { name: '用量', exact: true }).waitFor();
});

test('同图 19 个智能体或项目使用不同彩色，切换 Tab 保留状态且不重复扫描', async (t) => {
  for (const theme of ['light', 'dark']) {
    const { page, pane } = await openUsage(t, theme);
    await pane.getByRole('table', { name: '用量排行' }).waitFor();
    await page.evaluate(() => {
      window.usageMany = true;
    });
    await pane.getByRole('button', { name: '刷新用量', exact: true }).click();
    await pane.locator('[data-usage-series]').nth(18).waitFor({ state: 'attached' });
    for (const dimension of ['智能体', '项目']) {
      if (dimension === '项目') await choose(page, pane, '用量分组', dimension);
      const colors = await pane
        .locator('[data-usage-series]')
        .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).fill));
      assert.equal(colors.length, 19);
      assert.equal(new Set(colors).size, 19);
      assert.ok(colors.every((color) => !['rgb(0, 0, 0)', 'rgb(255, 255, 255)', 'none'].includes(color)));
      await pane.getByRole('group', { name: /Token 用量趋势/ }).scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await pane
        .getByRole('group', { name: /Token 用量趋势/ })
        .locator('..')
        .screenshot({
          path: '/tmp/work-usage-color-' + (dimension === '项目' ? 'projects' : 'agents') + '-' + theme + '.png',
        });
    }
    const scans = await page.evaluate(() => window.usageCalls.filter(([name]) => name === 'scan').length);
    const durations = [];
    for (let i = 0; i < 8; i++) {
      const elapsed = await page.evaluate(async () => {
        const begin = performance.now();
        const tabs = [...document.querySelectorAll('[role=tab]')];
        tabs.find((el) => el.textContent === '管理').click();
        await new Promise(requestAnimationFrame);
        tabs.find((el) => el.textContent === '用量').click();
        await new Promise(requestAnimationFrame);
        return performance.now() - begin;
      });
      durations.push(elapsed);
    }
    assert.equal(await page.evaluate(() => window.usageCalls.filter(([name]) => name === 'scan').length), scans);
    t.diagnostic('8 次 Tab 往返（含两帧）: ' + durations.map((ms) => ms.toFixed(1)).join(', ') + ' ms');
  }
});
