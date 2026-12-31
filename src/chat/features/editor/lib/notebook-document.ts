import { applyEdits, findNodeAtLocation, modify, parseTree } from 'jsonc-parser';

export type CellKind = 'markdown' | 'code' | 'raw';
export type NotebookCell = {
  kind: CellKind;
  source: string;
  count: number | null;
  editable: boolean;
  deletable: boolean;
  outputs: Output[];
};
type Output = { kind: 'text' | 'error' | 'image' | 'markdown'; value: string };
export type Notebook = { cells: NotebookCell[]; language: string; content: string; minor: number };
export type NotebookEdit =
  | { action: 'move'; by: 1 | -1 }
  | { action: 'delete' | 'clear' }
  | { action: 'insert'; kind: CellKind; after: boolean }
  | { action: 'kind'; kind: CellKind }
  | { action: 'result'; outputs: unknown[]; count: number | null }
  | { action: 'source'; text: string };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
function lines(value: unknown) {
  return typeof value === 'string'
    ? value
    : Array.isArray(value) && value.every((v) => typeof v === 'string')
      ? value.join('')
      : '';
}
function readOutput(raw: unknown): Output {
  const output = record(raw);
  if (output['output_type'] === 'error')
    return {
      kind: 'error',
      value: Array.isArray(output['traceback'])
        ? output['traceback'].join('\n')
        : lines(output['ename']) + ' ' + lines(output['evalue']),
    };
  if (output['output_type'] === 'stream') return { kind: 'text', value: lines(output['text']) };
  const data = record(output['data']);
  for (const mime of ['image/png', 'image/jpeg', 'image/webp', 'image/gif']) {
    const encoded = lines(data[mime]).replace(/\s/g, '');
    if (encoded && /^[a-z0-9+/]+={0,2}$/i.test(encoded)) return { kind: 'image', value: 'data:' + mime + ';base64,' + encoded };
  }
  if (data['text/markdown']) return { kind: 'markdown', value: lines(data['text/markdown']) };
  return {
    kind: 'text',
    value: lines(data['text/plain']) || lines(data['text/html']) || JSON.stringify(data['application/json'] ?? data, null, 2),
  };
}
export function parseNotebook(content: string): Notebook {
  const doc = record(JSON.parse(content.replace(/^\ufeff/, '')));
  const cells = doc['cells'];
  if (!Array.isArray(cells) || doc['nbformat'] !== 4) throw new Error('仅支持版本 4 的 Jupyter 笔记本');
  if (cells.length > 3000) throw new Error('笔记本单元格过多，请使用源码查看');
  const meta = record(doc['metadata']);
  const language = lines(record(meta['language_info'])['name']) || lines(record(meta['kernelspec'])['language']);
  return {
    content,
    language,
    minor: Number(doc['nbformat_minor']) || 0,
    cells: cells.map((value, index) => {
      const cell = record(value);
      const kind = cell['cell_type'];
      if (kind !== 'markdown' && kind !== 'code' && kind !== 'raw')
        throw new Error('无法识别第 ' + (index + 1) + ' 个单元格的类型');
      const metadata = record(cell['metadata']);
      const outputs = cell['outputs'];
      const source = cell['source'];
      if (typeof source !== 'string' && !(Array.isArray(source) && source.every((s) => typeof s === 'string')))
        throw new Error('第 ' + (index + 1) + ' 个单元格的源码格式不正确');
      return {
        kind,
        source: lines(source),
        count: typeof cell['execution_count'] === 'number' ? cell['execution_count'] : null,
        editable: metadata['editable'] !== false,
        deletable: metadata['deletable'] !== false,
        outputs: Array.isArray(outputs) ? outputs.slice(0, 200).map(readOutput) : [],
      };
    }),
  };
}

// A round trip through JSON.stringify would round unrelated large numbers in
// notebook metadata. Patch the requested field or swap complete source spans.
export function changeNotebook(book: Notebook, index: number, edit: NotebookEdit) {
  const cell = book.cells[index];
  const bom = book.content.startsWith('\ufeff') ? '\ufeff' : '';
  let text = book.content.slice(bom.length);
  const set = (path: (string | number)[], value: unknown, insert = false) => {
    text = applyEdits(text, modify(text, path, value, { isArrayInsertion: insert }));
  };
  const update = (key: string, value: unknown) => set(['cells', index, key], value);
  if (edit.action === 'insert') {
    if (index < 0 || index > book.cells.length) throw new Error('无效的插入位置');
    const target = Math.min(book.cells.length, index + Number(edit.after));
    set(
      ['cells', target],
      {
        cell_type: edit.kind,
        metadata: {},
        source: [],
        ...(book.minor >= 5 ? { id: crypto.randomUUID().slice(0, 8) } : {}),
        ...(edit.kind === 'code' ? { execution_count: null, outputs: [] } : {}),
      },
      true,
    );
  } else if (!cell) throw new Error('单元格不存在');
  else if (edit.action === 'move') {
    const root = parseTree(text);
    const entries = root && findNodeAtLocation(root, ['cells'])?.children;
    const a = entries?.[Math.min(index, index + edit.by)],
      b = entries?.[Math.max(index, index + edit.by)];
    if (!a || !b) return book.content;
    text =
      text.slice(0, a.offset) +
      text.slice(b.offset, b.offset + b.length) +
      text.slice(a.offset + a.length, b.offset) +
      text.slice(a.offset, a.offset + a.length) +
      text.slice(b.offset + b.length);
  } else if (edit.action === 'delete') {
    if (!cell.deletable) throw new Error('此单元格不允许删除');
    set(['cells', index], undefined);
  } else if (edit.action === 'result') {
    if (cell.kind !== 'code') throw new Error('仅代码单元格可以保存运行结果');
    update('outputs', edit.outputs);
    update('execution_count', edit.count);
  } else if (!cell.editable) throw new Error('此单元格只读');
  else if (edit.action === 'source') {
    if (edit.text === cell.source) return book.content;
    update('source', edit.text.match(/[^\n]*\n|[^\n]+$/g) ?? []);
  } else if (edit.action === 'clear') {
    if (cell.kind !== 'code') return book.content;
    update('outputs', []);
    update('execution_count', null);
  } else if (edit.action === 'kind' && edit.kind !== cell.kind) {
    update('cell_type', edit.kind);
    if (cell.kind === 'code' || edit.kind === 'code') {
      update('outputs', edit.kind === 'code' ? [] : undefined);
      update('execution_count', edit.kind === 'code' ? null : undefined);
    }
  }
  if (new TextEncoder().encode(bom + text).length > 2 * 1024 * 1024) throw new Error('笔记本编辑后的内容不能超过 2 MB');
  return bom + text;
}

export function applyCellResult(content: string, index: number, raw: string) {
  const result = record(JSON.parse(raw));
  const outputs = result['outputs'];
  const count = result['count'];
  if (
    !Array.isArray(outputs) ||
    outputs.length > 200 ||
    !(count === null || (typeof count === 'number' && Number.isSafeInteger(count)))
  )
    throw new Error('无效的内核运行结果');
  const next = changeNotebook(parseNotebook(content), index, { action: 'result', count, outputs });
  return { next, ok: result['status'] === 'ok' };
}

export function clearNotebookResults(book: Notebook) {
  const bom = book.content.startsWith('\ufeff') ? '\ufeff' : '';
  const text = book.content.slice(bom.length);
  const tree = parseTree(text);
  if (!tree) return book.content;
  const edits = [];
  for (const [index, cell] of book.cells.entries()) {
    if (cell.kind !== 'code' || !cell.editable) continue;
    for (const [key, value] of [
      ['outputs', '[]'],
      ['execution_count', 'null'],
    ] as const) {
      const node = findNodeAtLocation(tree, ['cells', index, key]);
      if (node) edits.push({ offset: node.offset, length: node.length, content: value });
    }
  }
  return bom + applyEdits(text, edits);
}
