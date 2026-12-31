import assert from 'node:assert/strict';
import test from 'node:test';
import {
  diffExtension,
  diffSectionEstimate,
  diffTreeRows,
  diffTreeWidth,
  limitDiffText,
  toggleMember,
} from '../../../src/chat/features/source-control/lib/combined-diff.ts';
import { commitMessageBody, commitView, gitViewKey, gitViewTitle } from '../../../src/chat/features/source-control/lib/git-review.ts';
import type { FileChange } from '../../../src/mygo.ts';

function change(path: string, oldPath?: string): FileChange {
  return { path, ...(oldPath ? { oldPath } : {}), status: oldPath ? 'renamed' : 'modified', added: 3, removed: 1, staged: false };
}
const files = [change('README'), change('src/chat/测试10.TS'), change('src/chat/测试2.ts', '旧/文件.ts'), change('go.mod')];
const none = new Set<string>();

test('组合提交差异复用原始文件，标题和单文件标签独立标识', () => {
  const item = { hash: '1fe469c' + 'b'.repeat(33), subject: '重建斜杠命令选择器', message: '重建斜杠命令选择器\n\n说明' };
  const view = commitView(item, files);
  assert.equal(view.entries, files);
  assert.equal(gitViewTitle(view), '提交 · 1fe469c · 重建斜杠命令选择器');
  assert.equal(gitViewKey(view), gitViewKey(commitView(item)));
  assert.equal(gitViewTitle({ ...view, path: 'src/chat/测试2.ts' }), '测试2.ts');
  assert.notEqual(gitViewKey(view), gitViewKey({ ...view, path: 'src/chat/测试2.ts' }));
  assert.notEqual(gitViewKey(view), gitViewKey({ ...view, hash: 'b'.repeat(40) }));
});

test('只移除与标题完全一致的首行，保留正文中的相同前缀和空行', () => {
  assert.equal(commitMessageBody('标题', ' 标题 \r\n\r\n说明\r\n\r\n标题'), '说明\n\n标题');
  assert.equal(commitMessageBody('标题', '标题及补充\n说明'), '标题及补充\n说明');
  assert.equal(commitMessageBody('标题', '标题'), '');
  assert.equal(commitMessageBody('标题'), '');
  assert.equal(commitMessageBody(undefined, '仅有正文\r下一段'), '仅有正文\n下一段');
});

test('折叠单子目录、自然排序和旧路径搜索都保留原始 Git 记录', () => {
  const rows = diffTreeRows(files, '', none, none, none);
  assert.deepEqual(rows[0], { kind: 'folder', key: 'src/chat/', name: 'src/chat', depth: 0, count: 2, closed: false });
  assert.deepEqual(
    rows.map((row) => row.key),
    ['src/chat/', 'src/chat/测试2.ts', 'src/chat/测试10.TS', 'go.mod', 'README'],
  );
  const leaf = diffTreeRows(files, ' 旧/文件 ', none, none, none).at(-1);
  assert.ok(leaf?.kind === 'file');
  assert.equal(leaf.entry, files[2]);
  const collapsed = toggleMember(none, 'src/chat/');
  assert.equal(none.size, 0);
  assert.deepEqual(
    diffTreeRows(files, '', none, none, collapsed).map((r) => r.key),
    ['src/chat/', 'go.mod', 'README'],
  );
  assert.deepEqual(toggleMember(collapsed, 'src/chat/'), none);
});

test('扩展名和已查看筛选可叠加，搜索处理组合字符、大小写和长度上限', () => {
  assert.equal(diffExtension('src.1/.ignore'), '');
  assert.equal(diffExtension('src.1/README.'), '');
  assert.equal(diffExtension('many.parts.TS'), '.ts');
  assert.deepEqual(
    diffTreeRows(files, '', new Set(['.ts']), new Set(['README']), none).map((r) => r.key),
    ['go.mod'],
  );
  assert.equal(diffTreeRows([change('cafe\u0301.ts')], 'CAFÉ', none, none, none).length, 1);
  assert.equal(diffTreeRows(files, 'GO.MOD', none, none, none).length, 1);
  assert.equal(diffTreeRows(files, '界'.repeat(683), none, none, none).length, 0);
});

test('文件树宽度为左右两侧保留可用空间，窄窗口均分', () => {
  assert.deepEqual(diffTreeWidth(null), { width: 256, min: 200, max: 640 });
  assert.equal(diffTreeWidth(Number.NaN).width, 256);
  assert.equal(diffTreeWidth(100).width, 200);
  assert.equal(diffTreeWidth(880).width, 640);
  assert.equal(diffTreeWidth(500, 510).width, 310);
  assert.deepEqual(diffTreeWidth(500, 399), { width: 199, min: 199, max: 199 });
  assert.equal(diffTreeWidth(401, 400).width, 200);
});

test('大文件延迟加载和 Monaco 行数、字符上限含临界值', () => {
  assert.equal(diffSectionEstimate({ added: 5000, removed: 5000 }), 80 * 19 + 19);
  assert.equal(diffSectionEstimate({ added: 5000, removed: 5001 }), 160);
  assert.equal(limitDiffText('\r\n'.repeat(119999), '\n'.repeat(119999)), false);
  assert.equal(limitDiffText('', '\n'.repeat(120000)), true);
  assert.equal(limitDiffText('\r'.repeat(120000), ''), true);
  assert.equal(limitDiffText('中'.repeat(3000000), 'a'.repeat(3000000)), false);
  assert.equal(limitDiffText('中'.repeat(3000000), 'a'.repeat(3000001)), true);
});
