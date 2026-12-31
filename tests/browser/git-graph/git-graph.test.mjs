import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

const oid = (n) => n.toString(16).padStart(8, '0') + 'a'.repeat(32);
const commits = Array.from({ length: 120 }, (_, i) => ({
  hash: oid(120 - i),
  parents: i < 119 ? [oid(119 - i)] : [],
  author: 'Alice',
  authorEmail: 'alice@example.invalid',
  time: 1798406400 - i * 86400,
  refs:
    i === 0
      ? [
          { id: 'refs/heads/main', name: 'main', revision: oid(120) },
          { id: 'refs/tags/v0.3.0', name: 'v0.3.0', revision: oid(120) },
        ]
      : [],
  subject: i === 77 ? 'unique-range-search-result' : 'fixture commit ' + i,
  message: i === 77 ? 'unique-range-search-result details' : 'fixture commit ' + i,
}));
const files = Array.from({ length: 1146 }, (_, i) => ({
  path: 'folder' + Math.floor(i / 200) + '/file' + String(i).padStart(4, '0') + '.ts',
  oldPath: i === 3 ? 'folder0/previous-name.ts' : '',
  status: i === 3 ? 'renamed' : 'modified',
  staged: false,
  added: i + 2,
  removed: i + 1,
}));
const refs = [
  { id: 'refs/heads/main', name: 'main', revision: oid(120) },
  { id: 'refs/remotes/origin/main', name: 'origin/main', revision: oid(120) },
  { id: 'refs/tags/v0.2.0', name: 'v0.2.0', revision: oid(80) },
  { id: 'refs/tags/v0.3.0', name: 'v0.3.0', revision: oid(120) },
  { id: 'refs/heads/topic/a', name: 'topic/a', revision: oid(110) },
  { id: 'refs/heads/topic/b', name: 'topic/b', revision: oid(105) },
  { id: 'refs/heads/other', name: 'other', revision: oid(90) },
];

async function openGraph(page, width = 1280) {
  await page.setViewportSize({ width, height: 900 });
  await page.locator('[data-activity-item-id="changes"]').click();
  await page.getByRole('button', { name: '更多源代码管理操作' }).click();
  await page.getByRole('menuitem', { name: '图谱', exact: true }).click();
  const graph = page.locator('[data-git-view="graph"]:visible').first();
  await graph.getByRole('listbox', { name: '提交历史' }).waitFor();
  return graph;
}

async function graphPage(t, graphRefs = refs) {
  const { page, url } = await previewPage(t);
  await page.addInitScript({
    content:
      '(' +
      desktop +
      ')(' +
      JSON.stringify({ theme: 'light', agent: 'codex', leftSidebarView: 'workspaces' }) +
      ');(' +
      graphDesktop +
      ')(' +
      JSON.stringify({ commits, refs: graphRefs, files }) +
      ');',
  });
  await page.goto(url);
  function graphDesktop({ commits, refs, files }) {
    const original = window.mygo.callWith;
    window.graphCalls = [];
    window.mygo.callWith = async (method, args, options) => {
      const name = method.replace('AppService.', '');
      if (
        /GitHistory|CompareGit|CommitFiles|ReadCompared|ReadCommitFileDiff|GitCommitReferences|LocateGit|GitGraphSync|GitFileHistory|PreviewGitGraphAction|ApplyGitGraphAction|GitTagDetails|GitRebaseRange|GitStashes|GitReflog|GitBisectStatus/.test(
          name,
        )
      ) {
        window.graphCalls.push([name, ...args]);
        if (name === 'GitHistory')
          return {
            items: commits.slice(args[1].offset, args[1].offset + 50),
            more: args[1].offset + 50 < commits.length,
            token: 'pinned',
            head: commits[0].hash,
            currentRef: 'refs/heads/main',
            upstream: 'refs/remotes/origin/main',
            resolvedRefs: [],
            historyChanged: false,
            graphVersion: 5,
          };
        if (name === 'GitHistoryRefs') return refs.filter((ref) => ref.id.toLowerCase().includes(args[1].toLowerCase()));
        if (name === 'CommitFiles') return files;
        if (name === 'CompareGitCommits')
          return {
            left: args[1],
            right: args[2],
            base: args[3] ? refs[2].revision : args[1],
            mergeBase: refs[2].revision,
            entries: args[1] === args[2] ? [] : files.slice(0, 3),
            added: 12,
            removed: 4,
          };
        if (name === 'ReadComparedFileDiff' || name === 'ReadCommitFileDiff')
          return { kind: 'text', original: 'before\n', modified: 'after\n', originalMode: '100644', modifiedMode: '100644' };
        if (name === 'GitCommitReferences') return refs.filter((ref) => ref.revision === args[1]);
        if (name === 'LocateGitCommit') {
          const index = commits.findIndex((row) => row.hash === args[2]);
          return { offset: index, children: index > 0 ? [commits[index - 1].hash] : [], historyChanged: false };
        }
        if (name === 'GitGraphSync') return { outgoing: [commits[0].hash], incoming: [commits[1].hash] };
        if (name === 'SearchGitHistory') {
          await new Promise((resolve) => setTimeout(resolve, args[2].text.includes('slow') ? 400 : 10));
          const found = commits.filter(
            (row) =>
              (!args[2].text || (row.message + row.hash).includes(args[2].text)) &&
              (!args[2].author || row.author.toLowerCase().includes(args[2].author.toLowerCase())),
          );
          return { items: found.slice(args[1].offset, args[1].offset + 50), total: found.length, historyChanged: false };
        }
        if (name === 'PreviewGitGraphAction' && args[1].action === 'remote-branches-force-delete')
          return { token: 'force-token', summary: '强制删除远程分支', details: [], recovery: '' };
        if (name === 'PreviewGitGraphAction' && args[1].action === 'remote-branches-delete' && window.unmerged)
          throw Error('尚未合入当前 HEAD');
        if (name === 'PreviewGitGraphAction' && args[1].action === 'remote-branches-delete')
          return {
            token: 'remote-delete',
            summary: '从远程仓库 origin 删除 ' + args[1].branches.length + ' 个分支',
            details: [],
            recovery: '',
          };
        if (name === 'PreviewGitGraphAction' && window.refuseDeletion) throw Error('该分支尚未合入当前 HEAD');
        if (name === 'PreviewGitGraphAction')
          return { token: 'preview-token', summary: 'create tag ' + args[1].name, details: [], recovery: '' };
        if (name === 'ApplyGitGraphAction') {
          const req = window.graphCalls.filter(([method]) => method === 'PreviewGitGraphAction').at(-1)[2];
          const ids = req.branches?.map((b) => b.id) ?? [req.ref];
          refs = refs.filter((ref) => !ids.includes(ref.id));
          return {
            workspace: {
              path: '/alpha',
              recent: [{ path: '/alpha', name: 'alpha', branch: 'main' }],
              branch: 'main',
              detached: false,
              branches: [],
              files: [],
              changes: [],
              gitWarning: '',
            },
            outcome: 'landed',
            message: '',
          };
        }
        if (name === 'GitFileHistory')
          return { items: [{ commit: commits[0], path: 'folder0/file0000.ts', oldPath: '', status: 'M' }], more: false };
        if (name === 'GitTagDetails') return { hash: commits[0].hash, annotated: false, author: '', time: 0, message: '' };
        if (name === 'GitRebaseRange')
          return [commits[2], commits[1], commits[0]].map((row) => ({ hash: row.hash, action: 'pick', message: row.subject }));
        if (name === 'GitStashes' || name === 'GitReflog') return { items: [], more: false };
        if (name === 'GitBisectStatus') return { active: false, current: '', firstBad: '', log: '' };
      }
      return original(method, args, options);
    };
  }

  return page;
}

test('Graph keeps the history above the file list, commit summary and live diff', async (t) => {
  const page = await graphPage(t);
  const graph = await openGraph(page, 1920);
  const rows = graph.getByRole('listbox', { name: '提交历史' });
  const preview = graph.locator('[data-graph-preview]');
  const editor = (path) => preview.locator('[data-commit-editor="' + path + '"]');
  const list = graph.locator('[data-graph-files]');
  const file = (index) => list.locator('[data-graph-index="' + index + '"]');
  await editor(files[0].path).waitFor();
  const historyBox = await rows.boundingBox();
  const filesBox = await list.boundingBox();
  const diffBox = await preview.boundingBox();
  const summary = await graph.locator('[data-graph-summary]').boundingBox();
  assert.ok(historyBox.width > filesBox.width + diffBox.width - 20);
  assert.ok(filesBox.x + filesBox.width <= diffBox.x && summary.y > filesBox.y);
  assert.equal(summary.x, filesBox.x);
  assert.equal(filesBox.y, diffBox.y);
  assert.ok(Math.abs(filesBox.width / historyBox.width - 0.36) < 0.02);
  const first = rows.getByRole('option').first();
  assert.equal((await first.boundingBox()).height, 20);
  assert.match(await first.innerText(), /main[\s\S]*fixture commit 0[\s\S]*00000078[\s\S]*Alice/);
  await graph.getByRole('combobox', { name: '行间距' }).click();
  await page.getByRole('option', { name: '标准视图' }).click();
  assert.equal((await first.boundingBox()).height, 26);
  await graph.getByRole('combobox', { name: '提交排序' }).click();
  await page.getByRole('option', { name: '按拓扑排序' }).click();
  await page.waitForFunction(() => window.graphCalls.some(([method, , req]) => method === 'GitHistory' && !req.dateOrder));
  await graph.getByRole('combobox', { name: '远程分支' }).click();
  await page.getByRole('option', { name: '隐藏远程分支' }).click();
  await page.waitForFunction(() => window.graphCalls.some(([method, , req]) => method === 'GitHistory' && req.hideRemotes));
  await graph.getByRole('button', { name: '跳转到' }).click();
  await page.getByRole('textbox', { name: '跳转到分支、标签或提交' }).fill('topic/a');
  await page.getByRole('button', { name: /topic.*a/ }).click();
  await rows.locator('[data-graph-hash="' + oid(110) + '"][aria-selected=true]').waitFor();
  await file(3).click();
  await editor(files[3].path).waitFor();
  assert.deepEqual(
    await page.evaluate(() =>
      window.graphCalls
        .filter(([m]) => m === 'ReadCommitFileDiff')
        .at(-1)
        .slice(2),
    ),
    [oid(110), files[3].path, files[3].oldPath],
  );
  await file(3).press('ArrowDown');
  await editor(files[4].path).waitFor();
  const search = graph.getByRole('textbox', { name: '搜索文件' });
  await search.fill('file0920');
  await editor(files[920].path).waitFor();
  await search.fill('no-matches');
  await preview.getByText('没有可预览的文件').waitFor();
  await search.clear();
  await editor(files[4].path).waitFor();
  await graph.getByText('已审阅 0/1146').waitFor();
  const divider = graph.getByRole('separator', { name: '调整文件列表宽度' });
  const initial = Number(await divider.getAttribute('aria-valuenow'));
  await divider.press('ArrowRight');
  assert.equal(Number(await divider.getAttribute('aria-valuenow')), initial + 12);
  await divider.dblclick();
  assert.equal(Number(await divider.getAttribute('aria-valuenow')), initial);
  await graph.getByRole('button', { name: '更多图谱操作' }).click();
  await page.getByRole('checkbox', { name: '内嵌差异预览' }).uncheck();
  await preview.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '重置布局' }).click();
  await page.keyboard.press('Escape');
  await editor(files[0].path).waitFor();
  await graph.evaluate((el) => {
    el.style.maxWidth = '420px';
  });
  await preview.waitFor({ state: 'hidden' });
  assert.equal(await list.evaluate((el) => el.scrollWidth - el.clientWidth), 0);
  await graph.evaluate((el) => {
    el.style.maxWidth = '';
  });
  await editor(files[0].path).waitFor();
  await file(1).dblclick();
  await page.locator('[data-git-view="commit"] [data-commit-editor="' + files[1].path + '"]').waitFor();
});

test('Git graph search, range comparison, persistent review and adaptive layout', async (t) => {
  const page = await graphPage(t);
  const graph = await openGraph(page, 1280);
  const fileRows = graph.locator('[data-testid="git-history-commit-file"]');
  await fileRows.first().waitFor();
  assert.ok((await fileRows.count()) < 100, 'file list should be virtualized');
  assert.equal(await graph.locator('[data-graph-layout="bottom"]').count(), 1);
  assert.equal(
    await graph.evaluate((el) => {
      const list = el.querySelector('[role="listbox"]');
      return list.scrollWidth - list.clientWidth;
    }),
    0,
  );

  await graph.getByRole('listbox', { name: '提交历史' }).focus();
  await page.keyboard.press((await page.evaluate(() => navigator.platform.includes('Mac'))) ? 'Meta+f' : 'Control+f');
  const search = graph.getByRole('searchbox', { name: '搜索提交、作者、哈希' });
  assert.equal(
    await search.evaluate((el) => document.activeElement === el),
    true,
    'the configured find shortcut should focus graph search',
  );
  await search.fill('unique-range-search-result');
  await graph.getByText('1 / 1 个匹配').waitFor();
  assert.equal(await graph.locator('[data-graph-hash]').count(), 1);
  await graph.getByRole('button', { name: '在图谱中定位' }).click();
  const selected = (hash) =>
    graph.locator('[role="listbox"][aria-label="提交历史"] [aria-selected=true][data-graph-hash="' + hash + '"]');
  await selected(oid(43)).waitFor();
  assert.ok(
    await page.evaluate(() => window.graphCalls.filter(([m]) => m === 'GitHistory' || m === 'LocateGitCommit').length <= 3),
  );
  await graph.getByRole('button', { name: '返回上次查看的提交' }).click();
  await selected(oid(120)).waitFor();
  await search.fill('slow');
  await page.waitForFunction(() =>
    window.graphCalls.some(([method, , , q]) => method === 'SearchGitHistory' && q.text === 'slow'),
  );
  await search.fill('unique-range-search-result');
  await graph.getByText('1 / 1 个匹配').waitFor();
  await page.waitForTimeout(450);
  assert.equal(await graph.locator('[data-graph-hash]').count(), 1, 'stale search results must not replace the latest query');
  await search.fill('author:Alice');
  await graph.getByText('1 / 120 个匹配', { exact: true }).waitFor();
  await search.press('ArrowUp');
  await graph.getByText('120 / 120 个匹配').waitFor();
  await graph.locator('[aria-selected=true][data-graph-hash="' + oid(1) + '"]').waitFor();
  await search.press('ArrowDown');
  await graph.getByText('1 / 120 个匹配', { exact: true }).waitFor();
  await search.press('Escape');
  await graph.getByRole('listbox', { name: '提交历史' }).waitFor();

  const review = graph.getByRole('checkbox', { name: /已审阅 folder/ }).first();
  await review.check();
  await graph.getByText('已审阅 1/1146').waitFor();
  assert.equal(
    await page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith('work.git-graph.review:'))),
    true,
  );

  await graph.getByRole('button', { name: '比较版本' }).click();
  const comparison = page.locator('[data-graph-comparison]');
  await comparison.getByText('实际起点', { exact: false }).waitFor();
  await comparison.getByRole('combobox', { name: '比较终点' }).click();
  await page.getByRole('option', { name: /v0\.2\.0/ }).click();
  await page.waitForFunction(() => window.graphCalls.filter(([method]) => method === 'CompareGitCommits').length >= 2);
  await comparison.locator('[data-graph-preview] [data-commit-editor]').waitFor();
  assert.deepEqual(
    await page.evaluate(() =>
      window.graphCalls
        .filter(([m]) => m === 'ReadComparedFileDiff')
        .at(-1)
        .slice(2),
    ),
    [oid(120), oid(80), files[0].path, ''],
  );
  await comparison.getByRole('button', { name: '交换左右版本' }).click();
  try {
    await page.waitForFunction(() => window.graphCalls.filter(([method]) => method === 'CompareGitCommits').length >= 3);
  } catch (error) {
    t.diagnostic(
      'Comparison calls after swap: ' +
        JSON.stringify(await page.evaluate(() => window.graphCalls.filter(([method]) => method === 'CompareGitCommits'))),
    );
    throw error;
  }
  assert.deepEqual(
    await page.evaluate(() =>
      window.graphCalls
        .filter(([method]) => method === 'CompareGitCommits')
        .at(-1)
        .slice(2),
    ),
    [oid(80), oid(120), false],
  );
  await comparison.getByRole('button', { name: '从共同祖先比较' }).click();
  await page.waitForFunction(() => window.graphCalls.some(([method, , , , common]) => method === 'CompareGitCommits' && common));
  await comparison.getByRole('button', { name: '直接比较', exact: true }).click();
  const compareFiles = comparison.locator('[data-graph-files]');
  await compareFiles.waitFor();
  await compareFiles
    .getByRole('checkbox', { name: /已审阅/ })
    .first()
    .check();
  assert.ok(
    await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('work.git-graph.review:')).length >= 2),
  );
  await comparison.getByRole('button', { name: '退出比较' }).click();

  await graph.getByText('已审阅 1/1146').waitFor();
  await page.reload();
  const restoredGraph = await openGraph(page, 1280);
  await restoredGraph.getByText('已审阅 1/1146').waitFor();

  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.waitForFunction(() => document.querySelector('[data-git-view="graph"] [data-graph-layout="bottom"]'));
  const separator = restoredGraph.getByRole('separator', { name: '调整提交详情大小' });
  await page.waitForFunction(() => document.querySelector('[data-graph-layout]')?.clientWidth > 960);
  assert.equal(await separator.getAttribute('aria-orientation'), 'horizontal');
  const initialSize = Number(await separator.getAttribute('aria-valuenow'));
  const box = await separator.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 64, { steps: 5 });
  await page.mouse.up();
  await page.waitForFunction(
    (size) => Number(document.querySelector('[aria-label="调整提交详情大小"]').getAttribute('aria-valuenow')) === size + 64,
    initialSize,
  );
  await restoredGraph.getByRole('button', { name: '收起提交详情' }).click();
  await separator.waitFor({ state: 'hidden' });
  await restoredGraph.getByRole('button', { name: '展开提交详情' }).click();
  await separator.waitFor();
  assert.equal(await separator.getAttribute('aria-valuenow'), String(initialSize + 64));
  await separator.dblclick();
  assert.equal(await separator.getAttribute('aria-valuenow'), String(initialSize));

  await restoredGraph.getByRole('button', { name: '更多图谱操作' }).click();
  await page.getByRole('button', { name: '高级 Git 管理' }).click();
  const manage = page.getByRole('dialog');
  await manage.getByRole('button', { name: '标签', exact: true }).click();
  await manage.getByRole('textbox', { name: '标签名称' }).fill('v0.4.0');
  await manage.getByRole('button', { name: '预览创建标签' }).click();
  await manage.getByText('create tag v0.4.0').waitFor();
  await manage.getByRole('button', { name: '返回修改' }).click();
  await manage.getByRole('button', { name: '关闭' }).click();
  assert.equal(
    await page.evaluate(() => window.graphCalls.some(([method]) => method === 'ApplyGitGraphAction')),
    false,
    'a cancelled preview must not write Git',
  );

  await restoredGraph.getByRole('button', { name: '文件操作 folder0/file0000.ts' }).click();
  await page.getByRole('menuitem', { name: '查看文件历史' }).click();
  await page.locator('[data-git-view="file-history"]').getByText('fixture commit 0').waitFor();
  assert.equal(await page.evaluate(() => window.graphCalls.some(([method]) => method === 'GitFileHistory')), true);
});

test('Branch menu keeps filtering separate from confirmed single and bulk deletion', async (t) => {
  const page = await graphPage(t);
  const graph = await openGraph(page);
  const open = () => graph.locator('[data-git-filter]').click();
  const button = (name) => page.getByRole('button', { name, exact: true });
  const box = (name) => page.getByRole('checkbox', { name, exact: true });
  const dialog = page.getByRole('dialog', { name: /本地分支/ });
  const calls = (method) => page.evaluate((method) => window.graphCalls.filter(([name]) => name === method), method);
  await open();
  await button('删除分支 topic/a').waitFor();
  assert.equal(await button('删除分支 main').isDisabled(), true);
  assert.equal(await button('删除分支 origin/main').count(), 0);
  assert.equal(await button('删除分支 v0.3.0').count(), 0);
  await button('删除分支 topic/a').click();
  await dialog.getByText('topic/a', { exact: true }).waitFor();
  await page.waitForFunction(() => window.graphCalls.some(([m]) => m === 'PreviewGitGraphAction'));
  const single = (await calls('PreviewGitGraphAction')).at(-1)[2];
  assert.deepEqual([single.action, single.ref, single.hash], ['branch-delete', 'refs/heads/topic/a', oid(110)]);
  await button('取消').click();
  assert.equal((await calls('ApplyGitGraphAction')).length, 0);
  await open();
  await button('收藏 topic/a').click();
  await button('排除所选').click();
  await page.getByRole('checkbox', { name: /topic\/a 本地/ }).check();
  await graph.locator('[data-git-filter]').click();
  await graph.getByRole('button', { name: '排除分支' }).waitFor();
  await open();
  await page.getByRole('checkbox', { name: /other 本地/ }).check();
  await button('批量删除本地分支').click();
  await box('选择分支 main').waitFor();
  assert.ok(await box('选择分支 main').isDisabled());
  assert.ok(!(await box('选择分支 other').isChecked()));
  assert.equal(await box('选择分支 origin/main').count(), 0);
  const search = dialog.getByRole('textbox', { name: '搜索本地分支' });
  await search.fill('topic/a');
  await box('全选当前结果').check();
  await search.fill('topic/b');
  await box('选择分支 topic/b').check();
  await button('预览删除 (2)').click();
  await button('确认删除 (2)').waitFor();
  await button('返回选择').click();
  await box('选择分支 topic/b').waitFor();
  assert.ok(await box('选择分支 topic/b').isChecked());
  await button('预览删除 (2)').click();
  await button('确认删除 (2)').click();
  await dialog.waitFor({ state: 'hidden' });
  const request = (await calls('PreviewGitGraphAction')).at(-1)[2];
  assert.equal(request.action, 'branches-delete');
  assert.deepEqual(request.branches, refs.slice(4, 6));
  assert.equal((await calls('ApplyGitGraphAction')).length, 1);
  await open();
  await button('删除分支 other').waitFor();
  assert.match(await graph.locator('[data-git-filter]').innerText(), /所有分支/);
  assert.equal(await button('删除分支 topic/a').count(), 0);
  assert.equal(
    await page.evaluate(() =>
      Object.keys(localStorage)
        .filter((k) => k.includes('git-graph.favorites'))
        .some((k) => localStorage.getItem(k).includes('topic/a')),
    ),
    false,
  );
  await button('删除分支 other').click();
  await button('确认删除 (1)').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal((await calls('ApplyGitGraphAction')).length, 2);
});

test('A rejected deletion preview can be corrected without executing Git', async (t) => {
  const page = await graphPage(t);
  const graph = await openGraph(page);
  await graph.locator('[data-git-filter]').click();
  await page.getByRole('button', { name: '批量删除本地分支', exact: true }).click();
  await page.getByRole('checkbox', { name: '全选当前结果' }).check();
  await page.evaluate(() => (window.refuseDeletion = true));
  await page.getByRole('button', { name: '预览删除 (3)' }).click();
  await page.getByRole('alert').filter({ hasText: '尚未合入' }).waitFor();
  assert.equal(await page.getByRole('button', { name: /确认删除/ }).count(), 0);
  await page.getByRole('button', { name: '返回选择' }).click();
  await page.getByRole('checkbox', { name: '选择分支 topic/a' }).waitFor();
  assert.ok(await page.getByRole('button', { name: '预览删除 (0)' }).isDisabled());
  await page.keyboard.press('Escape');
  assert.ok(await page.evaluate(() => !window.graphCalls.some(([name]) => name === 'ApplyGitGraphAction')));
});

test('Long branch names keep status and action columns aligned', async (t) => {
  const longName = 'origin/dependabot/npm_and_yarn/very-long-package-name-with-shared-prefix-12.34.56';
  const longRef = { id: 'refs/remotes/' + longName, name: longName, revision: oid(104) };
  const page = await graphPage(t, [...refs, longRef]);
  const graph = await openGraph(page);
  await graph.locator('[data-git-filter]').click();
  const menu = page.locator('[data-slot="popover-content"]').filter({ has: page.getByLabel('搜索分支和标签') });
  await menu.getByTitle(longRef.id, { exact: true }).waitFor();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 650 });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const layout = await menu.evaluate((el) =>
      Array.from(el.querySelectorAll('[data-graph-ref]'), (row) => {
        const label = row.querySelector('label');
        const status = label.lastElementChild;
        const icons = Array.from(row.querySelectorAll('button[aria-label]:not([role=checkbox])')).slice(0, 2);
        return {
          clippedShortName:
            row.dataset.graphRef !== el.querySelector('[title*="dependabot"]').title &&
            Array.from(label.querySelectorAll('[title] span')).some((part) => part.scrollWidth > part.clientWidth),
          height: row.clientHeight,
          status: status.clientHeight,
          overflow: row.scrollWidth - row.clientWidth,
          icons: icons.map((i) => i.getBoundingClientRect().left),
          name: label.querySelector('[title]').clientWidth,
        };
      }),
    );
    assert.ok(layout.length > 3);
    for (const row of layout) {
      assert.equal(row.height, layout[0].height);
      assert.equal(row.status, layout[0].status);
      assert.equal(row.overflow, 0);
      assert.equal(row.clippedShortName, false);
      assert.ok(row.name > 0);
      assert.equal(row.icons.length, 2);
      assert.deepEqual(row.icons, layout[0].icons);
    }
    if (process.env.GRAPH_SHOT) await menu.screenshot({ path: process.env.GRAPH_SHOT + '-' + width + '.png' });
  }
});

test('Remote deletion separates server branches from local branches and tags', async (t) => {
  const targets = ['topic/a', 'topic/b'].map((name, i) => ({
    id: 'refs/remotes/origin/' + name,
    name: 'origin/' + name,
    revision: oid(103 - i),
  }));
  const page = await graphPage(t, [...refs, ...targets]);
  const graph = await openGraph(page);
  const open = () => graph.locator('[data-git-filter]').click();
  const button = (name) => page.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog', { name: /远程分支/ });
  await open();
  await button('删除远程分支 origin/topic/a').waitFor();
  assert.ok(await button('删除远程分支 origin/main').isDisabled());
  await button('删除远程分支 origin/topic/a').click();
  await dialog.getByText('从远程仓库 origin 删除 1 个分支').waitFor();
  await button('取消').click();
  assert.equal(await page.evaluate(() => window.graphCalls.some(([m]) => m === 'ApplyGitGraphAction')), false);
  await open();
  await button('批量删除远程分支').click();
  await dialog.getByRole('checkbox', { name: '选择分支 origin/topic/a' }).waitFor();
  assert.equal(await dialog.getByRole('checkbox', { name: '选择分支 topic/a', exact: true }).count(), 0);
  await dialog.getByRole('checkbox', { name: '全选当前结果' }).check();
  await button('预览删除 (2)').click();
  await dialog.getByText('从远程仓库 origin 删除 2 个分支').waitFor();
  const request = await page.evaluate(() => window.graphCalls.filter(([m]) => m === 'PreviewGitGraphAction').at(-1)[2]);
  assert.equal(request.action, 'remote-branches-delete');
  assert.deepEqual(request.branches, targets);
  await button('确认删除远程分支 (2)').click();
  await dialog.waitFor({ state: 'hidden' });
  await open();
  await button('删除分支 topic/a').waitFor();
  assert.equal(await button('删除远程分支 origin/topic/a').count(), 0);
  assert.ok(await button('删除远程分支 origin/main').isDisabled());
});

test('Unmerged remote deletion requires a new explicit force preview', async (t) => {
  const branches = ['a', 'b'].map((name) => ({ id: 'refs/remotes/origin/' + name, name: 'origin/' + name, revision: oid(101) }));
  const page = await graphPage(t, [...refs, ...branches]);
  const graph = await openGraph(page);
  await page.evaluate(() => (window.unmerged = true));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const force = page.getByRole('checkbox', { name: '强制删除未合并的远程分支' });
  await graph.locator('[data-git-filter]').click();
  await button('删除远程分支 origin/a').click();
  await page.getByText('尚未合入当前 HEAD', { exact: true }).waitFor();
  assert.equal(await force.isChecked(), false);
  await force.check();
  await button('确认强制删除 (1)').waitFor();
  await force.uncheck();
  await page.getByText('尚未合入当前 HEAD', { exact: true }).waitFor();
  await button('取消').click();
  await graph.locator('[data-git-filter]').click();
  await button('批量删除远程分支').click();
  await page.getByRole('checkbox', { name: '全选当前结果' }).check();
  await button('预览删除 (2)').click();
  await page.getByText('尚未合入当前 HEAD', { exact: true }).waitFor();
  assert.equal(await force.isChecked(), false);
  await force.check();
  await button('确认强制删除 (2)').click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => window.graphCalls.filter(([m]) => m === 'ApplyGitGraphAction').map((c) => c[2])), [
    'force-token',
  ]);
});
