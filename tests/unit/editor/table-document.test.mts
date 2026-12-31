import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkTableRange,
  encodeCell,
  parseTable,
  updateTable,
  detectDelimiter,
  inspectTable,
  visibleTableColumns,
  writeCell,
} from '../../../src/chat/features/editor/lib/table-document.ts';

test('sparse selections and edits do not expand beyond the supported size', () => {
  assert.throws(() => checkTableRange(120_000, 2048), /分批/);
  assert.doesNotThrow(() => checkTableRange(300, 1000));
  const doc = parseTable(','.repeat(2047), ',');
  assert.throws(() => updateTable(doc, (next) => next.rows[0]!.fields.push(encodeCell('x', ','))), /表格过大/);
  assert.equal(doc.rows[0]?.fields.length, 2048);
  const last = parseTable('标题\n原文', ',');
  assert.equal(
    updateTable(last, (next) => writeCell(next, 1, 0, '')),
    '标题\n""',
  );
  assert.equal(
    parseTable(
      updateTable(last, (next) => writeCell(next, 1, 0, '')),
      ',',
    ).rows.length,
    2,
  );
});

test('horizontal virtualization preserves focus and variable column offsets', () => {
  const { cells, total } = visibleTableColumns([78, ...Array<number>(1000).fill(100)], 50_000, 640, 1);
  assert.equal(total, 100_122);
  assert.deepEqual(cells[0], { col: 1, x: 122, width: 100 });
  assert.ok(cells.length < 14);
  assert.deepEqual(
    cells.find((c) => c.col === 501),
    { col: 501, x: 50122, width: 100 },
  );
});

test('delimiter detection ignores quoted punctuation and respects TSV', () => {
  assert.equal(detectDelimiter('\ufeff"名,称";价格;备注\n茶;-12.1;"m,x"\n', 'goods.csv'), ';');
  assert.equal(detectDelimiter('单列,很多,逗号\n更多\t内容', 'DATA.TSV'), '\t');
  assert.equal(detectDelimiter('a\tb\tc\n1\t2\t3\n', 'goods.csv'), '\t');
  assert.equal(detectDelimiter('"ab;,d",x\nq,rs', 'x.csv'), ',');
});
test('edits preserve quoted and multiline fields, byte order mark, uneven rows and mixed line endings', () => {
  const text = '\ufeff"编号",商品,备注\r\n"0007",茶,"含,逗号和""引号""\n第二行"\n8,水,\r9';
  const doc = parseTable(text, ',');
  assert.equal(doc.rows.length, 4);
  assert.equal(doc.rows[1]!.fields[2]!.value, '含,逗号和"引号"\n第二行');
  assert.equal(doc.rows[2]!.fields.length, 3);
  assert.equal(
    updateTable(doc, () => {}),
    text,
  );
  const changed = updateTable(doc, (next) => writeCell(next, 1, 1, '甲,乙"\n'));
  assert.equal(changed, text.replace('茶', '"甲,乙""\n"'));
  assert.equal(
    updateTable(doc, (next) => writeCell(next, 1, 0, '7')),
    text.replace('0007', '7'),
  );
  assert.equal(
    updateTable(doc, (next) => writeCell(next, 3, 2, '补齐')),
    text + ',,补齐',
  );
  assert.equal(doc.rows[3]!.fields.length, 1);
});
test('sort and filter map back to the original record without writing the view order', () => {
  const text = 'name;price\r\nGreen;-2.5\r\nRed;1.25\r\nGreen;-10\r\nWhite;1.5\r\n';
  const doc = parseTable(text, ';');
  assert.deepEqual(inspectTable(doc, '', { column: 1, direction: 1 }), [0, 3, 1, 2, 4]);
  assert.deepEqual(inspectTable(doc, '', { column: 1, direction: -1 }), [0, 4, 2, 1, 3]);
  const rows = inspectTable(doc, 'gReeN', { column: 1, direction: 1 });
  assert.deepEqual(rows, [0, 3, 1]);
  assert.equal(
    updateTable(doc, (next) => writeCell(next, rows[1]!, 1, '-4')),
    text.replace('-10', '-4'),
  );
  assert.throws(() => parseTable('col\n"open', ','), /未闭合/);
  assert.throws(() => parseTable('col\n"x"oops', ','), /分隔符/);
  assert.throws(() => updateTable(doc, (next) => writeCell(next, 2, 0, '中'.repeat(360000))), /1 MB/);
});
