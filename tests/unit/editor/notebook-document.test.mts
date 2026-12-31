import assert from 'node:assert/strict';
import test from 'node:test';
import { applyCellResult, clearNotebookResults, changeNotebook, parseNotebook } from '../../../src/chat/features/editor/lib/notebook-document.ts';
const content =
  '\ufeff{\r\n"nbformat":4,"nbformat_minor":5,"metadata":{"custom":12345678912345678901234,"kernelspec":{"language":"python"}},"cells":[{"cell_type":"markdown","metadata":{"editable":false,"deletable":false},"source":["# 标题"]},{"cell_type":"code","metadata":{"x":123456789987654321},"source":["print(1)"],"outputs":[{"output_type":"stream","text":["1\\n"]}],"execution_count":3}]}\r\n';
test('notebook edits preserve untouched metadata numbers, array spellings and BOM', () => {
  const book = parseNotebook(content);
  assert.equal(book.language, 'python');
  assert.equal(book.cells[1]!.outputs[0]!.value, '1\n');
  assert.equal(changeNotebook(book, 1, { action: 'source', text: 'a\nb\n' }), content.replace('["print(1)"]', '["a\\n","b\\n"]'));
  assert.throws(() => changeNotebook(book, 0, { action: 'delete' }), /不允许/);
  assert.throws(() => changeNotebook(book, 0, { action: 'source', text: 'new' }), /只读/);
  assert.throws(() => parseNotebook('{"cells":[] }'), /版本/);
});
test('notebook moves, insertions, conversions and clearing outputs stay scoped to one cell', () => {
  const book = parseNotebook(content);
  const swapped = changeNotebook(book, 1, { action: 'move', by: -1 });
  assert.equal(parseNotebook(swapped).cells[0]!.source, 'print(1)');
  assert.equal(changeNotebook(parseNotebook(swapped), 0, { action: 'move', by: 1 }), content);
  const extended = changeNotebook(book, 0, { action: 'insert', kind: 'raw', after: true });
  assert.equal(parseNotebook(extended).cells[1]!.kind, 'raw');
  assert.match(extended, /"id":"[\da-f]{8}"/);
  assert.equal(changeNotebook(parseNotebook(extended), 1, { action: 'delete' }), content);
  const converted = changeNotebook(book, 1, { action: 'kind', kind: 'markdown' });
  assert.doesNotMatch(converted, /execution_count|outputs/);
  assert.match(converted, /123456789987654321/);
  const cleared = parseNotebook(changeNotebook(book, 1, { action: 'clear' }));
  assert.deepEqual(cleared.cells[1]!.outputs, []);
  assert.equal(cleared.cells[1]!.count, null);
});

test('kernel output updates only the intended code cell and rejects invalid or oversized replies', () => {
  const raw = JSON.stringify({
    status: 'ok',
    count: 8,
    outputs: [{ output_type: 'execute_result', data: { 'text/plain': '中文结果' }, metadata: {}, execution_count: 8 }],
  });
  const { ok, next } = applyCellResult(content, 1, raw);
  assert(ok);
  assert.match(next, /12345678912345678901234/);
  const result = parseNotebook(next);
  assert.equal(result.cells[1]!.count, 8);
  assert.equal(result.cells[1]!.outputs[0]!.value, '中文结果');
  assert.equal(clearNotebookResults(result), changeNotebook(result, 1, { action: 'clear' }));
  assert.throws(() => applyCellResult(content, 0, raw), /代码单元格/);
  assert.throws(() => applyCellResult(content, 1, '{}'), /无效/);
  assert.throws(() => applyCellResult(content, 1, raw.replace('中文结果', '字'.repeat(720000))), /2 MB/);
  assert.equal(applyCellResult(content, 1, raw.replace('ok', 'error')).ok, false);
});
