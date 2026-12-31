export type Delimiter = ',' | ';' | '\t';
export type TableSort = { column: number; direction: 1 | -1 };
export type Cell = { value: string; raw: string };
export type RecordRow = { fields: Cell[]; ending: string };
export type TableDocument = { rows: RecordRow[]; delimiter: Delimiter; columns: number; bom: string; newline: string };
const maxCells = 300_000;
const maxRows = 120_000;
const maxColumns = 2048;
const tooLarge = '表格过大，请切换至源码查看';

export function detectDelimiter(text: string, path: string): Delimiter {
  if (/\.tsv$/i.test(path)) return '\t';
  const choices: Delimiter[] = [',', '\t', ';'];
  const sample: number[][] = [];
  let counts = [0, 0, 0],
    quoted = false;
  for (let i = 0; i < Math.min(text.length, 65536) && sample.length < 12; i++) {
    const c = text[i]!;
    if (c === '"') {
      if (quoted && text[i + 1] === '"') i++;
      else quoted = !quoted;
    } else if (!quoted) {
      if (c === '\n' || c === '\r') {
        if (counts.some(Boolean)) sample.push(counts);
        counts = [0, 0, 0];
      } else {
        const at = choices.indexOf(c as Delimiter);
        if (at >= 0) counts[at] = counts[at]! + 1;
      }
    }
  }
  if (counts.some(Boolean)) sample.push(counts);
  const score = choices.map((_, i) => {
    const first = sample[0]?.[i] ?? 0;
    return [sample.filter((row) => row[i] !== 0 && row[i] === first).length, first] as const;
  });
  const best = [0, 1, 2].sort((a, b) => score[b]![0] - score[a]![0] || score[b]![1] - score[a]![1])[0]!;
  return choices[best]!;
}

// Keep the original spelling and each record separator. Editing one field
// must not re-quote other columns, change line endings, or lose a BOM.
export function parseTable(text: string, delimiter: Delimiter): TableDocument {
  const bom = text.startsWith('\ufeff') ? '\ufeff' : '';
  const rows: RecordRow[] = [];
  let index = bom.length,
    columns = 1,
    cells = 0,
    newline = '';
  while (index < text.length) {
    const fields: Cell[] = [];
    let ending = '';
    for (;;) {
      const start = index;
      const quoted = text[index] === '"';
      if (quoted) {
        index++;
        for (;;) {
          const close = text.indexOf('"', index);
          if (close < 0) throw new Error('第 ' + (rows.length + 1) + ' 行有未闭合的引号');
          index = close + 1;
          if (text[index] !== '"') break;
          index++;
        }
        if (index < text.length && ![delimiter, '\r', '\n'].includes(text[index]!))
          throw new Error('第 ' + (rows.length + 1) + ' 行的引号后缺少分隔符');
      } else while (index < text.length && text[index] !== delimiter && text[index] !== '\r' && text[index] !== '\n') index++;
      const raw = text.slice(start, index);
      fields.push({ raw, value: quoted ? raw.slice(1, -1).replaceAll('""', '"') : raw });
      if (++cells > maxCells || fields.length > maxColumns || rows.length >= maxRows) throw new Error(tooLarge);
      if (text[index] === delimiter) {
        index++;
        continue;
      }
      if (index < text.length) {
        ending = text[index] === '\r' && text[index + 1] === '\n' ? '\r\n' : text[index]!;
        index += ending.length;
        newline ||= ending;
      }
      break;
    }
    rows.push({ fields, ending });
    columns = Math.max(columns, fields.length);
  }
  return { rows, columns, delimiter, bom, newline: newline || '\n' };
}

export function encodeCell(value: string, delimiter: Delimiter, quoted = false): Cell {
  const raw = quoted || value.includes(delimiter) || /["\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
  return { value, raw };
}
export function writeCell(doc: TableDocument, row: number, column: number, value: string) {
  const r = doc.rows[row];
  if (!r) return;
  while (r.fields.length <= column) r.fields.push({ value: '', raw: '' });
  const prev = r.fields[column]!;
  if (prev.value !== value) r.fields[column] = encodeCell(value, doc.delimiter, prev.raw.startsWith('"'));
}
export function updateTable(doc: TableDocument, change: (next: TableDocument) => void) {
  const next = { ...doc, rows: doc.rows.map((r) => ({ ...r, fields: [...r.fields] })) };
  const trailing = doc.rows.at(-1)?.ending ?? '';
  change(next);
  if (next.rows.length > maxRows) throw new Error(tooLarge);
  let cells = 0;
  let text = next.bom;
  for (const [index, row] of next.rows.entries()) {
    cells += row.fields.length;
    if (cells > maxCells || row.fields.length > maxColumns) throw new Error(tooLarge);
    const last = index === next.rows.length - 1;
    const raw = row.fields.map((cell) => cell.raw).join(doc.delimiter);
    text += last && !raw && !trailing ? '""' : raw;
    text += last ? trailing : row.ending || doc.newline;
    if (text.length >= 1048576) throw new Error('表格编辑后的内容需小于 1 MB');
  }
  if (new TextEncoder().encode(text).length >= 1048576) throw new Error('表格编辑后的内容需小于 1 MB');
  return text;
}

// A ragged table can have a much larger rectangular selection than the
// number of cells actually stored in the file. Check it before padding.
export function checkTableRange(rowCount: number, columnCount: number) {
  if (rowCount * columnCount > maxCells) throw new Error('所选范围过大，请分批操作');
}

export function visibleTableColumns(widths: number[], left: number, width: number, active: number) {
  const cells: { col: number; x: number; width: number }[] = [];
  let x = 44;
  for (const [col, w] of widths.entries()) {
    if (col === active || (x + w >= left - 160 && x < left + width + 160)) cells.push({ col, x, width: w });
    x += w;
  }
  return { cells, total: x };
}
export function inspectTable(doc: TableDocument, filter: string, sort: TableSort | null) {
  const query = filter.toLocaleLowerCase();
  const indexes = doc.rows.flatMap((row, i) =>
    !i || (query && !row.fields.some((cell) => cell.value.toLocaleLowerCase().includes(query))) ? [] : [i],
  );
  if (sort) {
    const byText = new Intl.Collator('zh-CN', { numeric: true });
    const value = (i: number) => doc.rows[i]?.fields[sort.column]?.value.trim() ?? '';
    const numeric = indexes.every((i) => !value(i) || /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value(i)));
    indexes.sort((a, b) => {
      const x = value(a),
        y = value(b);
      const cmp = numeric && x && y ? Number(x) - Number(y) : byText.compare(x, y);
      return cmp * sort.direction || a - b;
    });
  }
  if (doc.rows.length) indexes.unshift(0);
  return indexes;
}
