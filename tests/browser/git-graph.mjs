import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from './support/desktop.mjs';
import { previewPage } from './support/preview.mjs';

const oid = (n) => n.toString(16).padStart(8, '0') + 'a'.repeat(32);
const commits = Array.from({ length: 120 }, (_, i) => ({
  hash: oid(120 - i),
  parents: i < 119 ? [oid(119 - i)] : [],
  author: 'Alice',
  authorEmail: 'alice@example.invalid',
  time: 1798406400 - i * 86400,
  refs: i === 0 ? [{ id: 'refs/heads/main', name: 'main', revision: oid(120) }, { id: 'refs/tags/v0.3.0', name: 'v0.3.0', revision: oid(120) }] : [],
  subject: i === 77 ? 'unique-range-search-result' : 'fixture commit ' + i,
  message: i === 77 ? 'unique-range-search-result details' : 'fixture commit ' + i,
}));
const files = Array.from({ length: 1146 }, (_, i) => ({
  path: 'folder' + Math.floor(i / 200) + '/file' + String(i).padStart(4, '0') + '.ts',
  oldPath: i === 3 ? 'folder0/previous-name.ts' : '',
  status: i === 4 ? 'renamed' : 'modified',
  staged: false,
  added: i + 2,
  removed: i + 1,
}));
const refs = [
  { id: 'refs/heads/main', name: 'main', revision: oid(120) },
  { id: 'refs/remotes/origin/main', name: 'origin/main', revision: oid(120) },
  { id: 'refs/tags/v0.2.0', name: 'v0.2.0', revision: oid(80) },
  { id: 'refs/tags/v0.3.0', name: 'v0.3.0', revision: oid(120) },
];

async function openGraph(page, width = 1280) {
  await page.setViewportSize({ width, height: 900 });
  await page.locator('[data-activity-item-id="changes"]').click();
  await page.getByRole('button', { name: '更多源代码管理操作' }).click();
  await page.getByRole('menuitem', { name: '图谱', exact: true }).click();
  const graph = page.locator('[data-git-view="graph"]');
  await graph.getByRole('listbox', { name: '提交历史' }).waitFor();
  return graph;
}

test('Git graph search, range comparison, persistent review and adaptive layout', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme: 'light', agent: 'codex', leftSidebarView: 'workspaces' });
  await page.goto(url);
  await page.evaluate(({ commits, refs, files }) => {
    const original = window.mygo.callWith;
    window.graphCalls = [];
    window.mygo.callWith = async (method, args, options) => {
      const name = method.replace('AppService.', '');
      if (/GitHistory|CompareGit|CommitFiles|ReadCompared|GitCommitReferences|LocateGit|GitGraphSync|GitFileHistory|PreviewGitGraphAction|ApplyGitGraphAction|GitTagDetails|GitRebaseRange|GitStashes|GitReflog|GitBisectStatus/.test(name)) {
        window.graphCalls.push([name, ...args]);
        if (name === 'GitHistory') return { items: commits.slice(args[1].offset, args[1].offset + 50), more: args[1].offset + 50 < commits.length, token: 'pinned', head: commits[0].hash, currentRef: 'refs/heads/main', upstream: 'refs/remotes/origin/main', resolvedRefs: [], historyChanged: false, graphVersion: 1 };
        if (name === 'GitHistoryRefs') return refs.filter((ref) => ref.id.toLowerCase().includes(args[1].toLowerCase()));
        if (name === 'CommitFiles') return files;
        if (name === 'CompareGitCommits') return { left: commits[80].hash, right: commits[0].hash, base: commits[80].hash, mergeBase: commits[80].hash, entries: files.slice(0, 3), added: 12, removed: 4 };
        if (name === 'ReadComparedFileDiff' || name === 'ReadCommitFileDiff') return { kind: 'text', original: 'before\n', modified: 'after\n', originalMode: '100644', modifiedMode: '100644' };
        if (name === 'GitCommitReferences') return refs.filter((ref) => ref.revision === args[1]);
        if (name === 'LocateGitCommit') { const index = commits.findIndex((row) => row.hash === args[1]); return { offset: index, children: index ? [commits[index - 1].hash] : [], historyChanged: false }; }
        if (name === 'GitGraphSync') return { outgoing: [commits[0].hash], incoming: [commits[1].hash] };
        if (name === 'SearchGitHistory') {
          await new Promise((resolve) => setTimeout(resolve, args[2].text.includes('slow') ? 400 : 10));
          const found = commits.filter((row) => (!args[2].text || (row.message + row.hash).includes(args[2].text)) && (!args[2].author || row.author.toLowerCase().includes(args[2].author.toLowerCase())));
          return { items: found.slice(args[1].offset, args[1].offset + 50), total: found.length, historyChanged: false };
        }
        if (name === 'PreviewGitGraphAction') return { token: 'preview-token', summary: 'create tag ' + args[1].name, details: [], recovery: '' };
        if (name === 'ApplyGitGraphAction') return { workspace: { path: '/alpha', recent: [{ path: '/alpha', name: 'alpha', branch: 'main' }], branch: 'main', detached: false, branches: [], files: [], changes: [], gitWarning: '' }, outcome: 'landed', message: '' };
        if (name === 'GitFileHistory') return { items: [{ commit: commits[0], path: 'folder0/file0000.ts', oldPath: '', status: 'M' }], more: false };
        if (name === 'GitTagDetails') return { hash: commits[0].hash, annotated: false, author: '', time: 0, message: '' };
        if (name === 'GitRebaseRange') return [commits[2], commits[1], commits[0]].map((row) => ({ hash: row.hash, action: 'pick', message: row.subject }));
        if (name === 'GitStashes' || name === 'GitReflog') return { items: [], more: false };
        if (name === 'GitBisectStatus') return { active: false, current: '', firstBad: '', log: '' };
      }
      return original(method, args, options);
    };
  }, { commits, refs, files });

  const graph = await openGraph(page, 1280);
  const fileRows = graph.locator('[data-testid="git-history-commit-file"]');
  await fileRows.first().waitFor();
  assert.ok(await fileRows.count() < 100, 'file list should be virtualized');
  assert.equal(await graph.locator('[data-graph-layout="bottom"]').count(), 1);
  assert.equal(await graph.evaluate((el) => {
    const list = el.querySelector('[role="listbox"]');
    return list.scrollWidth - list.clientWidth;
  }), 0);

  const search = graph.getByRole('searchbox', { name: '搜索提交、作者、哈希' });
  await search.fill('unique-range-search-result');
  await graph.getByText('1 / 1 个匹配').waitFor();
  assert.equal(await graph.locator('[data-graph-hash]').count(), 1);
  await search.fill('slow');
  await search.fill('unique-range-search-result');
  await graph.getByText('1 / 1 个匹配').waitFor();
  await page.waitForTimeout(450);
  assert.equal(await graph.locator('[data-graph-hash]').count(), 1, 'stale search results must not replace the latest query');
  await search.fill('');
  await graph.getByRole('listbox', { name: '提交历史' }).waitFor();

  const review = graph.getByRole('checkbox', { name: /已审阅 folder/ }).first();
  await review.check();
  await graph.getByText('已审阅 1/1146').waitFor();
  assert.equal(await page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith('work.git-graph.review:'))), true);

  await graph.getByRole('button', { name: '比较版本' }).click();
  const comparison = page.locator('[data-graph-comparison]');
  await comparison.getByText('实际起点', { exact: false }).waitFor();
  await comparison.getByRole('combobox', { name: '比较终点' }).click();
  await page.getByRole('option', { name: /v0\.2\.0/ }).click();
  await page.waitForFunction(() => window.graphCalls.filter(([method]) => method === 'CompareGitCommits').length >= 2);
  await comparison.getByRole('button', { name: '交换左右版本' }).click();
  try {
    await page.waitForFunction(() => window.graphCalls.filter(([method]) => method === 'CompareGitCommits').length >= 3);
  } catch (error) {
    t.diagnostic('Comparison calls after swap: ' + JSON.stringify(await page.evaluate(() => window.graphCalls.filter(([method]) => method === 'CompareGitCommits'))));
    throw error;
  }
  await comparison.getByRole('button', { name: '直接比较', exact: true }).click();
  const compareFiles = comparison.locator('[data-graph-files]');
  await compareFiles.waitFor();
  await compareFiles.getByRole('checkbox', { name: /已审阅/ }).first().check();
  assert.ok(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('work.git-graph.review:')).length >= 2));
  await comparison.getByRole('button', { name: '退出比较' }).click();

  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.waitForFunction(() => document.querySelector('[data-git-view="graph"] [data-graph-layout="right"]'));
  const separator = graph.getByRole('separator', { name: '调整提交详情大小' });
  await separator.dblclick();
  assert.equal(await separator.getAttribute('aria-valuenow'), '320');

  await graph.getByRole('button', { name: '更多图谱操作' }).click();
  await page.getByRole('button', { name: '高级 Git 管理' }).click();
  const manage = page.getByRole('dialog');
  await manage.getByRole('button', { name: '标签', exact: true }).click();
  await manage.getByRole('textbox', { name: '标签名称' }).fill('v0.4.0');
  await manage.getByRole('button', { name: '预览创建标签' }).click();
  await manage.getByText('create tag v0.4.0').waitFor();
  await manage.getByRole('button', { name: '返回修改' }).click();
  await manage.getByRole('button', { name: '关闭' }).click();
  assert.equal(await page.evaluate(() => window.graphCalls.some(([method]) => method === 'ApplyGitGraphAction')), false, 'a cancelled preview must not write Git');
});

