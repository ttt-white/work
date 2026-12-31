import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';
function setup() {
  const original = window.mygo.callWith;
  const r = {
    kind: 'acceptance',
    project: '/alpha',
    id: 'dispatch',
    runId: 'abc',
    taskId: 't',
    title: '核对改动',
    detail: '核对首屏',
    when: 1700000000000,
  };
  window.pending = [r, r, { ...r, project: '/beta', id: 'b', kind: 'worker', title: '等待答复' }];
  window.mygo.callWith = async (method, args, opts) => {
    if (method === 'AcceptanceService.Inbox') return structuredClone(window.pending);
    if (method === 'AppService.ListAutomations')
      return {
        automations: [],
        runs: [
          {
            id: 'run',
            name: '自动化出错',
            error: 'exit 1',
            status: 'dispatch_failed',
            completedAt: Date.now(),
            projectPath: '/beta',
            automationId: 'test',
          },
        ],
      };
    return original(method, args, opts);
  };
}
test('活动按项目和时间筛选，双窗口同步已读与稍后提醒，过期事项不得操作', async (t) => {
  const { page, url } = await previewPage(t);
  const other = await page.context().newPage();
  other.setDefaultTimeout(6500);
  const inbox = (p) => p.locator('[data-activity-inbox]');
  const row = (p) => p.locator('[data-activity-inbox-key^="acceptance:"]');
  for (const [p, theme] of [
    [page, 'light'],
    [other, 'dark'],
  ]) {
    await p.addInitScript({
      content:
        '(' + desktop + ')(' + JSON.stringify({ theme, agent: 'codex', leftSidebarView: 'workspaces' }) + ');(' + setup + ')();',
    });
    await p.goto(url);
    await p.locator('[data-app-rail-item="activity"]').click();
    await row(p).waitFor();
    assert.equal(await row(p).count(), 1);
  }
  const filter = async (label, choice) => {
    await inbox(page).getByLabel(label, { exact: true }).click();
    await page.getByRole('menuitemradio', { name: choice, exact: true }).click();
  };
  await filter('按项目筛选活动', '/alpha');
  assert.equal(await inbox(page).locator('[data-activity-inbox-key]').count(), 1);
  await inbox(page).getByLabel('全部标为已读').click();
  await row(other).locator('..').getByLabel('标记为未读').waitFor();
  await row(page).hover();
  await row(page).locator('..').getByLabel('稍后提醒').click();
  await page.getByRole('menuitem', { name: '15 分钟后' }).click();
  await row(other).waitFor({ state: 'hidden' });
  await filter('按状态筛选活动', '稍后提醒');
  await row(page).hover();
  await row(page).locator('..').getByLabel('稍后提醒').click();
  await page.getByRole('menuitem', { name: '立即恢复' }).click();
  await filter('按状态筛选活动', '全部');
  await filter('按项目筛选活动', '全部项目');
  await filter('按时间筛选活动', '今天');
  await inbox(page).getByText('自动化出错').waitFor();
  assert.equal(await row(page).count(), 0);
  await filter('按时间筛选活动', '全部时间');
  await row(page).waitFor();
  await page.evaluate(() => {
    window.pending = [];
  });
  await row(page).click();
  await row(page).waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[data-worker-run]').count(), 0);
});
test('用量排行和项目预算提示', async (t) => {
  const { page, url } = await previewPage(t);
  const init = () => {
    const old = window.mygo.callWith;
    window.mygo.callWith = async (method, ...args) =>
      method === 'AppService.ReadUsageStats'
        ? {
            totals: {
              total: 0,
              input: 0,
              output: 0,
              uncached: 0,
              cacheRead: 0,
              cacheWrite: 0,
              requests: 0,
              records: 0,
              known: {},
              cacheRecords: 0,
              cacheHitRate: -1,
            },
            legacy: { records: 0 },
            groups: [],
            series: [],
            sources: [],
            agents: [],
            models: [],
            projects: [],
            scan: { scanning: false, updatedAt: 0, error: '' },
            start: '2026-12-23',
            end: '2026-12-29',
            grain: 'day',
            timezone: 'UTC',
            undated: 0,
            warning: '',
          }
        : method === 'AppService.ReadUsage'
          ? {
              version: 1,
              revision: 0,
              prices: {},
              budgets: { '/alpha': 1 },
              records: [
                {
                  id: 'one',
                  project: '/alpha',
                  task: 'a',
                  agent: 'pi',
                  model: 'demo',
                  input: 2000000,
                  output: 0,
                  cache: 0,
                  total: 2000000,
                  at: Date.now(),
                  price: { input: 1, cache: 0, output: 0 },
                },
              ],
            }
          : old(method, ...args);
  };
  await page.addInitScript({ content: '(' + desktop + ')({theme:"dark",agent:"codex"});(' + init + ')()' });
  await page.goto(url);
  await page.locator('[data-app-rail-item="activity"]').click();
  await page.getByRole('button', { name: '成本与用量' }).click();
  await page.getByRole('button', { name: '单价与预算', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText(/本月已达预算/).waitFor();
  await dialog.getByText('2.000000', { exact: true }).waitFor();
});
